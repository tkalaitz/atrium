import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { childPath, findBin } from './bins.js';
import { personRef } from './config.js';
import { db, getRoomBySlug, postMessage } from './db.js';
import { atriumEvents } from './events.js';
import { getHandoff, handoffRoom, setHandoffStatus, setHandoffTarget, type Handoff } from './handoffs.js';
import { workFolder } from './runner.js';

/*
 * Approve: Atrium hands an agreed step to that agent's desktop session in the
 * project folder.
 *
 * - @claude: Atrium starts a fresh Claude Code session in the folder right away
 *   (works while the person is on their phone). It may edit files and run commands
 *   (acceptEdits), posts progress to the room, and ends with a summary. Then
 *   Atrium opens it in the Claude app (claude://resume), where it is an ordinary
 *   desktop session the person can keep working in.
 * - @antigravity: its app keeps CLI chats apart, so Atrium opens the Antigravity
 *   app with the step filled in (antigravity://open?prompt=) and the person sends it.
 * - @codex: likewise, a new Codex thread in the ChatGPT app, in the project folder
 *   (codex://threads/new?prompt=&path=), for the person to send.
 *
 * Guardrails:
 * - Started only by Approve or Hand off on the person's own Atrium page (the access
 *   check plus a same-origin Origin header). Never by MCP, a Handoff line or an
 *   agent message.
 * - One Claude session per folder at a time; later ones queue. 60-minute limit.
 *   Stop in the room kills it (SIGTERM, then SIGKILL) and clears the queue.
 * - No MCP servers, no web pages (WebFetch), no restarting Atrium itself.
 */

const TIMEOUT_MS = 60 * 60 * 1000;
const PROGRESS_EVERY_MS = 3 * 60 * 1000;
const KILL_GRACE_MS = 5000;
const SENDER = 'claude desk';

/** Start of every Claude desk prompt; briefing.ts uses it to skip these sessions. */
export const WORKER_MARKER = 'Atrium handoff #';

interface Active {
  handoffId: number;
  origin: string; // room where the person approved it (messages go there)
  child: ChildProcess;
  stopped: boolean;
}

// Keyed by the room whose folder the worker runs in (handoffRoom)
const active = new Map<string, Active>(); // room -> running worker
const queues = new Map<string, number[]>(); // room -> queued handoff ids

function say(roomSlug: string, content: string): void {
  try {
    postMessage({ roomSlug, senderName: SENDER, senderRole: 'worker', content });
  } catch (err) {
    console.error('[Atrium worker] post failed:', err);
  }
}

export function workerAvailable(): boolean {
  return findBin('claude') !== null;
}

/** Rooms with a worker running or queued. */
export function workerState(): Record<string, { running: number | null; queued: number[] }> {
  const out: Record<string, { running: number | null; queued: number[] }> = {};
  for (const slug of new Set([...active.keys(), ...queues.keys()])) {
    const queued = queues.get(slug) ?? [];
    const run = active.get(slug);
    const running = run?.handoffId ?? null;
    if (running !== null || queued.length) out[slug] = { running, queued };
    // also show it in the room where the person approved it
    if (run && run.origin !== slug && !out[run.origin]) out[run.origin] = { running, queued: [] };
  }
  return out;
}

/** Opens a URL with the Mac's default handler (the Claude, Antigravity or ChatGPT app). */
function openOnMac(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/bin/open', [url], { stdio: 'ignore' });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`open exited with ${code}`))));
  });
}

function appPrompt(h: Handoff, folder: string): string {
  return [
    `From the Atrium room #${h.room_slug}, approved by ${personRef()}. Work in the project folder ${folder}:`,
    '',
    h.content,
  ].join('\n');
}

function claudeDraftPrompt(h: Handoff): string {
  const first = h.content.split('\n')[0].slice(0, 80);
  return [`${WORKER_MARKER}${h.id}: ${first}`, '', `From the Atrium room #${h.room_slug}, approved by ${personRef()}:`, '', h.content].join('\n');
}

/**
 * Approve: hands a proposed handoff to its agent's desktop session. Throws with a short reason.
 * onMac: the person pressed Approve on the Mac, so a Claude handoff opens as a filled-in
 * session in the Claude app (they press Send and watch it). From the phone it
 * runs in the background and opens in the app when done.
 */
