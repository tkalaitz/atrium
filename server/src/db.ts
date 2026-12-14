import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DB_PATH, SERVER_PORT } from './config.js';
import { atriumEvents } from './events.js';
import { parseMentions, slugifyRoomName } from './mentions.js';
import { canonicalizeProjectPath, normalizePathKey } from './projects.js';
import type { Message, Room, Task, TaskStatus, TurnDetails } from './types.js';

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

export const db: Database.Database = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    project_path TEXT,
    plan_markdown TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL,
    sender_name TEXT NOT NULL,
    sender_role TEXT NOT NULL,
    content TEXT NOT NULL,
    mentions TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_messages_room_id ON messages(room_id, id);

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done')),
    assignee TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_tasks_room_id ON tasks(room_id, status);

  -- Per-agent read position in each room, so hooks can deliver only what an agent hasn't seen
  CREATE TABLE IF NOT EXISTS agent_cursors (
    agent_name TEXT NOT NULL,
    room_id INTEGER NOT NULL,
    last_seen_id INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (agent_name, room_id),
    FOREIGN KEY (room_id) REFERENCES rooms(id) ON DELETE CASCADE
  );
`);

function seedDefaultRoomIfEmpty(): void {
  const countRow = db.prepare('SELECT COUNT(*) as count FROM rooms').get() as {
    count: number;
  };
  if (countRow.count > 0) return;

  const now = new Date().toISOString();
  const initialPlan = [
    '# Shared Architecture Plan',
    '',
    'Use this pinned plan as the single source of truth across humans and connected coding harnesses.',
    '',
    '## Current Goals',
    '- Align on architecture and boundaries in chat before editing files',
    '- Keep active decisions and open questions updated here via `update_plan`',
    '- Break concrete work into claimable items in the **Tasks** tab',
    '',
    '## Conventions',
    '- Agents declare their identity on the MCP URL (`?agent=<name>&role=<role>`)',
    '- Promote settled plans or key messages to Obsidian whenever a milestone wraps',
  ].join('\n');

  const insertRoom = db.prepare(`
    INSERT INTO rooms (slug, name, project_path, plan_markdown, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const info = insertRoom.run('general', 'General', null, initialPlan, now, now);
  const roomId = Number(info.lastInsertRowid);

  const welcomeMessage = [
    'Welcome to **Atrium** — your local third space for collaborating with MCP-compatible coding harnesses.',
    '',
    '### Connect an agent',
    `Point any Streamable HTTP MCP client at \`http://localhost:${SERVER_PORT}/mcp\` with \`agent\` and \`role\` query parameters:`,
    '',
    '```text',
    `http://localhost:${SERVER_PORT}/mcp?agent=claude&role=implementer`,
    `http://localhost:${SERVER_PORT}/mcp?agent=antigravity&role=architect`,
    '```',
    '',
    'Open **Settings** in the left sidebar to copy a ready-to-paste JSON snippet for Claude Desktop, Claude Code, Google Antigravity, Cursor, or Codex. Once connected, ask your agent to call `read_messages("general")` and `get_plan("general")` to join the room.',
  ].join('\n');

  db.prepare(`
    INSERT INTO messages (room_id, sender_name, sender_role, content, mentions, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(roomId, 'atrium', 'system', welcomeMessage, '[]', now);
}

seedDefaultRoomIfEmpty();

// Room agents' turn details (added later): what they were given and their tool steps
{
  const cols = db.prepare('PRAGMA table_info(messages)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'details')) db.exec('ALTER TABLE messages ADD COLUMN details TEXT');
}

interface RawMessageRow {
  id: number;
  room_id: number;
  room_slug?: string;
  sender_name: string;
  sender_role: string;
  content: string;
  mentions: string;
  created_at: string;
  details?: string | null;
}

function hydrateMessage(row: RawMessageRow): Message {
  let parsedMentions: string[] = [];
  try {
    const raw = JSON.parse(row.mentions);
    if (Array.isArray(raw)) {
      parsedMentions = raw.filter((x): x is string => typeof x === 'string');
    }
  } catch {
    parsedMentions = [];
  }

  let details: TurnDetails | undefined;
  if (row.details) {
    try {
      details = JSON.parse(row.details) as TurnDetails;
    } catch {
      details = undefined;
    }
  }

  return {
    id: row.id,
    room_id: row.room_id,
    ...(row.room_slug ? { room_slug: row.room_slug } : {}),
    sender_name: row.sender_name,
    sender_role: row.sender_role,
    content: row.content,
    mentions: parsedMentions,
    created_at: row.created_at,
    ...(details ? { details } : {}),
  };
}

// Tasks were removed (the pinned plan and handoffs cover them). Once, append
// any tasks to their room's plan as checkboxes; the table stays, unused.
function moveTasksIntoPlans(): void {
  db.exec('CREATE TABLE IF NOT EXISTS app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const done = db.prepare("SELECT value FROM app_state WHERE key = 'tasks_moved_to_plan'").get();
  if (done) return;
  const rows = db
    .prepare('SELECT room_id, title, status FROM tasks ORDER BY room_id, id')
    .all() as Array<{ room_id: number; title: string; status: string }>;
  const byRoom = new Map<number, string[]>();
  for (const r of rows) {
    const list = byRoom.get(r.room_id) ?? [];
    list.push(`- [${r.status === 'done' ? 'x' : ' '}] ${r.title.replace(/\s+/g, ' ').trim()}`);
    byRoom.set(r.room_id, list);
  }
  const move = db.transaction(() => {
    for (const [roomId, lines] of byRoom) {
      const room = db.prepare('SELECT plan_markdown FROM rooms WHERE id = ?').get(roomId) as
        | { plan_markdown: string }
        | undefined;
      if (!room) continue;
      const plan = `${(room.plan_markdown ?? '').trimEnd()}\n\n## Tasks (moved from the old task list)\n\n${lines.join('\n')}\n`.trimStart();
      db.prepare('UPDATE rooms SET plan_markdown = ? WHERE id = ?').run(plan, roomId);
    }
    db.prepare("INSERT INTO app_state (key, value) VALUES ('tasks_moved_to_plan', ?)").run(new Date().toISOString());
  });
  move();
}
moveTasksIntoPlans();

