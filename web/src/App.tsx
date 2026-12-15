import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { ChatPane } from './components/ChatPane';
import { ImportProjectsModal } from './components/ImportProjectsModal';
import { PromoteModal } from './components/PromoteModal';
import { RightPane } from './components/RightPane';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import { api } from './lib/api';
import { useMediaQuery } from './hooks/useMediaQuery';
import type {
  AtriumSettings,
  Message,
  Participant,
  PromoteDraft,
  Room,
  Handoff,
} from './types';

/** #general first, then most recently active (same order as the server's list). */
function sortRooms(list: Room[]): Room[] {
  return [...list].sort((a, b) => {
    if (a.slug === 'general') return -1;
    if (b.slug === 'general') return 1;
    return (b.updated_at ?? '').localeCompare(a.updated_at ?? '');
  });
}

const PAGE_SIZE = 200;

function getInitialTheme(): boolean {
  const stored = localStorage.getItem('atrium.theme');
  if (stored === 'dark') return true;
  if (stored === 'light') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function getInitialHumanName(): string {
  return localStorage.getItem('atrium.humanName')?.trim() || 'you';
}

function getInitialRoomSlug(): string {
  const hash = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  return hash || 'general';
}

const LAST_READ_STORAGE_KEY = 'atrium.lastReadMessageId';

function loadLastReadMap(): Record<string, number> {
  try {
    const raw = localStorage.getItem(LAST_READ_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') return parsed as Record<string, number>;
  } catch {
    // ignore storage errors
  }
  return {};
}

function saveLastReadMap(map: Record<string, number>): void {
  try {
    localStorage.setItem(LAST_READ_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

export function App() {
  const [isDark, setIsDark] = useState<boolean>(getInitialTheme);
  const [humanName, setHumanName] = useState<string>(getInitialHumanName);

  const [rooms, setRooms] = useState<Room[]>([]);
  // Rooms without a project folder (like #general) hand off to a project room the person picks
  const [handoffTargetPick, setHandoffTarget] = useState<string>(() => localStorage.getItem('atrium.handoffTarget') ?? '');
  const [activeRoomSlug, setActiveRoomSlug] = useState<string>(getInitialRoomSlug);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loadingMessages, setLoadingMessages] = useState<boolean>(true);
  const [planMarkdown, setPlanMarkdown] = useState<string>('');
  // Atrium agents answering right now, per room
  const [working, setWorking] = useState<Record<string, string[]>>({});
  const [workingSince, setWorkingSince] = useState<Record<string, Record<string, string>>>({});
  // Older messages above the loaded page
  const [hasEarlier, setHasEarlier] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  // One Sidebar / RightPane at a time: docked on wide screens, a drawer otherwise
  const sidebarDocked = useMediaQuery('(min-width: 768px)');
  const planDocked = useMediaQuery('(min-width: 1024px)');
  // Unread message tracking per room (persisted via lastReadMessageId + live counts)
  const [unreadByRoom, setUnreadByRoom] = useState<Record<string, number>>({});
  const [firstUnreadId, setFirstUnreadId] = useState<number | null>(null);
  // Handoffs (room -> working sessions) for the open room
  const [handoffs, setHandoffs] = useState<Handoff[]>([]);
  const [handoffsVersion, setHandoffsVersion] = useState(0);
  const [planUpdatedAt, setPlanUpdatedAt] = useState<string>('');
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [settings, setSettings] = useState<AtriumSettings | null>(null);

  const [composerValue, setComposerValue] = useState<string>('');
  const [sending, setSending] = useState<boolean>(false);
  const [wsConnected, setWsConnected] = useState<boolean>(false);

  // Responsive layout collapse state
  const [leftCollapsed, setLeftCollapsed] = useState<boolean>(
    () => window.innerWidth < 768
  );
  const [rightCollapsed, setRightCollapsed] = useState<boolean>(
    () => window.innerWidth < 1100
  );

  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [importProjectsOpen, setImportProjectsOpen] = useState<boolean>(false);
  const [promoteDraft, setPromoteDraft] = useState<PromoteDraft | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const activeRoomRef = useRef(activeRoomSlug);
  activeRoomRef.current = activeRoomSlug;
  const wsRef = useRef<WebSocket | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 3400);
  }, []);

  useEffect(() => {
    api
      .getWorking()
      .then((r) => {
        setWorking(r.working);
        setWorkingSince(r.since ?? {});
      })
      .catch(() => {});
  }, [wsConnected]);

  useEffect(() => {
    api
      .listHandoffs(activeRoomSlug)
      .then((r) => setHandoffs(r.handoffs))
      .catch(() => setHandoffs([]));
  }, [activeRoomSlug, handoffsVersion, wsConnected]);

  // A page left open (Mac app window, phone Home Screen app) keeps running the
  // build it loaded. After the server comes back (every restart reconnects the
  // socket), check whether index.html now points at a newer build and reload,
  // unless the person is partway through typing a message.
  const composerValueRef = useRef('');
  composerValueRef.current = composerValue;
  useEffect(() => {
    if (!wsConnected) return;
    const current = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]')?.src;
    if (!current) return;
    void fetch('/', { cache: 'no-store' })
      .then((r) => r.text())
      .then((html) => {
        const latest = html.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/)?.[1];
        if (!latest || new URL(latest, location.href).href === current) return;
        if (!composerValueRef.current.trim()) location.reload();
      })
      .catch(() => {});
  }, [wsConnected]);

  // Follow #room in the address when it changes (links, back/forward)
  useEffect(() => {
    const onHash = () => {
      const slug = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
      if (slug) setActiveRoomSlug(decodeURIComponent(slug));
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Open the room a tapped push notification points at (service worker message)
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'atrium:open') return;
      const slug = String(event.data.hash || '').replace(/^#\/?/, '').trim().toLowerCase();
      if (slug) setActiveRoomSlug(decodeURIComponent(slug));
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    localStorage.setItem('atrium.theme', isDark ? 'dark' : 'light');
  }, [isDark]);

  const handleChangeHumanName = useCallback((nextName: string) => {
    const cleaned = nextName.trim() || 'you';
    setHumanName(cleaned);
    localStorage.setItem('atrium.humanName', cleaned);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({
          type: 'presence',
          name: cleaned,
          role: 'human',
          roomSlug: activeRoomRef.current,
        })
      );
    }
  }, []);

  const markRoomRead = useCallback((slug: string, latestId: number) => {
    if (!slug) return;
    setUnreadByRoom((prev) => {
      if (!prev[slug]) return prev;
      const next = { ...prev };
      delete next[slug];
      return next;
    });
    if (latestId > 0) {
      const stored = loadLastReadMap();
      if ((stored[slug] ?? 0) < latestId) {
        stored[slug] = latestId;
        saveLastReadMap(stored);
      }
    }
  }, []);

  // Load global bootstrap state
  const refreshRoomsAndSettings = useCallback(async () => {
    const [roomsRes, settingsRes, participantsRes] = await Promise.all([
      api.listRooms(),
      api.getSettings(),
      api.listParticipants(),
    ]);
    setRooms(roomsRes.rooms);
    setSettings(settingsRes);
    // A device that never set its own handle uses the name from Settings
    if (!localStorage.getItem('atrium.humanName')?.trim() && settingsRes.displayName) {
      setHumanName(settingsRes.displayName);
    }
    setParticipants(participantsRes.participants);

    // Seed lastRead on first run so existing historical rooms don't all look unread,
    // while highlighting any room with messages newer than what we last read.
    const stored = loadLastReadMap();
    const isFirstInit = Object.keys(stored).length === 0;
    const nextStored = { ...stored };
    const coldUnread: Record<string, number> = {};

    for (const r of roomsRes.rooms) {
      const latest = r.latest_message_id ?? 0;
      if (isFirstInit) {
        nextStored[r.slug] = latest;
      } else if (r.slug === activeRoomRef.current) {
        // the open room is marked read when its messages load (that also finds the first unread)
      } else if (latest > (nextStored[r.slug] ?? 0)) {
        coldUnread[r.slug] = 1;
      }
    }

    saveLastReadMap(nextStored);
    if (Object.keys(coldUnread).length > 0) {
      setUnreadByRoom((prev) => {
        const merged = { ...prev };
        for (const [slug, count] of Object.entries(coldUnread)) {
          merged[slug] = Math.max(merged[slug] ?? 0, count);
        }
        return merged;
      });
    }

    const exists = roomsRes.rooms.some((r) => r.slug === activeRoomRef.current);
    if (!exists && roomsRes.rooms[0]) {
      setActiveRoomSlug(roomsRes.rooms[0].slug);
    }
  }, []);

  useEffect(() => {
    void refreshRoomsAndSettings();
  }, [refreshRoomsAndSettings]);

  // Load room-specific messages and plan
  const loadRoomData = useCallback(async (slug: string) => {
    setLoadingMessages(true);
    try {
      const [msgRes, planRes, participantsRes] = await Promise.all([
        api.getMessages(slug, PAGE_SIZE),
        api.getPlan(slug),
        api.listParticipants(slug),
      ]);
      if (activeRoomRef.current !== slug) return;
      setMessages(msgRes.messages);
      setHasEarlier(Boolean(msgRes.has_more));
      setPlanMarkdown(planRes.plan_markdown);
      setPlanUpdatedAt(planRes.updated_at);
      setParticipants(participantsRes.participants);
      const maxId = msgRes.messages.reduce(
        (acc, m) => (m.sender_role.toLowerCase() === 'system' ? acc : Math.max(acc, m.id)),
        0
      );
      // Where to land: the first message from someone else since this device last read the room
      const lastRead = loadLastReadMap()[slug] ?? 0;
      const firstUnread = lastRead
        ? msgRes.messages.find(
            (m) => m.id > lastRead && !['system', 'human'].includes(m.sender_role.toLowerCase())
          )
        : undefined;
      setFirstUnreadId(firstUnread?.id ?? null);
      markRoomRead(slug, maxId);
      window.history.replaceState(null, '', `#${slug}`);
    } catch {
      // Fallback to general if slug invalid
      if (slug !== 'general') {
        setActiveRoomSlug('general');
      }
    } finally {
      if (activeRoomRef.current === slug) {
        setLoadingMessages(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadRoomData(activeRoomSlug);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(
        JSON.stringify({ type: 'switch_room', roomSlug: activeRoomSlug })
      );
    }
  }, [activeRoomSlug, loadRoomData]);

  // Clear unread count for the active room when window/tab regains visibility
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      const slug = activeRoomRef.current;
      const maxId = messages.reduce(
        (acc, m) => (m.sender_role.toLowerCase() === 'system' ? acc : Math.max(acc, m.id)),
        0
      );
      markRoomRead(slug, maxId);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [messages, markRoomRead]);

  // Reflect total unread count in the browser/app title
  useEffect(() => {
    const total = Object.values(unreadByRoom).reduce((sum, n) => sum + n, 0);
    document.title = total > 0 ? `(${total}) Atrium` : 'Atrium';
  }, [unreadByRoom]);

  // WebSocket live sync with automatic exponential-backoff reconnect
  useEffect(() => {
    let unmounted = false;
    let retryAttempt = 0;
    let reconnectTimer: number | undefined;

    function connect() {
      if (unmounted) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        retryAttempt = 0;
        setWsConnected(true);
        ws.send(
          JSON.stringify({
            type: 'hello',
            name: localStorage.getItem('atrium.humanName')?.trim() || 'you',
            role: 'human',
            roomSlug: activeRoomRef.current,
          })
        );
      };

      ws.onmessage = (event) => {
        try {
          const packet = JSON.parse(event.data) as {
            type: string;
            payload: Record<string, unknown>;
          };

          switch (packet.type) {
            case 'room:created': {
              const room = packet.payload.room as Room;
              setRooms((prev) =>
                prev.some((r) => r.id === room.id) ? prev : sortRooms([...prev, room])
              );
              break;
            }
            case 'room:updated': {
              const room = packet.payload.room as Room;
              setRooms((prev) =>
                prev.map((r) => (r.id === room.id ? room : r))
              );
              break;
            }
            case 'room:deleted': {
              const deletedSlug = packet.payload.roomSlug as string;
              setRooms((prev) => prev.filter((r) => r.slug !== deletedSlug));
              if (activeRoomRef.current === deletedSlug) {
                setActiveRoomSlug('general');
              }
              break;
            }
            case 'message:created': {
              const roomSlug = packet.payload.roomSlug as string;
              const message = packet.payload.message as Message;
              const isSystem = message.sender_role.toLowerCase() === 'system';
              setRooms((prev) =>
                sortRooms(
                  prev.map((r) =>
                    r.slug === roomSlug
                      ? {
                          ...r,
                          message_count: (r.message_count ?? 0) + 1,
                          latest_message_id: isSystem
                            ? r.latest_message_id
                            : Math.max(r.latest_message_id ?? 0, message.id),
                          updated_at: message.created_at,
                        }
                      : r
                  )
                )
              );
              if (roomSlug === activeRoomRef.current) {
                setMessages((prev) =>
                  prev.some((m) => m.id === message.id)
                    ? prev
                    : [...prev, message]
                );
                if (!isSystem) {
                  if (document.visibilityState === 'visible') {
                    markRoomRead(roomSlug, message.id);
                  } else if (message.sender_role.toLowerCase() !== 'human') {
                    setUnreadByRoom((prev) => ({
                      ...prev,
                      [roomSlug]: (prev[roomSlug] ?? 0) + 1,
                    }));
                  }
                }
              } else if (!isSystem) {
                setUnreadByRoom((prev) => ({
                  ...prev,
                  [roomSlug]: (prev[roomSlug] ?? 0) + 1,
                }));
              }
              break;
            }
            case 'plan:updated': {
              const roomSlug = packet.payload.roomSlug as string;
              const nextPlan = packet.payload.plan_markdown as string;
              const updatedAt = packet.payload.updated_at as string;
              setRooms((prev) =>
                prev.map((r) =>
                  r.slug === roomSlug
                    ? { ...r, plan_markdown: nextPlan, updated_at: updatedAt }
                    : r
                )
              );
              if (roomSlug === activeRoomRef.current) {
                setPlanMarkdown(nextPlan);
                setPlanUpdatedAt(updatedAt);
              }
              break;
            }
            case 'agents:working': {
              const { roomSlug, agents, since } = packet.payload as {
                roomSlug: string;
                agents: string[];
                since?: Record<string, string>;
              };
              setWorking((prev) => ({ ...prev, [roomSlug]: agents }));
              setWorkingSince((prev) => ({ ...prev, [roomSlug]: since ?? {} }));
              break;
            }
            case 'away:updated': {
              // AwayToggle listens for this instead of polling
              window.dispatchEvent(new CustomEvent('atrium:away', { detail: packet.payload.away }));
              break;
            }
            case 'handoffs:updated': {
              setHandoffsVersion((v) => v + 1);
              break;
            }
            case 'participants:updated': {
              const list = packet.payload.participants as Participant[];
              setParticipants(list);
              break;
            }
            case 'settings:updated': {
              const nextSettings = packet.payload.settings as AtriumSettings;
              setSettings(nextSettings);
              break;
            }
            default:
              break;
          }
        } catch {
          // Ignore malformed WS payloads
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!unmounted) {
          const delay = Math.min(1000 * 2 ** retryAttempt, 8000);
          retryAttempt += 1;
          reconnectTimer = window.setTimeout(connect, delay);
        }
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    connect();
    return () => {
      unmounted = true;
      if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
      wsRef.current?.close();
    };
  }, []);

  const activeRoom =
    rooms.find((r) => r.slug === activeRoomSlug) ?? rooms[0] ?? null;

  const handleSelectRoom = (slug: string) => {
    setActiveRoomSlug(slug);
    if (window.innerWidth < 768) {
      setLeftCollapsed(true);
    }
  };

  const handleCreateRoom = async (input: {
    name: string;
    project_path?: string;
  }) => {
    const { room } = await api.createRoom(input);
    setRooms((prev) => (prev.some((r) => r.id === room.id) ? prev : [...prev, room]));
    setActiveRoomSlug(room.slug);
    if (window.innerWidth < 768) {
      setLeftCollapsed(true);
    }
  };

  const handleLoadEarlier = async () => {
    const slug = activeRoomSlug;
    const oldest = messages[0]?.id;
    if (!oldest || loadingEarlier) return;
    setLoadingEarlier(true);
    const el = document.querySelector<HTMLElement>('[role="log"]')?.parentElement ?? null;
    const fromBottom = el ? el.scrollHeight - el.scrollTop : 0;
    try {
      const res = await api.getMessages(slug, PAGE_SIZE, oldest);
      if (activeRoomRef.current !== slug) return;
      setMessages((prev) => {
        const have = new Set(prev.map((m) => m.id));
        return [...res.messages.filter((m) => !have.has(m.id)), ...prev];
      });
      setHasEarlier(Boolean(res.has_more));
      // Keep the view where it was while older messages appear above
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - fromBottom;
      });
    } catch (err) {
      showToast(`Couldn't load earlier messages: ${(err as Error).message}`);
    } finally {
      setLoadingEarlier(false);
    }
  };

  const handleEditRoom = async (patch: { name?: string; project_path?: string | null }) => {
    const res = await api.updateRoom(activeRoomSlug, patch);
    setRooms((prev) => prev.map((r) => (r.id === res.room.id ? res.room : r)));
    showToast('Room updated');
  };

  const handleDeleteRoom = async (slug: string) => {
    await api.deleteRoom(slug);
    setRooms((prev) => prev.filter((r) => r.slug !== slug));
    if (activeRoomSlug === slug) {
      setActiveRoomSlug('general');
    }
  };

  const handleSendMessage = async () => {
    if (!activeRoom || !composerValue.trim() || sending) return;
    const text = composerValue;
    setComposerValue('');
    setSending(true);
    try {
      const { message } = await api.postMessage(activeRoom.slug, {
        content: text,
        sender_name: humanName,
        sender_role: 'human',
      });
      setMessages((prev) =>
        prev.some((m) => m.id === message.id) ? prev : [...prev, message]
      );
    } catch (err) {
      setComposerValue(text);
      showToast(err instanceof Error ? err.message : 'Failed to send message');
    } finally {
      setSending(false);
    }
  };

  const handleSavePlan = async (markdown: string) => {
    if (!activeRoom) return;
    const res = await api.updatePlan(activeRoom.slug, markdown, humanName);
    setPlanMarkdown(res.plan_markdown);
    setPlanUpdatedAt(res.updated_at);
    showToast('Shared plan saved');
  };


  const openPromoteForPlan = (markdown: string) => {
    if (!activeRoom) return;
    const headingMatch = markdown.match(/^#\s+(.+)$/m);
    const derivedTitle = headingMatch?.[1]?.trim() || `${activeRoom.name} Plan`;
    setPromoteDraft({
      title: derivedTitle,
      filename: `${activeRoom.slug} - ${derivedTitle}`,
      subfolder: settings?.obsidianDefaultSubfolder || 'Atrium',
      content: markdown,
      sourceLabel: 'Pinned Plan',
    });
  };

  const openPromoteForMessage = (msg: Message) => {
    if (!activeRoom) return;
    const firstLine = msg.content
      .split('\n')
      .map((l) => l.replace(/^[#>*\-\s`]+/, '').trim())
      .find(Boolean);
    const shortTopic = (firstLine || `Note from ${msg.sender_name}`).slice(0, 56);
    const datePrefix = msg.created_at.slice(0, 10);

    setPromoteDraft({
      title: shortTopic,
      filename: `${datePrefix} ${shortTopic}`,
      subfolder: settings?.obsidianDefaultSubfolder || 'Atrium',
      content: msg.content,
      sourceLabel: `Message by ${msg.sender_name}`,
    });
  };

  const handleInsertMentionFromSidebar = (handle: string) => {
    const clean = handle.replace(/^@/, '');
    setComposerValue((prev) =>
      prev && !prev.endsWith(' ') && !prev.endsWith('\n')
        ? `${prev} @${clean} `
        : `${prev}@${clean} `
    );
    if (window.innerWidth < 768) {
      setLeftCollapsed(true);
    }
  };


  const hasFolder = (r: Room | null | undefined) => !!r?.project_path && !r.project_path.includes(';');
  const projectRooms = rooms.filter(hasFolder).map((r) => ({ slug: r.slug, name: r.name }));
  const folderless = !!activeRoom && !hasFolder(activeRoom);
  const handoffTarget = projectRooms.some((r) => r.slug === handoffTargetPick)
    ? handoffTargetPick
    : (projectRooms[0]?.slug ?? '');
  const targetFor = () => (folderless ? handoffTarget : undefined);

  return (
    <div className="relative flex h-full w-full overflow-hidden">
      {/* Left Sidebar: docked from 768px, a drawer below (one instance either way) */}
      {!leftCollapsed && (
        <div
          className={sidebarDocked ? 'flex h-full' : 'fixed inset-0 z-40 flex bg-black/45'}
          onClick={(e) => {
            if (!sidebarDocked && e.target === e.currentTarget) setLeftCollapsed(true);
          }}
        >
          <Sidebar
            rooms={rooms}
            activeRoomSlug={activeRoomSlug}
            unreadByRoom={unreadByRoom}
            workingByRoom={working}
            participants={participants}
            settings={settings}
            isDark={isDark}
            onSelectRoom={handleSelectRoom}
            onCreateRoom={handleCreateRoom}
            onDeleteRoom={handleDeleteRoom}
            onInsertMention={handleInsertMentionFromSidebar}
            onOpenImportProjects={() => {
              if (!sidebarDocked) setLeftCollapsed(true);
              setImportProjectsOpen(true);
            }}
            onOpenSettings={() => {
              if (!sidebarDocked) setLeftCollapsed(true);
              setSettingsOpen(true);
            }}
            onToggleTheme={() => setIsDark((d) => !d)}
            onCollapse={() => setLeftCollapsed(true)}
          />
        </div>
      )}

      {/* Center Live Chat Feed */}
      <ChatPane
        firstUnreadId={firstUnreadId}
        projectRooms={projectRooms}
        handoffTarget={folderless ? handoffTarget : null}
        onHandoffTargetChange={(slug) => {
          setHandoffTarget(slug);
          localStorage.setItem('atrium.handoffTarget', slug);
        }}
        room={activeRoom}
        messages={messages}
        loadingMessages={loadingMessages}
        participants={participants}
        workingAgents={activeRoom ? (working[activeRoom.slug] ?? []) : []}
        workingSince={activeRoom ? (workingSince[activeRoom.slug] ?? {}) : {}}
        onStopAgent={(agent) => {
          if (activeRoomSlug) void api.stopAgent(activeRoomSlug, agent).catch((err) => window.alert((err as Error).message));
        }}
        hasEarlier={hasEarlier}
        loadingEarlier={loadingEarlier}
        onLoadEarlier={() => void handleLoadEarlier()}
        onEditRoom={handleEditRoom}
        handoffs={handoffs}
        onHandOff={(msg, agents) => {
          void api.handOff(activeRoomSlug, msg.id, agents, targetFor()).catch((err) => window.alert((err as Error).message));
        }}
        onRetryAgent={(agent) => {
          if (activeRoomSlug) void api.retryAgent(activeRoomSlug, agent).catch((err) => window.alert((err as Error).message));
        }}
        onFreshConversation={(agent) => {
          if (
            activeRoomSlug &&
            window.confirm(`Start a fresh conversation for ${agent} in this room? It forgets its earlier turns here.`)
          ) {
            void api.resetAgent(activeRoomSlug, agent).catch((err) => window.alert((err as Error).message));
          }
        }}
        onStopWorker={() => {
          if (activeRoomSlug && window.confirm('Stop the session working on a handoff from this room? Files it already changed stay changed.')) {
            void api.stopWorker(activeRoomSlug).catch(() => {});
          }
        }}
        onApproveHandoff={(id) => {
          void api.approveHandoff(id, targetFor()).catch((err) => window.alert(`Couldn't hand it off: ${(err as Error).message}`));
        }}
        onCancelHandoff={(id) => {
          void api.cancelHandoff(id).catch(() => {});
        }}
        composerValue={composerValue}
        onComposerChange={setComposerValue}
        onSendMessage={handleSendMessage}
        sending={sending}
        humanName={humanName}
        wsConnected={wsConnected}
        isDark={isDark}
        leftCollapsed={leftCollapsed}
        rightCollapsed={rightCollapsed}
        unreadOtherRoomsCount={Object.entries(unreadByRoom).reduce(
          (sum, [slug, count]) => (slug === activeRoomSlug ? sum : sum + count),
          0
        )}
        onToggleLeft={() => setLeftCollapsed((c) => !c)}
        onToggleRight={() => setRightCollapsed((c) => !c)}
        onOpenSettings={() => setSettingsOpen(true)}
        onPromoteMessage={openPromoteForMessage}
      />

      {/* Plan pane: docked from 1024px, a drawer below (one instance either way) */}
      {!rightCollapsed && (
        <div
          className={planDocked ? 'flex h-full' : 'fixed inset-0 z-40 flex justify-end bg-black/45'}
          onClick={(e) => {
            if (!planDocked && e.target === e.currentTarget) setRightCollapsed(true);
          }}
        >
          <RightPane
            room={activeRoom}
            planMarkdown={planMarkdown}
            planUpdatedAt={planUpdatedAt}
            isDark={isDark}
            onSavePlan={handleSavePlan}
            onPromotePlan={openPromoteForPlan}
            onCollapse={() => setRightCollapsed(true)}
          />
        </div>
      )}

      {/* Promote to Obsidian Preview Modal */}
      <PromoteModal
        draft={promoteDraft}
        roomSlug={activeRoom?.slug ?? 'general'}
        settings={settings}
        onClose={() => setPromoteDraft(null)}
        onOpenSettings={() => setSettingsOpen(true)}
        onPublished={(relativePath) =>
          showToast(`Promoted to Obsidian: ${relativePath}`)
        }
      />

      {/* Import Local Projects Modal */}
      <ImportProjectsModal
        open={importProjectsOpen}
        onClose={() => setImportProjectsOpen(false)}
        onImported={(importedRooms) => {
          void api.listRooms().then((r) => setRooms(r.rooms));
          if (importedRooms[0]) {
            setActiveRoomSlug(importedRooms[0].slug);
            showToast(
              `Imported ${importedRooms.length} project${
                importedRooms.length === 1 ? '' : 's'
              }`
            );
          }
        }}
      />

      {/* Settings + MCP Snippets Modal */}
      <SettingsModal
        open={settingsOpen}
        roomSlug={activeRoom?.slug ?? 'general'}
        settings={settings}
        humanName={humanName}
        onChangeHumanName={handleChangeHumanName}
        onSettingsUpdated={(updated) => setSettings(updated)}
        onClose={() => setSettingsOpen(false)}
      />

      {/* Subtle Toast Banner */}
      {toast && (
        <div
          role="status"
          className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-medium"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            border: '1px solid var(--border-strong)',
            color: 'var(--text-primary)',
            boxShadow: '0 10px 25px -8px rgba(0, 0, 0, 0.25)',
          }}
        >
          <CheckCircle2
            className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
            strokeWidth={1.75}
          />
          <span>{toast}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="ml-1 rounded p-0.5 opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="h-3 w-3" strokeWidth={1.75} />
          </button>
        </div>
      )}
    </div>
  );
}
