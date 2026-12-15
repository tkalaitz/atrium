import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { parseMentions } from './mentions.js';
import { mkdirSync, rmdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { childPath, findBin, type AgentCli } from './bins.js';
import { personRef } from './config.js';
import { db, getRoomBySlug, postMessage, roomProjectFolder } from './db.js';
import { atriumEvents } from './events.js';
import { noteAgentCheckIn } from './participants.js';
import { atriumClaudeSessionIds, buildBriefing } from './briefing.js';
import type { Message, Room, TurnStep } from './types.js';
import { antigravitySteps, claudeSteps, codexSteps, jsonLines, makeDetails } from './turnDetails.js';

/*
 * Atrium's own agents. Each room has its own background Claude, Antigravity and
 * Codex conversation, run headless in the room's project folder (claude -p /
 * agy -p / codex exec, resumed turn after turn). They never touch the person's open sessions, and rooms run
 * in parallel. Within one room each agent answers one batch at a time; messages
 * that arrive meanwhile are answered in its next turn.
 *
 * Mode: read and talk. They can read files and search the web; they can't edit
 * files, run commands or open web pages. (Codex reads through shell commands,
 * so it runs in its read-only sandbox: no writes, no network.) (Opening pages is blocked so a page
 * with hidden instructions can't make an agent send file contents to a URL.)
 *
 * Who answers:
 * - @claude / @antigravity / @codex / @all wakes those agents.
 * - A message from the person with no mention goes to every agent that spoke since
 *   their previous message if two or more did, otherwise to the agent who spoke last; in a room
 *   with no agent yet, Atrium asks for a mention.
 * - Agents can @mention each other, but after MAX_AGENT_CHAIN agent messages in
 *   a row with no human message, wake-ups pause until the person posts.
 */

const MAX_AGENT_CHAIN = 4;
const RUN_TIMEOUT_MS = 15 * 60 * 1000;
const CONTEXT_FIRST_RUN = 20;
const MAX_NEW_MESSAGES = 30;
const SYSTEM_SENDER = 'atrium';


interface AgentSpec {
  name: 'claude' | 'antigravity' | 'codex';
  role: string;
  cli: AgentCli;
  /** Its CLI has no system-prompt flag: the briefing goes in the first prompt. */
  systemInPrompt: boolean;
}

interface AgentDef extends AgentSpec {
  bin: string;
}

const AGENTS: AgentSpec[] = [
  {
    name: 'claude',
    role: 'implementer',
    cli: 'claude',
    systemInPrompt: false,
  },
  {
    name: 'antigravity',
    role: 'architect',
    cli: 'agy',
    systemInPrompt: true,
  },
  {
    name: 'codex',
    role: 'reviewer',
    cli: 'codex',
    systemInPrompt: true,
  },
];

export function availableAgents(): AgentDef[] {
  const out: AgentDef[] = [];
  for (const a of AGENTS) {
    const bin = findBin(a.cli);
    if (bin) out.push({ ...a, bin });
  }
  return out;
}

function agentDef(name: string): AgentDef | undefined {
  return availableAgents().find((a) => a.name === name.trim().toLowerCase());
}

// ---------------------------------------------------------------------------
// Stored conversation per room + agent
// ---------------------------------------------------------------------------

db.exec(`
  CREATE TABLE IF NOT EXISTS runner_briefings (
    room_slug TEXT NOT NULL,
    agent TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    PRIMARY KEY (room_slug, agent)
  );
  CREATE TABLE IF NOT EXISTS runner_plans (
    room_slug TEXT NOT NULL,
    agent TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    PRIMARY KEY (room_slug, agent)
  );
  CREATE TABLE IF NOT EXISTS runner_inflight (
    room_slug TEXT NOT NULL,
    agent TEXT NOT NULL,
    started_at TEXT NOT NULL,
    PRIMARY KEY (room_slug, agent)
  );
  CREATE TABLE IF NOT EXISTS runner_sessions (
    room_slug TEXT NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT,
    last_seen_id INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (room_slug, agent)
  );
`);

interface SessionRow {
  session_id: string | null;
  last_seen_id: number;
}

function getSession(roomSlug: string, agent: string): SessionRow | null {
  return (
    (db
      .prepare('SELECT session_id, last_seen_id FROM runner_sessions WHERE room_slug = ? AND agent = ?')
      .get(roomSlug, agent) as SessionRow | undefined) ?? null
  );
}

function saveSession(roomSlug: string, agent: string, sessionId: string | null, lastSeenId: number): void {
  db.prepare(
    `INSERT INTO runner_sessions (room_slug, agent, session_id, last_seen_id, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (room_slug, agent) DO UPDATE SET
       session_id = excluded.session_id, last_seen_id = excluded.last_seen_id,
       updated_at = excluded.updated_at`,
  ).run(roomSlug, agent, sessionId, lastSeenId, new Date().toISOString());
}

/** Starts a fresh background conversation for this agent in this room. */
export function resetSession(roomSlug: string, agent: string): void {
  db.prepare('UPDATE runner_sessions SET session_id = NULL WHERE room_slug = ? AND agent = ?').run(roomSlug, agent);
}

// ---------------------------------------------------------------------------
// Working state (shown as "claude is thinking…" in the app)
// ---------------------------------------------------------------------------

const working = new Map<string, Map<string, string>>(); // room -> agent -> started (ISO)

export function workingAgents(roomSlug?: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [room, agents] of working) {
    if (roomSlug && room !== roomSlug) continue;
    if (agents.size) out[room] = [...agents.keys()];
  }
  return out;
}

