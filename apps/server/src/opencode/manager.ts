import type { ProviderInfo, UsageSummary } from '@opencode-studio/shared';
import type { StudioConfig } from '../config.ts';
import type { StudioRepository } from '../db/repo.ts';
import type { StudioEventBus } from '../events.ts';
import type { PushNotificationService } from '../push/service.ts';
import { OpenCodeHttpClient, type OpenCodeRawEvent } from './client.ts';

interface ManagedHostClient {
  hostId: string;
  client: OpenCodeHttpClient;
  abortController: AbortController;
}

export class OpenCodeManager {
  private readonly clients = new Map<string, ManagedHostClient>();
  private readonly autoDetectedSessions = new Set<string>();
  private readonly syncingHosts = new Set<string>();
  private onSessionSyncedHook: ((sessionId: string) => void) | null = null;
  private onSessionTurnCompleteHook: ((sessionId: string) => void) | null = null;
  private stopped = false;
  private readonly config: StudioConfig;
  private readonly repo: StudioRepository;
  private readonly events: StudioEventBus;
  private readonly push: PushNotificationService;

  constructor(
    config: StudioConfig,
    repo: StudioRepository,
    events: StudioEventBus,
    push: PushNotificationService
  ) {
    this.config = config;
    this.repo = repo;
    this.events = events;
    this.push = push;
  }

  setOnSessionSynced(handler: (sessionId: string) => void): void {
    this.onSessionSyncedHook = handler;
  }

  setOnSessionTurnComplete(handler: (sessionId: string) => void): void {
    this.onSessionTurnCompleteHook = handler;
  }

  async startLocal(): Promise<void> {
    await this.registerHost('local', this.config.localOpencodeUrl, this.config.localOpencodePassword);
  }

  async registerHost(hostId: string, baseUrl: string, password?: string | null): Promise<void> {
    this.unregisterHost(hostId);

    const client = new OpenCodeHttpClient({ baseUrl, password });
    const abortController = new AbortController();
    this.clients.set(hostId, { hostId, client, abortController });

    const health = await client.health();
    const host = this.repo.updateHostStatus(hostId, health.healthy ? 'connected' : 'disconnected', {
      message: health.healthy
        ? `Connected to ${baseUrl}`
        : `Cannot reach ${baseUrl}: ${health.error || 'Waiting for opencode serve'}`,
      opencodeVersion: health.version,
    });
    if (host) {
      this.events.publish('host.status', host);
    }

    if (health.healthy) {
      await this.syncHostSessions(hostId).catch(() => {});
    }

    void this.runEventLoop(hostId, client, abortController.signal);
  }

  unregisterHost(hostId: string): void {
    const existing = this.clients.get(hostId);
    if (existing) {
      existing.abortController.abort();
      this.clients.delete(hostId);
    }
  }

  getClient(hostId: string): OpenCodeHttpClient | null {
    return this.clients.get(hostId)?.client ?? null;
  }

  /**
   * If a session was created while OpenCode was offline (`offline_...`), automatically
   * promotes it to a real OpenCode session once the host's server is reachable.
   */
  async ensureLiveSession(
    sessionId: string
  ): Promise<{ client: OpenCodeHttpClient; remoteSessionId: string } | { error: string }> {
    const session = this.repo.getSession(sessionId);
    if (!session) return { error: 'Session not found' };
    const client = this.getClient(session.hostId);
    if (!client) {
      return { error: `Host '${session.hostId}' is not connected.` };
    }

    const hasValidRemoteId =
      Boolean(session.opencodeSessionId) &&
      session.opencodeSessionId.startsWith('ses') &&
      session.opencodeSessionId !== 'undefined';

    if (hasValidRemoteId) {
      return { client, remoteSessionId: session.opencodeSessionId };
    }

    const health = await client.health();
    if (!health.healthy) {
      return {
        error: `Cannot reach OpenCode at ${client.baseUrl}: ${health.error || 'server not running'}`,
      };
    }

    const created = await client.createSession(session.title, session.workspacePath ?? undefined);
    const updated = this.repo.replaceOpencodeSessionId(session.id, created.id);
    if (updated) {
      this.events.publish('session.changed', updated);
    }
    const host = this.repo.updateHostStatus(session.hostId, 'connected', {
      message: `Connected to ${client.baseUrl}`,
      opencodeVersion: health.version,
    });
    if (host) this.events.publish('host.status', host);
    return { client, remoteSessionId: created.id };
  }

