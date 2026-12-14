import fs from 'node:fs';
import path from 'node:path';
import { getSettings } from './config.js';
import type { VaultNoteSummary } from './types.js';

export class VaultError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'VaultError';
    this.statusCode = statusCode;
  }
}

function getValidatedVaultRoot(): string {
  const { obsidianVaultPath, vaultConfigured, vaultExists } = getSettings();
  if (!vaultConfigured) {
    throw new VaultError(
      'OBSIDIAN_VAULT_PATH is not configured. Set it in .env or in Atrium Settings.',
      400
    );
  }
  if (!vaultExists) {
    throw new VaultError(
      `Configured Obsidian Vault directory does not exist: ${obsidianVaultPath}`,
      400
    );
  }
  return fs.realpathSync(obsidianVaultPath);
}

/**
 * Resolves a relative path strictly inside the Obsidian Vault root.
 * Guards against `..` traversal, null bytes, absolute path injection, and symlink escapes.
 */
export function resolveStrictlyInsideVault(
  vaultRealRoot: string,
  relativeInput: string
): string {
  if (relativeInput.includes('\0')) {
    throw new VaultError('Invalid path: null byte detected.', 400);
  }

  const normalizedRel = relativeInput.replace(/\\/g, '/').trim();
  if (path.isAbsolute(normalizedRel) || normalizedRel.startsWith('/')) {
    throw new VaultError('Path must be relative to OBSIDIAN_VAULT_PATH.', 400);
  }

  const candidate = path.resolve(vaultRealRoot, normalizedRel);
  const relFromRoot = path.relative(vaultRealRoot, candidate);

  if (relFromRoot.startsWith('..') || path.isAbsolute(relFromRoot)) {
    throw new VaultError('Path traversal outside OBSIDIAN_VAULT_PATH is forbidden.', 403);
  }

  // Walk up to the nearest existing ancestor to verify no symlink escapes the vault
  let probe = candidate;
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }

  const realAncestor = fs.realpathSync(probe);
  const ancestorRel = path.relative(vaultRealRoot, realAncestor);
  if (ancestorRel.startsWith('..') || path.isAbsolute(ancestorRel)) {
    throw new VaultError('Symlink escape outside OBSIDIAN_VAULT_PATH is forbidden.', 403);
  }

  return candidate;
}

export function sanitizeNoteFilename(rawName: string): string {
  const withoutExt = rawName.trim().replace(/\.md$/i, '');
  const cleaned = withoutExt
    .replace(/[/\\:*?"<>|\0]/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 120);

  if (!cleaned) {
    return `atrium-note-${new Date().toISOString().slice(0, 10)}.md`;
  }
  return `${cleaned}.md`;
}

function yamlQuote(value: string): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r?\n/g, ' ');
  return `"${escaped}"`;
}

export function buildYamlFrontmatter(meta: {
  title: string;
  room: string;
  date: string;
  authors: string[];
}): string {
  const uniqueAuthors = Array.from(
    new Set(meta.authors.map((a) => a.trim()).filter(Boolean))
  );
  const authorLines =
    uniqueAuthors.length > 0
      ? uniqueAuthors.map((author) => `  - ${yamlQuote(author)}`).join('\n')
      : `  - "atrium"`;

  return [
    '---',
    `title: ${yamlQuote(meta.title)}`,
    `room: ${yamlQuote(meta.room)}`,
    `date: ${yamlQuote(meta.date)}`,
    'authors:',
    authorLines,
    '---',
    '',
  ].join('\n');
}