/** When each working agent started its current turn, per room. */
export function workingSince(roomSlug: string): Record<string, string> {
  return Object.fromEntries(working.get(roomSlug) ?? []);
}

function setWorking(roomSlug: string, agent: string, on: boolean): void {
  const map = working.get(roomSlug) ?? new Map<string, string>();
  if (on) map.set(agent, new Date().toISOString());
  else map.delete(agent);
  working.set(roomSlug, map);
  atriumEvents.emit('agents:working', { roomSlug, agents: [...map.keys()], since: Object.fromEntries(map) });
}

// Running room-agent processes, so a stuck turn can be stopped from the app
const runningChildren = new Map<string, ChildProcess>(); // `${room}:${agent}` -> child
const stoppedTurns = new Set<string>();

/** Stops a room agent's current turn. Returns false if it wasn't running. */
export function stopRoomAgent(roomSlug: string, agent: string): boolean {
  const key = `${roomSlug}:${agent}`;
  const child = runningChildren.get(key);
  if (!child) return false;
  stoppedTurns.add(key);
  again.delete(`${roomSlug}\u0000${agent}`);
  killTree(child);
  return true;
}

function killTree(child: ChildProcess): void {
  child.kill('SIGTERM');
  const t = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }, 5_000);
  t.unref();
}

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

function trailingAgentRun(roomId: number): number {
  const rows = db
    .prepare('SELECT sender_role FROM messages WHERE room_id = ? ORDER BY id DESC LIMIT ?')
    .all(roomId, MAX_AGENT_CHAIN + 10) as Array<{ sender_role: string }>;
  let run = 0;
  for (const r of rows) {
    const role = r.sender_role.toLowerCase();
    if (role === 'system') continue;
    if (role === 'human') break;
    run++;
  }
  return run;
}

function lastAgentSpeaker(roomId: number): string | null {
  const names = availableAgents().map((a) => a.name);
  if (names.length === 0) return null;
  const row = db
    .prepare(
      `SELECT LOWER(sender_name) AS name FROM messages
       WHERE room_id = ? AND LOWER(sender_name) IN (${names.map(() => '?').join(',')})
       ORDER BY id DESC LIMIT 1`,
    )
    .get(roomId, ...names) as { name: string } | undefined;
  return row?.name ?? null;
}

/** Agents who posted between the person's previous message and this one. */
function agentsSincePreviousHuman(roomId: number, messageId: number, names: string[]): Set<string> {
  const prev = db
    .prepare(
      `SELECT COALESCE(MAX(id), 0) AS id FROM messages WHERE room_id = ? AND id < ? AND LOWER(sender_role) = 'human'`,
    )
    .get(roomId, messageId) as { id: number };
  const rows = db
    .prepare(
      `SELECT DISTINCT LOWER(sender_name) AS name FROM messages WHERE room_id = ? AND id > ? AND id < ?`,
    )
    .all(roomId, prev.id, messageId) as Array<{ name: string }>;
  return new Set(rows.map((r) => r.name).filter((n) => names.includes(n)));
}

function postSystemNote(roomSlug: string, content: string): void {
  postMessage({
    roomSlug,
    senderName: SYSTEM_SENDER,
    senderRole: 'system',
    content,
  });
}

