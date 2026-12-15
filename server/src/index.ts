import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import { accessMiddleware } from './access.js';
import { recoverWorkers } from './worker.js';
import { createApiRouter } from './api.js';
import { ALLOW_NONLOCAL, REPO_ROOT, SERVER_HOST, SERVER_PORT, getSettings } from './config.js';
import { renderConnectGuide } from './connect.js';
import { createMcpRouter } from './mcp.js';
import { registerAgentRunner } from './runner.js';
import { registerHandoffs } from './handoffs.js';
import { restoreAway } from './away.js';
import { registerPushNotifications } from './push.js';
import { attachWebSocketHub } from './ws.js';

const app = express();

// First: only this Mac and allowed Tailscale identities get in (see access.ts)
app.use(accessMiddleware);

app.use((_req, res, next) => {
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
  );
  next();
});

app.use(
  cors({
    origin:
      process.env.NODE_ENV === 'production'
        ? false
        : ['http://localhost:5173', 'http://127.0.0.1:5173'],
    exposedHeaders: ['mcp-session-id'],
  })
);
app.use(express.json({ limit: '2mb' }));

registerAgentRunner();
registerHandoffs();
recoverWorkers();
restoreAway();
registerPushNotifications();

// Setup guide any coding agent can read to connect itself (see Settings)
app.get(['/connect', '/connect.md'], (_req, res) => {
  res.type('text/markdown; charset=utf-8').send(renderConnectGuide());
});

app.use('/api', createApiRouter());
app.use('/mcp', createMcpRouter());

// Serve built frontend statically if web/dist exists (for production or direct port access)
const webDistDir = path.join(REPO_ROOT, 'web', 'dist');
if (fs.existsSync(webDistDir)) {
  // index.html must be re-checked on every load so updates show up at once;
  // hashed files under /assets never change, so they can be cached for good.
  app.use(
    express.static(webDistDir, {
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        }
      },
    })
  );
  app.get('*', (req, res, next) => {
    if (
      req.path.startsWith('/api') ||
      req.path.startsWith('/mcp') ||
      req.path.startsWith('/ws') ||
      req.path.startsWith('/assets/')
    ) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.sendFile(path.join(webDistDir, 'index.html'));
  });
}

const httpServer = createServer(app);
attachWebSocketHub(httpServer);

// Localhost only: Atrium has no login and its messages can drive agents that
// edit files and run commands, so it must not be reachable from the network.
// Remote access goes through a gated proxy (tailscale serve), never a direct
// bind. Binding anything else needs ATRIUM_ALLOW_NONLOCAL=1.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
if (!LOOPBACK_HOSTS.has(SERVER_HOST.toLowerCase()) && !ALLOW_NONLOCAL) {
  console.error(
    `[Atrium] Refusing to listen on ${SERVER_HOST}: Atrium has no login and runs agents that can edit files and run commands. ` +
      'Use 127.0.0.1 with `tailscale serve` for remote access. To bind anyway, set ATRIUM_ALLOW_NONLOCAL=1 (read the README first).'
  );
  process.exit(1);
}
if (ALLOW_NONLOCAL) {
  console.warn(
    '[Atrium] WARNING: ATRIUM_ALLOW_NONLOCAL=1. Requests from other machines are accepted. Anyone who can reach this port can run agents on this Mac.'
  );
}

httpServer.listen(SERVER_PORT, SERVER_HOST, () => {
  const settings = getSettings();
  console.log(
    `[Atrium] Server listening on http://${SERVER_HOST}:${SERVER_PORT} (MCP: /mcp, REST: /api, WS: /ws)`
  );
  console.log(
    `[Atrium] Obsidian Vault: ${settings.vaultConfigured ? settings.obsidianVaultPath : 'not configured'} (${settings.vaultExists ? 'connected' : 'path not found'})`
  );
});
