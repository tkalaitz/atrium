import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'node:test';
import { decideAccess } from '../src/access.js';

function req(headers: Record<string, string>, remoteAddress = '127.0.0.1'): IncomingMessage {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { headers: lower, socket: { remoteAddress } } as unknown as IncomingMessage;
}

test('local requests without Origin pass (MCP clients, curl)', () => {
  assert.equal(decideAccess(req({ Host: 'localhost:3333' })).allowed, true);
  assert.equal(decideAccess(req({ Host: '127.0.0.1:3333' })).allowed, true);
  assert.equal(decideAccess(req({ Host: '[::1]:3333' }, '::1')).allowed, true);
});

test('the app itself (same-origin) passes', () => {
  assert.equal(decideAccess(req({ Host: 'localhost:3333', Origin: 'http://localhost:3333' })).allowed, true);
});

test('DNS rebinding: a foreign Host on loopback is refused', () => {
  const d = decideAccess(req({ Host: 'evil.example:3333', Origin: 'http://evil.example:3333' }));
  assert.equal(d.allowed, false);
  assert.match(d.reason, /non-local Host/);
  assert.equal(decideAccess(req({ Host: 'evil.example:3333' })).allowed, false);
});

test('other sites are refused, also on another local port', () => {
  assert.equal(decideAccess(req({ Host: 'localhost:3333', Origin: 'https://evil.example' })).allowed, false);
  // Vite's port is trusted only outside production
  assert.equal(decideAccess(req({ Host: 'localhost:3333', Origin: 'http://localhost:5173' })).allowed, false);
  assert.equal(decideAccess(req({ Host: 'localhost:3333', Origin: 'null' })).allowed, false);
});

test('other machines are refused', () => {
  assert.equal(decideAccess(req({ Host: 'localhost:3333' }, '192.168.1.20')).allowed, false);
});

test('Tailscale: only allowed logins get in', () => {
  const ts = { Host: 'mac.tail1234.ts.net', 'X-Forwarded-For': '100.64.0.2' };
  assert.equal(decideAccess(req({ ...ts, 'Tailscale-User-Login': 'me@example.com' })).allowed, true);
  assert.equal(decideAccess(req({ ...ts, 'Tailscale-User-Login': 'someone@else.com' })).allowed, false);
  assert.equal(decideAccess(req(ts)).allowed, false);
  assert.equal(
    decideAccess(req({ ...ts, 'Tailscale-User-Login': 'me@example.com', Origin: 'https://evil.example' })).allowed,
    false,
  );
});