  /**
   * Automatically summarizes a concise 3-6 word session title based on the user's first prompt.
   * Uses OpenCode's native auto-title if generated, otherwise runs a lightweight ephemeral
   * OpenCode summarization turn (deleted immediately afterwards) with a clean heuristic fallback.
   */
  async autoSummarizeTitle(sessionMetaId: string, firstPrompt: string): Promise<void> {
    const initial = this.repo.getSession(sessionMetaId);
    if (!initial || initial.titleLocked || !isDefaultSessionTitle(initial.title)) return;

    const client = this.getClient(initial.hostId);
    let generatedTitle: string | null = null;

    if (client) {
      let tempSessionId: string | null = null;
      try {
        const temp = await client.createSession(
          '__studio_title_summary__',
          initial.workspacePath ?? undefined
        );
        tempSessionId = temp.id;

        const snippet = firstPrompt.replace(/\s+/g, ' ').trim().slice(0, 400);
        const summarizePrompt =
          'Reply with ONLY a concise 3 to 6 word title summarizing this request. ' +
          'No quotes, no markdown, no bullets, no trailing period.\n\n' +
          `Request: ${snippet}`;

        await client.sendPrompt(tempSessionId, summarizePrompt, {
          directory: initial.workspacePath ?? undefined,
          async: false,
        });

        // Poll briefly for the short assistant reply (up to 10s)
        for (let attempt = 0; attempt < 12; attempt += 1) {
          if (this.stopped) break;
          const msgs = await client.getMessages(
            tempSessionId,
            initial.workspacePath ?? undefined
          );
          const assistant = [...msgs].reverse().find((m) => m.role === 'assistant');
          const textPart = assistant?.parts.find((p) => p.type === 'text' && p.text?.trim());
          if (textPart?.text) {
            generatedTitle = cleanSummaryTitle(textPart.text);
            if (generatedTitle) break;
          }
          await new Promise((r) => setTimeout(r, 800));
        }
      } catch {
        // Fall through to native title check / heuristic fallback
      } finally {
        if (tempSessionId) {
          await client
            .deleteSession(tempSessionId, initial.workspacePath ?? undefined)
            .catch(() => {});
        }
      }

      // Check if OpenCode itself generated a non-default title on the main session
      if (!generatedTitle && initial.opencodeSessionId.startsWith('ses')) {
        const remote = await client.getSession(
          initial.opencodeSessionId,
          initial.workspacePath ?? undefined
        );
        if (remote?.title && !isDefaultSessionTitle(remote.title)) {
          generatedTitle = cleanSummaryTitle(remote.title);
        }
      }
    }

    const finalTitle = generatedTitle || fallbackTitleFromPrompt(firstPrompt);
    if (!finalTitle) return;

    // Never overwrite if the user manually renamed the session while summarizing
    const latest = this.repo.getSession(sessionMetaId);
    if (!latest || latest.titleLocked || !isDefaultSessionTitle(latest.title)) return;

    const updated = this.repo.setAutoSessionTitle(sessionMetaId, finalTitle);
    if (updated) {
      this.events.publish('session.changed', updated);
    }
  }