/** The room's project folder, if it has one that exists (not several joined with ';'). */
export function roomProjectFolder(room: Pick<Room, 'project_path'>): string | null {
  const p = room.project_path?.trim();
  if (!p || p.includes(';')) return null;
  try {
    return fs.statSync(p).isDirectory() ? p : null;
  } catch {
    return null;
  }
}

export function listRooms(): Room[] {
  return db
    .prepare(
      `
      SELECT
        r.*,
        (SELECT COUNT(*) FROM messages m WHERE m.room_id = r.id) AS message_count,
        (SELECT COALESCE(MAX(m.id), 0) FROM messages m WHERE m.room_id = r.id AND LOWER(m.sender_role) != 'system') AS latest_message_id
      FROM rooms r
      ORDER BY CASE WHEN r.slug = 'general' THEN 0 ELSE 1 END, r.updated_at DESC
    `
    )
    .all() as Room[];
}

export function getRoomBySlug(slug: string): Room | null {
  const row = db
    .prepare(
      `
      SELECT
        r.*,
        (SELECT COUNT(*) FROM messages m WHERE m.room_id = r.id) AS message_count,
        (SELECT COALESCE(MAX(m.id), 0) FROM messages m WHERE m.room_id = r.id AND LOWER(m.sender_role) != 'system') AS latest_message_id
      FROM rooms r
      WHERE r.slug = ?
    `
    )
    .get(slug.trim().toLowerCase()) as Room | undefined;
  return row ?? null;
}

