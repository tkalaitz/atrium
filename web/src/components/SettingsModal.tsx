import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  FolderCheck,
  RefreshCw,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { useDialogFocus } from '../hooks/useDialogFocus';
import type { AtriumSettings, VaultNoteSummary } from '../types';

interface SettingsModalProps {
  open: boolean;
  roomSlug: string;
  settings: AtriumSettings | null;
  humanName: string;
  onChangeHumanName: (name: string) => void;
  onSettingsUpdated: (settings: AtriumSettings) => void;
  onClose: () => void;
}

type SnippetTab = 'claude-code' | 'antigravity' | 'codex' | 'claude-desktop' | 'url';

/** The name each tab's harness usually goes by in Atrium. */
const TAB_AGENT: Partial<Record<SnippetTab, string>> = {
  'claude-code': 'claude',
  antigravity: 'antigravity',
  codex: 'codex',
  'claude-desktop': 'claude',
};

export function SettingsModal({
  open,
  settings,
  humanName,
  onChangeHumanName,
  onSettingsUpdated,
  onClose,
}: SettingsModalProps) {
  const [vaultPath, setVaultPath] = useState('');
  const [subfolder, setSubfolder] = useState('Atrium');
  const [localHandle, setLocalHandle] = useState(humanName);
  const [saving, setSaving] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // MCP snippet customization
  const [agentParam, setAgentParam] = useState('claude');
  const [roleParam, setRoleParam] = useState('implementer');
  const [snippetTab, setSnippetTab] = useState<SnippetTab>('claude-code');
  const [copied, setCopied] = useState(false);
  const [promptCopied, setPromptCopied] = useState(false);

  // Vault explorer quick check
  const [showVaultBrowser, setShowVaultBrowser] = useState(false);
  const [vaultNotes, setVaultNotes] = useState<VaultNoteSummary[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(false);
  const [selectedNoteContent, setSelectedNoteContent] = useState<{
    path: string;
    content: string;
  } | null>(null);

  useEffect(() => {
    if (open && settings) {
      setVaultPath(settings.obsidianVaultPath);
      setSubfolder(settings.obsidianDefaultSubfolder);
      setLocalHandle(humanName);
      setError(null);
      setSavedNotice(false);
    }
  }, [open, settings, humanName]);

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

  const port = settings?.serverPort ?? 3333;
  const connectPrompt = `Connect yourself to Atrium, my local hub for working with coding agents. Fetch http://localhost:${port}/connect, read it, and follow the steps for your harness. Ask me before changing any config file.`;

  const copyConnectPrompt = async () => {
    try {
      await navigator.clipboard.writeText(connectPrompt);
      setPromptCopied(true);
      setTimeout(() => setPromptCopied(false), 1800);
    } catch {
      setPromptCopied(false);
    }
  };
  const cleanAgent = encodeURIComponent(agentParam.trim() || 'assistant');
  const cleanRole = encodeURIComponent(roleParam.trim() || 'collaborator');
  // No room in the URL: agents join a project's room with join_project
  const mcpUrl = `http://localhost:${port}/mcp?agent=${cleanAgent}&role=${cleanRole}`;

  const getSnippetText = (): string => {
    if (snippetTab === 'url') {
      return mcpUrl;
    }
    if (snippetTab === 'claude-code') {
      return `claude mcp add --scope user --transport http atrium "${mcpUrl}"`;
    }
    if (snippetTab === 'codex') {
      return `codex mcp add atrium --url "${mcpUrl}"`;
    }
    if (snippetTab === 'antigravity') {
      return `agy mcp add atrium "${mcpUrl}"`;
    }
    // Claude Desktop (via mcp-remote or native Streamable HTTP url)
    return JSON.stringify(
      {
        mcpServers: {
          atrium: {
            command: 'npx',
            args: ['-y', 'mcp-remote', mcpUrl],
          },
        },
      },
      null,
      2
    );
  };

  const handleCopySnippet = async () => {
    try {
      await navigator.clipboard.writeText(getSnippetText());
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setSavedNotice(false);
    try {
      if (localHandle.trim()) {
        onChangeHumanName(localHandle.trim());
      }
      const updated = await api.updateSettings({
        obsidianVaultPath: vaultPath.trim(),
        obsidianDefaultSubfolder: subfolder.trim() || 'Atrium',
        displayName: localHandle.trim() || 'you',
      });
      onSettingsUpdated(updated);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2200);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const loadVaultNotesPreview = async () => {
    setLoadingNotes(true);
    setSelectedNoteContent(null);
    try {
      const res = await api.listVaultNotes(subfolder.trim() || undefined);
      setVaultNotes(res.notes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read vault notes');
    } finally {
      setLoadingNotes(false);
    }
  };

  const openNotePreview = async (relPath: string) => {
    try {
      const note = await api.readVaultNote(relPath);
      setSelectedNoteContent({ path: note.relative_path, content: note.content });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read note');
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="settings-modal-title"
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-xl"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          border: '1px solid var(--border-strong)',
          boxShadow: '0 18px 40px -12px rgba(0, 0, 0, 0.32)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between px-4 py-3"
          style={{ borderBottom: '1px solid var(--border-subtle)' }}
        >
          <h2 id="settings-modal-title" className="text-sm font-semibold">
            Settings &amp; MCP Connection
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            aria-label="Close settings"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-6">
          {/* MCP Connection Snippet Generator */}
          {/* One prompt that lets any agent connect itself */}
          <section className="space-y-2" aria-labelledby="connect-prompt-title">
            <div className="flex items-center justify-between gap-2">
              <h3 id="connect-prompt-title" className="text-xs font-semibold">
                Connect any coding agent
              </h3>
              <button
                type="button"
                onClick={() => void copyConnectPrompt()}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)]"
                style={{ border: '1px solid var(--border-subtle)' }}
              >
                {promptCopied ? (
                  <Check className="h-3.5 w-3.5" strokeWidth={1.75} />
                ) : (
                  <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                )}
                <span>{promptCopied ? 'Copied' : 'Copy prompt'}</span>
              </button>
            </div>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Paste this into Claude Code, Antigravity, Codex, Cursor or any other
              agent. It adds the Atrium MCP server (no hooks), asking you before it
              changes any config file. Restart the agent afterwards. Room agents
              (@claude, @antigravity, @codex) already answer without this.
            </p>
            <p
              className="select-all rounded-md p-2.5 text-xs leading-relaxed"
              style={{
                backgroundColor: 'var(--code-bg)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {connectPrompt}
            </p>
          </section>

          <hr style={{ borderColor: 'var(--border-subtle)' }} />

          <section className="space-y-3">
            <div>
              <h3 className="text-xs font-semibold">
                Connect manually
              </h3>
              <p
                className="mt-0.5 text-xs"
                style={{ color: 'var(--text-secondary)' }}
              >
                Any MCP client declares its own name and role via query parameters on{' '}
                <code className="font-mono">/mcp</code>. Atrium assigns a deterministic
                badge automatically.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label
                  htmlFor="mcp-agent-name"
                  className="mb-1 block text-[11px] font-medium"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Agent Handle (?agent=)
                </label>
                <input
                  id="mcp-agent-name"
                  type="text"
                  value={agentParam}
                  onChange={(e) => setAgentParam(e.target.value)}
                  placeholder="claude, antigravity, codex..."
                  className="w-full rounded-md px-2.5 py-1.5 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div>
                <label
                  htmlFor="mcp-agent-role"
                  className="mb-1 block text-[11px] font-medium"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Declared Role (&amp;role=)
                </label>
                <input
                  id="mcp-agent-role"
                  type="text"
                  value={roleParam}
                  onChange={(e) => setRoleParam(e.target.value)}
                  placeholder="architect, implementer, reviewer..."
                  className="w-full rounded-md px-2.5 py-1.5 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: 'claude-code', label: 'Claude Code CLI' },
                    { id: 'antigravity', label: 'Google Antigravity' },
                    { id: 'codex', label: 'Codex' },
                    { id: 'claude-desktop', label: 'Claude Desktop' },
                    { id: 'url', label: 'Raw MCP URL' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setSnippetTab(tab.id);
                      // Follow the tab with the usual name, unless a custom one was typed
                      const usual = TAB_AGENT[tab.id];
                      if (usual && Object.values(TAB_AGENT).includes(agentParam.trim())) setAgentParam(usual);
                    }}
                    className="rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer"
                    style={{
                      backgroundColor:
                        snippetTab === tab.id ? 'var(--bg-hover)' : 'transparent',
                      color:
                        snippetTab === tab.id
                          ? 'var(--text-primary)'
                          : 'var(--text-secondary)',
                      border:
                        snippetTab === tab.id
                          ? '1px solid var(--border-subtle)'
                          : '1px solid transparent',
                    }}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => void handleCopySnippet()}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              >
                {copied ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-600" strokeWidth={1.75} />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Copy Snippet</span>
                  </>
                )}
              </button>
            </div>

            <pre
              className="overflow-x-auto rounded-lg p-3 font-mono text-xs leading-relaxed"
              style={{
                backgroundColor: 'var(--code-bg)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-primary)',
              }}
            >
              {getSnippetText()}
            </pre>
          </section>

          <hr style={{ borderColor: 'var(--border-subtle)' }} />

          {/* Atrium agents */}
          <section className="space-y-2" aria-labelledby="atrium-agents-title">
            <h3 id="atrium-agents-title" className="text-xs font-semibold">
              Atrium agents
            </h3>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              Each room has its own background Claude, Antigravity and Codex conversation,
              run in the room's project folder. They never touch your open sessions,
              and rooms answer in parallel. Mention <code>@claude</code>,{' '}
              <code>@antigravity</code>, <code>@codex</code> or <code>@all</code>; after that, plain
              messages go to whoever spoke last. They can read files and search the
              web, but can't edit files, run commands or open web pages (Codex reads
              through its read-only sandbox, with no network).
            </p>
            <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>
              <strong>Hand off</strong> sends a message, or a step an agent proposed, to
              that agent's desktop session in the project folder. For Claude on the Mac,
              a new session opens in the Claude app filled in for you to send; from the
              phone, Atrium runs it in the background (edits files and runs commands, one
              per folder at a time, up to 60 minutes) and it opens in the Claude app when
              done. For Antigravity and Codex, their app opens with the step filled in for you to send. These
              sessions never restart Atrium; when one changed Atrium, restart here.
            </p>
            <button
              type="button"
              onClick={() => {
                if (!window.confirm('Rebuild and restart Atrium? It reconnects in about 15 seconds. Running handoff sessions stop.')) return;
                setRestarting(true);
                void api
                  .restartService()
                  .then(async () => {
                    // reload once a new server process answers
                    const started = () =>
                      fetch('/api/health', { cache: 'no-store' })
                        .then((r) => r.json())
                        .then((j: { started?: string }) => j.started ?? null, () => null);
                    const before = await started();
                    for (let i = 0; i < 90; i++) {
                      await new Promise((r) => setTimeout(r, 1000));
                      const now = await started();
                      if (now && now !== before) return location.reload();
                    }
                    setRestarting(false);
                    setError('Atrium did not come back within 90 seconds. Check data/restart.log.');
                  })
                  .catch((err) => {
                    setRestarting(false);
                    setError(err instanceof Error ? err.message : 'Restart failed');
                  });
              }}
              disabled={restarting}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:cursor-default disabled:opacity-60"
              style={{ border: '1px solid var(--border-input)' }}
            >
              {restarting ? 'Restarting… the page reloads when it is back' : 'Restart Atrium'}
            </button>
          </section>

          <hr style={{ borderColor: 'var(--border-subtle)' }} />

          {/* Obsidian Vault + Identity Settings Form */}
          <form onSubmit={handleSaveSettings} className="space-y-3.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold">
                Workspace &amp; Obsidian Vault
              </h3>
              {settings?.vaultExists ? (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                  <FolderCheck className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Vault connected</span>
                </span>
              ) : !settings?.vaultConfigured ? (
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  Not configured (optional)
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>Vault directory not found</span>
                </span>
              )}
            </div>

            {error && (
              <div
                className="rounded-md p-2.5 text-xs text-red-600 dark:text-red-400"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  border: '1px solid var(--border-subtle)',
                }}
              >
                {error}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="human-handle"
                  className="mb-1 block text-xs font-medium"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Your Display Handle
                </label>
                <input
                  id="human-handle"
                  type="text"
                  value={localHandle}
                  onChange={(e) => setLocalHandle(e.target.value)}
                  placeholder="you"
                  className="w-full rounded-md px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              <div>
                <label
                  htmlFor="obsidian-subfolder"
                  className="mb-1 block text-xs font-medium"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Default Subfolder (OBSIDIAN_DEFAULT_SUBFOLDER)
                </label>
                <input
                  id="obsidian-subfolder"
                  type="text"
                  value={subfolder}
                  onChange={(e) => setSubfolder(e.target.value)}
                  placeholder="Atrium"
                  className="w-full rounded-md px-2.5 py-1.5 font-mono text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="obsidian-vault-path"
                className="mb-1 block text-xs font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                Obsidian Vault Path (OBSIDIAN_VAULT_PATH)
              </label>
              <input
                id="obsidian-vault-path"
                type="text"
                value={vaultPath}
                onChange={(e) => setVaultPath(e.target.value)}
                placeholder="~/Documents/Obsidian Vault"
                className="w-full rounded-md px-2.5 py-1.5 font-mono text-xs"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                disabled={!settings?.vaultExists}
                onClick={() => {
                  const next = !showVaultBrowser;
                  setShowVaultBrowser(next);
                  if (next) void loadVaultNotesPreview();
                }}
                className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs transition-colors hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
                style={{
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-secondary)',
                }}
              >
                <FileText className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>
                  {showVaultBrowser ? 'Hide Vault Notes' : 'Preview Vault Notes'}
                </span>
              </button>

              <div className="flex items-center gap-2">
                {savedNotice && (
                  <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>Saved to .env</span>
                  </span>
                )}
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-md px-3.5 py-1.5 text-xs font-medium transition-opacity disabled:opacity-45 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  {saving ? 'Saving...' : 'Save Settings'}
                </button>
              </div>
            </div>
          </form>

          {/* Optional Read-only Vault Browser */}
          {showVaultBrowser && settings?.vaultExists && (
            <section
              className="rounded-lg p-3 space-y-2.5"
              style={{
                backgroundColor: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium">
                  Notes in {subfolder.trim() || 'Vault root'} ({vaultNotes.length})
                </span>
                <button
                  type="button"
                  onClick={() => void loadVaultNotesPreview()}
                  className="inline-flex items-center gap-1 text-[11px] cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  <RefreshCw
                    className={`h-3 w-3 ${loadingNotes ? 'animate-spin' : ''}`}
                    strokeWidth={1.75}
                  />
                  <span>Refresh</span>
                </button>
              </div>

              {vaultNotes.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {loadingNotes
                    ? 'Scanning notes...'
                    : `No notes found in "${subfolder.trim() || '/'}" yet. Promote a plan or message to create your first note.`}
                </p>
              ) : (
                <ul className="max-h-36 overflow-y-auto space-y-1">
                  {vaultNotes.slice(0, 25).map((note) => (
                    <li key={note.relative_path}>
                      <button
                        type="button"
                        onClick={() => void openNotePreview(note.relative_path)}
                        className="flex w-full items-center justify-between rounded px-2 py-1 text-left font-mono text-[11px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        <span className="truncate">{note.relative_path}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {selectedNoteContent && (
                <div className="space-y-1 pt-1">
                  <div className="flex items-center justify-between text-[11px] font-mono">
                    <span>{selectedNoteContent.path}</span>
                    <button
                      type="button"
                      onClick={() => setSelectedNoteContent(null)}
                      className="underline cursor-pointer"
                    >
                      Close preview
                    </button>
                  </div>
                  <pre
                    className="max-h-44 overflow-auto rounded p-2.5 font-mono text-[11px] whitespace-pre-wrap"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    {selectedNoteContent.content}
                  </pre>
                </div>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
