import type { NextFunction, Request, Response, Router } from 'express';
import { Router as createRouter } from 'express';
import { getSettings, REPO_ROOT, updateSettings } from './config.js';
import {
  NotFoundError,
  ValidationError,
  createRoom,
  deleteRoom,
  getPlan,
  getRoomContributors,
  joinOrCreateProjectRoom,
  listRooms,
  postMessage,
  readMessages,
  readMessagesPage,
  requireRoom,
  updatePlan,
  updateRoomMetadata,
} from './db.js';
import { listParticipants } from './participants.js';
import { getAway, setAway } from './away.js';
import { availableAgents, resetSession, retryAgent, stopRoomAgent, workingAgents, workingSince } from './runner.js';
import { deliverHandoff, stopWorker, workerState } from './worker.js';
import { decideAccess } from './access.js';

/** Pressed in Atrium on the Mac itself (not through Tailscale from the phone). */
function onMac(req: Request): boolean {
  return decideAccess(req).reason === 'local';
}
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import path from 'node:path';
import {
  addHandoffs,
  cancelHandoff,
  resolveTarget,
  listHandoffs,
} from './handoffs.js';
import {
  addSubscription,
  countSubscriptions,
  getPushPublicKey,
  isValidSubscription,
  removeSubscription,
  sendToAll,
} from './push.js';
import { discoverProjects } from './projects.js';
import {
  VaultError,
  listVaultNotes,
  publishToVault,
  readVaultNote,
} from './vault.js';

const SERVER_STARTED = new Date().toISOString();