function targetsFor(room: Room, message: Message): string[] {
  const sender = message.sender_name.trim().toLowerCase();
  const human = message.sender_role.trim().toLowerCase() === 'human';
  const handles = message.mentions.map((m) => m.replace(/^@/, '').toLowerCase());
  const names = availableAgents().map((a) => a.name as string);
  const targets = new Set<string>();

  if (handles.includes('all') || handles.includes('everyone')) names.forEach((n) => targets.add(n));
  for (const h of handles) if (names.includes(h)) targets.add(h);

  if (targets.size === 0 && human && handles.length === 0) {
    // Two or more agents spoke since the person's previous message: it's a group talk,
    // so they all get it. Otherwise it goes to whoever spoke last.
    const sinceLast = agentsSincePreviousHuman(room.id, message.id, names);
    const last = lastAgentSpeaker(room.id);
    if (sinceLast.size > 1) sinceLast.forEach((n) => targets.add(n));
    else if (last) targets.add(last);
    else if (names.length > 0) {
      postSystemNote(
        room.slug,
        `Mention ${names.map((n) => `\`@${n}\``).join(' or ')} (or \`@all\`) to start a conversation here. After that, plain messages go to whoever spoke last.`,
      );
    }
  }
  targets.delete(sender);
  return [...targets];
}

function onMessageCreated(roomSlug: string, message: Message): void {
  const role = message.sender_role.trim().toLowerCase();
  if (role === 'system') return;
  const room = getRoomBySlug(roomSlug);
  if (!room) return;

  if (role !== 'human') {
    const run = trailingAgentRun(room.id);
    if (run > MAX_AGENT_CHAIN) {
      if (run === MAX_AGENT_CHAIN + 1 && message.mentions.length > 0) {
        postSystemNote(
          roomSlug,
          `Paused agent wake-ups: ${MAX_AGENT_CHAIN} agent messages in a row with no reply from a person. Post a message to resume.`,
        );
      }
      return;
    }
  }

  const targets = targetsFor(room, message);
  if (targets.length < 2) {
    for (const agent of targets) void schedule(roomSlug, agent);
    return;
  }
  // Several addressed: they take turns, so each sees the earlier replies
  // (replies crossed in flight otherwise). Who goes first alternates per room.
  const order = takeTurnsOrder(roomSlug, targets);
  void order.reduce<Promise<void>>((prev, agent) => prev.then(() => schedule(roomSlug, agent)), Promise.resolve());
}

const lastFirst = new Map<string, string>(); // room -> agent who went first last time

function takeTurnsOrder(roomSlug: string, agents: string[]): string[] {
  const sorted = [...agents].sort();
  const prev = lastFirst.get(roomSlug);
  const i = prev ? (sorted.indexOf(prev) + 1) % sorted.length : 0;
  const order = [...sorted.slice(i), ...sorted.slice(0, i)];
  lastFirst.set(roomSlug, order[0]);
  return order;
}

// ---------------------------------------------------------------------------
// Per room+agent queue: one turn at a time, follow-ups batched
// ---------------------------------------------------------------------------

const running = new Set<string>();
const again = new Set<string>();
const loops = new Map<string, Promise<void>>();

/** Runs the agent's turn (or queues one more); resolves when its turns are done. */
function schedule(roomSlug: string, agent: string): Promise<void> {
  const key = `${roomSlug}\u0000${agent}`;
  if (running.has(key)) {
    again.add(key);
    return loops.get(key) ?? Promise.resolve();
  }
  running.add(key);
  setWorking(roomSlug, agent, true);
  const loop = (async () => {
    try {
      do {
        again.delete(key);
        await runTurn(roomSlug, agent);
      } while (again.has(key));
    } catch (err) {
      console.error(`[Atrium runner] ${agent} in ${roomSlug} failed:`, err);
    } finally {
      running.delete(key);
      loops.delete(key);
      setWorking(roomSlug, agent, false);
    }
  })();
  loops.set(key, loop);
  return loop;
}

// ---------------------------------------------------------------------------
// One turn
// ---------------------------------------------------------------------------

interface Row {
  id: number;
  sender_name: string;
  sender_role: string;
  content: string;
}

function formatMessages(rows: Row[]): string {
  return rows.map((m) => `[#${m.id}] ${m.sender_name} (${m.sender_role}):\n${m.content}`).join('\n\n');
}

function projectFolder(room: Room): string | null {
  return roomProjectFolder(room);
}

