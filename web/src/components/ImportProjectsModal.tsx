import React, { useEffect, useState } from 'react';
import {
  Check,
  FolderDown,
  FolderGit2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type { DiscoveredProject, Room } from '../types';

interface ImportProjectsModalProps {
  open: boolean;
  onClose: () => void;
  onImported: (rooms: Room[]) => void;
}

export function ImportProjectsModal({
  open,
  onClose,
  onImported,
}: ImportProjectsModalProps) {
  const [scanRoot, setScanRoot] = useState('~/Developer');
  const [resolvedRoot, setResolvedRoot] = useState('');
  const [projects, setProjects] = useState<DiscoveredProject[]>([]);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runScan = async (rootOverride?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.discoverProjects(rootOverride ?? scanRoot);
      setResolvedRoot(res.scan_root);
      setProjects(res.projects);
      setSelectedPaths(new Set());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to discover local projects'
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setFilter('');
      void runScan(scanRoot);
    }
  }, [open]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    if (open) {
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }
  }, [open, onClose]);

  const dialogRef = useDialogFocus<HTMLDivElement>(open);

  if (!open) return null;

  const toggleSelect = (projectPath: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(projectPath)) {
        next.delete(projectPath);
      } else {
        next.add(projectPath);
      }
      return next;
    });
  };

  const handleImport = async () => {
    const toImport = projects
      .filter((p) => selectedPaths.has(p.project_path))
      .map((p) => ({ name: p.name, project_path: p.project_path }));
    if (toImport.length === 0 || importing) return;

    setImporting(true);
    setError(null);
    try {
      const res = await api.importProjects(toImport);
      onImported(res.rooms);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  const handleScanSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runScan(scanRoot);
  };

  const q = filter.trim().toLowerCase();
  const filteredProjects = projects.filter(
    (p) =>
      !q ||
      p.name.toLowerCase().includes(q) ||
      p.project_path.toLowerCase().includes(q)
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-projects-title"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="flex max-h-[85dvh] w-full max-w-xl flex-col overflow-hidden rounded-xl"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-strong)',
          boxShadow: '0 18px 40px -12px rgba(0, 0, 0, 0.32)',
        }}
      >
        <div
          className="flex items-center justify-between px-4 py-3"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <div className="flex items-center gap-2">
            <FolderDown className="h-4 w-4" strokeWidth={1.75} />
            <h2 id="import-projects-title" className="text-sm font-semibold">
              Import Local Projects
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="Close modal"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="p-4 space-y-3" style={{ borderBottom: '1px solid var(--border-subtle)' }}>
          <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            Discovers local Git repositories (and, if{' '}
            <code className="font-mono">ATRIUM_OBSIDIAN_PROJECTS_DIR</code> is set, Obsidian project
            notes), deduplicated by canonical folder path so Claude Code,
            Antigravity, and other harnesses join the same room automatically.
          </p>

          <form onSubmit={handleScanSubmit} className="flex items-center gap-2">
            <label htmlFor="scan-root-input" className="sr-only">
              Local projects folder to scan
            </label>
            <input
              id="scan-root-input"
              type="text"
              value={scanRoot}
              onChange={(e) => setScanRoot(e.target.value)}
              placeholder="~/Developer"
              className="min-w-0 flex-1 rounded-md px-2.5 py-1.5 font-mono text-xs"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
            <button
              type="submit"
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              style={{
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                strokeWidth={1.75}
              />
              <span>Scan</span>
            </button>
          </form>

          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5"
              style={{ color: 'var(--text-muted)' }}
              strokeWidth={1.75}
            />
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter projects..."
              className="w-full rounded-md pl-8 pr-2.5 py-1.5 text-xs placeholder:text-[var(--text-muted)]"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {error && (
            <p className="text-xs text-red-600 dark:text-red-400">{error}</p>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-3">
          {loading ? (
            <p className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              Scanning {resolvedRoot || scanRoot}...
            </p>
          ) : filteredProjects.length === 0 ? (
            <p className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              No matching projects found. Try scanning another local directory above.
            </p>
          ) : (
            <ul className="space-y-1">
              {filteredProjects.map((proj) => {
                const checked = selectedPaths.has(proj.project_path);
                return (
                  <li key={proj.project_path}>
                    <label
                      className={`flex items-start gap-2.5 rounded-lg p-2.5 transition-colors ${
                        proj.already_in_atrium
                          ? 'opacity-65 cursor-default'
                          : 'hover:bg-[var(--bg-hover)] cursor-pointer'
                      }`}
                      style={{
                        backgroundColor: checked ? 'var(--bg-subtle)' : 'transparent',
                        border: checked
                          ? '1px solid var(--border-strong)'
                          : '1px solid transparent',
                      }}
                    >
                      <input
                        type="checkbox"
                        disabled={proj.already_in_atrium}
                        checked={proj.already_in_atrium || checked}
                        onChange={() => toggleSelect(proj.project_path)}
                        className="mt-0.5 h-3.5 w-3.5 rounded accent-[var(--accent)]"
                      />

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="flex items-center gap-1.5 text-xs font-medium">
                            <FolderGit2 className="h-3.5 w-3.5 shrink-0 opacity-75" strokeWidth={1.75} />
                            <span>{proj.name}</span>
                          </span>

                          <div className="flex items-center gap-1">
                            {proj.sources.map((src) => (
                              <span
                                key={src}
                                className="rounded px-1.5 py-0.2 text-[10px] font-medium"
                                style={{
                                  backgroundColor: 'var(--bg-subtle)',
                                  border: '1px solid var(--border-subtle)',
                                  color: 'var(--text-secondary)',
                                }}
                              >
                                {src === 'obsidian' ? 'Obsidian' : 'Git'}
                              </span>
                            ))}
                            {proj.already_in_atrium && (
                              <span className="rounded px-1.5 py-0.2 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                                In Atrium
                              </span>
                            )}
                          </div>
                        </div>

                        <p
                          className="mt-0.5 truncate font-mono text-[11px]"
                          style={{ color: 'var(--text-muted)' }}
                          title={proj.project_path}
                        >
                          {proj.project_path}
                        </p>
                      </div>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div
          className="flex items-center justify-between gap-2 px-4 py-3"
          style={{ borderTop: '1px solid var(--border-subtle)' }}
        >
          <span className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {selectedPaths.size} selected
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md px-3 py-1.5 text-xs transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={selectedPaths.size === 0 || importing}
              onClick={() => void handleImport()}
              className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-medium transition-opacity disabled:opacity-45 cursor-pointer"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>
                {importing
                  ? 'Importing...'
                  : `Import Selected (${selectedPaths.size})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
