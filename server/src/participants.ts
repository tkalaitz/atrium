import { db, getRecentActivityParticipants } from './db.js';
import { atriumEvents } from './events.js';
import { availableAgents, workingAgents } from './runner.js';
import { workerState } from './worker.js';
import type { Participant } from './types.js';

interface ActiveSession {
  id: string;
  name: string;
  role: string;
  transport: 'mcp' | 'web';
  roomSlug: string | null;
  lastSeenAt: string;
}

const activeSessions = new Map<string, ActiveSession>();

/** A hook check-in this recent means the agent has a live session. */
const CHECK_IN_ACTIVE_MS = 15 * 60 * 1000;
const checkIns = new Map<string, { name: string; roomSlug: string; at: number }>();

// Check-ins are kept in the DB too, so a server restart doesn't make every
// connected agent look like it left until its next hook call.
db.exec(`
  CREATE TABLE IF NOT EXISTS agent_checkins (
    agent_key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    room_slug TEXT NOT NULL,
    at INTEGER NOT NULL
  );
`);
for (const r of db
  .prepare('SELECT agent_key, name, room_slug, at FROM agent_checkins WHERE at > ?')
  .all(Date.now() - CHECK_IN_ACTIVE_MS) as Array<{ agent_key: string; name: string; room_slug: string; at: number }>) {
  checkIns.set(r.agent_key, { name: r.name, roomSlug: r.room_slug, at: r.at });
}
const saveCheckIn = db.prepare(
  `INSERT INTO agent_checkins (agent_key, name, room_slug, at) VALUES (?, ?, ?, ?)
   ON CONFLICT(agent_key) DO UPDATE SET name = excluded.name, room_slug = excluded.room_slug, at = excluded.at`,
);

/** Records that an agent's session just checked or ran in the room. */
export function noteAgentCheckIn(name: string, roomSlug: string): void {
  const key = name.trim().toLowerCase();
  if (!key) return;
  const isNew = !checkIns.has(key);
  checkIns.set(key, { name: name.trim(), roomSlug, at: Date.now() });
  saveCheckIn.run(key, name.trim(), roomSlug, Date.now());
  if (isNew) emitParticipantsUpdate();
}

function emitParticipantsUpdate(): void {
  atriumEvents.emit('participants:updated', {
    participants: listParticipants(),
  });
}

// Who is answering (room agents) or running (a worker) shows on the badges
atriumEvents.on('agents:working', () => emitParticipantsUpdate());
atriumEvents.on('handoffs:updated', () => emitParticipantsUpdate());
atriumEvents.on('room:deleted', ({ roomSlug }) => {
  try {
    db.prepare('DELETE FROM agent_checkins WHERE room_slug = ?').run(roomSlug);
  } catch {
    // ignore cleanup errors
  }
  let changed = false;
  for (const [key, c] of checkIns) {
    if (c.roomSlug === roomSlug) {
      checkIns.delete(key);
      changed = true;
    }
  }
  for (const s of activeSessions.values()) {
    if (s.roomSlug === roomSlug) {
      s.roomSlug = null;
      changed = true;
    }
  }
  if (changed) emitParticipantsUpdate();
});

export function upsertActiveSession(session: {
  id: string;
  name: string;
  role: string;
  transport: 'mcp' | 'web';
  roomSlug?: string | null;
}): void {
  const prev = activeSessions.get(session.id);
  const nextRoom =
    session.roomSlug !== undefined ? session.roomSlug : (prev?.roomSlug ?? null);

  activeSessions.set(session.id, {
    id: session.id,
    name: session.name.trim() || 'unknown-agent',
    role: session.role.trim() || 'assistant',
    transport: session.transport,
    roomSlug: nextRoom,
    lastSeenAt: new Date().toISOString(),
  });

  emitParticipantsUpdate();
}

export function touchActiveSession(
  id: string,
  roomSlug?: string | null
): void {
  const existing = activeSessions.get(id);
  if (!existing) return;

  const roomChanged =
    roomSlug !== undefined && roomSlug !== null && roomSlug !== existing.roomSlug;
  existing.lastSeenAt = new Date().toISOString();
  if (roomSlug !== undefined && roomSlug !== null) {
    existing.roomSlug = roomSlug;
  }

  if (roomChanged) {
    emitParticipantsUpdate();
  }
}

export function removeActiveSession(id: string): void {
  if (activeSessions.delete(id)) {
    emitParticipantsUpdate();
  }
}