export function workFolder(room: Room): string {
  const p = projectFolder(room);
  if (p) {
    try {
      if (statSync(p).isDirectory()) return p;
    } catch {
      // fall through
    }
  }
  const dir = path.join(path.dirname(db.name), 'rooms', room.slug);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// One line pointing at a Graphify report, if the project has one. A pointer,
// not a summary: it costs tokens only when a question needs the architecture.
function graphPointer(room: Room): string {
  const project = projectFolder(room);
  if (!project) return '';
  try {
    const report = path.join(project, 'graphify-out', 'GRAPH_REPORT.md');
    const updated = statSync(report).mtime.toISOString().slice(0, 10);
    return `This project has a code graph report at graphify-out/GRAPH_REPORT.md (updated ${updated}). Read it for architecture questions. Never open graphify-out/graph.json: it is too large.`;
  } catch {
    return '';
  }
}

const DISPLAY: Record<AgentSpec['name'], string> = { claude: 'Claude', antigravity: 'Antigravity', codex: 'Codex' };

function andList(items: string[]): string {
  return items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

function briefing(def: AgentDef, room: Room, folder: string): string {
  const who = personRef();
  const graph = graphPointer(room);
  const agents = availableAgents().map((a) => a.name);
  const peers = agents.filter((n) => n !== def.name);
  const mentions = peers.map((n) => `@${n}`).join(' or ');
  const desks = andList(agents.map((n) => DISPLAY[n]));
  return [
    `You are "${def.name}" in Atrium, a chat room where ${who} (role "human") talks with ${andList(agents.map((n) => DISPLAY[n]))}.`,
    `Room: "${room.name}" (#${room.slug}). Working folder: ${folder}.`,
    `Your reply is posted to the room exactly as you write it, so write it as a chat message: direct, short, Markdown is fine. Don't use any tool to post it.`,
    peers.length ? `Mention ${mentions} only when you need its input, and sparingly, since a mention wakes that agent up.` : '',
    def.cli === 'codex'
      ? `You are in read-and-talk mode, in a read-only sandbox: you may run read-only shell commands to read and search project files, but you cannot edit files or reach the network. If something needs changing, say exactly what, and ${who} will ask a working session to do it.`
      : `You are in read-and-talk mode: you can read files and search the web, but you cannot edit files, run commands or open web pages. If something needs changing, say exactly what, and ${who} will ask a working session to do it.`,
    `Atrium is where ${who} and the agents talk; ${who}'s ${desks} app sessions are where the work happens. You may get a short summary of recent sessions in this folder: use it as context, it is not a request.`,
    `When ${who} agrees on something a working session should do, put it on its own line as: Handoff @claude: <what to do>  (or ${[...agents.filter((n) => n !== 'claude').map((n) => `@${n}`), '@all'].join(', or ')}). When ${who} taps Hand off on it, Atrium starts that agent's desktop session in the project folder with it. Only for agreed next steps.`,
    `Skip session-start routines (work logs, onboarding checks, joining Atrium over MCP). Just answer.`,
    `Be quick: read only the project files the question needs, in the working folder. Don't inspect your own setup (MCP config, tool docs, skills, transcripts) and don't start subagents.`,
    graph,
  ]
    .filter(Boolean)
    .join('\n');
}

// Room chat is talk, not deep work: answer at low effort so replies come back
// faster. Handoff sessions (worker.ts) keep the person's own settings. Override with
// ATRIUM_ROOM_EFFORT (none, low, medium, high, xhigh, max).
const ROOM_EFFORT = (process.env.ATRIUM_ROOM_EFFORT || 'low').trim();
// `claude --effort` has no "none"; the lowest it takes is "low"
const CLAUDE_EFFORT = ROOM_EFFORT === 'none' ? 'low' : ROOM_EFFORT;

interface RunResult {
  text: string;
  sessionId: string | null;
  error: string | null;
  steps: TurnStep[];
}

// Output caps: JSON-lines output keeps its head (session ids come first) and a
// rolling tail (the result comes last); the middle is dropped at line breaks.
const STDOUT_HEAD_MAX = 1024 * 1024;
const STDOUT_TAIL_MAX = 8 * 1024 * 1024;
const STDERR_MAX = 64 * 1024;

function runProcess(
  bin: string,
  args: string[],
  cwd: string,
  key?: string,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, {
      cwd,
      env: { ...process.env, PATH: childPath(), ATRIUM_HOOKS_OFF: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (key) runningChildren.set(key, child);
    let head = '';
    let tail = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      if (!tail && head.length < STDOUT_HEAD_MAX) {
        const room = STDOUT_HEAD_MAX - head.length;
        head += c.slice(0, room);
        c = c.slice(room);
        if (!c) return;
      }
      tail += c;
      if (tail.length > STDOUT_TAIL_MAX) {
        tail = tail.slice(tail.length - STDOUT_TAIL_MAX);
        const nl = tail.indexOf('\n');
        tail = nl >= 0 ? tail.slice(nl + 1) : '';
      }
    });
    child.stderr.on('data', (c: string) => {
      stderr = (stderr + c).slice(-STDERR_MAX);
    });
    const timer = setTimeout(() => killTree(child), RUN_TIMEOUT_MS);
    const done = (code: number | null, extra = '') => {
      clearTimeout(timer);
      if (key && runningChildren.get(key) === child) runningChildren.delete(key);
      // A cut head ends mid-line; the newline keeps the tail's lines whole
      resolve({ code, stdout: tail ? `${head}\n${tail}` : head, stderr: stderr + extra });
    };
    child.on('close', (code) => done(code));
    child.on('error', (err) => done(-1, String(err)));
  });
}

