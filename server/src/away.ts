import { type ChildProcess, spawn } from 'node:child_process';
import { db } from './db.js';
import { atriumEvents } from './events.js';

/*
 * Keep Mac awake (stored as "away"): while the person is on their phone, caffeinate keeps
 * the Mac from sleeping so room agents and workers can run. It turns itself off
 * at the end time so the Mac can't stay awake overnight by accident.
 */

export const DEFAULT_AWAY_HOURS = 2;
const MAX_AWAY_HOURS = 8; // hooks are configured with --max 28800 (8 h)

export interface AwayState {
  enabled: boolean;
  /** ISO time Away ends, or null when off. */
  until: string | null;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

let untilMs: number | null = null;
let expireTimer: NodeJS.Timeout | null = null;
let keepAwake: ChildProcess | null = null;

function startKeepAwake(): void {
  if (keepAwake || process.platform !== 'darwin') return;
  // -i: no idle sleep; -s: no system sleep on AC power; -w: exit with this server
  keepAwake = spawn('/usr/bin/caffeinate', ['-i', '-s', '-w', String(process.pid)], {
    stdio: 'ignore',
  });
  keepAwake.on('exit', () => {
    keepAwake = null;
  });
}

function stopKeepAwake(): void {
  keepAwake?.kill();
  keepAwake = null;
}

function persist(): void {
  if (untilMs) {
    db.prepare(
      `INSERT INTO app_state (key, value) VALUES ('away_until', ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`
    ).run(String(untilMs));
  } else {
    db.prepare(`DELETE FROM app_state WHERE key = 'away_until'`).run();
  }
}

function broadcast(): void {
  atriumEvents.emit('away:updated', { away: getAway() });
}

function apply(nextUntilMs: number | null): void {
  if (expireTimer) clearTimeout(expireTimer);
  expireTimer = null;
  untilMs = nextUntilMs && nextUntilMs > Date.now() ? nextUntilMs : null;

  if (untilMs) {
    startKeepAwake();
    expireTimer = setTimeout(() => {
      console.log('[Atrium away] Keep Mac awake ended (time limit reached).');
      apply(null);
    }, untilMs - Date.now());
  } else {
    stopKeepAwake();
  }
  persist();
  broadcast();
}

export function getAway(): AwayState {
  const on = untilMs !== null && untilMs > Date.now();
  return { enabled: on, until: on ? new Date(untilMs!).toISOString() : null };
}

export function isAway(): boolean {
  return getAway().enabled;
}

/** Epoch ms when Away ends, or null. */
export function awayUntilMs(): number | null {
  return isAway() ? untilMs : null;
}

export function setAway(enabled: boolean, hours = DEFAULT_AWAY_HOURS): AwayState {
  if (!enabled) {
    apply(null);
  } else {
    const h = Math.min(Math.max(hours, 0.25), MAX_AWAY_HOURS);
    apply(Date.now() + h * 3_600_000);
  }
  return getAway();
}

/** Restores Away after a server restart, if it hadn't ended yet. */
export function restoreAway(): void {
  const row = db
    .prepare(`SELECT value FROM app_state WHERE key = 'away_until'`)
    .get() as { value: string } | undefined;
  const saved = row ? Number(row.value) : NaN;
  apply(Number.isFinite(saved) ? saved : null);
}
