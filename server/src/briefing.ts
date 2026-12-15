import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { personRef } from './config.js';
import { db } from './db.js';

/*
 * Recent-session summaries: what's been happening in the person's own working
 * sessions (Claude Code, Antigravity and Codex) in a project folder, for
 * Atrium's room agents. Read-only, small, and only sent when it changed.
 *
 * Size budget, on purpose: the 2 latest sessions per app, the last 3
 * exchanges of each, each message cut to MSG_CHARS, the whole briefing cut to
 * MAX_CHARS (about 700 tokens). Tool calls and their output are left out.
 *
 * Antigravity's conversation index and Codex's rollout files are internal to
 * those apps. If their format changes, that part is skipped silently.
 */

const HOME = homedir();
const SESSIONS_PER_APP = 2;
const TURNS_PER_SESSION = 3;
const MSG_CHARS = 280;
const MAX_CHARS = 2800;
const RECENT_DAYS = 7;
const TAIL_BYTES = 400_000;
const HEAD_BYTES = 64_000;

interface Turn {
  who: 'human' | 'agent';
  text: string;
}

interface SessionDigest {
  app: 'Claude' | 'Antigravity' | 'Codex';
  id: string;
  title: string;
  modified: number;
  turns: Turn[];
}

function squash(text: string, max = MSG_CHARS): string {
  const flat = text
    .replace(/```[\s\S]*?```/g, '[code]')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // keep link text, drop the URL
    .replace(/<[a-z-]+>[\s\S]*?<\/[a-z-]+>/gi, ' ') // injected tags (system reminders etc.)
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// ---------------------------------------------------------------------------
// Claude Code: ~/.claude/projects/<folder key>/<session id>.jsonl
// ---------------------------------------------------------------------------

function claudeFolderKey(folder: string): string {
  return folder.replace(/[^a-zA-Z0-9]/g, '-');
}

function readTail(file: string, bytes: number): string {
  const size = statSync(file).size;
  const start = Math.max(0, size - bytes);
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    closeSync(fd);
  }
}

function readHead(file: string, bytes: number): string {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(Math.min(bytes, statSync(file).size));
    readSync(fd, buf, 0, buf.length, 0);
    const text = buf.toString('utf8');
    // drop a cut-off last line
    return buf.length < bytes ? text : text.slice(0, text.lastIndexOf('\n') + 1);
  } finally {
    closeSync(fd);
  }
}

function jsonl(text: string): Array<Record<string, any>> {
  const out: Array<Record<string, any>> = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // partial or foreign line
    }
  }
  return out;
}

/** Prompts Atrium itself sends: sessions that start with one are Atrium's own runs. */
function isAtriumRun(firstUserText: string | undefined): boolean {
  if (!firstUserText) return false;
  return (
    firstUserText.includes('in Atrium, a chat room') ||
    firstUserText.includes('(Reminder: you are "') ||
    firstUserText.trimEnd().endsWith('Write your reply to the room.') ||
    firstUserText.startsWith('You are an Atrium worker.') ||
    firstUserText.startsWith('Atrium handoff #')
  );
}

function userText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  if (content.some((b) => b?.type === 'tool_result')) return '';
  return content.filter((b) => b?.type === 'text').map((b) => b.text).join(' ');
}

function assistantText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b?.type === 'text').map((b) => b.text).join(' ');
}

