import { findBin } from './bins.js';
import { db, getRoomBySlug, roomProjectFolder, ValidationError } from './db.js';
import { atriumEvents } from './events.js';
import type { Message } from './types.js';

/*
 * Handoffs: short, agreed next steps from the Atrium meeting, each for one
 * agent's desktop session in a project folder.
 *
 * Made by a line in any message:   Handoff @claude: switch the export to GLB
 * (also @antigravity, @codex or @all), or by the Hand off button on a message.
 *
 * Every line starts 'proposed' and does nothing until the person taps Approve in their
 * Atrium page. Approve hands it to that agent's desktop app (desk.ts):
 * Claude starts working right away and the session then opens in the Claude
 * app; Antigravity and Codex open their apps with the step filled in, for the person to send.
 */

export const DESK_AGENTS = ['claude', 'antigravity', 'codex'] as const;
const MAX_CHARS = 1500;

db.exec(`
  CREATE TABLE IF NOT EXISTS handoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_slug TEXT NOT NULL,
    agent TEXT NOT NULL,
    content TEXT NOT NULL,
    message_id INTEGER,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    delivered_at TEXT
  );
  CREATE INDEX IF NOT EXISTS handoffs_pending ON handoffs (room_slug, agent, delivered_at);
`);

// Status column (added later): existing rows become delivered or waiting
{
  const cols = db.prepare('PRAGMA table_info(handoffs)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'status')) {
    db.exec(`
      ALTER TABLE handoffs ADD COLUMN status TEXT NOT NULL DEFAULT 'waiting';
      UPDATE handoffs SET status = CASE WHEN delivered_at IS NOT NULL THEN 'delivered' ELSE 'waiting' END;
    `);
  }
}

// The desk hook is gone: anything still waiting for it needs Approve again
db.exec(`UPDATE handoffs SET status = 'proposed' WHERE status = 'waiting'`);