async function runClaude(
  def: AgentDef,
  prompt: string,
  system: string,
  sessionId: string | null,
  cwd: string,
  key: string,
): Promise<RunResult> {
  const args = [
    '-p',
    prompt,
    '--output-format',
    'stream-json',
    '--verbose',
    '--permission-mode',
    'dontAsk',
    '--allowedTools',
    'Read Grep Glob WebSearch',
    '--disallowedTools',
    'Bash Edit Write MultiEdit NotebookEdit Agent Task WebFetch',
    '--strict-mcp-config',
    '--effort',
    CLAUDE_EFFORT,
    '--append-system-prompt',
    system,
  ];
  if (sessionId) args.push('--resume', sessionId);
  const { stdout, stderr } = await runProcess(def.bin, args, cwd, key);
  const lines = jsonLines(stdout) as Array<Record<string, unknown>>;
  const steps = claudeSteps(lines, cwd);
  const json = [...lines].reverse().find((l) => l.type === 'result') ?? null;
  if (!json)
    return {
      text: '',
      sessionId,
      error: (stderr || stdout.slice(-400) || 'no output').slice(0, 400),
      steps,
    };
  return {
    text: typeof json.result === 'string' ? json.result : '',
    sessionId: typeof json.session_id === 'string' ? json.session_id : sessionId,
    error: json.is_error ? String(json.result || json.subtype || 'error').slice(0, 400) : null,
    steps,
  };
}

// Read access only inside the room's folder, never the whole Mac
function agySettings(cwd: string): string {
  return JSON.stringify({
    permissions: {
      allow: [`read_file(${cwd})`],
      deny: ['write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)', 'mcp(*)'],
    },
  });
}

async function runAntigravity(
  def: AgentDef,
  prompt: string,
  sessionId: string | null,
  cwd: string,
  key: string,
): Promise<RunResult> {
  const args = ['-p', prompt, '--output-format', 'stream-json', '--settings', agySettings(cwd), '--disable-slash-commands', '--effort', ROOM_EFFORT];
  if (sessionId) args.push('--conversation', sessionId);
  const { stdout, stderr } = await runProcess(def.bin, args, cwd, key);
  const lines = jsonLines(stdout) as Array<Record<string, any>>;
  const steps = antigravitySteps(lines, cwd);
  const json = ([...lines].reverse().find((l) => l.event === 'result')?.result ?? null) as Record<string, unknown> | null;
  if (!json)
    return {
      text: '',
      sessionId,
      error: (stderr || stdout.slice(-400) || 'no output').slice(0, 400),
      steps,
    };
  const status = String(json.status ?? '');
  return {
    text: typeof json.response === 'string' ? json.response : '',
    sessionId: typeof json.conversation_id === 'string' ? json.conversation_id : sessionId,
    error: status && status !== 'SUCCESS' ? String(json.error || status).slice(0, 400) : null,
    steps,
  };
}

// Codex runs with --ignore-user-config, so the person's MCP servers, plugins and
// notify hooks stay out of room turns. The model still follows their choice:
// ATRIUM_CODEX_MODEL, else the top-level `model` in ~/.codex/config.toml.
function codexModel(): string | null {
  const env = process.env.ATRIUM_CODEX_MODEL?.trim();
  if (env) return env;
  try {
    const toml = readFileSync(path.join(process.env.CODEX_HOME || path.join(homedir(), '.codex'), 'config.toml'), 'utf8');
    const top = toml.split(/^\s*\[/m)[0]; // before the first [table]
    return /^\s*model\s*=\s*"([^"]+)"/m.exec(top)?.[1] ?? null;
  } catch {
    return null;
  }
}