export function createApiRouter(): Router {
  const router = createRouter();

  // Health
  router.get('/health', (_req, res) => {
    res.json({ ok: true, timestamp: new Date().toISOString(), started: SERVER_STARTED });
  });

  // Settings (Obsidian Vault path & subfolder)
  router.get('/settings', (_req, res) => {
    res.json(getSettings());
  });

  router.put('/settings', (req, res, next) => {
    try {
      const { obsidianVaultPath, obsidianDefaultSubfolder, displayName } = req.body ?? {};
      const updated = updateSettings({
        obsidianVaultPath:
          typeof obsidianVaultPath === 'string' ? obsidianVaultPath : undefined,
        obsidianDefaultSubfolder:
          typeof obsidianDefaultSubfolder === 'string'
            ? obsidianDefaultSubfolder
            : undefined,
        displayName: typeof displayName === 'string' ? displayName : undefined,
      });
      res.json(updated);
    } catch (err) {
      next(err);
    }
  });

  // Participants
  router.get('/participants', (req, res) => {
    const room =
      typeof req.query.room === 'string' ? req.query.room.trim() : undefined;
    res.json({ participants: listParticipants(room || undefined) });
  });

  // Project discovery & folder-based join/import
  router.get('/projects/discover', (req, res, next) => {
    try {
      const scanRoot =
        typeof req.query.root === 'string' ? req.query.root : undefined;
      res.json(discoverProjects(listRooms(), scanRoot));
    } catch (err) {
      next(err);
    }
  });

  router.post('/projects/join', (req, res, next) => {
    try {
      const { project_path, name } = req.body ?? {};
      if (typeof project_path !== 'string' || !project_path.trim()) {
        throw new ValidationError('project_path is required.');
      }
      const joined = joinOrCreateProjectRoom({
        projectPath: project_path,
        name: typeof name === 'string' ? name : undefined,
      });
      res.status(joined.created ? 201 : 200).json(joined);
    } catch (err) {
      next(err);
    }
  });

  router.post('/projects/import', (req, res, next) => {
    try {
      const items = req.body?.projects;
      if (!Array.isArray(items) || items.length === 0) {
        throw new ValidationError('projects array is required.');
      }
      const results = items
        .filter(
          (item): item is { project_path: string; name?: string } =>
            Boolean(item) && typeof item.project_path === 'string'
        )
        .map((item) =>
          joinOrCreateProjectRoom({
            projectPath: item.project_path,
            name: typeof item.name === 'string' ? item.name : undefined,
          })
        );
      res.status(201).json({
        imported_count: results.filter((r) => r.created).length,
        rooms: results.map((r) => r.room),
      });
    } catch (err) {
      next(err);
    }
  });

  // Rooms
  router.get('/rooms', (_req, res) => {
    res.json({ rooms: listRooms() });
  });

  router.post('/rooms', (req, res, next) => {
    try {
      const { name, slug, project_path, plan_markdown } = req.body ?? {};
      const room = createRoom({
        name: typeof name === 'string' ? name : '',
        slug: typeof slug === 'string' ? slug : undefined,
        project_path: typeof project_path === 'string' ? project_path : null,
        plan_markdown:
          typeof plan_markdown === 'string' ? plan_markdown : undefined,
      });
      res.status(201).json({ room });
    } catch (err) {
      next(err);
    }
  });

  router.get('/rooms/:slug', (req, res, next) => {
    try {
      const room = requireRoom(req.params.slug);
      const participants = listParticipants(room.slug);
      res.json({ room, participants });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/rooms/:slug', (req, res, next) => {
    try {
      const { name, project_path } = req.body ?? {};
      const room = updateRoomMetadata(req.params.slug, {
        name: typeof name === 'string' ? name : undefined,
        project_path:
          project_path === null || typeof project_path === 'string'
            ? project_path
            : undefined,
      });
      res.json({ room });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/rooms/:slug', (req, res, next) => {
    try {
      deleteRoom(req.params.slug);
      res.json({ deleted: true, slug: req.params.slug });
    } catch (err) {
      next(err);
    }
  });

  // Messages
  // Keep Mac awake: GET -> { enabled, until }; PUT { enabled, hours? }
  router.get('/away', (_req, res) => {
    res.json(getAway());
  });

  router.put('/away', (req, res, next) => {
    try {
      if (typeof req.body?.enabled !== 'boolean') {
        throw new ValidationError('enabled (boolean) is required.');
      }
      const hours = Number(req.body.hours);
      res.json(setAway(req.body.enabled, Number.isFinite(hours) && hours > 0 ? hours : undefined));
    } catch (err) {
      next(err);
    }
  });

  // Atrium's own agents: who is answering right now, per room
  router.get('/working', (_req, res) => {
    const working = workingAgents();
    const since = Object.fromEntries(Object.keys(working).map((room) => [room, workingSince(room)]));
    res.json({ working, since });
  });

  // Stop a room agent's current turn (a stuck @claude / @antigravity / @codex)
  router.post('/rooms/:slug/agents/:agent/stop', (req, res) => {
    res.json({ stopped: stopRoomAgent(req.params.slug, req.params.agent.trim().toLowerCase()) });
  });

  // Retry on a "couldn't answer" note: the agent kept its place, so its next
  // turn picks up the messages it missed
  router.post('/rooms/:slug/agents/:agent/retry', (req, res) => {
    const ok = retryAgent(req.params.slug, req.params.agent);
    if (!ok) return void res.status(404).json({ error: 'No such room or agent.' });
    res.json({ ok: true });
  });

  router.post('/rooms/:slug/agents/:agent/reset', (req, res, next) => {
    try {
      const room = requireRoom(req.params.slug);
      const agent = req.params.agent.trim().toLowerCase();
      if (!availableAgents().some((a) => a.name === agent)) throw new ValidationError(`Unknown agent: ${agent}`);
      resetSession(room.slug, agent);
      postMessage({
        roomSlug: room.slug,
        senderName: 'atrium',
        senderRole: 'system',
        content: `Fresh conversation for ${agent} in this room. Its next turn starts over, with the recent messages, the plan and the recent-session summary.`,
      });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // Handoffs: agreed next steps from the meeting for desk sessions
  router.get('/rooms/:slug/handoffs', (req, res) => {
    res.json({ handoffs: listHandoffs(req.params.slug) });
  });

  router.post('/rooms/:slug/handoffs', async (req, res, next) => {
    try {
      const { agents, content, message_id, created_by, target_room } = req.body ?? {};
      if (!req.get('Origin')) return void res.status(403).json({ error: 'Hand off only from the Atrium app.' });
      if (!Array.isArray(agents) || agents.length === 0) throw new ValidationError('agents (array) is required.');
      let text = typeof content === 'string' ? content : '';
      const messageId = Number.isInteger(message_id) ? (message_id as number) : null;
      if (!text && messageId !== null) {
        const row = readMessages(req.params.slug, { limit: 1, sinceId: messageId - 1 })[0];
        if (row?.id === messageId) text = row.content;
      }
      if (!text.trim()) throw new ValidationError('content or message_id is required.');
      const made = addHandoffs({
        roomSlug: req.params.slug,
        agents: agents.map(String),
        content: text,
        messageId,
        createdBy: typeof created_by === 'string' && created_by.trim() ? created_by.trim() : 'you',
        // a room without a project folder must name the project room it is for
        targetRoom: resolveTarget(req.params.slug, target_room),
      });
      // the Hand off button is the person's own action, so it counts as Approve
      const sent = [];
      for (const h of made) sent.push(await deliverHandoff(h.id, undefined, onMac(req)));
      res.json({ handoffs: sent });
    } catch (err) {
      next(err);
    }
  });

  router.get('/workers', (_req, res) => {
    res.json({ workers: workerState() });
  });

  router.post('/rooms/:slug/worker/stop', (req, res) => {
    res.json({ stopped: stopWorker(req.params.slug) });
  });

  // Settings > Restart Atrium: rebuild and restart the service, detached so it
  // outlives this process. Running workers end with it.
  router.post('/service/restart', (req, res) => {
    if (!req.get('Origin')) {
      return void res.status(403).json({ error: 'Restart only from the Atrium app.' });
    }
    // launchd sets XPC_SERVICE_NAME; under `npm run dev` / `npm start` there is no service to kick
    if (process.env.XPC_SERVICE_NAME !== 'com.atrium.server') {
      return void res.status(409).json({
        error: 'Atrium is not running as its background service, so it can’t restart itself. Restart it where you started it (npm run dev / npm start), or install the service with npm run service:install.',
      });
    }
    const log = openSync(path.join(REPO_ROOT, 'data', 'restart.log'), 'w');
    try {
      const child = spawn('npm', ['run', 'service:restart'], {
        cwd: REPO_ROOT,
        detached: true,
        stdio: ['ignore', log, log],
        env: { ...process.env, PATH: `/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? '/usr/bin:/bin'}` },
      });
      child.unref();
    } finally {
      closeSync(log); // the child keeps its own copy
    }
    res.json({ restarting: true });
  });

  // Approve: hands the step to that agent's desktop session (worker.ts). Only
  // the person's own Atrium page may do it: the access check has already refused other
  // machines, other Tailscale users and other sites' pages; on top of that it
  // needs the browser's same-origin Origin header, so no agent or MCP tool can.
  router.post('/handoffs/:id/approve', async (req, res) => {
    if (!req.get('Origin')) return void res.status(403).json({ error: 'Hand off only from the Atrium app.' });
    try {
      res.json({ handoff: await deliverHandoff(Number(req.params.id), req.body?.target_room, onMac(req)) });
    } catch (err) {
      res.status(err instanceof ValidationError ? 400 : 409).json({ error: (err as Error).message });
    }
  });

  router.delete('/handoffs/:id', (req, res) => {
    cancelHandoff(Number(req.params.id));
    res.json({ ok: true });
  });

  // Web push: public key, subscribe / unsubscribe, and a test notification
  router.get('/push/key', (_req, res) => {
    res.json({ publicKey: getPushPublicKey(), subscriptions: countSubscriptions() });
  });

  router.post('/push/subscribe', (req, res, next) => {
    try {
      if (!isValidSubscription(req.body)) {
        throw new ValidationError('A push subscription (endpoint, keys.p256dh, keys.auth) is required.');
      }
      addSubscription(req.body, req.get('user-agent'));
      res.json({ ok: true, subscriptions: countSubscriptions() });
    } catch (err) {
      next(err);
    }
  });

  router.delete('/push/subscribe', (req, res) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : '';
    if (endpoint) removeSubscription(endpoint);
    res.json({ ok: true, subscriptions: countSubscriptions() });
  });

  router.post('/push/test', async (_req, res, next) => {
    try {
      const result = await sendToAll({
        title: 'Atrium',
        body: 'Notifications are on. Agent replies will show up here.',
        url: '/',
        tag: 'atrium-test',
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/rooms/:slug/messages', (req, res, next) => {
    try {
      const limit =
        typeof req.query.limit === 'string'
          ? Number.parseInt(req.query.limit, 10)
          : undefined;
      const sinceId =
        typeof req.query.since_id === 'string'
          ? Number.parseInt(req.query.since_id, 10)
          : undefined;

      const beforeId =
        typeof req.query.before_id === 'string'
          ? Number.parseInt(req.query.before_id, 10)
          : undefined;

      const page = readMessagesPage(req.params.slug, { limit, sinceId, beforeId });
      res.json({ room_slug: req.params.slug, messages: page.messages, has_more: page.has_more });
    } catch (err) {
      next(err);
    }
  });

  router.post('/rooms/:slug/messages', (req, res, next) => {
    try {
      const { content, sender_name, sender_role } = req.body ?? {};
      const message = postMessage({
        roomSlug: req.params.slug,
        senderName:
          typeof sender_name === 'string' && sender_name.trim()
            ? sender_name
            : 'you',
        senderRole:
          typeof sender_role === 'string' && sender_role.trim()
            ? sender_role
            : 'human',
        content: typeof content === 'string' ? content : '',
      });
      res.status(201).json({ message });
    } catch (err) {
      next(err);
    }
  });

  // Plan
  router.get('/rooms/:slug/plan', (req, res, next) => {
    try {
      res.json(getPlan(req.params.slug));
    } catch (err) {
      next(err);
    }
  });

  const handleUpdatePlan = (req: Request, res: Response, next: NextFunction) => {
    try {
      const { plan_markdown, updated_by } = req.body ?? {};
      if (typeof plan_markdown !== 'string') {
        throw new ValidationError('plan_markdown must be a string.');
      }
      const updated = updatePlan(
        req.params.slug,
        plan_markdown,
        typeof updated_by === 'string' && updated_by.trim()
          ? updated_by.trim()
          : 'human'
      );
      res.json(updated);
    } catch (err) {
      next(err);
    }
  };

  router.put('/rooms/:slug/plan', handleUpdatePlan);
  router.post('/rooms/:slug/plan', handleUpdatePlan);

  // Publish to Obsidian Vault
  router.post('/rooms/:slug/publish-vault', (req, res, next) => {
    try {
      const room = requireRoom(req.params.slug);
      const { title, filename, content, subfolder, authors } = req.body ?? {};
      if (typeof title !== 'string' || !title.trim()) {
        throw new ValidationError('title is required.');
      }
      if (typeof content !== 'string' || !content.trim()) {
        throw new ValidationError('content is required.');
      }

      const roomContributors = getRoomContributors(room.slug);
      const authorList =
        Array.isArray(authors) && authors.length > 0
          ? authors.filter((a): a is string => typeof a === 'string')
          : roomContributors.length > 0
            ? roomContributors
            : ['you'];

      const published = publishToVault({
        roomSlug: room.slug,
        title,
        filename: typeof filename === 'string' ? filename : undefined,
        content,
        subfolder: typeof subfolder === 'string' ? subfolder : undefined,
        authors: authorList,
      });

      res.status(201).json({
        published: true,
        ...published,
        authors: authorList,
      });
    } catch (err) {
      next(err);
    }
  });

  // Read-only Obsidian Vault endpoints
  router.get('/vault/notes', (req, res, next) => {
    try {
      const subfolder =
        typeof req.query.subfolder === 'string'
          ? req.query.subfolder
          : undefined;
      res.json(listVaultNotes(subfolder));
    } catch (err) {
      next(err);
    }
  });

  router.get('/vault/note', (req, res, next) => {
    try {
      const relPath =
        typeof req.query.path === 'string' ? req.query.path : '';
      res.json(readVaultNote(relPath));
    } catch (err) {
      next(err);
    }
  });

  // Structured JSON error handler
  router.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      if (err instanceof NotFoundError) {
        res.status(404).json({ error: err.message });
        return;
      }
      if (err instanceof ValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      if (err instanceof VaultError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      console.error('[Atrium API] Unhandled error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Internal server error',
      });
    }
  );

  return router;
}