export function requireRoom(slug: string): Room {
  const room = getRoomBySlug(slug);
  if (!room) {
    const available = listRooms()
      .map((r) => r.slug)
      .join(', ');
    throw new NotFoundError(
      `Room "${slug}" not found. Available rooms: ${available || 'none'}`
    );
  }
  return room;
}

export function findRoomByProjectPath(projectPath: string): Room | null {
  const canonical = canonicalizeProjectPath(projectPath);
  if (!canonical) return null;
  const targetKey = normalizePathKey(canonical);

  for (const room of listRooms()) {
    if (!room.project_path) continue;
    const roomKey = normalizePathKey(canonicalizeProjectPath(room.project_path));
    if (roomKey === targetKey) {
      return room;
    }
  }
  return null;
}

export function joinOrCreateProjectRoom(input: {
  projectPath: string;
  name?: string;
}): { room: Room; created: boolean; canonical_path: string } {
  const canonical = canonicalizeProjectPath(input.projectPath);
  if (!canonical) {
    throw new ValidationError('project_path is required.');
  }

  const existing = findRoomByProjectPath(canonical);
  if (existing) {
    return { room: existing, created: false, canonical_path: canonical };
  }

  const derivedName =
    input.name?.trim() || path.basename(canonical) || 'Project';
  const room = createRoom({
    name: derivedName,
    project_path: canonical,
  });

  return { room, created: true, canonical_path: canonical };
}

export function createRoom(input: {
  name: string;
  slug?: string;
  project_path?: string | null;
  plan_markdown?: string;
}): Room {
  const name = input.name.trim();
  if (!name) {
    throw new ValidationError('Room name is required.');
  }

  const rawProjectPath = input.project_path?.trim() || null;
  const projectPath = rawProjectPath
    ? canonicalizeProjectPath(rawProjectPath)
    : null;

  if (projectPath) {
    const existingForPath = findRoomByProjectPath(projectPath);
    if (existingForPath) {
      return existingForPath;
    }
  }

  const baseSlug = slugifyRoomName(input.slug?.trim() || name);
  let candidateSlug = baseSlug;
  let suffix = 2;
  while (getRoomBySlug(candidateSlug)) {
    candidateSlug = `${baseSlug}-${suffix}`;
    suffix += 1;
  }

  const now = new Date().toISOString();
  const planMarkdown =
    input.plan_markdown?.trim() ||
    `# ${name} — Plan\n\nCapture architecture notes, goals, and shared decisions for **${name}** here.\n`;

  db.prepare(
    `
    INSERT INTO rooms (slug, name, project_path, plan_markdown, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `
  ).run(candidateSlug, name, projectPath, planMarkdown, now, now);

  const room = requireRoom(candidateSlug);
  atriumEvents.emit('room:created', { room });
  return room;
}

export function updateRoomMetadata(
  slug: string,
  patch: { name?: string; project_path?: string | null }
): Room {
  const room = requireRoom(slug);
  const nextName = patch.name !== undefined ? patch.name.trim() : room.name;
  if (!nextName) {
    throw new ValidationError('Room name cannot be empty.');
  }
  const nextProjectPath =
    patch.project_path !== undefined
      ? patch.project_path?.trim()
        ? canonicalizeProjectPath(patch.project_path.trim())
        : null
      : room.project_path;
  const now = new Date().toISOString();

  db.prepare(
    `UPDATE rooms SET name = ?, project_path = ?, updated_at = ? WHERE id = ?`
  ).run(nextName, nextProjectPath, now, room.id);

  const updated = requireRoom(room.slug);
  atriumEvents.emit('room:updated', { room: updated });
  return updated;
}

export function deleteRoom(slug: string): void {
  const room = requireRoom(slug);
  if (room.slug === 'general') {
    throw new ValidationError('The default "general" room cannot be deleted.');
  }
  db.prepare('DELETE FROM rooms WHERE id = ?').run(room.id);
  atriumEvents.emit('room:deleted', { roomSlug: room.slug });
}