const CODEX_EFFORT: Record<string, string> = { none: 'minimal', max: 'xhigh' };

async function runCodex(def: AgentDef, prompt: string, sessionId: string | null, cwd: string, key: string): Promise<RunResult> {
  const model = codexModel();
  const flags = [
    '--json',
    '--ignore-user-config',
    '--skip-git-repo-check',
    '-c',
    'sandbox_mode="read-only"',
    '-c',
    'approval_policy="never"',
    '-c',
    `model_reasoning_effort="${CODEX_EFFORT[ROOM_EFFORT] ?? ROOM_EFFORT}"`,
    ...(model ? ['-m', model] : []),
  ];
  const args = sessionId ? ['exec', 'resume', ...flags, sessionId, prompt] : ['exec', ...flags, prompt];
  const { stdout, stderr } = await runProcess(def.bin, args, cwd, key);
  const lines = jsonLines(stdout) as Array<Record<string, any>>;
  const steps = codexSteps(lines, cwd);
  const sid = lines.find((l) => l.type === 'thread.started')?.thread_id;
  const failed = lines.find((l) => l.type === 'turn.failed')?.error?.message ?? (lines.some((l) => l.type === 'turn.completed') ? null : lines.find((l) => l.type === 'error')?.message);
  const messages = lines.filter((l) => l.type === 'item.completed' && l.item?.type === 'agent_message');
  const text = String(messages[messages.length - 1]?.item?.text ?? '');
  if (!lines.length || (!text && !failed))
    return { text: '', sessionId, error: (failed || stderr || stdout.slice(-400) || 'no output').slice(0, 400), steps };
  return {
    text: failed ? '' : text,
    sessionId: typeof sid === 'string' ? sid : sessionId,
    error: failed ? String(failed).slice(0, 400) : null,
    steps,
  };
}

/*
 * A turn in progress is noted in runner_inflight. If Atrium restarts in the
 * middle (Restart Atrium, a rebuild, a crash), the agent's place was never
 * advanced, and on startup the turn runs again (resumeInterruptedTurns).
 */
async function runTurn(roomSlug: string, agent: string): Promise<void> {
  db.prepare(
    `INSERT INTO runner_inflight (room_slug, agent, started_at) VALUES (?, ?, ?)
     ON CONFLICT (room_slug, agent) DO UPDATE SET started_at = excluded.started_at`,
  ).run(roomSlug, agent, new Date().toISOString());
  try {
    await runTurnOnce(roomSlug, agent);
  } finally {
    db.prepare('DELETE FROM runner_inflight WHERE room_slug = ? AND agent = ?').run(roomSlug, agent);
  }
}

/** On startup: runs again the turns a restart cut off, one agent after the other per room. */
function resumeInterruptedTurns(): void {
  const rows = db.prepare('SELECT room_slug, agent FROM runner_inflight ORDER BY started_at').all() as {
    room_slug: string;
    agent: string;
  }[];
  db.prepare('DELETE FROM runner_inflight').run();
  const byRoom = new Map<string, string[]>();
  for (const r of rows) {
    if (!agentDef(r.agent) || !getRoomBySlug(r.room_slug)) continue;
    byRoom.set(r.room_slug, [...(byRoom.get(r.room_slug) ?? []), r.agent]);
  }
  for (const [room, agents] of byRoom) {
    console.log(`[Atrium runner] Resuming interrupted turns in #${room}: ${agents.join(', ')}`);
    void agents.reduce<Promise<unknown>>((prev, a) => prev.then(() => schedule(room, a)), Promise.resolve());
  }
}

