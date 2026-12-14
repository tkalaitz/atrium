import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expandHomePath, getSettings } from './config.js';

export interface DiscoveredProject {
  name: string;
  project_path: string;
  sources: Array<'obsidian' | 'git'>;
  kind?: string;
  status?: string;
  already_in_atrium: boolean;
  existing_room_slug: string | null;
}

const HOME_DIR = os.homedir();

/**
 * Resolves a project folder path to its canonical form:
 * 1. Expands `~` and resolves relative segments.
 * 2. Resolves symlinks via `realpathSync` when the path exists on disk.
 * 3. Walks up to the nearest Git repository root (if inside a repo) so
 *    different harnesses opened in subfolders resolve to the same project.
 */
export function canonicalizeProjectPath(rawInput: string): string {
  const expanded = expandHomePath(rawInput);
  if (!expanded) return '';

  let resolved = path.resolve(expanded);
  try {
    const stat = fs.statSync(resolved);
    resolved = fs.realpathSync(resolved);
    if (stat.isFile()) {
      resolved = path.dirname(resolved);
    }
  } catch {
    // Path may not exist yet on this host; keep normalized absolute path
  }

  // Walk upward to find the Git repository root (stop before home dir or root)
  let probe = resolved;
  const realHome = (() => {
    try {
      return fs.realpathSync(HOME_DIR);
    } catch {
      return HOME_DIR;
    }
  })();

  while (true) {
    const gitMarker = path.join(probe, '.git');
    if (fs.existsSync(gitMarker)) {
      return probe;
    }
    const parent = path.dirname(probe);
    if (parent === probe || parent === realHome || probe === realHome) {
      break;
    }
    probe = parent;
  }

  return resolved;
}

export function normalizePathKey(canonicalPath: string): string {
  const trimmed = canonicalPath.replace(/[/\\]+$/, '');
  return process.platform === 'darwin' || process.platform === 'win32'
    ? trimmed.toLowerCase()
    : trimmed;
}

function parseSimpleFrontmatter(markdown: string): Record<string, string> {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match?.[1]) return {};

  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kv?.[1]) continue;
    const key = kv[1].trim();
    let val = (kv[2] ?? '').trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    fields[key] = val;
  }
  return fields;
}

function discoverFromObsidianWorkProjects(): Array<{
  name: string;
  project_path: string;
  kind?: string;
  status?: string;
}> {
  // Opt-in: set ATRIUM_OBSIDIAN_PROJECTS_DIR to a folder inside the vault
  // (e.g. "Work/Projects") whose notes carry a `folder:` frontmatter field.
  const sub = (process.env.ATRIUM_OBSIDIAN_PROJECTS_DIR ?? '').trim().replace(/^[/\\]+|[/\\]+$/g, '');
  if (!sub) return [];
  const settings = getSettings();
  if (!settings.vaultConfigured || !settings.vaultExists) return [];

  const projectsDir = path.resolve(settings.obsidianVaultPath, sub);
  if (!projectsDir.startsWith(path.resolve(settings.obsidianVaultPath) + path.sep)) return [];
  if (!fs.existsSync(projectsDir)) return [];

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(projectsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const results: Array<{
    name: string;
    project_path: string;
    kind?: string;
    status?: string;
  }> = [];

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue;
    const fullPath = path.join(projectsDir, entry.name);
    try {
      const content = fs.readFileSync(fullPath, 'utf8');
      const fm = parseSimpleFrontmatter(content);
      const rawFolder = (fm.folder ?? '').trim();
      if (!rawFolder) continue;

      const canonical = canonicalizeProjectPath(rawFolder);
      if (!canonical) continue;

      const headingMatch = content.match(/^#\s+(.+)$/m);
      const name =
        headingMatch?.[1]?.trim() || entry.name.replace(/\.md$/i, '');

      results.push({
        name,
        project_path: canonical,
        kind: fm.kind || undefined,
        status: fm.status || undefined,
      });
    } catch {
      // Skip unreadable note
    }
  }

  return results;
}

function discoverGitReposInDirectory(
  scanRoot: string,
  maxDepth = 2
): Array<{ name: string; project_path: string }> {
  const expanded = expandHomePath(scanRoot);
  if (!expanded || !fs.existsSync(expanded)) return [];

  let realRoot: string;
  try {
    const stat = fs.statSync(expanded);
    if (!stat.isDirectory()) return [];
    realRoot = fs.realpathSync(expanded);
  } catch {
    return [];
  }

  const found: Array<{ name: string; project_path: string }> = [];
  const skipNames = new Set([
    'node_modules',
    '.git',
    'dist',
    'build',
    'vendor',
    '.venv',
    'venv',
    'Library',
  ]);

  function walk(dir: string, depth: number): void {
    if (depth > maxDepth || found.length >= 200) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.') || skipNames.has(entry.name)) continue;

      const full = path.join(dir, entry.name);
      if (fs.existsSync(path.join(full, '.git'))) {
        const canonical = canonicalizeProjectPath(full);
        found.push({
          name: path.basename(canonical),
          project_path: canonical,
        });
        // Do not descend into subdirectories of a discovered Git repo
        continue;
      }

      if (depth < maxDepth) {
        walk(full, depth + 1);
      }
    }
  }

  walk(realRoot, 1);
  return found;
}