export function listVaultNotes(subfolder?: string, maxResults = 250): {
  vault_path: string;
  subfolder: string;
  notes: VaultNoteSummary[];
} {
  const vaultRoot = getValidatedVaultRoot();
  const cleanSub = (subfolder ?? '').trim().replace(/^[/\\]+|[/\\]+$/g, '');
  const targetDir = cleanSub
    ? resolveStrictlyInsideVault(vaultRoot, cleanSub)
    : vaultRoot;

  if (!fs.existsSync(targetDir)) {
    return { vault_path: vaultRoot, subfolder: cleanSub, notes: [] };
  }

  const stat = fs.statSync(targetDir);
  if (!stat.isDirectory()) {
    throw new VaultError(`Vault subfolder is not a directory: ${cleanSub}`, 400);
  }

  const collected: VaultNoteSummary[] = [];
  const ignoredDirs = new Set(['.obsidian', '.git', '.trash', 'node_modules']);

  function walk(currentDir: string, depth: number): void {
    if (depth > 8 || collected.length >= maxResults * 3) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        if (ignoredDirs.has(entry.name)) continue;
        continue;
      }
      if (ignoredDirs.has(entry.name)) continue;

      const fullPath = path.join(currentDir, entry.name);
      // Skip symlinks that point outside the vault
      try {
        const realEntry = fs.realpathSync(fullPath);
        const relCheck = path.relative(vaultRoot, realEntry);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
          continue;
        }
      } catch {
        continue;
      }

      if (entry.isDirectory()) {
        walk(fullPath, depth + 1);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        try {
          const fileStat = fs.statSync(fullPath);
          const relPath = path.relative(vaultRoot, fullPath).split(path.sep).join('/');
          const dirPart = path.dirname(relPath);
          collected.push({
            relative_path: relPath,
            name: entry.name.replace(/\.md$/i, ''),
            subfolder: dirPart === '.' ? '' : dirPart,
            size_bytes: fileStat.size,
            updated_at: fileStat.mtime.toISOString(),
          });
        } catch {
          // Ignore unreadable files
        }
      }
    }
  }

  walk(targetDir, 0);

  collected.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  return {
    vault_path: vaultRoot,
    subfolder: cleanSub,
    notes: collected.slice(0, maxResults),
  };
}

export function readVaultNote(relativePath: string): {
  relative_path: string;
  content: string;
  updated_at: string;
  size_bytes: number;
} {
  if (!relativePath || !relativePath.trim()) {
    throw new VaultError('relative_path is required.', 400);
  }

  const vaultRoot = getValidatedVaultRoot();
  const normalized = relativePath.trim().endsWith('.md')
    ? relativePath.trim()
    : `${relativePath.trim()}.md`;

  const resolved = resolveStrictlyInsideVault(vaultRoot, normalized);
  if (!fs.existsSync(resolved)) {
    throw new VaultError(`Note not found in vault: ${normalized}`, 404);
  }

  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new VaultError(`Target path is not a file: ${normalized}`, 400);
  }

  const content = fs.readFileSync(resolved, 'utf8');
  const cleanRel = path.relative(vaultRoot, resolved).split(path.sep).join('/');

  return {
    relative_path: cleanRel,
    content,
    updated_at: stat.mtime.toISOString(),
    size_bytes: stat.size,
  };
}

export function publishToVault(params: {
  roomSlug: string;
  title: string;
  filename?: string;
  content: string;
  subfolder?: string;
  authors: string[];
}): {
  relative_path: string;
  absolute_path: string;
  subfolder: string;
  title: string;
} {
  const vaultRoot = getValidatedVaultRoot();
  const settings = getSettings();

  const rawSubfolder =
    params.subfolder !== undefined
      ? params.subfolder.trim()
      : settings.obsidianDefaultSubfolder;
  const cleanSubfolder = rawSubfolder.replace(/^[/\\]+|[/\\]+$/g, '');

  const safeFile = sanitizeNoteFilename(params.filename || params.title);
  const relativeTarget = cleanSubfolder ? `${cleanSubfolder}/${safeFile}` : safeFile;

  const targetPath = resolveStrictlyInsideVault(vaultRoot, relativeTarget);
  const targetDir = path.dirname(targetPath);

  fs.mkdirSync(targetDir, { recursive: true });
  // Re-verify after directory creation
  resolveStrictlyInsideVault(vaultRoot, relativeTarget);

  const today = new Date().toISOString().slice(0, 10);
  const frontmatter = buildYamlFrontmatter({
    title: params.title.trim() || safeFile.replace(/\.md$/i, ''),
    room: params.roomSlug,
    date: today,
    authors: params.authors,
  });

  // Strip any existing leading YAML frontmatter if content already had one only when user didn't write custom body
  const cleanBody = params.content.replace(/^\r?\n+/, '').trimEnd();
  const fullMarkdown = `${frontmatter}\n${cleanBody}\n`;

  fs.writeFileSync(targetPath, fullMarkdown, 'utf8');

  const finalRel = path.relative(vaultRoot, targetPath).split(path.sep).join('/');
  return {
    relative_path: finalRel,
    absolute_path: targetPath,
    subfolder: cleanSubfolder,
    title: params.title.trim() || safeFile.replace(/\.md$/i, ''),
  };
}