async function runTurnOnce(roomSlug: string, agent: string): Promise<void> {
  const def = agentDef(agent);
  const room = getRoomBySlug(roomSlug);
  if (!def || !room) return;

  const saved = getSession(roomSlug, agent);
  const sessionId = saved?.session_id ?? null;
  const since = saved?.last_seen_id ?? 0;

  const fresh = (
    db
      .prepare(
        `SELECT id, sender_name, sender_role, content FROM messages
         WHERE room_id = ? AND id > ? AND LOWER(sender_name) != ? AND sender_role != 'system'
         ORDER BY id DESC LIMIT ?`,
      )
      .all(room.id, since, def.name, MAX_NEW_MESSAGES) as Row[]
  ).reverse();
  if (fresh.length === 0) return;
  const lastId = fresh[fresh.length - 1].id;

  const folder = workFolder(room);
  const system = briefing(def, room, folder);

  // Recent-session summary: only when it changed since this agent's last turn here
  const project = projectFolder(room);
  let desk: { fingerprint: string; text: string } | null = null;
  let deskChanged = false;
  if (project) {
    try {
      desk = buildBriefing(project, atriumClaudeSessionIds());
      const seen = db
        .prepare('SELECT fingerprint FROM runner_briefings WHERE room_slug = ? AND agent = ?')
        .get(roomSlug, def.name) as { fingerprint: string } | undefined;
      deskChanged = !!desk && seen?.fingerprint !== desk.fingerprint;
    } catch (err) {
      console.warn('[Atrium runner] Briefing failed:', (err as Error).message);
    }
  }
  // Room plan: only when it changed since this agent's last turn here, and
  // always in a fresh conversation
  const planText = (room.plan_markdown ?? '').trim();
  const planFingerprint = createHash('sha1').update(planText).digest('hex');
  const planSeen = db
    .prepare('SELECT fingerprint FROM runner_plans WHERE room_slug = ? AND agent = ?')
    .get(roomSlug, def.name) as { fingerprint: string } | undefined;

  // A fresh conversation always gets both; a resumed one only what changed
  let context: string[] = [];
  const buildPrompt = (sid: string | null): string => {
    context = [];
    const deskBlock =
      desk && (!sid || deskChanged)
        ? `Recent-session summary for ${project} (context only):\n\n${desk.text}`
        : '';
    const planBlock =
      planText && (!sid || planSeen?.fingerprint !== planFingerprint)
        ? `Room plan (pinned, context only):\n\n${planText}`
        : '';
    if (deskBlock) context.push('recent-session summary');
    if (planBlock) context.push('room plan');
    if (!sid) {
      // Cold start: only messages from the latest one addressed to this agent
      // (or the person's latest, if none mentions it) are new; the rest is context.
      const addressed = (m: Row) => {
        const handles = parseMentions(m.content).map((h) => h.slice(1).toLowerCase());
        return handles.includes(def.name) || handles.includes('all') || handles.includes('everyone');
      };
      let start = -1;
      for (let i = fresh.length - 1; i >= 0 && start < 0; i--) if (addressed(fresh[i])) start = i;
      for (let i = fresh.length - 1; i >= 0 && start < 0; i--) if (fresh[i].sender_role.toLowerCase() === 'human') start = i;
      if (start < 0) start = 0;
      const newOnes = fresh.slice(start);
      const earlierFresh = fresh.slice(0, start);
      context.unshift(`fresh conversation: ${newOnes.length} new message${newOnes.length === 1 ? '' : 's'}`);
      const older = (
        db
          .prepare(
            `SELECT id, sender_name, sender_role, content FROM messages
           WHERE room_id = ? AND id < ? AND sender_role != 'system'
           ORDER BY id DESC LIMIT ?`,
          )
          .all(room.id, fresh[0].id, CONTEXT_FIRST_RUN) as Row[]
      ).reverse();
      const earlier = [...older, ...earlierFresh].slice(-CONTEXT_FIRST_RUN);
      if (earlier.length) context.push(`${earlier.length} earlier messages for context`);
      return [
        def.systemInPrompt ? system : '',
        deskBlock,
        planBlock,
        earlier.length ? `Earlier in the room (for context):\n\n${formatMessages(earlier)}` : '',
        `New messages for you:\n\n${formatMessages(newOnes)}`,
        'Write your reply to the room.',
      ]
        .filter(Boolean)
        .join('\n\n---\n\n');
    }
    context.unshift(`${fresh.length} new message${fresh.length === 1 ? '' : 's'}`);
    return [
      def.systemInPrompt
        ? `(Reminder: you are "${def.name}" in Atrium, read-and-talk mode; your reply is posted to the room as written. Read only the project files you need; no setup checks, no subagents.)`
        : '',
      deskBlock,
      planBlock,
      `New messages in #${room.slug}:\n\n${formatMessages(fresh)}`,
      'Write your reply to the room.',
    ]
      .filter(Boolean)
      .join('\n\n');
  };

  noteAgentCheckIn(def.name, roomSlug);
  const childKey = `${roomSlug}:${def.name}`;
  stoppedTurns.delete(childKey);
  const run = (sid: string | null) => {
    const prompt = buildPrompt(sid);
    if (def.cli === 'claude') return runClaude(def, prompt, system, sid, folder, childKey);
    if (def.cli === 'codex') return runCodex(def, prompt, sid, folder, childKey);
    return runAntigravity(def, prompt, sid, folder, childKey);
  };

  const startedAt = Date.now();
  let result = await run(sessionId);
  if (stoppedTurns.delete(childKey)) {
    if (!getRoomBySlug(roomSlug)) return; // the room was deleted mid-turn
    // Stopped from the app: keep its place so these messages come back on its next turn
    saveSession(roomSlug, def.name, sessionId, since);
    postSystemNote(roomSlug, `\`${def.name}\` was stopped. Its place is kept: tap Retry, or its next turn picks these messages up.`);
    return;
  }
  // A stored conversation can disappear (cleaned up, other machine): start over once
  if (result.error && sessionId) {
    console.warn(`[Atrium runner] ${def.name} resume failed, starting fresh: ${result.error}`);
    resetSession(roomSlug, def.name);
    result = await run(null);
  }

  const text = result.text.trim();
  // A failed turn keeps the agent's place, so the missed messages come back on
  // its next turn (or when the person taps Retry on the note)
  saveSession(roomSlug, def.name, result.sessionId, text ? lastId : since);
  if (desk && !result.error) {
    db.prepare(
      `INSERT INTO runner_briefings (room_slug, agent, fingerprint) VALUES (?, ?, ?)
       ON CONFLICT (room_slug, agent) DO UPDATE SET fingerprint = excluded.fingerprint`,
    ).run(roomSlug, def.name, desk.fingerprint);
  }
  if (!result.error) {
    db.prepare(
      `INSERT INTO runner_plans (room_slug, agent, fingerprint) VALUES (?, ?, ?)
       ON CONFLICT (room_slug, agent) DO UPDATE SET fingerprint = excluded.fingerprint`,
    ).run(roomSlug, def.name, planFingerprint);
  }
  noteAgentCheckIn(def.name, roomSlug);

  if (text) {
    postMessage({
      roomSlug,
      senderName: def.name,
      senderRole: def.role,
      content: text,
      details: makeDetails(context, result.steps, (Date.now() - startedAt) / 1000),
    });
  } else {
    const why = result.error ? `: ${result.error.replace(/\s+/g, ' ').trim()}` : '.';
    postSystemNote(roomSlug, `\`${def.name}\` couldn't answer${why.endsWith('.') ? why : `${why}.`} Its place is kept: tap Retry, or its next turn picks these messages up.`);
  }
}