export function readMessages(
  roomSlug: string,
  options?: { limit?: number; sinceId?: number }
): Message[] {
  const room = requireRoom(roomSlug);
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 500);
  const sinceId = options?.sinceId;

  if (sinceId !== undefined && Number.isFinite(sinceId) && sinceId > 0) {
    const rows = db
      .prepare(
        `
        SELECT m.*, ? AS room_slug
        FROM messages m
        WHERE m.room_id = ? AND m.id > ?
        ORDER BY m.id ASC
        LIMIT ?
      `
      )
      .all(room.slug, room.id, sinceId, limit) as RawMessageRow[];
    return rows.map(hydrateMessage);
  }

  // Return the most recent `limit` messages in chronological order
  const rows = db
    .prepare(
      `
      SELECT * FROM (
        SELECT m.*, ? AS room_slug
        FROM messages m
        WHERE m.room_id = ?
        ORDER BY m.id DESC
        LIMIT ?
      ) sub
      ORDER BY sub.id ASC
    `
    )
    .all(room.slug, room.id, limit) as RawMessageRow[];

  return rows.map(hydrateMessage);
}

export function postMessage(input: {
  roomSlug: string;
  senderName: string;
  senderRole: string;
  content: string;
  details?: TurnDetails;
}): Message {
  const room = requireRoom(input.roomSlug);
  const content = input.content.trim();
  if (!content) {
    throw new ValidationError('Message content cannot be empty.');
  }

  const senderName = input.senderName.trim() || 'unknown-agent';
  const senderRole = input.senderRole.trim() || 'assistant';
  const mentions = parseMentions(content);
  const now = new Date().toISOString();

  const insertTx = db.transaction(() => {
    const info = db
      .prepare(
        `
        INSERT INTO messages (room_id, sender_name, sender_role, content, mentions, created_at, details)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `
      )
      .run(
        room.id,
        senderName,
        senderRole,
        content,
        JSON.stringify(mentions),
        now,
        input.details ? JSON.stringify(input.details) : null
      );

    db.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').run(now, room.id);
    return Number(info.lastInsertRowid);
  });

  const messageId = insertTx();
  const row = db
    .prepare('SELECT m.*, ? AS room_slug FROM messages m WHERE m.id = ?')
    .get(room.slug, messageId) as RawMessageRow;

  const message = hydrateMessage(row);
  atriumEvents.emit('message:created', { roomSlug: room.slug, message });

  if (mentions.length > 0) {
    atriumEvents.emit('mention', {
      room,
      message,
      mentions,
      handles: mentions.map((m) => m.replace(/^@/, '')),
    });
  }

  return message;
}

export function getPlan(roomSlug: string): {
  room_slug: string;
  room_name: string;
  project_path: string | null;
  plan_markdown: string;
  updated_at: string;
} {
  const room = requireRoom(roomSlug);
  return {
    room_slug: room.slug,
    room_name: room.name,
    project_path: room.project_path,
    plan_markdown: room.plan_markdown,
    updated_at: room.updated_at,
  };
}

export function updatePlan(
  roomSlug: string,
  planMarkdown: string,
  updatedBy = 'human'
): {
  room_slug: string;
  plan_markdown: string;
  updated_at: string;
  updated_by: string;
} {
  const room = requireRoom(roomSlug);
  const now = new Date().toISOString();

  db.prepare('UPDATE rooms SET plan_markdown = ?, updated_at = ? WHERE id = ?').run(
    planMarkdown,
    now,
    room.id
  );

  const payload = {
    room_slug: room.slug,
    plan_markdown: planMarkdown,
    updated_at: now,
    updated_by: updatedBy,
  };

  atriumEvents.emit('plan:updated', {
    roomSlug: room.slug,
    plan_markdown: planMarkdown,
    updated_at: now,
    updated_by: updatedBy,
  });

  return payload;
}

const VALID_STATUSES = new Set<TaskStatus>(['open', 'in_progress', 'done']);

