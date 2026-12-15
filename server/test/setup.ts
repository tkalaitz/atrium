// Runs before the tests: keep them off the real database and settings.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(tmpdir(), 'atrium-test-'));
process.env.ATRIUM_DB_PATH = path.join(dir, 'atrium.db');
process.env.ATRIUM_ALLOWED_TAILSCALE_LOGINS = 'me@example.com';
process.env.ATRIUM_ALLOW_NONLOCAL = '0';
process.env.NODE_ENV = 'production';