// Target project room (added later): set when the handoff was made in a room
// without a project folder (like #general); the desk and the worker use it.
{
  const cols = db.prepare('PRAGMA table_info(handoffs)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'target_room')) db.exec('ALTER TABLE handoffs ADD COLUMN target_room TEXT');
}

export type HandoffStatus =
  | 'proposed' // needs the person's Approve
  | 'delivered' // Antigravity / Codex: opened in its app for the person to send
  | 'queued' // Claude: waiting for this folder's current session to finish
  | 'running'
  | 'done'
  | 'failed'
  | 'stopped';

export interface Handoff {
  id: number;
  room_slug: string;
  agent: string;
  content: string;
  message_id: number | null;
  created_by: string;
  created_at: string;
  delivered_at: string | null;
  status: HandoffStatus;
  target_room: string | null;
}

/** Room whose folder a handoff is for: its target, else the room it was made in. */
export function handoffRoom(h: Pick<Handoff, 'room_slug' | 'target_room'>): string {
  return h.target_room ?? h.room_slug;
}

/** True when handoffs made in this room must name a target project room. */
export function needsTarget(roomSlug: string): boolean {
  const room = getRoomBySlug(roomSlug);
  return !room || !roomProjectFolder(room);
}

/** Checks a picked target room; null when the origin room has its own folder. */
export function resolveTarget(originSlug: string, target: unknown): string | null {
  if (!needsTarget(originSlug)) return null;
  const slug = typeof target === 'string' ? target.trim().toLowerCase() : '';
  const room = slug ? getRoomBySlug(slug) : null;
  if (!room || !roomProjectFolder(room)) {
    throw new ValidationError('This room has no project folder: pick a project room for the handoff.');
  }
  return room.slug;
}

function installedDeskAgents(): string[] {
  const found = DESK_AGENTS.filter((a) => findBin(a === 'antigravity' ? 'agy' : a) !== null);
  return found.length > 0 ? [...found] : [...DESK_AGENTS];
}

function targets(handle: string): string[] {
  const h = handle.toLowerCase();
  if (h === 'all' || h === 'everyone') return installedDeskAgents();
  return (DESK_AGENTS as readonly string[]).includes(h) ? [h] : [];
}

function clip(text: string): string {
  const t = text.trim();
  return t.length > MAX_CHARS ? `${t.slice(0, MAX_CHARS - 1)}…` : t;
}

function emit(roomSlug: string): void {
  atriumEvents.emit('handoffs:updated', { roomSlug });
}

export function addHandoffs(input: {
  roomSlug: string;
  agents: string[];
  content: string;
  messageId: number | null;
  createdBy: string;
  targetRoom?: string | null;
}): Handoff[] {
  const content = clip(input.content);
  if (!content) return [];
  const now = new Date().toISOString();
  const made: Handoff[] = [];
  for (const agent of new Set(input.agents.flatMap(targets))) {
    // one handoff per message per agent
    if (input.messageId !== null) {
      const dup = db
        .prepare('SELECT id FROM handoffs WHERE message_id = ? AND agent = ? AND content = ?')
        .get(input.messageId, agent, content);
      if (dup) continue;
    }
    const info = db
      .prepare(
        `INSERT INTO handoffs (room_slug, agent, content, message_id, created_by, created_at, status, target_room)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.roomSlug, agent, content, input.messageId, input.createdBy, now, 'proposed', input.targetRoom ?? null);
    made.push(db.prepare('SELECT * FROM handoffs WHERE id = ?').get(info.lastInsertRowid) as Handoff);
  }
  if (made.length) emit(input.roomSlug);
  return made;
}

const LINE = /^([ \t*_-]*)handoff\s+\**@([a-z0-9._-]+)\**\s*[:\u2014-](\*\*(?=\s))?\s*(.+?)\s*$/gim;

/** Extracts `Handoff @agent: …` lines from Markdown outside code blocks and blockquotes. */
export function extractHandoffLines(markdown: string): Array<{ agent: string; content: string }> {
  const stripped = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/^\s*>.*$/gm, ' ');
  const out: Array<{ agent: string; content: string }> = [];
  for (const m of stripped.matchAll(LINE)) {
    const prefix = m[1] ?? '';
    const agent = m[2];
    const closedAtColon = Boolean(m[3]);
    let body = (m[4] ?? '').trim();
    if (prefix.includes('**') && !closedAtColon && body.endsWith('**') && !body.endsWith('/**')) {
      body = body.slice(0, -2).trim();
    }
    if (agent && body) out.push({ agent, content: body });
  }
  return out;
}

/** Picks `Handoff @agent: …` lines out of a message (outside code blocks). */
export function handoffsFromMessage(roomSlug: string, message: Message): Handoff[] {
  const role = message.sender_role.trim().toLowerCase();
  if (role === 'system') return [];
  const made: Handoff[] = [];
  for (const line of extractHandoffLines(message.content)) {
    made.push(
      ...addHandoffs({
        roomSlug,
        agents: [line.agent],
        content: line.content,
        messageId: message.id,
        createdBy: message.sender_name,
      }),
    );
  }
  return made;
}

export function listHandoffs(roomSlug: string): Handoff[] {
  return db
    .prepare('SELECT * FROM handoffs WHERE room_slug = ? ORDER BY id DESC LIMIT 200')
    .all(roomSlug) as Handoff[];
}

export function getHandoff(id: number): Handoff | null {
  return (db.prepare('SELECT * FROM handoffs WHERE id = ?').get(id) as Handoff | undefined) ?? null;
}

export function setHandoffStatus(id: number, status: HandoffStatus): void {
  const row = db.prepare('SELECT room_slug FROM handoffs WHERE id = ?').get(id) as { room_slug: string } | undefined;
  if (!row) return;
  db.prepare('UPDATE handoffs SET status = ? WHERE id = ?').run(status, id);
  emit(row.room_slug);
}

/** Sets the target room before Approve, when the handoff doesn't have one yet. */
export function setHandoffTarget(id: number, targetRoom: unknown): Handoff | null {
  const row = getHandoff(id);
  if (!row) return null;
  if (row.target_room) return row;
  const target = resolveTarget(row.room_slug, targetRoom);
  if (target) db.prepare('UPDATE handoffs SET target_room = ? WHERE id = ?').run(target, id);
  return { ...row, target_room: target };
}

export function cancelHandoff(id: number): void {
  const row = db
    .prepare(`SELECT room_slug FROM handoffs WHERE id = ? AND status = 'proposed'`)
    .get(id) as
    | { room_slug: string }
    | undefined;
  if (!row) return;
  db.prepare('DELETE FROM handoffs WHERE id = ?').run(id);
  emit(row.room_slug);
}

export function registerHandoffs(): void {
  atriumEvents.on('message:created', ({ roomSlug, message }) => {
    try {
      handoffsFromMessage(roomSlug, message);
    } catch (err) {
      console.error('[Atrium handoffs] Parse failed:', err);
    }
  });
  atriumEvents.on('room:deleted', ({ roomSlug }) => {
    try {
      db.prepare('DELETE FROM handoffs WHERE room_slug = ? OR target_room = ?').run(roomSlug, roomSlug);
    } catch (err) {
      console.error('[Atrium handoffs] Cleanup failed:', err);
    }
  });
}
