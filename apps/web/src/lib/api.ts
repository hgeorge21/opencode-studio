import type {
  Automation,
  AutomationRun,
  CreateAutomationInput,
  CreateFolderInput,
  CreateHostInput,
  CreateSessionInput,
  DiscoveredHost,
  Folder,
  Host,
  OpenCodePlugin,
  PendingQuestion,
  PromptAttachment,
  PromptDeliveryMode,
  PromptSkillAttachment,
  ProviderInfo,
  SessionLink,
  SessionMessage,
  SessionMeta,
  SkillInfo,
  StudioEvent,
  StudioPreferences,
  UpdateFolderInput,
  UpdateSessionInput,
  UsageSummary,
  WorkspaceLayout,
} from '@opencode-studio/shared';

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error((errBody as { error?: string }).error || `Request failed (${res.status})`);
  }
  return (await res.json()) as T;
}

export const api = {
  // Health & Me
  getHealth: () =>
    apiFetch<{ ok: boolean; runtime: string; connectedHosts: number; totalHosts: number }>('/api/health'),
  getMe: () =>
    apiFetch<{ auth: { userLogin: string; userName: string; viaTailscale: boolean } }>('/api/me'),

  // Folders
  listFolders: () => apiFetch<{ folders: Folder[] }>('/api/folders'),
  createFolder: (input: CreateFolderInput) =>
    apiFetch<{ folder: Folder }>('/api/folders', { method: 'POST', body: JSON.stringify(input) }),
  updateFolder: (id: string, patch: UpdateFolderInput) =>
    apiFetch<{ folder: Folder }>(`/api/folders/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteFolder: (id: string) => apiFetch<{ ok: boolean }>(`/api/folders/${id}`, { method: 'DELETE' }),

  // Sessions
  listSessions: (includeArchived = false) =>
    apiFetch<{ sessions: SessionMeta[] }>(`/api/sessions?includeArchived=${includeArchived}`),
  createSession: (input: CreateSessionInput) =>
    apiFetch<{ session: SessionMeta }>('/api/sessions', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateSession: (id: string, patch: UpdateSessionInput) =>
    apiFetch<{ session: SessionMeta }>(`/api/sessions/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteSession: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),
  getMessages: (sessionId: string, opts?: { cursor?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (opts?.cursor) params.set('cursor', opts.cursor);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return apiFetch<{
      messages: SessionMessage[];
      questions?: PendingQuestion[];
      offline: boolean;
      error?: string;
      nextCursor?: string | null;
      hasMore?: boolean;
    }>(`/api/sessions/${sessionId}/messages${qs ? `?${qs}` : ''}`);
  },
  sendPrompt: (
    sessionId: string,
    text: string,
    model?: string,
    files?: PromptAttachment[],
    delivery?: PromptDeliveryMode,
    skills?: PromptSkillAttachment[]
  ) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${sessionId}/prompt`, {
      method: 'POST',
      body: JSON.stringify({
        text,
        model,
        ...(files && files.length > 0 ? { files } : {}),
        ...(delivery ? { delivery } : {}),
        ...(skills && skills.length > 0 ? { skills } : {}),
      }),
    }),
  listSessionSkills: (sessionId: string) =>
    apiFetch<{ skills: SkillInfo[] }>(`/api/sessions/${sessionId}/skills`),
  abortSession: (sessionId: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${sessionId}/abort`, { method: 'POST' }),
  respondPermission: (
    sessionId: string,
    permissionId: string,
    response: 'once' | 'always' | 'reject'
  ) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${sessionId}/permissions/${permissionId}`, {
      method: 'POST',
      body: JSON.stringify({ response }),
    }),
  replyQuestion: (
    sessionId: string,
    requestId: string,
    payload: {
      source?: 'form' | 'question';
      answers: string[][];
      answerMap?: Record<string, unknown>;
    }
  ) =>
    apiFetch<{ ok: boolean }>(
      `/api/sessions/${sessionId}/questions/${encodeURIComponent(requestId)}/reply`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),
  rejectQuestion: (sessionId: string, requestId: string, source?: 'form' | 'question') =>
    apiFetch<{ ok: boolean }>(
      `/api/sessions/${sessionId}/questions/${encodeURIComponent(requestId)}/reject`,
      {
        method: 'POST',
        body: JSON.stringify({ source }),
      }
    ),
  getSessionDiff: (sessionId: string) =>
    apiFetch<{ diffs: Array<{ file: string; diff: string }> }>(`/api/sessions/${sessionId}/diff`),

  // Studio Preferences
  getSettings: () => apiFetch<{ preferences: StudioPreferences }>('/api/settings'),
  updateSettings: (patch: Partial<StudioPreferences>) =>
    apiFetch<{ preferences: StudioPreferences }>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  // GitHub Links
  addSessionLink: (
    sessionId: string,
    payload: { url?: string; repo?: string; kind?: 'pr' | 'issue'; number?: number }
  ) =>
    apiFetch<{ link: SessionLink }>(`/api/sessions/${sessionId}/links`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getSessionLinkSuggestions: (sessionId: string) =>
    apiFetch<{
      configured: boolean;
      user?: string;
      detectedRepo?: string;
      detectedBranch?: string;
      detectedRepos: Array<{ repo: string; branch: string }>;
      items: Array<{
        kind: 'pr' | 'issue';
        repo: string;
        number: number;
        title: string;
        state: string;
        url: string;
        headBranch?: string;
        baseBranch?: string;
        draft?: boolean;
        updatedAt?: string;
        matchesBranch?: boolean;
        alreadyLinked?: boolean;
      }>;
    }>(`/api/sessions/${sessionId}/links/suggestions`),
  detectSessionLinks: (sessionId: string) =>
    apiFetch<{
      links: SessionLink[];
      repo?: string;
      branch?: string;
      reposScanned: Array<{ repo: string; branch: string }>;
      reason?: string;
    }>(`/api/sessions/${sessionId}/links/detect`, {
      method: 'POST',
    }),
  refreshSessionLink: (sessionId: string, linkId: string) =>
    apiFetch<{ link: SessionLink }>(`/api/sessions/${sessionId}/links/${linkId}/refresh`, {
      method: 'POST',
    }),
  deleteSessionLink: (sessionId: string, linkId: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${sessionId}/links/${linkId}`, { method: 'DELETE' }),
  runLinkPromptAction: (
    sessionId: string,
    linkId: string,
    action: 'inject_context' | 'address_reviews',
    sendNow = true
  ) =>
    apiFetch<{ prompt: string; sent: boolean }>(
      `/api/sessions/${sessionId}/links/${linkId}/prompt-action`,
      { method: 'POST', body: JSON.stringify({ action, sendNow }) }
    ),
  getGitHubStatus: () =>
    apiFetch<{ configured: boolean; user?: string; source?: string }>('/api/github/status'),
  setGitHubToken: (token: string) =>
    apiFetch<{ configured: boolean; user?: string; source?: string }>('/api/github/token', {
      method: 'PUT',
      body: JSON.stringify({ token }),
    }),
  searchGitHub: (q: string, repo?: string, scope?: 'repo' | 'mine' | 'all') => {
    const params = new URLSearchParams({ q });
    if (repo) params.set('repo', repo);
    if (scope) params.set('scope', scope);
    return apiFetch<{
      items: Array<{
        kind: 'pr' | 'issue';
        repo: string;
        number: number;
        title: string;
        state: string;
        url: string;
      }>;
    }>(`/api/github/search?${params.toString()}`);
  },
  getGitHubDetails: (repo: string, kind: 'pr' | 'issue', number: number) =>
    apiFetch<{
      details: {
        repo: string;
        kind: 'pr' | 'issue';
        number: number;
        url: string;
        title: string;
        body: string;
        state: string;
        ciStatus: string;
        reviewState: string;
        unresolvedThreads: number;
        labels: string[];
        author: string;
        headBranch?: string;
        baseBranch?: string;
        reviewComments: Array<{ path: string; line?: number; author: string; body: string }>;
      };
    }>(`/api/github/details?repo=${encodeURIComponent(repo)}&kind=${kind}&number=${number}`),

  // Hosts & SSH
  listHosts: () => apiFetch<{ hosts: Host[] }>('/api/hosts'),
  discoverHosts: () => apiFetch<{ discovered: DiscoveredHost[] }>('/api/hosts/discover'),
  createHost: (input: CreateHostInput) =>
    apiFetch<{ host: Host }>('/api/hosts', { method: 'POST', body: JSON.stringify(input) }),
  deleteHost: (id: string) => apiFetch<{ ok: boolean }>(`/api/hosts/${id}`, { method: 'DELETE' }),
  connectHost: (id: string, autoInstall = false) =>
    apiFetch<{ host: Host }>(`/api/hosts/${id}/connect`, {
      method: 'POST',
      body: JSON.stringify({ autoInstall }),
    }),
  disconnectHost: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/hosts/${id}/disconnect`, { method: 'POST' }),
  browseHost: (id: string, path?: string) =>
    apiFetch<{
      path?: string;
      entries: Array<{ name: string; path: string; isDir: boolean; isGitRepo: boolean }>;
    }>(
      `/api/hosts/${id}/browse${path ? `?path=${encodeURIComponent(path)}` : ''}`
    ),
  listHostBranches: (id: string, path: string) =>
    apiFetch<{
      isGitRepo: boolean;
      currentBranch: string | null;
      branches: string[];
      error?: string;
    }>(`/api/hosts/${id}/branches?path=${encodeURIComponent(path)}`),
  listHostProviders: (id: string) =>
    apiFetch<{ providers: ProviderInfo[] }>(`/api/hosts/${id}/providers`),
  getHostUsage: (
    id: string,
    opts?: { from?: number; to?: number; timezone?: string }
  ) => {
    const params = new URLSearchParams();
    if (opts?.from !== undefined) params.set('from', String(opts.from));
    if (opts?.to !== undefined) params.set('to', String(opts.to));
    if (opts?.timezone) params.set('timezone', opts.timezone);
    const qs = params.toString();
    return apiFetch<{ usage: UsageSummary }>(`/api/hosts/${id}/usage${qs ? `?${qs}` : ''}`);
  },

  // Layouts
  listLayouts: () => apiFetch<{ layouts: WorkspaceLayout[] }>('/api/layouts'),
  saveLayout: (payload: {
    id?: string;
    name: string;
    scope?: 'global' | 'folder';
    folderId?: string | null;
    dockviewJson: Record<string, unknown>;
  }) =>
    apiFetch<{ layout: WorkspaceLayout }>('/api/layouts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteLayout: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/layouts/${id}`, { method: 'DELETE' }),

  // Automations
  listAutomations: () =>
    apiFetch<{ automations: Automation[]; runs: AutomationRun[] }>('/api/automations'),
  createAutomation: (input: CreateAutomationInput) =>
    apiFetch<{ automation: Automation }>('/api/automations', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateAutomation: (id: string, patch: Partial<CreateAutomationInput>) =>
    apiFetch<{ automation: Automation }>(`/api/automations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteAutomation: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/automations/${id}`, { method: 'DELETE' }),
  runAutomation: (id: string) =>
    apiFetch<{ run: AutomationRun }>(`/api/automations/${id}/run`, { method: 'POST' }),

  // Plugins
  listPlugins: (hostId: string, scope: 'global' | 'project', workspacePath?: string) =>
    apiFetch<{ plugins: OpenCodePlugin[] }>(
      `/api/plugins?hostId=${encodeURIComponent(hostId)}&scope=${scope}${
        workspacePath ? `&workspacePath=${encodeURIComponent(workspacePath)}` : ''
      }`
    ),
  installPlugin: (hostId: string, spec: string, scope: 'global' | 'project', workspacePath?: string) =>
    apiFetch<{ plugins: OpenCodePlugin[] }>('/api/plugins', {
      method: 'POST',
      body: JSON.stringify({ hostId, spec, scope, workspacePath }),
    }),
  removePlugin: (hostId: string, spec: string, scope: 'global' | 'project', workspacePath?: string) =>
    apiFetch<{ plugins: OpenCodePlugin[] }>(
      `/api/plugins?hostId=${encodeURIComponent(hostId)}&spec=${encodeURIComponent(spec)}&scope=${scope}${
        workspacePath ? `&workspacePath=${encodeURIComponent(workspacePath)}` : ''
      }`,
      { method: 'DELETE' }
    ),
  getPluginConfig: (hostId: string, scope: 'global' | 'project', workspacePath?: string) =>
    apiFetch<{ path: string; content: string }>(
      `/api/plugins/config?hostId=${encodeURIComponent(hostId)}&scope=${scope}${
        workspacePath ? `&workspacePath=${encodeURIComponent(workspacePath)}` : ''
      }`
    ),
  savePluginConfig: (
    hostId: string,
    content: string,
    scope: 'global' | 'project',
    workspacePath?: string
  ) =>
    apiFetch<{ ok: boolean }>('/api/plugins/config', {
      method: 'PUT',
      body: JSON.stringify({ hostId, content, scope, workspacePath }),
    }),
  reloadHostPlugins: (hostId: string) =>
    apiFetch<{ ok: boolean; message: string }>('/api/plugins/reload', {
      method: 'POST',
      body: JSON.stringify({ hostId }),
    }),

  // Push
  getVapidKey: () => apiFetch<{ publicKey: string }>('/api/push/vapid-key'),
  subscribePush: (sub: {
    endpoint: string;
    keys: { p256dh: string; auth: string };
    deviceLabel?: string;
  }) => apiFetch<{ id: string }>('/api/push/subscribe', { method: 'POST', body: JSON.stringify(sub) }),
  sendTestPush: () => apiFetch<{ sent: number; failed: number }>('/api/push/test', { method: 'POST' }),
};