export function assertValidTaskStatus(status: string): TaskStatus {
  if (!VALID_STATUSES.has(status as TaskStatus)) {
    throw new ValidationError(
      `Invalid task status "${status}". Expected open, in_progress, or done.`
    );
  }
  return status as TaskStatus;
}

export function listTasks(roomSlug: string, status?: TaskStatus): Task[] {
  const room = requireRoom(roomSlug);
  if (status) {
    assertValidTaskStatus(status);
    return db
      .prepare(
        `
        SELECT t.*, ? AS room_slug
        FROM tasks t
        WHERE t.room_id = ? AND t.status = ?
        ORDER BY t.id ASC
      `
      )
      .all(room.slug, room.id, status) as Task[];
  }

  return db
    .prepare(
      `
      SELECT t.*, ? AS room_slug
      FROM tasks t
      WHERE t.room_id = ?
      ORDER BY
        CASE t.status
          WHEN 'in_progress' THEN 0
          WHEN 'open' THEN 1
          WHEN 'done' THEN 2
          ELSE 3
        END,
        t.id ASC
    `
    )
    .all(room.slug, room.id) as Task[];
}

export function createTask(input: {
  roomSlug: string;
  title: string;
  description?: string;
  status?: TaskStatus;
  assignee?: string | null;
  createdBy: string;
}): Task {
  const room = requireRoom(input.roomSlug);
  const title = input.title.trim();
  if (!title) {
    throw new ValidationError('Task title is required.');
  }

  const status = input.status ? assertValidTaskStatus(input.status) : 'open';
  const description = (input.description ?? '').trim();
  const assignee = input.assignee?.trim() || null;
  const createdBy = input.createdBy.trim() || 'human';
  const now = new Date().toISOString();

  const info = db
    .prepare(
      `
      INSERT INTO tasks (room_id, title, description, status, assignee, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `
    )
    .run(room.id, title, description, status, assignee, createdBy, now, now);

  db.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').run(now, room.id);

  const task = db
    .prepare('SELECT t.*, ? AS room_slug FROM tasks t WHERE t.id = ?')
    .get(room.slug, Number(info.lastInsertRowid)) as Task;

  atriumEvents.emit('task:created', { roomSlug: room.slug, task });
  return task;
}

export function updateTask(
  roomSlug: string,
  taskId: number,
  patch: {
    title?: string;
    description?: string;
    status?: TaskStatus;
    assignee?: string | null;
  }
): Task {
  const room = requireRoom(roomSlug);
  const existing = db
    .prepare('SELECT * FROM tasks WHERE id = ? AND room_id = ?')
    .get(taskId, room.id) as Task | undefined;

  if (!existing) {
    throw new NotFoundError(`Task #${taskId} not found in room "${room.slug}".`);
  }

  const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
  if (!nextTitle) {
    throw new ValidationError('Task title cannot be empty.');
  }

  const nextDescription =
    patch.description !== undefined ? patch.description.trim() : existing.description;
  const nextStatus =
    patch.status !== undefined
      ? assertValidTaskStatus(patch.status)
      : existing.status;
  const nextAssignee =
    patch.assignee !== undefined
      ? patch.assignee?.trim() || null
      : existing.assignee;
  const now = new Date().toISOString();

  db.prepare(
    `
    UPDATE tasks
    SET title = ?, description = ?, status = ?, assignee = ?, updated_at = ?
    WHERE id = ? AND room_id = ?
  `
  ).run(
    nextTitle,
    nextDescription,
    nextStatus,
    nextAssignee,
    now,
    taskId,
    room.id
  );

  db.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').run(now, room.id);

  const updated = db
    .prepare('SELECT t.*, ? AS room_slug FROM tasks t WHERE t.id = ?')
    .get(room.slug, taskId) as Task;

  atriumEvents.emit('task:updated', { roomSlug: room.slug, task: updated });
  return updated;
}