export function discoverProjects(
  existingRooms: Array<{ slug: string; project_path: string | null }>,
  scanRootInput?: string
): {
  scan_root: string;
  scan_root_exists: boolean;
  obsidian_projects_count: number;
  projects: DiscoveredProject[];
} {
  const scanRoot = expandHomePath(
    scanRootInput?.trim() || path.join(HOME_DIR, 'Developer')
  );
  const scanRootExists = (() => {
    try {
      return fs.statSync(scanRoot).isDirectory();
    } catch {
      return false;
    }
  })();

  const existingByKey = new Map<string, string>();
  for (const room of existingRooms) {
    if (!room.project_path) continue;
    const key = normalizePathKey(canonicalizeProjectPath(room.project_path));
    if (key) existingByKey.set(key, room.slug);
  }

  const merged = new Map<string, DiscoveredProject>();

  const obsidianProjects = discoverFromObsidianWorkProjects();
  for (const item of obsidianProjects) {
    const key = normalizePathKey(item.project_path);
    const existingSlug = existingByKey.get(key) ?? null;
    merged.set(key, {
      name: item.name,
      project_path: item.project_path,
      sources: ['obsidian'],
      kind: item.kind,
      status: item.status,
      already_in_atrium: Boolean(existingSlug),
      existing_room_slug: existingSlug,
    });
  }

  const gitRepos = scanRootExists ? discoverGitReposInDirectory(scanRoot, 2) : [];
  for (const repo of gitRepos) {
    const key = normalizePathKey(repo.project_path);
    const existing = merged.get(key);
    if (existing) {
      if (!existing.sources.includes('git')) {
        existing.sources.push('git');
      }
    } else {
      const existingSlug = existingByKey.get(key) ?? null;
      merged.set(key, {
        name: repo.name,
        project_path: repo.project_path,
        sources: ['git'],
        already_in_atrium: Boolean(existingSlug),
        existing_room_slug: existingSlug,
      });
    }
  }

  const projects = Array.from(merged.values()).sort((a, b) => {
    if (a.already_in_atrium !== b.already_in_atrium) {
      return a.already_in_atrium ? 1 : -1;
    }
    const aObs = a.sources.includes('obsidian');
    const bObs = b.sources.includes('obsidian');
    if (aObs !== bObs) return aObs ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    scan_root: scanRoot,
    scan_root_exists: scanRootExists,
    obsidian_projects_count: obsidianProjects.length,
    projects,
  };
}
