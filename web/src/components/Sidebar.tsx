import React, { useState } from 'react';
import {
  FolderDown,
  FolderGit2,
  Hash,
  Loader2,
  Moon,
  PanelLeftClose,
  Plus,
  Settings,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type { AtriumSettings, Participant, Room } from '../types';
import { AgentBadge } from './AgentBadge';
import { AwayToggle } from './AwayToggle';
import { NotifyToggle } from './NotifyToggle';

interface SidebarProps {
  rooms: Room[];
  activeRoomSlug: string;
  unreadByRoom: Record<string, number>;
  workingByRoom: Record<string, string[]>;
  participants: Participant[];
  settings: AtriumSettings | null;
  isDark: boolean;
  onSelectRoom: (slug: string) => void;
  onCreateRoom: (input: { name: string; project_path?: string }) => Promise<void>;
  onDeleteRoom: (slug: string) => Promise<void>;
  onInsertMention: (handle: string) => void;
  onOpenImportProjects: () => void;
  onOpenSettings: () => void;
  onToggleTheme: () => void;
  onCollapse: () => void;
}

export function Sidebar({
  rooms,
  activeRoomSlug,
  unreadByRoom,
  workingByRoom,
  participants,
  settings,
  isDark,
  onSelectRoom,
  onCreateRoom,
  onDeleteRoom,
  onInsertMention,
  onOpenImportProjects,
  onOpenSettings,
  onToggleTheme,
  onCollapse,
}: SidebarProps) {
  const [creatingRoom, setCreatingRoom] = useState(false);
  const [newRoomName, setNewRoomName] = useState('');
  const [newProjectPath, setNewProjectPath] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRoomName.trim() || submitting) return;
    setSubmitting(true);
    try {
      await onCreateRoom({
        name: newRoomName.trim(),
        project_path: newProjectPath.trim() || undefined,
      });
      setNewRoomName('');
      setNewProjectPath('');
      setCreatingRoom(false);
    } finally {
      setSubmitting(false);
    }
  };

  // Filter participants relevant to active room or globally connected via MCP
  const visibleParticipants = participants.filter(
    (p) =>
      p.connected ||
      !p.room_slug ||
      p.room_slug.toLowerCase() === activeRoomSlug.toLowerCase()
  );

  const onlineCount = visibleParticipants.filter((p) => p.connected).length;

  const isHumanParticipant = (p: Participant) =>
    p.role.toLowerCase() === 'human' || p.transport === 'web';

  const renderBadge = (p: Participant) => (
    <button
      key={`${p.name}:${p.role}`}
      type="button"
      onClick={() => onInsertMention(p.name)}
      className="min-w-0 cursor-pointer transition-opacity hover:opacity-85"
      title={`${p.name} (${p.role}) · ${
        p.connected
          ? p.transport === 'atrium'
            ? 'answers here in the background (read and talk)'
            : p.transport === 'mcp'
            ? 'MCP connected'
            : p.transport === 'hook'
              ? 'session open (checked in recently)'
              : 'Web connected'
          : 'Recent'
      }${
        p.working_rooms?.includes(activeRoomSlug) ? ' · answering here now' : ''
      }${
        p.handoff_rooms?.length
          ? ` · a handoff session is running in ${p.handoff_rooms.map((r) => `#${r}`).join(', ')}`
          : ''
      } — click to mention @${p.name}`}
    >
      <AgentBadge
        name={p.name}
        role={p.role}
        isDark={isDark}
        connected={p.connected}
        showRole={false}
        compact
        listening={
          p.working_rooms?.includes(activeRoomSlug) || p.handoff_rooms?.includes(activeRoomSlug)
        }
      />
    </button>
  );

  return (
    <aside
      className="flex h-full w-64 shrink-0 flex-col select-none"
      style={{
        backgroundColor: 'var(--bg-panel)',
        borderRight: '1px solid var(--border-subtle)',
      }}
      aria-label="Projects and workspace navigation"
    >
      {/* Brand Header */}
      <div
        className="flex h-12 shrink-0 items-center justify-between px-3.5"
        style={{ borderBottom: '1px solid var(--border-subtle)' }}
      >
        {/* Wordmark as a mask, so it takes the theme's text color */}
        <span
          role="img"
          aria-label="Atrium"
          className="block h-[26px] w-[82px]"
          style={{
            backgroundColor: 'var(--text-primary)',
            WebkitMaskImage: 'url(/wordmark.png)',
            maskImage: 'url(/wordmark.png)',
            WebkitMaskSize: 'contain',
            maskSize: 'contain',
            WebkitMaskRepeat: 'no-repeat',
            maskRepeat: 'no-repeat',
            WebkitMaskPosition: 'left center',
            maskPosition: 'left center',
          }}
        />

        <button
          type="button"
          onClick={onCollapse}
          className="rounded-md p-1.5 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
          title="Collapse sidebar"
          aria-label="Collapse sidebar"
        >
          <PanelLeftClose className="h-4 w-4" strokeWidth={1.75} />
        </button>
      </div>

      {/* Primary Projects List */}
      <div className="flex-1 overflow-y-auto px-2.5 py-3">
        <section>
          <div className="mb-1.5 flex items-center justify-between px-1.5">
            <h2
              className="text-xs font-medium"
              style={{ color: 'var(--text-secondary)' }}
            >
              Projects
            </h2>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={onOpenImportProjects}
                className="rounded p-1 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
                title="Import local projects"
                aria-label="Import local projects"
              >
                <FolderDown className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
              <button
                type="button"
                onClick={() => setCreatingRoom((v) => !v)}
                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ color: 'var(--text-primary)' }}
              >
                {creatingRoom ? (
                  <>
                    <X className="h-3 w-3" strokeWidth={1.75} />
                    <span>Close</span>
                  </>
                ) : (
                  <>
                    <Plus className="h-3 w-3" strokeWidth={1.75} />
                    <span>New</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {creatingRoom && (
            <form
              onSubmit={handleCreateSubmit}
              className="mb-2.5 space-y-2 rounded-lg p-2.5"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <div>
                <label className="sr-only" htmlFor="new-room-name">
                  Project name
                </label>
                <input
                  id="new-room-name"
                  type="text"
                  value={newRoomName}
                  onChange={(e) => setNewRoomName(e.target.value)}
                  placeholder="Project name"
                  autoFocus
                  className="w-full rounded-md px-2.5 py-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div>
                <label className="sr-only" htmlFor="new-room-path">
                  Optional project folder path
                </label>
                <input
                  id="new-room-path"
                  type="text"
                  value={newProjectPath}
                  onChange={(e) => setNewProjectPath(e.target.value)}
                  placeholder="~/Developer/project (optional)"
                  className="w-full rounded-md px-2.5 py-1.5 text-xs font-mono"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    border: '1px solid var(--border-subtle)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="flex justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => setCreatingRoom(false)}
                  className="rounded-md px-2 py-1 text-xs transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!newRoomName.trim() || submitting}
                  className="rounded-md px-2.5 py-1 text-xs font-medium transition-opacity disabled:opacity-45 cursor-pointer"
                  style={{
                    backgroundColor: 'var(--accent)',
                    color: 'var(--accent-fg)',
                  }}
                >
                  {submitting ? 'Creating...' : 'Create'}
                </button>
              </div>
            </form>
          )}

          <ul className="space-y-0.5">
            {rooms.map((room) => {
              const isActive = room.slug === activeRoomSlug;
              const unreadCount = isActive ? 0 : (unreadByRoom[room.slug] ?? 0);
              const workingAgents = workingByRoom[room.slug] ?? [];
              const isWorking = workingAgents.length > 0;

              return (
                <li key={room.id} className="group relative flex items-center">
                  <button
                    type="button"
                    onClick={() => onSelectRoom(room.slug)}
                    className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors cursor-pointer ${
                      isActive
                        ? 'font-medium'
                        : unreadCount > 0
                          ? 'hover:bg-[var(--bg-hover)] font-semibold'
                          : 'hover:bg-[var(--bg-hover)] font-normal'
                    }`}
                    style={{
                      backgroundColor: isActive ? 'var(--bg-hover)' : 'transparent',
                      color:
                        isActive || unreadCount > 0
                          ? 'var(--text-primary)'
                          : 'var(--text-secondary)',
                    }}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      {room.project_path ? (
                        <FolderGit2
                          className="h-3.5 w-3.5 shrink-0 opacity-75"
                          strokeWidth={1.75}
                        />
                      ) : (
                        <Hash
                          className="h-3.5 w-3.5 shrink-0 opacity-70"
                          strokeWidth={1.75}
                        />
                      )}
                      <span
                        className="block min-w-0 flex-1 truncate"
                        title={room.project_path ?? undefined}
                      >
                        {room.name}
                      </span>
                    </span>

                    <span
                      className={`flex shrink-0 items-center gap-1.5 ${
                        room.slug !== 'general' ? 'group-hover:opacity-0 transition-opacity' : ''
                      }`}
                    >
                      {isWorking && (
                        <span
                          title={`${workingAgents.join(', ')} working in #${room.slug}`}
                          aria-label={`${workingAgents.join(', ')} working`}
                          className="inline-flex items-center"
                        >
                          <Loader2
                            className="h-3 w-3 animate-spin text-emerald-500"
                            strokeWidth={2}
                          />
                        </span>
                      )}
                      {unreadCount > 0 && (
                        <span
                          className="inline-flex min-w-[18px] items-center justify-center rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums"
                          style={{
                            backgroundColor: 'var(--ring-focus)',
                            color: '#ffffff',
                          }}
                          title={`${unreadCount} unread message${unreadCount === 1 ? '' : 's'}`}
                          aria-label={`${unreadCount} unread`}
                        >
                          {unreadCount > 99 ? '99+' : unreadCount}
                        </span>
                      )}
                    </span>
                  </button>

                  {room.slug !== 'general' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (
                          window.confirm(
                            `Delete project "${room.name}" and its messages?`
                          )
                        ) {
                          void onDeleteRoom(room.slug);
                        }
                      }}
                      className="absolute right-1.5 top-1.5 hidden rounded p-1 group-hover:inline-flex hover:bg-[var(--bg-subtle)] cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                      title={`Delete ${room.name}`}
                      aria-label={`Delete project ${room.name}`}
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={1.75} />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      </div>

      {/* Compact Participants Dock (bottom) */}
      <section
        className="shrink-0 px-3 py-2"
        style={{ borderTop: '1px solid var(--border-subtle)' }}
        aria-label="Participants"
      >
        <div className="mb-1.5 flex items-center justify-between">
          <h2
            className="text-[11px] font-medium"
            style={{ color: 'var(--text-muted)' }}
          >
            Participants
          </h2>
          <span
            className="text-[10px] tabular-nums"
            style={{ color: 'var(--text-muted)' }}
          >
            {onlineCount} online
          </span>
        </div>

        {visibleParticipants.length === 0 ? (
          <p
            className="text-[11px]"
            style={{ color: 'var(--text-muted)' }}
          >
            No agents connected yet
          </p>
        ) : (
          <div className="max-h-36 space-y-1 overflow-y-auto">
            {/* Agents: one row each */}
            {visibleParticipants
              .filter((p) => !isHumanParticipant(p))
              .map((p) => (
                <div
                  key={`${p.name}:${p.role}`}
                  className="flex items-center justify-between gap-2"
                >
                  {renderBadge(p)}
                </div>
              ))}
            {/* People */}
            {visibleParticipants.some(isHumanParticipant) && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {visibleParticipants.filter(isHumanParticipant).map(renderBadge)}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Keep Mac awake */}
      <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
        <NotifyToggle />
        <AwayToggle />
      </div>

      {/* Footer: Settings + Theme Toggle */}
      <div
        className="flex items-center justify-between gap-1.5 p-2.5"
        style={{ borderTop: '1px solid var(--border-subtle)' }}
      >
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex flex-1 items-center justify-between rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
        >
          <span className="flex items-center gap-2">
            <Settings className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>Settings & MCP</span>
          </span>
          <span
            className="h-2 w-2 rounded-full"
            style={{
              backgroundColor: settings?.vaultExists ? '#10b981' : '#f59e0b',
            }}
            title={
              settings?.vaultExists
                ? `Vault connected: ${settings.obsidianVaultPath}`
                : 'Obsidian Vault needs configuration'
            }
          />
        </button>

        <button
          type="button"
          onClick={onToggleTheme}
          className="rounded-md p-1.5 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
          title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
          aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        >
          {isDark ? (
            <Sun className="h-4 w-4" strokeWidth={1.75} />
          ) : (
            <Moon className="h-4 w-4" strokeWidth={1.75} />
          )}
        </button>
      </div>
    </aside>
  );
}