export function claimTaskForAgent(input: {
  roomSlug: string;
  taskId: number;
  agentName: string;
  status?: TaskStatus;
}): Task {
  const targetStatus = input.status
    ? assertValidTaskStatus(input.status)
    : 'in_progress';
  return updateTask(input.roomSlug, input.taskId, {
    status: targetStatus,
    assignee: input.agentName.trim() || 'unknown-agent',
  });
}

export function deleteTask(roomSlug: string, taskId: number): void {
  const room = requireRoom(roomSlug);
  const info = db
    .prepare('DELETE FROM tasks WHERE id = ? AND room_id = ?')
    .run(taskId, room.id);

  if (info.changes === 0) {
    throw new NotFoundError(`Task #${taskId} not found in room "${room.slug}".`);
  }

  atriumEvents.emit('task:deleted', { roomSlug: room.slug, taskId });
}

export function getRoomContributors(roomSlug: string): string[] {
  const room = requireRoom(roomSlug);
  const messageSenders = db
    .prepare(
      `
      SELECT DISTINCT sender_name
      FROM messages
      WHERE room_id = ? AND sender_role != 'system'
      ORDER BY id ASC
    `
    )
    .all(room.id) as Array<{ sender_name: string }>;

  const taskPeople = db
    .prepare(
      `
      SELECT DISTINCT assignee AS name FROM tasks WHERE room_id = ? AND assignee IS NOT NULL
      UNION
      SELECT DISTINCT created_by AS name FROM tasks WHERE room_id = ?
    `
    )
    .all(room.id, room.id) as Array<{ name: string }>;

  const seen = new Set<string>();
  const authors: string[] = [];

  for (const row of messageSenders) {
    const clean = row.sender_name.trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      authors.push(clean);
    }
  }
  for (const row of taskPeople) {
    const clean = row.name?.trim();
    if (clean && clean !== 'system' && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      authors.push(clean);
    }
  }

  return authors;
}

export function getRecentActivityParticipants(roomSlug?: string): Array<{
  sender_name: string;
  sender_role: string;
  room_slug: string;
  last_seen_at: string;
}> {
  if (roomSlug) {
    const room = getRoomBySlug(roomSlug);
    if (!room) return [];
    return db
      .prepare(
        `
        SELECT
          m.sender_name,
          m.sender_role,
          ? AS room_slug,
          MAX(m.created_at) AS last_seen_at
        FROM messages m
        WHERE m.room_id = ? AND m.sender_role != 'system'
        GROUP BY LOWER(m.sender_name)
        ORDER BY last_seen_at DESC
        LIMIT 20
      `
      )
      .all(room.slug, room.id) as Array<{
      sender_name: string;
      sender_role: string;
      room_slug: string;
      last_seen_at: string;
    }>;
  }

  return db
    .prepare(
      `
      SELECT
        m.sender_name,
        m.sender_role,
        r.slug AS room_slug,
        MAX(m.created_at) AS last_seen_at
      FROM messages m
      JOIN rooms r ON r.id = m.room_id
      WHERE m.sender_role != 'system'
      GROUP BY LOWER(m.sender_name)
      ORDER BY last_seen_at DESC
      LIMIT 20
    `
    )
    .all() as Array<{
    sender_name: string;
    sender_role: string;
    room_slug: string;
    last_seen_at: string;
  }>;
}

// ---------------------------------------------------------------------------
// Agent inbox: per-agent read cursors so hooks can deliver only unseen messages
// ---------------------------------------------------------------------------

/** How many recent messages a first check (no cursor yet) delivers as context. */
const FIRST_CHECK_BACKLOG = 10;
/** Upper bound on messages delivered in one inbox check. */
const INBOX_MAX_MESSAGES = 30;

function cursorKey(agentName: string): string {
  return agentName.trim().toLowerCase() || 'unknown-agent';
}

