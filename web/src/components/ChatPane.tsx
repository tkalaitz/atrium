import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  AtSign,
  BookUp,
  CornerDownRight,
  X,
  Hash,
  Loader2,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Send,
  Square,
  RotateCcw,
  Pencil,
} from 'lucide-react';
import { formatRelativeTime, getParticipantPalette } from '../lib/identity';
import type { Handoff, Message, Participant, Room } from '../types';
import { AgentBadge } from './AgentBadge';
import { MarkdownView } from './MarkdownView';
import { TurnDetailsView } from './TurnDetailsView';

interface ChatPaneProps {
  /** Opening a room lands here (first unread message), else at the bottom. */
  firstUnreadId: number | null;
  room: Room | null;
  messages: Message[];
  loadingMessages: boolean;
  participants: Participant[];
  /** Atrium agents answering in this room right now. */
  workingAgents: string[];
  /** When each working agent started its current turn (ISO), if known. */
  workingSince: Record<string, string>;
  /** Stops a room agent's current turn. */
  onStopAgent: (agent: string) => void;
  /** True when older messages exist above the loaded ones. */
  hasEarlier: boolean;
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  /** Rename the room or change its project folder. */
  onEditRoom: (patch: { name?: string; project_path?: string | null }) => Promise<void>;
  /** Handoffs from this room to working sessions. */
  handoffs: Handoff[];
  onHandOff: (message: Message, agents: string[]) => void;
  onApproveHandoff: (id: number) => void;
  onStopWorker: () => void;
  onFreshConversation: (agent: string) => void;
  onRetryAgent: (agent: string) => void;
  /** Project rooms a handoff can go to (for rooms without a folder). */
  projectRooms: Array<{ slug: string; name: string }>;
  /** Set when this room has no project folder: the room its handoffs go to. */
  handoffTarget: string | null;
  onHandoffTargetChange: (slug: string) => void;
  onCancelHandoff: (id: number) => void;
  composerValue: string;
  onComposerChange: (val: string) => void;
  onSendMessage: () => Promise<void>;
  sending: boolean;
  humanName: string;
  wsConnected: boolean;
  isDark: boolean;
  leftCollapsed: boolean;
  rightCollapsed: boolean;
  unreadOtherRoomsCount: number;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onOpenSettings: () => void;
  onPromoteMessage: (message: Message) => void;
}

// On the Mac, a Claude handoff opens as a filled-in session in the Claude app
// (the person presses Send there). From the phone it runs in the background, so confirm.
const ON_MAC = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
const CLAUDE_START_CONFIRM =
  'Start a Claude session in the project folder now? It runs on the Mac in the background, edits files and runs commands, and opens in the Claude app when done.';
const needsConfirm = (agent: string) => agent === 'claude' && !ON_MAC;

const AGENT_LABEL: Record<string, string> = { claude: 'Claude', antigravity: 'Antigravity', codex: 'Codex' };
const agentLabel = (agent: string) => AGENT_LABEL[agent] ?? agent.charAt(0).toUpperCase() + agent.slice(1);

function handoffHint(agent: string): string {
  if (agent === 'claude') {
    return ON_MAC
      ? 'Opens a new Claude session here, filled in for the project folder; press Send there'
      : 'Starts a Claude session on the Mac now; it opens in the Claude app when done';
  }
  return ON_MAC
    ? `Opens the ${agentLabel(agent)} app with this step filled in; press Send there`
    : `Opens the ${agentLabel(agent)} app on the Mac with this step filled in; it waits there until you send it`;
}

const HANDOFF_AGENTS = ['claude', 'antigravity', 'codex'];

