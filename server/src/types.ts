export type TaskStatus = 'open' | 'in_progress' | 'done';

export interface Room {
  id: number;
  slug: string;
  name: string;
  project_path: string | null;
  plan_markdown: string;
  created_at: string;
  updated_at: string;
  message_count?: number;
  open_task_count?: number;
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

export interface Task {
  id: number;
  room_id: number;
  room_slug?: string;
  title: string;
  description: string;
  status: TaskStatus;
  assignee: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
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

export interface MentionEventPayload {
  room: Room;
  message: Message;
  mentions: string[];
  handles: string[];
}