  async syncHostSessions(hostId: string): Promise<void> {
    if (this.syncingHosts.has(hostId)) return;
    const client = this.getClient(hostId);
    if (!client) return;
    this.syncingHosts.add(hostId);
    try {
      const remoteSessions = await client.listSessions();
      // Sync root/parent sessions before children so child sessions can inherit parent folders
      const ordered = [...remoteSessions].sort((a, b) => {
        const aHasParent = a.parentId ? 1 : 0;
        const bHasParent = b.parentId ? 1 : 0;
        if (aHasParent !== bHasParent) return aHasParent - bHasParent;
        return (a.time?.created ?? 0) - (b.time?.created ?? 0);
      });

      let foldersChanged = false;
      for (const remote of ordered) {
        if (remote.title === '__studio_title_summary__') continue;
        const existing = this.repo.getSessionByRemoteId(hostId, remote.id);
        const rawTitle = remote.title || 'Untitled Session';
        const parsedTag = parseFolderTagFromTitle(rawTitle);

        let resolvedFolderId: string | null | undefined;
        if (!existing) {
          const metaFolder = resolveMetadataFolder(remote.metadata);
          if (metaFolder.folderId) {
            const byId = this.repo.getFolder(metaFolder.folderId);
            if (byId) resolvedFolderId = byId.id;
          }
          if (!resolvedFolderId && metaFolder.folderPath) {
            const ensured = this.repo.ensureFolderPath(metaFolder.folderPath);
            if (ensured.folder) resolvedFolderId = ensured.folder.id;
            if (ensured.createdAny) foldersChanged = true;
          }
          if (!resolvedFolderId && parsedTag.folderPath) {
            const ensured = this.repo.ensureFolderPath(parsedTag.folderPath);
            if (ensured.folder) resolvedFolderId = ensured.folder.id;
            if (ensured.createdAny) foldersChanged = true;
          }
          if (!resolvedFolderId && remote.parentId) {
            const parent = this.repo.getSessionByRemoteId(hostId, remote.parentId);
            if (parent?.folderId) {
              resolvedFolderId = parent.folderId;
            }
          }
        }

        const createdAt = remote.time?.created
          ? new Date(remote.time.created).toISOString()
          : undefined;
        const lastActivityAt = remote.time?.updated
          ? new Date(remote.time.updated).toISOString()
          : undefined;
        const meta = this.repo.upsertSession({
          hostId,
          opencodeSessionId: remote.id,
          title: parsedTag.cleanTitle || 'Untitled Session',
          folderId: resolvedFolderId,
          workspacePath: remote.directory ?? null,
          createdAt,
          lastActivityAt,
          preserveTimestamps: true,
        });
        this.events.publish('session.changed', meta);
        if (
          meta.workspacePath &&
          meta.links.length === 0 &&
          this.onSessionSyncedHook &&
          !this.autoDetectedSessions.has(meta.id)
        ) {
          this.autoDetectedSessions.add(meta.id);
          this.onSessionSyncedHook(meta.id);
        }
      }

      if (foldersChanged) {
        this.events.publish('folder.changed', { hostId });
      }
    } finally {
      this.syncingHosts.delete(hostId);
    }
  }

  async getProviders(hostId: string): Promise<ProviderInfo[]> {
    const client = this.getClient(hostId);
    if (!client) return this.fallbackProviders();
    const list = await client.listProviders();
    return list.length > 0 ? list : this.fallbackProviders();
  }

  async getUsage(
    hostId: string,
    opts?: { from?: number; to?: number; timezone?: string }
  ): Promise<UsageSummary> {
    const empty: UsageSummary = {
      hostId,
      sessions: 0,
      subagents: 0,
      prompts: 0,
      steps: 0,
      activeDays: 0,
      streak: 0,
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
      tools: { calls: 0, succeeded: 0, failed: 0, unfinished: 0 },
      models: [],
      activity: [],
      limits: null,
    };

    const client = this.getClient(hostId);
    if (!client) {
      return { ...empty, error: `Host '${hostId}' is not connected.` };
    }

    try {
      const [stats, limits] = await Promise.all([
        client.getUsageStats(opts),
        client.getUsageLimits(),
      ]);
      if (!stats) {
        return {
          ...empty,
          limits,
          error: 'Usage statistics require OpenCode v2.',
        };
      }
      return {
        hostId,
        ...stats,
        limits,
      };
    } catch (err) {
      return { ...empty, error: (err as Error).message };
    }
  }

