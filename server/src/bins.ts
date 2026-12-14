import { accessSync, constants } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/*
 * Finding the agent CLIs (claude, agy, codex). The server often runs under launchd,
 * whose PATH is minimal, so look in this order:
 *   1. ATRIUM_CLAUDE_BIN / ATRIUM_AGY_BIN / ATRIUM_CODEX_BIN, if set
 *   2. every folder on the server's PATH
 *   3. the usual install folders (~/.local/bin, Homebrew, /usr/local/bin)
 *   4. codex only: the copy bundled in the ChatGPT or Codex app
 * Looked up on each call, so installing a CLI needs no restart.
 */

const HOME = homedir();
const FALLBACK_DIRS = [
  path.join(HOME, '.local/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
];

function searchDirs(): string[] {
  const fromPath = (process.env.PATH ?? '').split(':').filter(Boolean);
  return [...new Set([...fromPath, ...FALLBACK_DIRS])];
}

/** PATH for child processes: the server's PATH plus the usual install folders. */
export function childPath(): string {
  return searchDirs().join(':');
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Absolute path of a CLI, or null if it can't be found. */
export type AgentCli = 'claude' | 'agy' | 'codex';

const OVERRIDE_ENV: Record<AgentCli, string> = {
  claude: 'ATRIUM_CLAUDE_BIN',
  agy: 'ATRIUM_AGY_BIN',
  codex: 'ATRIUM_CODEX_BIN',
};

// The ChatGPT and Codex apps ship their own signed-in codex CLI
const APP_BINS: Partial<Record<AgentCli, string[]>> = {
  codex: ['ChatGPT.app', 'Codex.app'].flatMap((app) =>
    ['/Applications', path.join(HOME, 'Applications')].map((dir) =>
      path.join(dir, app, 'Contents/Resources/codex-cli/bin/codex'),
    ),
  ),
};

/** Absolute path of a CLI, or null if it can't be found. */
export function findBin(name: AgentCli): string | null {
  const override = process.env[OVERRIDE_ENV[name]]?.trim();
  if (override) return executable(override) ? override : null;
  for (const dir of searchDirs()) {
    const file = path.join(dir, name);
    if (executable(file)) return file;
  }
  return APP_BINS[name]?.find(executable) ?? null;
}
