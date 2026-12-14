import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { atriumEvents } from './events.js';
import type { AtriumSettings } from './types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../..');
export const ENV_FILE_PATH = path.join(REPO_ROOT, '.env');

dotenv.config({ path: ENV_FILE_PATH });

export function expandHomePath(inputPath: string): string {
  const trimmed = inputPath.trim();
  if (!trimmed) return '';
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

let obsidianVaultPath = expandHomePath(process.env.OBSIDIAN_VAULT_PATH ?? '');
let obsidianDefaultSubfolder =
  (process.env.OBSIDIAN_DEFAULT_SUBFOLDER ?? 'Atrium').trim() || 'Atrium';

// What agents call the person using Atrium. "you" (the default) reads as
// "the person" in agent prompts.
let displayName = (process.env.ATRIUM_DISPLAY_NAME ?? '').trim() || 'you';

/** The person's display name, as set in Settings (default "you"). */
export function personName(): string {
  return displayName;
}

/** How agent prompts refer to the person: their name, or "the person" if unset. */
export function personRef(): string {
  return displayName.toLowerCase() === 'you' ? 'the person' : displayName;
}

/** Loopback only, unless ATRIUM_ALLOW_NONLOCAL=1 (see index.ts and access.ts). */
export const ALLOW_NONLOCAL = process.env.ATRIUM_ALLOW_NONLOCAL === '1';
export const SERVER_HOST = (process.env.ATRIUM_HOST ?? '127.0.0.1').trim() || '127.0.0.1';

export const SERVER_PORT = Number.parseInt(process.env.PORT ?? '3333', 10) || 3333;

export const DB_PATH = (() => {
  const raw = (process.env.ATRIUM_DB_PATH ?? './data/atrium.db').trim();
  return path.isAbsolute(raw) ? raw : path.resolve(REPO_ROOT, raw);
})();

function checkDirectoryExists(dirPath: string): boolean {
  if (!dirPath || dirPath === '[YOUR_OBSIDIAN_VAULT_PATH]') return false;
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export function getSettings(): AtriumSettings {
  const configured =
    Boolean(obsidianVaultPath) && obsidianVaultPath !== '[YOUR_OBSIDIAN_VAULT_PATH]';
  return {
    obsidianVaultPath,
    obsidianDefaultSubfolder,
    vaultConfigured: configured,
    vaultExists: configured ? checkDirectoryExists(obsidianVaultPath) : false,
    serverPort: SERVER_PORT,
    displayName,
  };
}

function escapeEnvValue(val: string): string {
  const escaped = val.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

function upsertEnvKeys(filePath: string, updates: Record<string, string>): void {
  let existing = '';
  try {
    existing = fs.readFileSync(filePath, 'utf8');
  } catch {
    existing = '';
  }

  const lines = existing ? existing.split(/\r?\n/) : [];
  const handled = new Set<string>();

  const nextLines = lines.map((line) => {
    const match = line.match(/^\s*([A-Z0-9_]+)\s*=/);
    if (!match) return line;
    const key = match[1];
    if (key && Object.prototype.hasOwnProperty.call(updates, key)) {
      handled.add(key);
      return `${key}=${escapeEnvValue(updates[key])}`;
    }
    return line;
  });

  for (const [key, value] of Object.entries(updates)) {
    if (!handled.has(key)) {
      if (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
        nextLines.splice(nextLines.length - 1, 0, `${key}=${escapeEnvValue(value)}`);
      } else {
        nextLines.push(`${key}=${escapeEnvValue(value)}`);
      }
    }
  }

  const output = nextLines.join('\n').replace(/\n*$/, '\n');
  fs.writeFileSync(filePath, output, 'utf8');
}

export function updateSettings(patch: {
  obsidianVaultPath?: string;
  obsidianDefaultSubfolder?: string;
  displayName?: string;
}): AtriumSettings {
  if (patch.displayName !== undefined) {
    displayName = patch.displayName.trim().slice(0, 40) || 'you';
    process.env.ATRIUM_DISPLAY_NAME = displayName;
  }

  if (patch.obsidianVaultPath !== undefined) {
    obsidianVaultPath = expandHomePath(patch.obsidianVaultPath);
    process.env.OBSIDIAN_VAULT_PATH = obsidianVaultPath;
  }

  if (patch.obsidianDefaultSubfolder !== undefined) {
    const cleaned = patch.obsidianDefaultSubfolder
      .trim()
      .replace(/^[/\\]+|[/\\]+$/g, '');
    obsidianDefaultSubfolder = cleaned || 'Atrium';
    process.env.OBSIDIAN_DEFAULT_SUBFOLDER = obsidianDefaultSubfolder;
  }

  upsertEnvKeys(ENV_FILE_PATH, {
    OBSIDIAN_VAULT_PATH: obsidianVaultPath,
    OBSIDIAN_DEFAULT_SUBFOLDER: obsidianDefaultSubfolder,
    ATRIUM_DISPLAY_NAME: displayName,
  });

  const updated = getSettings();
  atriumEvents.emit('settings:updated', { settings: updated });
  return updated;
}