  private fallbackProviders(): ProviderInfo[] {
    return [
      {
        id: 'google-ai-ultra',
        name: 'Google AI Ultra (OpenCode Native)',
        connected: false,
        authMethod: 'google_ai_ultra',
        privacyNote:
          'Connect via `opencode` -> `/connect` -> Google AI Ultra plan on your host. Uses the separate 3P tool allowance under Unpaid Services Terms.',
        models: [
          { id: 'google-ai-ultra/gemini-2.5-pro', name: 'Gemini 2.5 Pro (Ultra)' },
          { id: 'google-ai-ultra/gemini-2.5-flash', name: 'Gemini 2.5 Flash (Ultra)' },
        ],
      },
      {
        id: 'google',
        name: 'Google AI Studio (API Key)',
        connected: false,
        authMethod: 'api_key',
        privacyNote: 'Optional paid-API privacy profile using a Gemini API key.',
        models: [
          { id: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro (API)' },
          { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash (API)' },
        ],
      },
    ];
  }

  private async runEventLoop(
    hostId: string,
    client: OpenCodeHttpClient,
    signal: AbortSignal
  ): Promise<void> {
    let backoffMs = 1500;
    while (!signal.aborted && !this.stopped) {
      try {
        await client.subscribeEvents(signal, (ev) => this.handleOpenCodeEvent(hostId, ev));
        backoffMs = 1500;
      } catch (err) {
        if (signal.aborted || this.stopped) break;
        const health = await client.health();
        if (signal.aborted || this.stopped) break;
        const host = this.repo.updateHostStatus(
          hostId,
          health.healthy ? 'connected' : 'disconnected',
          {
            message: health.healthy
              ? `Connected to ${client.baseUrl}`
              : `Cannot reach ${client.baseUrl}: ${health.error || (err as Error).message}`,
            opencodeVersion: health.version,
          }
        );
        if (host) this.events.publish('host.status', host);
      }

      if (signal.aborted || this.stopped) break;
      await new Promise((r) => setTimeout(r, backoffMs));
      backoffMs = Math.min(backoffMs * 2, 15_000);
    }
  }

  private handleOpenCodeEvent(hostId: string, event: OpenCodeRawEvent): void {
    const props = event.properties ?? {};

    if (event.type === 'server.connected') {
      const host = this.repo.updateHostStatus(hostId, 'connected', {
        message: 'Live SSE connected',
      });
      if (host) this.events.publish('host.status', host);
      void this.syncHostSessions(hostId).catch(() => {});
      return;
    }

    const remoteSessionId = String(
      props.sessionID ??
        (props.info && typeof props.info === 'object'
          ? (props.info as Record<string, unknown>).sessionID
          : '') ??
        ''
    );

    if (
      event.type === 'permission.updated' ||
      event.type === 'permission.asked' ||
      event.type === 'question.asked'
    ) {
      const session = remoteSessionId
        ? this.repo.getSessionByRemoteId(hostId, remoteSessionId)
        : null;
      if (session) {
        const updated = this.repo.updateSessionRuntimeState(
          session.id,
          'waiting_approval',
          session.pendingApprovalCount + 1
        );
        if (updated) this.events.publish('session.changed', updated);
        this.events.publish('session.approval', {
          sessionMetaId: session.id,
          hostId,
          permission: props,
        });
        const isQuestion = event.type === 'question.asked';
        void this.push.notifyAll({
          title: isQuestion ? `Question: ${session.title}` : `Approval needed: ${session.title}`,
          body: String(
            props.title ??
              props.tool ??
              (isQuestion
                ? 'OpenCode asked a multiple-choice question.'
                : 'OpenCode is waiting for tool permission.')
          ),
          url: `/session/${session.id}`,
          tag: `approval-${session.id}`,
        });
      }
      return;
    }

    if (event.type === 'session.idle' && remoteSessionId) {
      const session = this.repo.getSessionByRemoteId(hostId, remoteSessionId);
      if (session) {
        const wasRunning = session.status === 'running';
        const wasActive = session.status !== 'idle' || session.pendingApprovalCount > 0;
        const updated = this.repo.updateSessionRuntimeState(session.id, 'idle', 0, {
          touchActivity: wasActive,
        });
        if (updated) this.events.publish('session.changed', updated);
        if (wasRunning) {
          this.onSessionTurnCompleteHook?.(session.id);
          void this.push.notifyAll({
            title: `Finished: ${session.title}`,
            body: 'OpenCode completed your task.',
            url: `/session/${session.id}`,
            tag: `done-${session.id}`,
          });
        }
      }
      return;
    }

    if (
      (event.type.startsWith('message.') || event.type.startsWith('session.')) &&
      remoteSessionId
    ) {
      const session = this.repo.getSessionByRemoteId(hostId, remoteSessionId);
      if (!session) {
        void this.syncHostSessions(hostId).catch(() => {});
        return;
      }
      if (event.type === 'session.busy' || event.type === 'message.updated') {
        const updated = this.repo.updateSessionRuntimeState(session.id, 'running');
        if (updated) this.events.publish('session.changed', updated);
      } else if (event.type === 'message.created' || event.type === 'message.completed') {
        const updated = this.repo.touchSessionActivity(session.id);
        if (updated && updated.lastActivityAt !== session.lastActivityAt) {
          this.events.publish('session.changed', updated);
        }
      } else if (event.type === 'session.updated') {
        const info =
          props.info && typeof props.info === 'object'
            ? (props.info as Record<string, unknown>)
            : props;
        const timeObj =
          info.time && typeof info.time === 'object'
            ? (info.time as Record<string, unknown>)
            : undefined;
        const rawUpdated = timeObj?.updated;
        if (typeof rawUpdated === 'number' && Number.isFinite(rawUpdated) && rawUpdated > 0) {
          const updated = this.repo.touchSessionActivity(
            session.id,
            new Date(rawUpdated).toISOString()
          );
          if (updated && updated.lastActivityAt !== session.lastActivityAt) {
            this.events.publish('session.changed', updated);
          }
        }
      }
      this.events.publish('session.message', {
        sessionMetaId: session.id,
        hostId,
        opencodeSessionId: remoteSessionId,
        event,
      });
    }
  }

  shutdown(): void {
    this.stopped = true;
    for (const hostId of this.clients.keys()) {
      this.unregisterHost(hostId);
    }
  }
}

export function parseFolderTagFromTitle(rawTitle: string | null | undefined): {
  folderPath: string | null;
  cleanTitle: string;
} {
  const trimmed = (rawTitle || '').trim();
  const match = trimmed.match(/^\[folder:([^\]]+)\]\s*(.*)$/i);
  if (!match) {
    return { folderPath: null, cleanTitle: trimmed || 'Untitled Session' };
  }
  const folderPath = (match[1] || '').trim() || null;
  const remainder = (match[2] || '').trim();
  return {
    folderPath,
    cleanTitle: remainder || folderPath || 'Untitled Session',
  };
}

function resolveMetadataFolder(metadata?: Record<string, unknown>): {
  folderId?: string;
  folderPath?: string;
} {
  if (!metadata) return {};
  const rawId = metadata.studioFolderId ?? metadata.folderId;
  const rawPath = metadata.studioFolder ?? metadata.folder;
  return {
    folderId: typeof rawId === 'string' && rawId.trim() ? rawId.trim() : undefined,
    folderPath: typeof rawPath === 'string' && rawPath.trim() ? rawPath.trim() : undefined,
  };
}

export function isDefaultSessionTitle(title: string | null | undefined): boolean {
  const t = (title || '').trim().toLowerCase();
  return !t || t === 'new session' || t === 'untitled session';
}

function cleanSummaryTitle(raw: string): string | null {
  const firstLine = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return null;
  const cleaned = firstLine
    .replace(/^["'`#*\-\s]+/, '')
    .replace(/["'`.\s]+$/, '')
    .replace(/^title:\s*/i, '')
    .trim();
  if (!cleaned || isDefaultSessionTitle(cleaned)) return null;
  return cleaned.length > 64 ? `${cleaned.slice(0, 61).trimEnd()}...` : cleaned;
}

function fallbackTitleFromPrompt(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New Session';
  const words = cleaned.split(' ').slice(0, 6).join(' ');
  const capped = words.length > 52 ? `${words.slice(0, 49).trimEnd()}...` : words;
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}
