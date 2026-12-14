
export interface Room {
  id: number;
  slug: string;
  name: string;
  project_path: string | null;
  plan_markdown: string;
  created_at: string;
  updated_at: string;
  message_count?: number;
  latest_message_id?: number;
}

export interface Message {
  id: number;
  room_id: number;
  room_slug?: string;
  sender_name: string;
  sender_role: string;
  content: string;
  mentions: string[];
  created_at: string;
  /** Room agents only: what Atrium gave it and the tool steps behind this answer. */
  details?: TurnDetails;
}

export interface TurnStep {
  tool: string;
  detail: string;
  ok: boolean;
}

export interface TurnDetails {
  context: string[];
  steps: TurnStep[];
  seconds: number;
}

export interface Participant {
  name: string;
  role: string;
  transport: 'mcp' | 'web' | 'hook' | 'recent' | 'atrium';
  connected: boolean;
  room_slug: string | null;
  last_seen_at: string;
  session_count: number;
  /** Rooms where this agent is answering (or, for the worker, running) right now. */
  working_rooms: string[];
  /** Rooms where a Claude handoff session is running now (Claude's entry only). */
  handoff_rooms?: string[];
}

export interface AwayState {
  enabled: boolean;
  until: string | null;
}

export interface AtriumSettings {
  obsidianVaultPath: string;
  obsidianDefaultSubfolder: string;
  vaultConfigured: boolean;
  vaultExists: boolean;
  serverPort: number;
  displayName: string;
}

export interface VaultNoteSummary {
  relative_path: string;
  name: string;
  subfolder: string;
  size_bytes: number;
  updated_at: string;
}

export interface PromoteDraft {
  title: string;
  filename: string;
  subfolder: string;
  content: string;
  sourceLabel: string;
}

export interface DiscoveredProject {
  name: string;
  project_path: string;
  sources: Array<'obsidian' | 'git'>;
  kind?: string;
  status?: string;
  already_in_atrium: boolean;
  existing_room_slug: string | null;
}

export interface Handoff {
  id: number;
  room_slug: string;
  agent: string;
  content: string;
  message_id: number | null;
  created_by: string;
  created_at: string;
  delivered_at: string | null;
  status: 'proposed' | 'delivered' | 'queued' | 'running' | 'done' | 'failed' | 'stopped';
  /** Project room the handoff is for, when it was made in a room without a folder. */
  target_room: string | null;
}