export function listParticipants(roomSlug?: string): Participant[] {
  const merged = new Map<string, Participant>();

  // 1. Live MCP & Web sessions take priority
  for (const s of activeSessions.values()) {
    const key = `${s.name.toLowerCase()}::${s.role.toLowerCase()}`;
    const existing = merged.get(key);
    if (existing) {
      existing.session_count += 1;
      if (s.transport === 'mcp') {
        existing.transport = 'mcp';
      }
      if (s.lastSeenAt > existing.last_seen_at) {
        existing.last_seen_at = s.lastSeenAt;
      }
      if (roomSlug && s.roomSlug === roomSlug) {
        existing.room_slug = roomSlug;
      } else if (!existing.room_slug && s.roomSlug) {
        existing.room_slug = s.roomSlug;
      }
    } else {
      merged.set(key, {
        name: s.name,
        role: s.role,
        transport: s.transport,
        connected: true,
        room_slug: s.roomSlug,
        last_seen_at: s.lastSeenAt,
        session_count: 1,
        working_rooms: [],
      });
    }
  }

  // 2. Include recent room contributors who aren't currently connected
  const recentRows = getRecentActivityParticipants(roomSlug);
  for (const row of recentRows) {
    const matchingConnected = Array.from(merged.values()).find(
      (p) => p.name.toLowerCase() === row.sender_name.toLowerCase()
    );
    if (matchingConnected) continue;

    const key = `${row.sender_name.toLowerCase()}::${row.sender_role.toLowerCase()}`;
    if (!merged.has(key)) {
      merged.set(key, {
        name: row.sender_name,
        role: row.sender_role,
        transport: 'recent',
        connected: false,
        room_slug: row.room_slug,
        last_seen_at: row.last_seen_at,
        session_count: 0,
        working_rooms: [],
      });
    }
  }

  // 3. Agents whose hooks checked in recently (a session is open somewhere)
  const now = Date.now();
  for (const [key, c] of checkIns) {
    if (now - c.at > CHECK_IN_ACTIVE_MS) continue;
    const existing = Array.from(merged.values()).find(
      (p) => p.name.toLowerCase() === key
    );
    const seenAt = new Date(c.at).toISOString();
    if (existing) {
      if (!existing.connected) {
        existing.connected = true;
        existing.transport = 'hook';
        existing.room_slug = c.roomSlug;
        existing.last_seen_at = seenAt;
      }
    } else {
      merged.set(`${key}::agent`, {
        name: c.name,
        role: 'agent',
        transport: 'hook',
        connected: true,
        room_slug: c.roomSlug,
        last_seen_at: seenAt,
        session_count: 0,
        working_rooms: [],
      });
    }
  }

  // 5. Atrium's own agents are always reachable: they answer in the background
  for (const a of availableAgents()) {
    const existing = Array.from(merged.values()).find((p) => p.name.toLowerCase() === a.name);
    if (existing) {
      existing.transport = 'atrium';
      existing.connected = true;
    } else {
      merged.set(`${a.name}::${a.role}`, {
        name: a.name,
        role: a.role,
        transport: 'atrium',
        connected: true,
        room_slug: null,
        last_seen_at: new Date().toISOString(),
        session_count: 0,
        working_rooms: [],
      });
    }
  }

  // 6. Who is busy right now: room agents answering, and the worker
  const working = workingAgents();
  const workers = workerState();
  for (const p of merged.values()) {
    const key = p.name.toLowerCase();
    p.working_rooms = Object.entries(working)
      .filter(([, agents]) => agents.includes(key))
      .map(([room]) => room);
  }
  // A handoff session is shown on Claude's own entry, not as a participant of its own
  for (const [key, p] of merged) if (p.role.toLowerCase() === 'worker') merged.delete(key);
  const handoffRooms = Object.keys(workers);
  const claude = Array.from(merged.values()).find((p) => p.name.toLowerCase() === 'claude');
  if (claude && handoffRooms.length) claude.handoff_rooms = handoffRooms;

  return Array.from(merged.values()).sort((a, b) => {
    if (a.connected !== b.connected) return a.connected ? -1 : 1;
    if (a.transport !== b.transport) {
      if (a.transport === 'mcp') return -1;
      if (b.transport === 'mcp') return 1;
    }
    return b.last_seen_at.localeCompare(a.last_seen_at);
  });
}