export async function deliverHandoff(id: number, targetRoom?: unknown, onMac = false): Promise<Handoff> {
  const found = getHandoff(id);
  if (!found) throw new Error('No handoff with that id.');
  if (found.status !== 'proposed') throw new Error(`This handoff is already ${found.status}.`);
  const h = setHandoffTarget(id, targetRoom) as Handoff; // throws if a project room is needed
  const room = getRoomBySlug(handoffRoom(h));
  if (!room) throw new Error('Its project room is gone.');
  const folder = workFolder(room);

  if (h.agent === 'antigravity') {
    await openOnMac(`antigravity://open?prompt=${encodeURIComponent(appPrompt(h, folder))}`);
    setHandoffStatus(id, 'delivered');
    say(h.room_slug, `Opened handoff #${id} in the Antigravity app on the Mac, filled in for \`${folder}\`. Press Send there.`);
    return { ...h, status: 'delivered' };
  }

  if (h.agent === 'codex') {
    const q = new URLSearchParams({ prompt: appPrompt(h, folder), path: folder });
    await openOnMac(`codex://threads/new?${q}`);
    setHandoffStatus(id, 'delivered');
    say(h.room_slug, `Opened handoff #${id} as a new Codex thread in the ChatGPT app on the Mac, in \`${folder}\`. Press Send there.`);
    return { ...h, status: 'delivered' };
  }

  if (onMac) {
    await openOnMac(
      `claude://code/new?folder=${encodeURIComponent(folder)}&prompt=${encodeURIComponent(claudeDraftPrompt(h))}`,
    );
    setHandoffStatus(id, 'delivered');
    say(h.room_slug, `Opened handoff #${id} as a new session in the Claude app on the Mac, in \`${folder}\`. Press Send there.`);
    return { ...h, status: 'delivered' };
  }

  if (!workerAvailable()) throw new Error('Claude Code (claude) was not found on PATH. Set ATRIUM_CLAUDE_BIN in .env.');
  const key = handoffRoom(h);
  const queue = queues.get(key) ?? [];
  if (active.has(key)) {
    queue.push(id);
    queues.set(key, queue);
    setHandoffStatus(id, 'queued');
    say(h.room_slug, `Queued handoff #${id}; it starts when the Claude session already working in this folder finishes.`);
    return { ...h, status: 'queued' };
  }
  start(h);
  return { ...h, status: 'running' };
}

/** Stop in the room: kills workers for handoffs from (or running in) this room and clears their queues. */
export function stopWorker(roomSlug: string): boolean {
  let stoppedAny = false;
  for (const [key, ids] of queues) {
    const keep = ids.filter((id) => {
      const h = getHandoff(id);
      const mine = key === roomSlug || h?.room_slug === roomSlug;
      if (mine) setHandoffStatus(id, 'stopped');
      return !mine;
    });
    if (keep.length !== ids.length) stoppedAny = true;
    if (keep.length) queues.set(key, keep);
    else queues.delete(key);
  }
  for (const [key, run] of active) {
    if (key === roomSlug || run.origin === roomSlug) {
      kill(run);
      stoppedAny = true;
    }
  }
  return stoppedAny;
}

function kill(run: Active): void {
  run.stopped = true;
  run.child.kill('SIGTERM');
  setTimeout(() => {
    if (run.child.exitCode === null && run.child.signalCode === null) run.child.kill('SIGKILL');
  }, KILL_GRACE_MS).unref();
}

/** After a restart nothing is running: mark leftovers as failed. */
export function recoverWorkers(): void {
  db.prepare(`UPDATE handoffs SET status = 'failed' WHERE status IN ('running', 'queued')`).run();
  atriumEvents.on('room:deleted', ({ roomSlug }) => {
    stopWorker(roomSlug);
  });
}

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

function prompt(h: Handoff, plan: string): string {
  return [
    // First line: the Claude app titles the session from it
    `${WORKER_MARKER}${h.id}: ${h.content.split('\n')[0].slice(0, 120)}`,
    '',
    `${capital(personRef())} approved this step in the Atrium room #${h.room_slug}${h.target_room && h.target_room !== h.room_slug ? ` for the project room #${h.target_room}` : ''}. Do it now; they may be away from the Mac. Afterwards this session opens in their Claude app, where they can continue it with you:`,
    '',
    h.content,
    '',
    plan.trim() ? `Room plan (pinned, for context):\n${plan.trim()}\n` : '',
    'How to work:',
    '- Do only this step. Ask nothing while you work. If it is unsafe or unclear, stop and say why in your summary.',
    '- After changing code, rebuild and test what you changed the way the project does it.',
    `- Never restart the Atrium service (npm run service:restart, launchctl): that would kill this run. If you changed Atrium itself, end by asking ${personRef()} to tap "Restart Atrium" in Atrium's Settings.`,
    '- Do not push, publish, deploy or delete data outside the project unless the step says so.',
    '- Skip session-start routines (work logs, onboarding checks).',
    `- End with a short summary for ${personRef()}: what changed (files), what you tested and the result, and anything left to do.`,
  ]
    .filter((l) => l !== '')
    .join('\n');
}

function describeTool(name: string, input: Record<string, unknown>): string | null {
  const file = typeof input.file_path === 'string' ? input.file_path : null;
  const short = (p: string) => path.basename(p);
  switch (name) {
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
      return file ? `edited ${short(file)}` : 'edited a file';
    case 'Bash': {
      const cmd = typeof input.command === 'string' ? input.command.split('\n')[0] : '';
      return cmd ? `ran \`${cmd.length > 60 ? `${cmd.slice(0, 59)}…` : cmd}\`` : 'ran a command';
    }
    case 'Read':
      return file ? `read ${short(file)}` : null;
    case 'WebSearch':
      return 'searched the web';
    default:
      return null;
  }
}