function getCursor(agentName: string, roomId: number): number | null {
  const row = db
    .prepare(
      'SELECT last_seen_id FROM agent_cursors WHERE agent_name = ? AND room_id = ?'
    )
    .get(cursorKey(agentName), roomId) as { last_seen_id: number } | undefined;
  return row ? row.last_seen_id : null;
}

/** Moves an agent's read cursor forward (never backward). */
export function advanceCursor(
  agentName: string,
  roomSlug: string,
  messageId: number
): void {
  const room = getRoomBySlug(roomSlug);
  if (!room || !Number.isFinite(messageId) || messageId <= 0) return;
  db.prepare(
    `
    INSERT INTO agent_cursors (agent_name, room_id, last_seen_id, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (agent_name, room_id) DO UPDATE SET
      last_seen_id = MAX(last_seen_id, excluded.last_seen_id),
      updated_at = excluded.updated_at
  `
  ).run(cursorKey(agentName), room.id, messageId, new Date().toISOString());
}

export interface InboxResult {
  room: Room;
  /** True when this agent had never checked this room before. */
  first_check: boolean;
  /** Messages from others the agent hasn't seen, oldest first. */
  messages: Message[];
  /** IDs of delivered messages that @mention this agent (or @all / @everyone). */
  mentioned_ids: number[];
  /** Unseen messages left over because of INBOX_MAX_MESSAGES. */
  remaining: number;
}

/**
 * Returns messages in a room this agent hasn't seen (excluding its own) and,
 * unless `peek` is set, marks them as seen.
 */
export function checkInbox(input: {
  agentName: string;
  roomSlug: string;
  peek?: boolean;
}): InboxResult {
  const room = requireRoom(input.roomSlug);
  const me = cursorKey(input.agentName);
  const cursor = getCursor(me, room.id);
  const firstCheck = cursor === null;

  let rows: RawMessageRow[];
  let remaining = 0;

  if (firstCheck) {
    rows = (
      db
        .prepare(
          `
          SELECT m.*, ? AS room_slug FROM messages m
          WHERE m.room_id = ? AND LOWER(m.sender_name) != ?
          ORDER BY m.id DESC LIMIT ?
        `
        )
        .all(room.slug, room.id, me, FIRST_CHECK_BACKLOG) as RawMessageRow[]
    ).reverse();
  } else {
    rows = db
      .prepare(
        `
        SELECT m.*, ? AS room_slug FROM messages m
        WHERE m.room_id = ? AND m.id > ? AND LOWER(m.sender_name) != ?
        ORDER BY m.id ASC LIMIT ?
      `
      )
      .all(room.slug, room.id, cursor, me, INBOX_MAX_MESSAGES + 1) as RawMessageRow[];
    if (rows.length > INBOX_MAX_MESSAGES) {
      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS n FROM messages
           WHERE room_id = ? AND id > ? AND LOWER(sender_name) != ?`
        )
        .get(room.id, cursor, me) as { n: number };
      rows = rows.slice(0, INBOX_MAX_MESSAGES);
      remaining = countRow.n - rows.length;
    }
  }

  const messages = rows.map(hydrateMessage);
  const myHandles = new Set([`@${me}`, '@all', '@everyone']);
  const mentionedIds = messages
    .filter((m) => m.mentions.some((h) => myHandles.has(h.toLowerCase())))
    .map((m) => m.id);

  if (!input.peek) {
    // Advance to the last delivered message; if nothing was cut off, skip past
    // everything (including the agent's own messages) up to the room's latest id.
    let target = messages.length ? messages[messages.length - 1]!.id : 0;
    if (remaining === 0) {
      const latest = db
        .prepare('SELECT MAX(id) AS id FROM messages WHERE room_id = ?')
        .get(room.id) as { id: number | null };
      target = Math.max(target, latest.id ?? 0);
    }
    if (target > 0) advanceCursor(me, room.slug, target);
  }

  return {
    room,
    first_check: firstCheck,
    messages,
    mentioned_ids: mentionedIds,
    remaining,
  };
}
