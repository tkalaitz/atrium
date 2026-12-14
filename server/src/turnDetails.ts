import path from 'node:path';
import type { TurnDetails, TurnStep } from './types.js';

/*
 * What a room agent did for one answer, shown under "details" on its message:
 * what Atrium gave it, and each tool step (files read, searches), taken from
 * the CLI's stream-json output. Short on purpose: no file contents, no results.
 */

const MAX_STEPS = 30;
const MAX_DETAIL = 140;

function clip(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > MAX_DETAIL ? `${t.slice(0, MAX_DETAIL - 1)}…` : t;
}

/** A path inside the project folder is shown relative to it. */
function shortPath(p: string, cwd: string): string {
  const clean = p.replace(/^file:\/\//, '');
  const rel = path.relative(cwd, clean);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : clean.replace(/^\/Users\/[^/]+/, '~');
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function describe(tool: string, input: Record<string, unknown>, cwd: string): string {
  const file = str(input.file_path) || str(input.Path) || str(input.path) || str(input.AbsolutePath);
  switch (tool) {
    case 'Read':
    case 'read_file':
    case 'view_file':
      return file ? shortPath(file, cwd) : '';
    case 'Grep':
    case 'grep_search':
      return [str(input.pattern) || str(input.Query) || str(input.query), file ? `in ${shortPath(file, cwd)}` : '']
        .filter(Boolean)
        .join(' ');
    case 'Glob':
    case 'find_by_name':
      return str(input.pattern) || str(input.Pattern);
    case 'WebSearch':
    case 'search_web':
      return str(input.query) || str(input.Query);
    case 'run_command':
    case 'Bash':
      return str(input.command) || str(input.CommandLine);
    default: {
      if (file) return shortPath(file, cwd);
      const first = Object.values(input).find((v) => typeof v === 'string');
      return typeof first === 'string' ? first : '';
    }
  }
}

function label(tool: string): string {
  const names: Record<string, string> = {
    Read: 'read',
    read_file: 'read',
    view_file: 'read',
    Grep: 'searched files',
    grep_search: 'searched files',
    Glob: 'listed',
    find_by_name: 'listed',
    WebSearch: 'web search',
    search_web: 'web search',
    run_command: 'command',
    Bash: 'command',
    list_dir: 'listed',
  };
  return names[tool] ?? tool;
}

function step(tool: string, input: Record<string, unknown>, cwd: string): TurnStep {
  return { tool: label(tool), detail: clip(describe(tool, input, cwd)), ok: true };
}

/** Steps from Claude Code's stream-json lines. */
export function claudeSteps(lines: unknown[], cwd: string): TurnStep[] {
  const byId = new Map<string, TurnStep>();
  const steps: TurnStep[] = [];
  for (const ev of lines as Array<Record<string, any>>) {
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (ev.type === 'assistant' && block?.type === 'tool_use') {
        const s = step(String(block.name), (block.input ?? {}) as Record<string, unknown>, cwd);
        steps.push(s);
        if (typeof block.id === 'string') byId.set(block.id, s);
      } else if (ev.type === 'user' && block?.type === 'tool_result' && block.is_error) {
        const s = byId.get(String(block.tool_use_id));
        if (s) s.ok = false;
      }
    }
  }
  return steps.slice(-MAX_STEPS);
}

/** Steps from Antigravity's stream-json lines (tool steps that finished or failed). */
export function antigravitySteps(lines: unknown[], cwd: string): TurnStep[] {
  const steps: TurnStep[] = [];
  for (const ev of lines as Array<Record<string, any>>) {
    const u = ev?.step_update;
    if (!u || u.step_type !== 'tool' || (u.state !== 'DONE' && u.state !== 'ERROR')) continue;
    const s = step(String(u.tool_name ?? u.tool_info?.name ?? 'tool'), (u.tool_info?.parameters ?? {}) as Record<string, unknown>, cwd);
    s.ok = u.state === 'DONE';
    steps.push(s);
  }
  return steps.slice(-MAX_STEPS);
}

/** Steps from `codex exec --json` lines (finished commands, searches, file changes). */
export function codexSteps(lines: unknown[], cwd: string): TurnStep[] {
  const steps: TurnStep[] = [];
  for (const ev of lines as Array<Record<string, any>>) {
    if (ev?.type !== 'item.completed') continue;
    const item = ev.item ?? {};
    let s: TurnStep | null = null;
    if (item.type === 'command_execution') {
      // codex wraps commands as: /bin/zsh -lc "<command>"
      const cmd = str(item.command).replace(/^\S*sh -l?c (["'])([\s\S]*)\1$/, '$2');
      s = { tool: 'command', detail: clip(cmd), ok: item.exit_code === 0 };
    } else if (item.type === 'web_search') {
      s = step('WebSearch', { query: str(item.query) }, cwd);
    } else if (item.type === 'mcp_tool_call') {
      s = { tool: str(item.tool) || 'tool', detail: clip(str(item.server)), ok: item.status !== 'failed' };
    } else if (item.type === 'file_change' && Array.isArray(item.changes)) {
      s = { tool: 'edited', detail: clip(item.changes.map((c: any) => shortPath(str(c?.path), cwd)).join(', ')), ok: item.status !== 'failed' };
    }
    if (s) steps.push(s);
  }
  return steps.slice(-MAX_STEPS);
}

/** Every JSON line of a stream-json output. */
export function jsonLines(stdout: string): unknown[] {
  const out: unknown[] = [];
  for (const line of stdout.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('{')) continue;
    try {
      out.push(JSON.parse(t));
    } catch {
      // partial or not JSON
    }
  }
  return out;
}

export function makeDetails(context: string[], steps: TurnStep[], seconds: number): TurnDetails {
  return { context, steps, seconds: Math.round(seconds) };
}