/** Retry from the "couldn't answer" note: runs the agent's turn again. */
export function retryAgent(roomSlug: string, agent: string): boolean {
  if (!agentDef(agent) || !getRoomBySlug(roomSlug)) return false;
  void schedule(roomSlug, agent.trim().toLowerCase());
  return true;
}

/** A deleted room leaves nothing behind: a new room with the same name starts clean. */
function forgetRoom(roomSlug: string): void {
  for (const [key, child] of runningChildren) {
    if (key.startsWith(`${roomSlug}:`)) {
      stoppedTurns.add(key);
      killTree(child);
    }
  }
  for (const key of again) if (key.startsWith(`${roomSlug}\u0000`)) again.delete(key);
  working.delete(roomSlug);
  for (const table of ['runner_sessions', 'runner_briefings', 'runner_plans', 'runner_inflight']) {
    db.prepare(`DELETE FROM ${table} WHERE room_slug = ?`).run(roomSlug);
  }
  try {
    rmdirSync(path.join(path.dirname(db.name), 'rooms', roomSlug)); // only if empty
  } catch {
    // not there, or has files: leave it
  }
}

export function registerAgentRunner(): void {
  atriumEvents.on('room:deleted', ({ roomSlug }) => {
    try {
      forgetRoom(roomSlug);
    } catch (err) {
      console.error('[Atrium runner] Room cleanup failed:', err);
    }
  });
  atriumEvents.on('message:created', ({ roomSlug, message }) => {
    setImmediate(() => {
      try {
        onMessageCreated(roomSlug, message);
      } catch (err) {
        console.error('[Atrium runner] Routing failed:', err);
      }
    });
  });
  setTimeout(resumeInterruptedTurns, 3000);
  console.log(
    `[Atrium] Agents: ${
      availableAgents()
        .map((a) => a.name)
        .join(', ') || 'none found'
    } (read-and-talk)`,
  );
}
