import type {
  AwayState,
  AtriumSettings,
  DiscoveredProject,
  Message,
  Participant,
  Room,
  VaultNoteSummary,
  Handoff,
} from '../types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const errMsg =
      typeof payload?.error === 'string'
        ? payload.error
        : `Request failed (${response.status})`;
    throw new Error(errMsg);
  }

  return payload as T;
}

export const api = {
  getSettings(): Promise<AtriumSettings> {
    return requestJson<AtriumSettings>('/api/settings');
  },

  updateSettings(patch: {
    obsidianVaultPath?: string;
    obsidianDefaultSubfolder?: string;
    displayName?: string;
  }): Promise<AtriumSettings> {
    return requestJson<AtriumSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  listParticipants(roomSlug?: string): Promise<{ participants: Participant[] }> {
    const qs = roomSlug ? `?room=${encodeURIComponent(roomSlug)}` : '';
    return requestJson<{ participants: Participant[] }>(`/api/participants${qs}`);
  },

  listHandoffs(roomSlug: string): Promise<{ handoffs: Handoff[] }> {
    return requestJson(`/api/rooms/${encodeURIComponent(roomSlug)}/handoffs`);
  },

  handOff(roomSlug: string, messageId: number, agents: string[], targetRoom?: string): Promise<{ handoffs: Handoff[] }> {
    return requestJson(`/api/rooms/${encodeURIComponent(roomSlug)}/handoffs`, {
      method: 'POST',
      body: JSON.stringify({ message_id: messageId, agents, target_room: targetRoom }),
    });
  },

  retryAgent(roomSlug: string, agent: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/rooms/${encodeURIComponent(roomSlug)}/agents/${encodeURIComponent(agent)}/retry`, {
      method: 'POST',
    });
  },

  resetAgent(roomSlug: string, agent: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/rooms/${encodeURIComponent(roomSlug)}/agents/${encodeURIComponent(agent)}/reset`, {
      method: 'POST',
    });
  },

  stopWorker(roomSlug: string): Promise<{ stopped: boolean }> {
    return requestJson(`/api/rooms/${encodeURIComponent(roomSlug)}/worker/stop`, { method: 'POST' });
  },

  restartService(): Promise<{ restarting: boolean }> {
    return requestJson('/api/service/restart', { method: 'POST' });
  },

  approveHandoff(id: number, targetRoom?: string): Promise<{ handoff: Handoff }> {
    return requestJson(`/api/handoffs/${id}/approve`, { method: 'POST', body: JSON.stringify({ target_room: targetRoom }) });
  },

  cancelHandoff(id: number): Promise<{ ok: boolean }> {
    return requestJson(`/api/handoffs/${id}`, { method: 'DELETE' });
  },

  stopAgent(roomSlug: string, agent: string): Promise<{ stopped: boolean }> {
    return requestJson(`/api/rooms/${encodeURIComponent(roomSlug)}/agents/${encodeURIComponent(agent)}/stop`, {
      method: 'POST',
    });
  },

  updateRoom(slug: string, patch: { name?: string; project_path?: string | null }): Promise<{ room: Room }> {
    return requestJson<{ room: Room }>(`/api/rooms/${encodeURIComponent(slug)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  getWorking(): Promise<{ working: Record<string, string[]>; since?: Record<string, Record<string, string>> }> {
    return requestJson('/api/working');
  },

  getAway(): Promise<AwayState> {
    return requestJson<AwayState>('/api/away');
  },

  setAway(enabled: boolean, hours?: number): Promise<AwayState> {
    return requestJson<AwayState>('/api/away', {
      method: 'PUT',
      body: JSON.stringify({ enabled, ...(hours ? { hours } : {}) }),
    });
  },


  listRooms(): Promise<{ rooms: Room[] }> {
    return requestJson<{ rooms: Room[] }>('/api/rooms');
  },

  discoverProjects(scanRoot?: string): Promise<{
    scan_root: string;
    scan_root_exists: boolean;
    obsidian_projects_count: number;
    projects: DiscoveredProject[];
  }> {
    const qs = scanRoot ? `?root=${encodeURIComponent(scanRoot)}` : '';
    return requestJson(`/api/projects/discover${qs}`);
  },

  importProjects(
    projects: Array<{ name: string; project_path: string }>
  ): Promise<{ imported_count: number; rooms: Room[] }> {
    return requestJson('/api/projects/import', {
      method: 'POST',
      body: JSON.stringify({ projects }),
    });
  },

  createRoom(input: {
    name: string;
    project_path?: string;
  }): Promise<{ room: Room }> {
    return requestJson<{ room: Room }>('/api/rooms', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteRoom(slug: string): Promise<{ deleted: boolean }> {
    return requestJson<{ deleted: boolean }>(
      `/api/rooms/${encodeURIComponent(slug)}`,
      { method: 'DELETE' }
    );
  },

  getMessages(
    slug: string,
    limit = 150,
    beforeId?: number
  ): Promise<{ room_slug: string; messages: Message[]; has_more?: boolean }> {
    const before = beforeId ? `&before_id=${beforeId}` : '';
    return requestJson<{ room_slug: string; messages: Message[]; has_more?: boolean }>(
      `/api/rooms/${encodeURIComponent(slug)}/messages?limit=${limit}${before}`
    );
  },

  postMessage(
    slug: string,
    input: { content: string; sender_name: string; sender_role?: string }
  ): Promise<{ message: Message }> {
    return requestJson<{ message: Message }>(
      `/api/rooms/${encodeURIComponent(slug)}/messages`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  },

  getPlan(slug: string): Promise<{
    room_slug: string;
    plan_markdown: string;
    updated_at: string;
  }> {
    return requestJson(`/api/rooms/${encodeURIComponent(slug)}/plan`);
  },

  updatePlan(
    slug: string,
    planMarkdown: string,
    updatedBy: string
  ): Promise<{
    room_slug: string;
    plan_markdown: string;
    updated_at: string;
    updated_by: string;
  }> {
    return requestJson(`/api/rooms/${encodeURIComponent(slug)}/plan`, {
      method: 'PUT',
      body: JSON.stringify({
        plan_markdown: planMarkdown,
        updated_by: updatedBy,
      }),
    });
  },

  publishToVault(
    slug: string,
    input: {
      title: string;
      filename?: string;
      subfolder?: string;
      content: string;
    }
  ): Promise<{
    published: boolean;
    relative_path: string;
    absolute_path: string;
    subfolder: string;
    title: string;
    authors: string[];
  }> {
    return requestJson(
      `/api/rooms/${encodeURIComponent(slug)}/publish-vault`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  },

  listVaultNotes(subfolder?: string): Promise<{
    vault_path: string;
    subfolder: string;
    notes: VaultNoteSummary[];
  }> {
    const qs = subfolder ? `?subfolder=${encodeURIComponent(subfolder)}` : '';
    return requestJson(`/api/vault/notes${qs}`);
  },

  readVaultNote(relativePath: string): Promise<{
    relative_path: string;
    content: string;
    updated_at: string;
    size_bytes: number;
  }> {
    return requestJson(
      `/api/vault/note?path=${encodeURIComponent(relativePath)}`
    );
  },
};