function start(h: Handoff): void {
  const key = handoffRoom(h);
  const room = getRoomBySlug(key);
  if (!room) {
    setHandoffStatus(h.id, 'failed');
    return;
  }
  const cwd = workFolder(room);
  say(h.room_slug, `Started a Claude session for handoff #${h.id} in \`${cwd}\`: ${h.content.length > 200 ? `${h.content.slice(0, 199)}…` : h.content}`);

  const child = spawn(
    findBin('claude') ?? 'claude',
    [
      '-p',
      prompt(h, room.plan_markdown ?? ''),
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'acceptEdits',
      '--allowedTools',
      'Read Grep Glob Edit Write MultiEdit Bash WebSearch',
      '--disallowedTools',
      'WebFetch Bash(npm run service:restart:*) Bash(launchctl:*)',
      '--strict-mcp-config',
    ],
    {
      cwd,
      env: { ...process.env, PATH: childPath(), ATRIUM_HOOKS_OFF: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const run: Active = { handoffId: h.id, origin: h.room_slug, child, stopped: false };
  active.set(key, run);
  setHandoffStatus(h.id, 'running'); // after active.set, so the badge update includes the worker

  let buffer = '';
  let stderr = '';
  let result: { text: string; isError: boolean } | null = null;
  let pending: string[] = [];
  let lastProgress = Date.now();
  let timedOut = false;
  let sessionId: string | null = null;

  const flushProgress = (force = false) => {
    if (!pending.length) return;
    if (!force && Date.now() - lastProgress < PROGRESS_EVERY_MS) return;
    const unique = [...new Set(pending)];
    const shown = unique.slice(-8);
    say(h.room_slug, `Working on #${h.id}: ${shown.join(', ')}${unique.length > shown.length ? ` (+${unique.length - shown.length} more)` : ''}.`);
    pending = [];
    lastProgress = Date.now();
  };

  child.stdout?.on('data', (chunk: Buffer) => {
    buffer += chunk.toString();
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try {
        const ev = JSON.parse(line);
        if (ev.type === 'system' && typeof ev.session_id === 'string') sessionId = ev.session_id;
        if (ev.type === 'assistant' && Array.isArray(ev.message?.content)) {
          for (const block of ev.message.content) {
            if (block?.type === 'tool_use') {
              const d = describeTool(String(block.name), (block.input ?? {}) as Record<string, unknown>);
              if (d) pending.push(d);
            }
          }
          flushProgress();
        } else if (ev.type === 'result') {
          result = { text: String(ev.result ?? '').trim(), isError: Boolean(ev.is_error) };
        }
      } catch {
        // not JSON; ignore
      }
    }
  });
  child.stderr?.on('data', (c: Buffer) => {
    stderr = (stderr + c.toString()).slice(-2000);
  });

  const timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, KILL_GRACE_MS).unref();
  }, TIMEOUT_MS);

  const finish = (code: number | null, error?: Error) => {
    clearTimeout(timer);
    if (active.get(key) !== run) return; // already finished
    active.delete(key);
    const r = result as { text: string; isError: boolean } | null;
    if (run.stopped) {
      setHandoffStatus(h.id, 'stopped');
      say(h.room_slug, `Stopped handoff #${h.id}. Files it already changed stay changed; check \`git status\` in the project.`);
    } else if (timedOut) {
      setHandoffStatus(h.id, 'failed');
      say(h.room_slug, `Handoff #${h.id} hit the 60-minute limit and was stopped. Files it already changed stay changed.`);
    } else if (r && !r.isError && code === 0) {
      setHandoffStatus(h.id, 'done');
      say(h.room_slug, `Done with handoff #${h.id}; the session is open in the Claude app.\n\n${r.text || '(No summary.)'}`);
    } else {
      setHandoffStatus(h.id, 'failed');
      const why = error?.message || r?.text || stderr.trim().split('\n').slice(-3).join('\n') || `exit code ${code}`;
      say(h.room_slug, `Handoff #${h.id} failed: ${why.slice(0, 800)}`);
    }
    // Show it in the Claude app as a desktop session the person can continue
    if (sessionId && /^[0-9a-f-]{36}$/.test(sessionId)) {
      openOnMac(`claude://resume?session=${sessionId}`).catch((err) =>
        say(h.room_slug, `Couldn't open handoff #${h.id}'s session in the Claude app (${(err as Error).message}). Its id is ${sessionId}.`),
      );
    }
    // next in this folder's queue
    const queue = queues.get(key) ?? [];
    let next: Handoff | null = null;
    while (queue.length && !next) {
      const candidate = getHandoff(queue.shift() as number);
      if (candidate?.status === 'queued') next = candidate;
    }
    if (queue.length) queues.set(key, queue);
    else queues.delete(key);
    if (next) start(next);
  };
  child.on('error', (err) => finish(null, err));
  child.on('close', (code) => finish(code));
}