function claudeSessions(folder: string, skipIds: Set<string>): SessionDigest[] {
  const root = path.join(HOME, '.claude', 'projects');
  const key = claudeFolderKey(folder);
  if (!existsSync(root)) return [];
  const cutoff = Date.now() - RECENT_DAYS * 86_400_000;
  const files: Array<{ file: string; id: string; mtime: number }> = [];
  for (const dir of readdirSync(root)) {
    // the folder itself, plus its Claude worktrees
    if (dir !== key && !dir.startsWith(`${key}--claude-worktrees-`)) continue;
    const full = path.join(root, dir);
    for (const name of readdirSync(full)) {
      if (!name.endsWith('.jsonl')) continue;
      const id = name.slice(0, -6);
      if (skipIds.has(id)) continue;
      const file = path.join(full, name);
      const mtime = statSync(file).mtimeMs;
      if (mtime >= cutoff) files.push({ file, id, mtime });
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);

  const out: SessionDigest[] = [];
  for (const f of files) {
    if (out.length >= SESSIONS_PER_APP) break;
    let title = '';
    const turns: Turn[] = [];
    for (const line of readTail(f.file, TAIL_BYTES).split('\n')) {
      if (!line) continue;
      let d: Record<string, unknown>;
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      if (d.type === 'custom-title' && typeof d.customTitle === 'string') title = d.customTitle;
      if (d.type === 'summary' && typeof d.summary === 'string' && !title) title = d.summary;
      if (d.isSidechain || d.isMeta) continue;
      const msg = d.message as { content?: unknown } | undefined;
      if (d.type === 'user') {
        const t = userText(msg?.content);
        if (t && !t.startsWith('<') && !t.startsWith('[Request interrupted')) turns.push({ who: 'human', text: t });
      } else if (d.type === 'assistant') {
        const t = assistantText(msg?.content);
        if (!t) continue;
        // keep only the last text of a run of assistant steps
        const last = turns[turns.length - 1];
        if (last?.who === 'agent') last.text = t;
        else turns.push({ who: 'agent', text: t });
      }
    }
    if (turns.length === 0) continue;
    // Headless sessions Atrium itself started (room turns, handoffs) aren't the
    // person's. Judge by the session's first prompt, read from the file's head:
    // the tail of a long session no longer has it.
    const first = jsonl(readHead(f.file, HEAD_BYTES)).find(
      (d) => d.type === 'user' && !d.isSidechain && !d.isMeta && userText(d.message?.content),
    );
    if (isAtriumRun(first ? userText(first.message?.content) : turns[0]?.text)) continue;
    out.push({ app: 'Claude', id: f.id, title, modified: f.mtime, turns: turns.slice(-TURNS_PER_SESSION * 2) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Antigravity app: ~/.gemini/antigravity/conversation_summaries.db
// ---------------------------------------------------------------------------

function antigravitySessions(folder: string): SessionDigest[] {
  const file = path.join(HOME, '.gemini', 'antigravity', 'conversation_summaries.db');
  if (!existsSync(file)) return [];
  let ag: Database.Database | null = null;
  try {
    ag = new Database(file, { readonly: true, fileMustExist: true });
    const uri = JSON.stringify(`file://${folder}`);
    const rows = ag
      .prepare(
        `SELECT conversation_id AS id, title, last_modified_time AS modified
         FROM conversation_summaries
         WHERE instr(workspace_uris, ?) > 0 AND killed = 0 AND nesting_depth = 0
         ORDER BY last_modified_time DESC LIMIT ?`,
      )
      .all(uri, SESSIONS_PER_APP) as Array<{ id: string; title: string; modified: string }>;
    const out: SessionDigest[] = [];
    for (const r of rows) {
      const modified = Date.parse(r.modified);
      if (!(modified >= Date.now() - RECENT_DAYS * 86_400_000)) continue;
      const chunk = ag
        .prepare(
          `SELECT c13 AS user_body, c14 AS agent_body FROM conversations_fts_content
           WHERE c0 = ? ORDER BY CAST(c1 AS INTEGER) DESC LIMIT 1`,
        )
        .get(r.id) as { user_body: string | null; agent_body: string | null } | undefined;
      const turns: Turn[] = [];
      const lastLines = (s: string | null | undefined, n: number) =>
        (s ?? '').split('\n').map((x) => x.trim()).filter(Boolean).slice(-n).join(' ');
      if (chunk?.user_body) turns.push({ who: 'human', text: lastLines(chunk.user_body, 4) });
      if (chunk?.agent_body) turns.push({ who: 'agent', text: lastLines(chunk.agent_body, 6) });
      if (turns.length) out.push({ app: 'Antigravity', id: r.id, title: r.title, modified, turns });
    }
    return out;
  } catch (err) {
    console.warn('[Atrium briefing] Antigravity history unreadable:', (err as Error).message);
    return [];
  } finally {
    ag?.close();
  }
}

// ---------------------------------------------------------------------------
// Codex: ~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl
// ---------------------------------------------------------------------------

function codexText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b?.type === 'input_text' || b?.type === 'output_text' || b?.type === 'text')
    .map((b) => b.text)
    .join(' ');
}

/** One rollout line as a turn, from either the event or the response stream. */
function codexTurn(d: Record<string, any>, useEvents: boolean): Turn | null {
  const p = d.payload;
  if (!p) return null;
  if (useEvents) {
    if (d.type !== 'event_msg') return null;
    if (p.type === 'user_message' && typeof p.message === 'string') return { who: 'human', text: p.message };
    if (p.type === 'agent_message' && typeof p.message === 'string') return { who: 'agent', text: p.message };
    return null;
  }
  if (d.type !== 'response_item' || p.type !== 'message') return null;
  const text = codexText(p.content);
  if (!text || text.startsWith('<')) return null; // injected environment / instructions
  if (p.role === 'user') return { who: 'human', text };
  if (p.role === 'assistant') return { who: 'agent', text };
  return null;
}

function codexSessions(folder: string, skipIds: Set<string>): SessionDigest[] {
  const root = path.join(process.env.CODEX_HOME || path.join(HOME, '.codex'), 'sessions');
  if (!existsSync(root)) return [];
  const cutoff = Date.now() - RECENT_DAYS * 86_400_000;
  const files: Array<{ file: string; mtime: number }> = [];
  // Only the day folders that can hold a recent session
  for (let d = 0; d <= RECENT_DAYS; d++) {
    const day = new Date(Date.now() - d * 86_400_000);
    const dir = path.join(
      root,
      String(day.getFullYear()),
      String(day.getMonth() + 1).padStart(2, '0'),
      String(day.getDate()).padStart(2, '0'),
    );
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(dir, name);
      const mtime = statSync(file).mtimeMs;
      if (mtime >= cutoff) files.push({ file, mtime });
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);

  const want = path.resolve(folder);
  const out: SessionDigest[] = [];
  for (const f of files) {
    if (out.length >= SESSIONS_PER_APP) break;
    try {
      const head = jsonl(readHead(f.file, HEAD_BYTES));
      const meta = head.find((d) => d.type === 'session_meta')?.payload;
      if (!meta || typeof meta.cwd !== 'string' || path.resolve(meta.cwd) !== want) continue;
      const id = String(meta.id ?? path.basename(f.file, '.jsonl'));
      if (skipIds.has(id)) continue;
      const lines = jsonl(readTail(f.file, TAIL_BYTES));
      const useEvents = lines.some((d) => d.type === 'event_msg' && d.payload?.type === 'user_message');
      const firstUser = [...head, ...lines]
        .map((d) => codexTurn(d, useEvents))
        .find((t) => t?.who === 'human');
      if (isAtriumRun(firstUser?.text)) continue;
      const turns: Turn[] = [];
      for (const d of lines) {
        const t = codexTurn(d, useEvents);
        if (!t) continue;
        const last = turns[turns.length - 1];
        if (t.who === 'agent' && last?.who === 'agent') last.text = t.text;
        else turns.push(t);
      }
      if (turns.length === 0) continue;
      const title = squash(firstUser?.text ?? '', 60);
      out.push({ app: 'Codex', id, title, modified: f.mtime, turns: turns.slice(-TURNS_PER_SESSION * 2) });
    } catch {
      // unreadable or foreign file
    }
  }
  return out;
}

// ---------------------------------------------------------------------------

function ago(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60000);
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

export interface Briefing {
  /** Changes whenever any included session changes. */
  fingerprint: string;
  text: string;
}

/** Recent working sessions in this folder, or null if there are none. */
export function buildBriefing(folder: string, skip: Set<string>): Briefing | null {
  const sessions = [...claudeSessions(folder, skip), ...antigravitySessions(folder), ...codexSessions(folder, skip)];
  if (sessions.length === 0) return null;
  // 30-minute buckets: a session in active use counts as changed at most
  // every half hour, so room agents aren't re-briefed on every turn
  const fingerprint = sessions.map((s) => `${s.app}:${s.id}:${Math.floor(s.modified / 1_800_000)}`).join('|');
  const p = personRef();
  const person = p.charAt(0).toUpperCase() + p.slice(1);
  let text = sessions
    .map((s) => {
      const head = `${s.app} session "${s.title || 'untitled'}" (${ago(s.modified)})`;
      const body = s.turns.map((t) => `  ${t.who === 'human' ? person : s.app}: ${squash(t.text)}`).join('\n');
      return `${head}\n${body}`;
    })
    .join('\n\n');
  if (text.length > MAX_CHARS) text = `${text.slice(0, MAX_CHARS - 1)}…`;
  return { fingerprint, text };
}

/** Claude and Codex session ids Atrium itself runs (room agents), to leave out. */
export function atriumClaudeSessionIds(): Set<string> {
  const rows = db
    .prepare("SELECT session_id FROM runner_sessions WHERE agent IN ('claude', 'codex') AND session_id IS NOT NULL")
    .all() as Array<{ session_id: string }>;
  return new Set(rows.map((r) => r.session_id));
}
