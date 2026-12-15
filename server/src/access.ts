import type { IncomingMessage } from 'node:http';
import type { NextFunction, Request, Response } from 'express';
import { ALLOW_NONLOCAL } from './config.js';

/*
 * Who may use Atrium.
 *
 * The server listens on 127.0.0.1 only (index.ts refuses other addresses
 * unless ATRIUM_ALLOW_NONLOCAL=1), so every request comes either from a
 * process on this Mac or through `tailscale serve`, which proxies tailnet
 * requests to localhost and adds the caller's identity in `Tailscale-User-Login`
 * (Tailscale sets these headers itself and drops any the client sent).
 *
 * - No proxy headers: a local process. Allowed.
 * - Came through a proxy: allowed only if `Tailscale-User-Login` is in
 *   ATRIUM_ALLOWED_TAILSCALE_LOGINS (comma-separated). Everything else,
 *   including tagged devices with no user login, is refused.
 * - Browsers: a request carrying an Origin from another site is refused, so a
 *   web page open on this Mac or the phone can't drive Atrium's API (post,
 *   approve, run a worker). Requests with no Origin (MCP clients, hooks, curl)
 *   are not browsers and pass. The Vite dev server (port 5173) is allowed.
 */

const DEV_ORIGIN_HOSTS = new Set(['localhost:5173', '127.0.0.1:5173']);
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);

function hostnameOf(rawHost: string): string {
  if (!rawHost) return '';
  try {
    return new URL(`http://${rawHost}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isDevOriginAllowed(host: string): boolean {
  return process.env.NODE_ENV !== 'production' && DEV_ORIGIN_HOSTS.has(host);
}

function originAllowed(req: IncomingMessage, proxied: boolean): boolean {
  const origin = header(req, 'Origin');
  if (!origin) return true;
  let host: string;
  let hostname: string;
  try {
    const parsed = new URL(origin);
    host = parsed.host.toLowerCase();
    hostname = parsed.hostname.toLowerCase();
  } catch {
    return false;
  }
  const own = [header(req, 'Host'), header(req, 'X-Forwarded-Host')].map((h) => h.toLowerCase()).filter(Boolean);
  if (!proxied && !ALLOW_NONLOCAL) {
    return (LOCAL_HOSTNAMES.has(hostname) && own.includes(host)) || isDevOriginAllowed(host);
  }
  return own.includes(host) || isDevOriginAllowed(host);
}

function allowedLogins(): Set<string> {
  return new Set(
    (process.env.ATRIUM_ALLOWED_TAILSCALE_LOGINS ?? '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name.toLowerCase()];
  return (Array.isArray(v) ? v[0] : v ?? '').trim();
}

function isLoopback(addr: string | undefined): boolean {
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export interface AccessDecision {
  allowed: boolean;
  reason: string;
}

export function decideAccess(req: IncomingMessage): AccessDecision {
  if (!isLoopback(req.socket.remoteAddress) && !ALLOW_NONLOCAL) {
    return { allowed: false, reason: 'not from this machine' };
  }
  const login = header(req, 'Tailscale-User-Login').toLowerCase();
  const proxied =
    Boolean(login) ||
    Boolean(header(req, 'X-Forwarded-For')) ||
    Boolean(header(req, 'Forwarded')) ||
    Boolean(header(req, 'Tailscale-Headers-Info'));

  if (!proxied && !ALLOW_NONLOCAL) {
    const reqHost = header(req, 'Host');
    if (!LOCAL_HOSTNAMES.has(hostnameOf(reqHost))) {
      return { allowed: false, reason: `non-local Host header ${reqHost || '(empty)'}` };
    }
  }
  if (!originAllowed(req, proxied)) {
    return { allowed: false, reason: `cross-site request from ${header(req, 'Origin')}` };
  }

  if (!proxied) return { allowed: true, reason: 'local' };
  if (login && allowedLogins().has(login)) {
    return { allowed: true, reason: `tailscale:${login}` };
  }
  return {
    allowed: false,
    reason: login ? `tailscale user ${login} is not allowed` : 'proxied request without a Tailscale identity',
  };
}

export function accessMiddleware(req: Request, res: Response, next: NextFunction): void {
  const decision = decideAccess(req);
  if (decision.allowed) {
    next();
    return;
  }
  console.warn(`[Atrium access] refused ${req.method} ${req.path}: ${decision.reason}`);
  res.status(403).type('text/plain').send('Atrium: access denied.');
}