export function ChatPane({
  room,
  messages,
  loadingMessages,
  firstUnreadId,
  participants,
  workingAgents,
  workingSince,
  onStopAgent,
  hasEarlier,
  loadingEarlier,
  onLoadEarlier,
  onEditRoom,
  handoffs,
  onHandOff,
  onApproveHandoff,
  onStopWorker,
  onFreshConversation,
  onRetryAgent,
  projectRooms,
  handoffTarget,
  onHandoffTargetChange,
  onCancelHandoff,
  composerValue,
  onComposerChange,
  onSendMessage,
  sending,
  humanName,
  wsConnected,
  isDark,
  leftCollapsed,
  rightCollapsed,
  unreadOtherRoomsCount,
  onToggleLeft,
  onToggleRight,
  onOpenSettings,
  onPromoteMessage,
}: ChatPaneProps) {
  // Message whose Hand off menu is open
  const [handOffFor, setHandOffFor] = useState<number | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const stickToBottomRef = useRef(true);

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickToBottomRef.current = distanceFromBottom < 96;
  };

  const activeHandoffs = handoffs.filter(
    (h) => h.status === 'running' || h.status === 'queued'
  );
  const hasActiveProcess = workingAgents.length > 0 || activeHandoffs.length > 0;
  // Each process keeps its own start time; agents seen without one start counting now
  const firstSeenRef = useRef<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!hasActiveProcess) {
      firstSeenRef.current = {};
      return;
    }
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasActiveProcess]);
  const startOf = (key: string, iso?: string | null): number => {
    const t = iso ? Date.parse(iso) : NaN;
    if (Number.isFinite(t)) return t;
    const seen = firstSeenRef.current;
    if (seen[key] === undefined) seen[key] = Date.now();
    return seen[key];
  };
  const elapsedFor = (key: string, iso?: string | null) =>
    Math.max(0, Math.floor((now - startOf(key, iso)) / 1000));

  // Close the ↺ and Hand off menus on outside click, Escape, or a room switch
  const [freshMenu, setFreshMenu] = useState(false);
  const [editingRoom, setEditingRoom] = useState(false);
  useEffect(() => {
    setHandOffFor(null);
    setFreshMenu(false);
    setEditingRoom(false);
  }, [room?.slug]);
  useEffect(() => {
    if (handOffFor === null && !freshMenu) return;
    const onDown = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.('[data-popover]')) {
        setHandOffFor(null);
        setFreshMenu(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setHandOffFor(null);
        setFreshMenu(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [handOffFor, freshMenu]);

  const formatElapsed = (secs: number) => {
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return `${mins}m ${String(rem).padStart(2, '0')}s`;
  };

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length, workingAgents.length, activeHandoffs.length, room?.slug]);

  // When the viewport shrinks (e.g. iOS keyboard opens), keep pinned to bottom if we were there
  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        el.scrollTop = el.scrollHeight;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Opening a room: land on the first unread message, or at the bottom
  const positionedRef = useRef<string | null>(null);
  useEffect(() => {
    positionedRef.current = null;
    stickToBottomRef.current = false;
  }, [room?.slug]);
  useLayoutEffect(() => {
    const el = scrollContainerRef.current;
    const slug = room?.slug ?? '';
    if (!el || loadingMessages || positionedRef.current === slug) return;
    positionedRef.current = slug;
    const target =
      firstUnreadId !== null
        ? el.querySelector<HTMLElement>(`[data-message-id="${firstUnreadId}"]`)
        : null;
    if (target) {
      el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - 40;
      handleScroll();
    } else {
      el.scrollTop = el.scrollHeight;
      stickToBottomRef.current = true;
    }
  }, [room?.slug, loadingMessages, messages.length, firstUnreadId]);

  // Auto-grow textarea cleanly (tighter cap on mobile so feed stays readable above keyboard)
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    const maxHeight = window.innerWidth < 640 ? 112 : 180;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, maxHeight)}px`;
  }, [composerValue]);

  const insertMention = (handle: string) => {
    const clean = handle.replace(/^@/, '');
    const prefix =
      composerValue && !composerValue.endsWith(' ') && !composerValue.endsWith('\n')
        ? `${composerValue} @${clean} `
        : `${composerValue}@${clean} `;
    onComposerChange(prefix);
    textareaRef.current?.focus();
  };

  // Touch screens: Return adds a new line and only the Send button sends
  const [isTouch] = useState(
    () => typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true,
  );
  const roomAgents = participants
    .filter((p) => p.transport === 'atrium' && p.role !== 'worker')
    .map((p) => p.name);
  // Hand off only to agents installed on this Mac (all three if we can't tell yet)
  const handoffAgents = HANDOFF_AGENTS.filter((a) => roomAgents.length === 0 || roomAgents.includes(a));

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isTouch) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      if (composerValue.trim() && !sending) {
        void onSendMessage();
      }
    }
  };

  const agentHandles = Array.from(
    new Set(
      participants
        .filter(
          (p) =>
            p.role.toLowerCase() !== 'human' &&
            p.role.toLowerCase() !== 'system' &&
            p.role.toLowerCase() !== 'worker' &&
            p.name.toLowerCase() !== humanName.toLowerCase()
        )
        .map((p) => p.name)
    )
  ).slice(0, 6);

  return (
    <main
      className="flex min-w-0 flex-1 flex-col h-full"
      style={{ backgroundColor: 'var(--bg-canvas)' }}
    >
      {/* Room Header */}
      <header
        className="shrink-0"
        style={{
          borderBottom: '1px solid var(--border-subtle)',
          paddingTop: 'env(safe-area-inset-top)',
        }}
      >
        <div className="flex h-12 items-center justify-between gap-2 px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          {leftCollapsed && (
            <button
              type="button"
              onClick={onToggleLeft}
              className="relative rounded-md p-1.5 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-secondary)' }}
              title={
                unreadOtherRoomsCount > 0
                  ? `Open projects (${unreadOtherRoomsCount} unread)`
                  : 'Open projects'
              }
              aria-label={
                unreadOtherRoomsCount > 0
                  ? `Open projects (${unreadOtherRoomsCount} unread)`
                  : 'Open projects'
              }
            >
              <PanelLeftOpen className="h-4 w-4" strokeWidth={1.75} />
              {unreadOtherRoomsCount > 0 && (
                <span
                  className="absolute right-1 top-1 h-2 w-2 rounded-full"
                  style={{ backgroundColor: 'var(--ring-focus)' }}
                  aria-hidden="true"
                />
              )}
            </button>
          )}

          <div className="flex min-w-0 items-center gap-2">
            <Hash
              className="h-4 w-4 shrink-0"
              style={{ color: 'var(--text-muted)' }}
              strokeWidth={1.75}
            />
            <h1
              className="truncate text-sm font-semibold tracking-tight"
              title={room?.project_path ?? undefined}
            >
              {room?.name ?? 'Loading...'}
            </h1>
            {room && (
              <button
                type="button"
                onClick={() => setEditingRoom((v) => !v)}
                aria-expanded={editingRoom}
                className="shrink-0 rounded p-1 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
                title="Rename this room or change its project folder"
                aria-label="Edit room"
              >
                <Pencil className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            )}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* A Claude session Atrium started for a handoff is still working */}
          {handoffs.some((h) => h.status === 'running' || h.status === 'queued') && (
            <button
              type="button"
              onClick={onStopWorker}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
              style={{ color: 'var(--text-primary)', border: '1px solid var(--border-input)' }}
              title="Stop the Claude session working on a handoff from this room"
            >
              <Square className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
              <span>Stop session</span>
            </button>
          )}

          {/* Start an agent's background conversation over */}
          {roomAgents.length > 0 && (
            <span className="relative" data-popover="">
              <button
                type="button"
                onClick={() => setFreshMenu((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={freshMenu}
                className="rounded-md p-1.5 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ color: 'var(--text-secondary)' }}
                title="Fresh conversation: an agent starts over in this room"
                aria-label="Fresh conversation"
              >
                <RotateCcw className="h-4 w-4" strokeWidth={1.75} />
              </button>
              {freshMenu && (
                <span
                  role="menu"
                  className="absolute right-0 top-full z-20 mt-1 flex min-w-44 flex-col rounded-md p-1 shadow-sm"
                  style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}
                >
                  <span className="px-2 py-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Fresh conversation for
                  </span>
                  {roomAgents.map((agent) => (
                    <button
                      key={agent}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setFreshMenu(false);
                        onFreshConversation(agent);
                      }}
                      className="whitespace-nowrap rounded px-2 py-1.5 text-left text-xs transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                    >
                      {agent}
                    </button>
                  ))}
                </span>
              )}
            </span>
          )}

          {/* Live WS Status */}
          <span
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px]"
            style={{ color: 'var(--text-secondary)' }}
            title={
              wsConnected
                ? 'Live WebSocket connected'
                : 'Reconnecting to Atrium server...'
            }
          >
            <span
              className="h-1.5 w-1.5 rounded-full"
              style={{
                backgroundColor: wsConnected ? '#10b981' : '#f59e0b',
              }}
            />
            <span className="hidden sm:inline">
              {wsConnected ? 'Live' : 'Reconnecting'}
            </span>
          </span>

          {/* Right Pane Toggle */}
          <button
            type="button"
            onClick={onToggleRight}
            className="inline-flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ color: 'var(--text-secondary)' }}
            title={rightCollapsed ? 'Open plan' : 'Hide plan'}
            aria-label={rightCollapsed ? 'Open plan' : 'Hide plan'}
          >
            {rightCollapsed ? (
              <PanelRightOpen className="h-4 w-4" strokeWidth={1.75} />
            ) : (
              <PanelRightClose className="h-4 w-4" strokeWidth={1.75} />
            )}
          </button>
        </div>
        </div>
      </header>

      {editingRoom && room && (
        <RoomEditor
          key={room.slug}
          room={room}
          onCancel={() => setEditingRoom(false)}
          onSave={async (patch) => {
            await onEditRoom(patch);
            setEditingRoom(false);
          }}
        />
      )}

      {/* A room without a project folder: say so, and pick where its handoffs go */}
      {handoffTarget !== null && (
        <div
          className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 text-[11px] sm:px-4"
          style={{ color: 'var(--text-muted)', borderBottom: '1px solid var(--border-subtle)' }}
        >
          <span>No project folder here, so agents get no recent-session summary.</span>
          {projectRooms.length > 0 ? (
            <label className="inline-flex items-center gap-1.5">
              <span>Handoffs go to</span>
              <select
                value={handoffTarget}
                onChange={(e) => onHandoffTargetChange(e.target.value)}
                className="cursor-pointer rounded px-1.5 py-0.5 text-[11px]"
                style={{
                  color: 'var(--text-primary)',
                  backgroundColor: 'var(--bg-elevated)',
                  border: '1px solid var(--border-input)',
                }}
              >
                {projectRooms.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    #{r.slug}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <span>Add a project room to hand off from here.</span>
          )}
        </div>
      )}

      {/* Live Chat Stream */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-3 sm:px-6 py-4"
      >
        <div
          className="mx-auto max-w-3xl space-y-1"
          role="log"
          aria-live="polite"
          aria-relevant="additions"
          aria-label={`Messages in #${room?.slug ?? 'room'}`}
        >
          {loadingMessages ? (
            <div className="space-y-4 py-4" aria-busy="true">
              {[1, 2, 3].map((n) => (
                <div key={n} className="space-y-2 animate-pulse">
                  <div className="flex items-center gap-2">
                    <div
                      className="h-5 w-24 rounded"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    />
                    <div
                      className="h-3 w-12 rounded"
                      style={{ backgroundColor: 'var(--bg-subtle)' }}
                    />
                  </div>
                  <div
                    className="h-4 w-3/4 rounded"
                    style={{ backgroundColor: 'var(--bg-subtle)' }}
                  />
                </div>
              ))}
            </div>
          ) : messages.length === 0 ? (
            <div
              className="my-8 rounded-xl p-6"
              style={{
                backgroundColor: 'var(--bg-panel)',
                border: '1px solid var(--border-subtle)',
              }}
            >
              <h2 className="text-sm font-semibold">Nothing here yet</h2>
              <p
                className="mt-1 text-xs leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
              >
                Mention <strong className="font-medium">@claude</strong>,{' '}
                <strong className="font-medium">@antigravity</strong> or{' '}
                <strong className="font-medium">@codex</strong> (or{' '}
                <strong className="font-medium">@all</strong>) to start. After
                that, plain messages go to whoever answered last.{' '}
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="cursor-pointer underline underline-offset-2"
                >
                  Connect another agent
                </button>
              </p>
            </div>
          ) : (
            <>
            {hasEarlier && (
              <div className="flex justify-center pb-2">
                <button
                  type="button"
                  onClick={onLoadEarlier}
                  disabled={loadingEarlier}
                  className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs sm:text-[11px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer disabled:opacity-60"
                  style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}
                >
                  {loadingEarlier && <Loader2 className="h-3 w-3 animate-spin" strokeWidth={2} aria-hidden="true" />}
                  Load earlier messages
                </button>
              </div>
            )}
            {messages.map((msg) => {
              const role = msg.sender_role.trim().toLowerCase();
              if (role === 'system') {
                // System notes: a quiet centered line, not a full message
                return (
                  <div
                    key={msg.id}
                    role="note"
                    className="atrium-system-note mx-auto max-w-xl px-3 py-1.5 text-center text-xs sm:text-[11px] leading-snug"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <MarkdownView content={msg.content} isDark={isDark} onMentionClick={insertMention} />
                    {(() => {
                      // Retry on a "couldn't answer" note, until that agent posts again
                      const failed = /^`([a-z0-9._-]+)` (?:couldn't answer|was stopped)/i.exec(msg.content)?.[1]?.toLowerCase();
                      if (!failed) return null;
                      const later = messages.some(
                        (m) => m.id > msg.id && (m.sender_name.toLowerCase() === failed || (m.sender_role === 'system' && m.content.toLowerCase().startsWith(`\`${failed}\``))),
                      );
                      if (later || workingAgents.includes(failed)) return null;
                      return (
                        <button
                          type="button"
                          onClick={() => onRetryAgent(failed)}
                          className="mt-1 cursor-pointer rounded px-2 py-0.5 text-[11px] font-medium hover:bg-[var(--bg-hover)]"
                          style={{ color: 'var(--text-primary)', border: '1px solid var(--border-input)' }}
                        >
                          Retry {failed}
                        </button>
                      );
                    })()}
                  </div>
                );
              }
              const isAgent = role !== 'human';
              const edge = isAgent
                ? getParticipantPalette(msg.sender_name, msg.sender_role, isDark).dot
                : 'transparent';
              return (
              <React.Fragment key={msg.id}>
              {msg.id === firstUnreadId && (
                <div className="my-2 flex items-center gap-2 text-[11px] font-medium" style={{ color: '#ef4444' }} role="separator" aria-label="New messages">
                  <span className="h-px flex-1" style={{ backgroundColor: 'currentColor', opacity: 0.4 }} />
                  New
                  <span className="h-px flex-1" style={{ backgroundColor: 'currentColor', opacity: 0.4 }} />
                </div>
              )}
              <article
                data-message-id={msg.id}
                className="group relative rounded-lg px-3 py-2.5 transition-colors hover:bg-[var(--bg-panel)]"
                style={{ borderLeft: `2px solid ${edge}` }}
              >
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AgentBadge
                      name={msg.sender_name}
                      role={msg.sender_role}
                      isDark={isDark}
                      showRole={false}
                    />
                    <time
                      dateTime={msg.created_at}
                      title={new Date(msg.created_at).toLocaleString()}
                      className="text-xs sm:text-[11px] tabular-nums"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {formatRelativeTime(msg.created_at)}
                    </time>
                  </div>

                  {/* Message actions: Reply (@mention) + Hand off + Promote to Obsidian */}
                  <div className="flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-within:opacity-100 transition-opacity">
                    {msg.sender_role !== 'system' && msg.sender_role !== 'worker' && (
                      <button
                        type="button"
                        data-compact-touch=""
                        onClick={() => insertMention(msg.sender_name)}
                        className="inline-flex items-center gap-1 rounded p-1.5 sm:px-1.5 sm:py-0.5 text-xs sm:text-[11px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                        style={{ color: 'var(--text-secondary)' }}
                        title={`Mention @${msg.sender_name}`}
                        aria-label={`Mention @${msg.sender_name}`}
                      >
                        <AtSign className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.75} />
                        <span className="hidden md:inline">Mention</span>
                      </button>
                    )}

                    {!handoffs.some((h) => h.message_id === msg.id && h.status === 'proposed') && (
                    <span className="relative inline-flex" data-popover="">
                      <button
                        type="button"
                        data-compact-touch=""
                        onClick={() => setHandOffFor(handOffFor === msg.id ? null : msg.id)}
                        aria-expanded={handOffFor === msg.id}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-1 sm:py-0.5 text-xs sm:text-[11px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                        style={{ color: 'var(--text-secondary)' }}
                        title={
                          isTouch
                            ? 'Hand this off to a session on the Mac. Claude runs there in the background; Antigravity and Codex open as a draft on the Mac for you to send.'
                            : 'Hand this off to a working session in the project folder'
                        }
                      >
                        <CornerDownRight className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.75} />
                        <span>Hand off</span>
                      </button>
                      {handOffFor === msg.id && (
                        <span
                          className="absolute right-0 top-full z-10 mt-1 flex gap-1 rounded-md p-1 shadow-sm"
                          style={{ backgroundColor: 'var(--bg-elevated)', border: '1px solid var(--border-subtle)' }}
                        >
                          {handoffAgents.map((agent) => (
                            <button
                              key={agent}
                              type="button"
                              data-compact-touch=""
                              title={handoffHint(agent)}
                              onClick={() => {
                                setHandOffFor(null);
                                if (!needsConfirm(agent) || window.confirm(CLAUDE_START_CONFIRM)) {
                                  onHandOff(msg, [agent]);
                                }
                              }}
                              className="whitespace-nowrap rounded px-2.5 py-1.5 sm:px-2 sm:py-1 text-xs sm:text-[11px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                            >
                              {agentLabel(agent)}
                            </button>
                          ))}
                        </span>
                      )}
                    </span>
                    )}

                    <button
                      type="button"
                      data-compact-touch=""
                      onClick={() => onPromoteMessage(msg)}
                      className="inline-flex items-center gap-1 rounded p-1.5 sm:px-1.5 sm:py-0.5 text-xs sm:text-[11px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ color: 'var(--text-secondary)' }}
                      title="Promote message to Obsidian Vault"
                      aria-label="Promote message to Obsidian Vault"
                    >
                      <BookUp className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.75} />
                      <span className="hidden sm:inline">Promote to Obsidian</span>
                    </button>
                  </div>
                </div>

                <div className="pl-0.5">
                  <MarkdownView
                    content={msg.content}
                    isDark={isDark}
                    onMentionClick={insertMention}
                  />
                </div>

                {msg.details && <TurnDetailsView details={msg.details} />}

                {/* Handoffs made from this message, and where each went */}
                {handoffs.some((h) => h.message_id === msg.id) && (
                  <ul className="mt-1.5 flex flex-wrap gap-1.5 pl-0.5" aria-label="Handoffs">
                    {handoffs
                      .filter((h) => h.message_id === msg.id)
                      .map((h) => (
                        <li
                          key={h.id}
                          className="inline-flex max-w-full items-center gap-1.5 rounded px-2 py-1 sm:px-1.5 sm:py-0.5 text-xs sm:text-[11px]"
                          style={{
                            border: '1px solid var(--border-subtle)',
                            color: ['delivered', 'done', 'stopped'].includes(h.status) ? 'var(--text-muted)' : 'var(--text-secondary)',
                          }}
                          title={h.content}
                        >
                          <CornerDownRight className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />
                          {h.status === 'proposed' ? (
                            <button
                              type="button"
                              data-compact-touch=""
                              onClick={() => {
                                if (!needsConfirm(h.agent) || window.confirm(`${CLAUDE_START_CONFIRM}\n\n${h.content}`)) {
                                  onApproveHandoff(h.id);
                                }
                              }}
                              className="min-w-0 cursor-pointer truncate rounded px-0.5 font-medium hover:bg-[var(--bg-hover)]"
                              style={{ color: 'var(--text-primary)' }}
                              aria-label={`Hand off to ${h.agent}: ${h.content.slice(0, 80)}`}
                              title={`${handoffHint(h.agent)}\n\n${h.content}`}
                            >
                              {`Hand off to ${agentLabel(h.agent)}`}
                              {h.target_room && h.target_room !== h.room_slug ? ` → #${h.target_room}` : ''}
                            </button>
                          ) : (
                            <span className="min-w-0 truncate">
                              {`${agentLabel(h.agent)} · ${
                                h.status === 'delivered' ? 'opened in its app' : `handoff #${h.id} · ${h.status}`
                              }`}
                              {h.target_room && h.target_room !== h.room_slug ? ` → #${h.target_room}` : ''}
                            </span>
                          )}
                          {h.status === 'proposed' && (
                            <button
                              type="button"
                              data-compact-touch=""
                              onClick={() => onCancelHandoff(h.id)}
                              className="cursor-pointer rounded p-0.5 hover:bg-[var(--bg-hover)]"
                              aria-label={`Cancel handoff to ${h.agent}`}
                              title="Cancel"
                            >
                              <X className="h-3.5 w-3.5 sm:h-3 sm:w-3" strokeWidth={1.75} />
                            </button>
                          )}
                        </li>
                      ))}
                  </ul>
                )}
              </article>
              </React.Fragment>
              );
            })}
            </>
          )}

          {/* Active process indicator inside the feed when waiting on a coding agent */}
          {hasActiveProcess && (
            <div
              role="status"
              aria-live="polite"
              className="mt-2 space-y-1.5 px-1"
            >
              {workingAgents.map((agent) => {
                const matchedParticipant = participants.find(
                  (p) => p.name.toLowerCase() === agent.toLowerCase()
                );
                const role = matchedParticipant?.role ?? 'agent';
                return (
                  <div
                    key={`working:${agent}`}
                    className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5"
                    style={{
                      backgroundColor: 'var(--bg-panel)',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <Loader2
                        className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-500"
                        strokeWidth={2}
                        aria-hidden="true"
                      />
                      <AgentBadge
                        name={agent}
                        role={role}
                        isDark={isDark}
                        showRole={false}
                        compact
                      />
                      <span
                        className="truncate text-xs"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        Working on a response…
                      </span>
                    </div>
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span
                        className="font-mono text-[11px] tabular-nums"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {formatElapsed(elapsedFor(`agent:${agent}`, workingSince[agent]))}
                      </span>
                      <button
                        type="button"
                        data-compact-touch=""
                        onClick={() => onStopAgent(agent)}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-1 sm:py-0.5 text-xs sm:text-[11px] transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
                        style={{ color: 'var(--text-secondary)', border: '1px solid var(--border-input)' }}
                        title={`Stop ${agent}'s turn; its place is kept`}
                        aria-label={`Stop ${agent}`}
                      >
                        <Square className="h-3 w-3" strokeWidth={2} aria-hidden="true" />
                        <span>Stop</span>
                      </button>
                    </span>
                  </div>
                );
              })}

              {activeHandoffs.map((h) => (
                <div
                  key={`handoff:${h.id}`}
                  className="flex items-center justify-between gap-3 rounded-lg px-3 py-2.5"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    border: '1px solid var(--border-subtle)',
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Loader2
                      className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-500"
                      strokeWidth={2}
                      aria-hidden="true"
                    />
                    <AgentBadge
                      name={`${h.agent} session`}
                      role="worker"
                      isDark={isDark}
                      showRole={false}
                      compact
                    />
                    <span
                      className="truncate text-xs"
                      style={{ color: 'var(--text-secondary)' }}
                    >
                      {h.status === 'running'
                        ? `Running session #${h.id}…`
                        : `Queued session #${h.id}…`}
                    </span>
                  </div>
                  <span
                    className="shrink-0 font-mono text-[11px] tabular-nums"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {formatElapsed(elapsedFor(`handoff:${h.id}`, h.status === 'running' ? h.delivered_at : null))}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Bottom Composer */}
      <div
        className="atrium-composer-wrap shrink-0 px-3 sm:px-6 pt-2 sm:pb-4"
        style={{ backgroundColor: 'var(--bg-canvas)' }}
      >
        <div className="mx-auto max-w-3xl">
          {agentHandles.length > 0 && (
            <div className="mb-1.5 flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <span
                className="text-xs sm:text-[11px] shrink-0"
                style={{ color: 'var(--text-muted)' }}
              >
                Mention:
              </span>
              {agentHandles.map((handle) => {
                const palette = getParticipantPalette(
                  handle,
                  participants.find((p) => p.name.toLowerCase() === handle.toLowerCase())?.role,
                  isDark,
                );
                return (
                <button
                  key={handle}
                  type="button"
                  data-compact-touch=""
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertMention(handle)}
                  className="rounded px-2 py-1 sm:px-1.5 sm:py-0.5 font-mono text-xs sm:text-[11px] transition-opacity hover:opacity-80 cursor-pointer shrink-0"
                  style={{
                    backgroundColor: palette.bg,
                    color: palette.text,
                    border: `1px solid ${palette.border}`,
                  }}
                >
                  @{handle}
                </button>
                );
              })}
            </div>
          )}

          {/* Compact status mirror above composer for screen readers and when scrolled up */}
          <div role="status" aria-live="polite" className="sr-only">
            {workingAgents.length > 0
              ? `${workingAgents.join(' and ')} ${workingAgents.length === 1 ? 'is' : 'are'} working on a response`
              : ''}
          </div>
          <div
            className="flex items-end gap-1.5 rounded-2xl border border-[var(--border-input)] p-1.5 sm:block sm:rounded-xl sm:p-0 transition-[border-color,box-shadow] focus-within:border-[var(--ring-focus)] focus-within:shadow-[0_0_0_1px_var(--ring-focus)]"
            style={{ backgroundColor: 'var(--bg-elevated)' }}
          >
            <label htmlFor="atrium-composer" className="sr-only">
              Message #{room?.slug ?? 'room'}
            </label>
            <textarea
              id="atrium-composer"
              ref={textareaRef}
              rows={1}
              value={composerValue}
              onChange={(e) => onComposerChange(e.target.value)}
              onKeyDown={handleKeyDown}
              enterKeyHint={isTouch ? 'enter' : 'send'}
              placeholder={`Message #${room?.slug ?? 'general'}`}
              className="block min-h-[38px] sm:min-h-[56px] w-full flex-1 resize-none border-0 bg-transparent px-2.5 py-1.5 sm:px-3.5 sm:pt-2.5 sm:pb-1.5 text-base sm:text-sm leading-snug sm:leading-relaxed focus:outline-none focus-visible:outline-none! placeholder:text-[var(--text-muted)]"
              style={{ color: 'var(--text-primary)' }}
            />

            {/* Mobile inline Send button — stays on the same row as the textarea */}
            <button
              type="button"
              data-compact-touch=""
              onClick={() => void onSendMessage()}
              disabled={!composerValue.trim() || sending}
              aria-label={sending ? 'Sending message' : 'Send message'}
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-opacity disabled:opacity-40 cursor-pointer sm:hidden"
              style={{
                backgroundColor: 'var(--accent)',
                color: 'var(--accent-fg)',
              }}
            >
              {sending ? (
                <Loader2 className="h-4 w-4 animate-spin" strokeWidth={2} />
              ) : (
                <Send className="h-4 w-4" strokeWidth={1.75} />
              )}
            </button>

            {/* Desktop footer bar */}
            <div className="hidden sm:flex items-center justify-between px-3 pb-2 pt-1">
              <span
                className="text-[11px]"
                style={{ color: 'var(--text-muted)' }}
              >
                {!isTouch && (
                  <span>Enter to send · Shift+Enter for a new line</span>
                )}
              </span>

              <button
                type="button"
                onClick={() => void onSendMessage()}
                disabled={!composerValue.trim() || sending}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-opacity disabled:opacity-40 cursor-pointer"
                style={{
                  backgroundColor: 'var(--accent)',
                  color: 'var(--accent-fg)',
                }}
              >
                <Send className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{sending ? 'Sending...' : 'Send'}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

function RoomEditor({
  room,
  onSave,
  onCancel,
}: {
  room: Room;
  onSave: (patch: { name?: string; project_path?: string | null }) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(room.name);
  const [folder, setFolder] = useState(room.project_path ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fieldStyle = {
    color: 'var(--text-primary)',
    backgroundColor: 'var(--bg-elevated)',
    border: '1px solid var(--border-input)',
  };
  return (
    <form
      className="flex flex-wrap items-end gap-2 px-3 py-2 text-xs sm:px-4"
      style={{ borderBottom: '1px solid var(--border-subtle)', backgroundColor: 'var(--bg-panel)' }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
      }}
      onSubmit={async (e) => {
        e.preventDefault();
        const patch: { name?: string; project_path?: string | null } = {};
        if (name.trim() && name.trim() !== room.name) patch.name = name.trim();
        const nextFolder = folder.trim() || null;
        if (nextFolder !== (room.project_path ?? null)) patch.project_path = nextFolder;
        if (!Object.keys(patch).length) return onCancel();
        setSaving(true);
        setError(null);
        try {
          await onSave(patch);
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setSaving(false);
        }
      }}
    >
      <label className="flex min-w-40 flex-1 flex-col gap-1">
        <span style={{ color: 'var(--text-muted)' }}>Room name</span>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="rounded px-2 py-1 text-base sm:text-xs"
          style={fieldStyle}
        />
      </label>
      <label className="flex min-w-56 flex-[2] flex-col gap-1">
        <span style={{ color: 'var(--text-muted)' }}>Project folder (blank for none)</span>
        <input
          value={folder}
          onChange={(e) => setFolder(e.target.value)}
          placeholder="/Users/you/Developer/project"
          className="rounded px-2 py-1 font-mono text-base sm:text-xs"
          style={fieldStyle}
        />
      </label>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onCancel}
          className="rounded px-2.5 py-1 transition-colors hover:bg-[var(--bg-hover)] cursor-pointer"
          style={{ color: 'var(--text-secondary)' }}
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="rounded px-2.5 py-1 font-medium cursor-pointer disabled:opacity-60"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      {error && (
        <p className="w-full" style={{ color: '#ef4444' }} role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