/**
 * Connects to Control Plane SSE `/api/events` with automatic reconnect & event replay
 * when iOS Safari suspends and later resumes the standalone PWA.
 */
export function connectStudioEvents(onEvent: (event: StudioEvent) => void): () => void {
  let source: EventSource | null = null;
  let lastTimestamp: string | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;

  const eventTypes: StudioEvent['type'][] = [
    'connected',
    'folder.changed',
    'session.changed',
    'session.message',
    'session.approval',
    'host.status',
    'link.updated',
    'automation.run',
    'plugin.changed',
    'settings.changed',
  ];

  const open = () => {
    if (closed) return;
    if (source) source.close();
    const qs = lastTimestamp ? `?since=${encodeURIComponent(lastTimestamp)}` : '';
    source = new EventSource(`/api/events${qs}`);

    for (const type of eventTypes) {
      source.addEventListener(type, (raw) => {
        try {
          const parsed = JSON.parse((raw as MessageEvent).data) as StudioEvent;
          if (parsed.timestamp) lastTimestamp = parsed.timestamp;
          onEvent(parsed);
        } catch {
          // Ignore malformed event
        }
      });
    }

    source.onerror = () => {
      source?.close();
      source = null;
      if (!closed && !reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = null;
          open();
        }, 2500);
      }
    };
  };

  const handleVisibility = () => {
    if (document.visibilityState === 'visible' && (!source || source.readyState !== EventSource.OPEN)) {
      open();
    }
  };

  document.addEventListener('visibilitychange', handleVisibility);
  open();

  return () => {
    closed = true;
    document.removeEventListener('visibilitychange', handleVisibility);
    if (reconnectTimer) clearTimeout(reconnectTimer);
    source?.close();
  };
}
