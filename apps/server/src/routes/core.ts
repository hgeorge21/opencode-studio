import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import {
  CreateFolderInputSchema,
  CreateSessionInputSchema,
  CreateSessionLinkInputSchema,
  PromptAttachmentSchema,
  PromptDeliveryModeSchema,
  PromptSkillAttachmentSchema,
  PushSubscriptionInputSchema,
  UpdateFolderInputSchema,
  UpdateSessionInputSchema,
} from '@opencode-studio/shared';
import type { StudioServices } from '../app.ts';
import { parseGitHubUrl } from '../github/service.ts';
import { isDefaultSessionTitle } from '../opencode/manager.ts';

export function registerCoreRoutes(app: Hono, services: StudioServices): void {
  const { repo, events, opencodeManager, sshManager, github, push } = services;

  // --- Health & Auth Identity ---
  app.get('/api/health', (c) => {
    const hosts = repo.listHosts();
    return c.json({
      ok: true,
      service: 'opencode-studio',
      runtime: typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined' ? 'bun' : 'node',
      connectedHosts: hosts.filter((h) => h.status === 'connected').length,
      totalHosts: hosts.length,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/api/me', (c) => {
    return c.json({
      auth: c.get('auth' as never) ?? { userLogin: 'local', userName: 'Local', viaTailscale: false },
    });
  });

  // --- Realtime SSE Stream (with iOS visibilitychange catch-up via ?since=) ---
  app.get('/api/events', (c) => {
    const since = c.req.query('since');
    return streamSSE(c, async (stream) => {
      await stream.writeSSE({
        event: 'connected',
        data: JSON.stringify({
          type: 'connected',
          timestamp: new Date().toISOString(),
          payload: { ok: true },
        }),
      });

      for (const missed of events.getEventsSince(since)) {
        await stream.writeSSE({
          event: missed.type,
          data: JSON.stringify(missed),
        });
      }

      const unsubscribe = events.subscribe((ev) => {
        void stream.writeSSE({
          event: ev.type,
          data: JSON.stringify(ev),
        });
      });

      const heartbeat = setInterval(() => {
        void stream.writeSSE({ event: 'ping', data: '{}' });
      }, 20_000);

      await new Promise<void>((resolve) => {
        stream.onAbort(() => {
          clearInterval(heartbeat);
          unsubscribe();
          resolve();
        });
      });
    });
  });

  // --- Folders ---
  app.get('/api/folders', (c) => c.json({ folders: repo.listFolders() }));

  app.post('/api/folders', async (c) => {
    const body = CreateFolderInputSchema.parse(await c.req.json());
    const folder = repo.createFolder(body);
    events.publish('folder.changed', folder);
    return c.json({ folder }, 201);
  });

  app.patch('/api/folders/:id', async (c) => {
    const id = c.req.param('id');
    const body = UpdateFolderInputSchema.parse(await c.req.json());
    try {
      const folder = repo.updateFolder(id, body);
      if (!folder) return c.json({ error: 'Folder not found' }, 404);
      events.publish('folder.changed', folder);
      return c.json({ folder });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.delete('/api/folders/:id', (c) => {
    const id = c.req.param('id');
    const ok = repo.deleteFolder(id);
    if (!ok) return c.json({ error: 'Folder not found' }, 404);
    events.publish('folder.changed', { id, deleted: true });
    return c.json({ ok: true });
  });

  // --- Sessions ---
  app.get('/api/sessions', (c) => {
    const includeArchived = c.req.query('includeArchived') === 'true';
    return c.json({ sessions: repo.listSessions({ includeArchived }) });
  });

  app.post('/api/sessions', async (c) => {
    const body = CreateSessionInputSchema.parse(await c.req.json());
    const host = repo.getHost(body.hostId);
    if (!host) return c.json({ error: `Host '${body.hostId}' not found` }, 404);

    const client = opencodeManager.getClient(body.hostId);
    const workspace = body.workspacePath || host.defaultWorkspace || undefined;
    let resolvedBranch: string | null = null;

    if (workspace && body.gitBranch) {
      try {
        resolvedBranch = await sshManager.checkoutGitBranch(
          body.hostId,
          workspace,
          body.gitBranch,
          Boolean(body.createBranch)
        );
      } catch (err) {
        return c.json({ error: (err as Error).message }, 400);
      }
    } else if (workspace) {
      const gitInfo = await sshManager.listGitBranches(body.hostId, workspace).catch(() => null);
      resolvedBranch = gitInfo?.currentBranch ?? null;
    }

    let opencodeSessionId: string;
    let title = body.title || 'New Session';

    if (client) {
      try {
        const remoteTitle = body.title && body.title !== 'New Session' ? body.title : undefined;
        const created = await client.createSession(remoteTitle, workspace);
        opencodeSessionId = created.id;
        title = created.title || title;
        if (body.model) {
          await client.switchModel(opencodeSessionId, body.model, workspace).catch(() => {});
        }
      } catch {
        opencodeSessionId = `offline_${Date.now()}`;
      }
    } else {
      opencodeSessionId = `offline_${Date.now()}`;
    }

    const session = repo.upsertSession({
      hostId: body.hostId,
      opencodeSessionId,
      folderId: body.folderId ?? null,
      title,
      workspacePath: workspace ?? null,
      gitBranch: resolvedBranch,
      model: body.model ?? null,
    });

    events.publish('session.changed', session);
    if (workspace) {
      void github.autoDetectForSession(session.id).catch(() => {});
    }
    return c.json({ session }, 201);
  });

  app.patch('/api/sessions/:id', async (c) => {
    const id = c.req.param('id');
    const body = UpdateSessionInputSchema.parse(await c.req.json());
    const session = repo.updateSession(id, body);
    if (!session) return c.json({ error: 'Session not found' }, 404);
    if (body.model && !session.opencodeSessionId.startsWith('offline_')) {
      const client = opencodeManager.getClient(session.hostId);
      if (client) {
        await client
          .switchModel(session.opencodeSessionId, body.model, session.workspacePath ?? undefined)
          .catch(() => {});
      }
    }
    events.publish('session.changed', session);
    return c.json({ session });
  });

  app.delete('/api/sessions/:id', async (c) => {
    const id = c.req.param('id');
    const existing = repo.getSession(id);
    if (!existing) return c.json({ error: 'Session not found' }, 404);
    const client = opencodeManager.getClient(existing.hostId);
    if (client && !existing.opencodeSessionId.startsWith('offline_')) {
      await client.deleteSession(existing.opencodeSessionId, existing.workspacePath ?? undefined).catch(() => {});
    }
    repo.deleteSession(id);
    events.publish('session.changed', { id, deleted: true });
    return c.json({ ok: true });
  });

  app.get('/api/sessions/:id/messages', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);

    const cursor = c.req.query('cursor')?.trim() || undefined;
    const limitParam = c.req.query('limit');
    const parsedLimit = limitParam ? Number(limitParam) : undefined;
    const limit =
      parsedLimit && Number.isFinite(parsedLimit)
        ? Math.max(1, Math.min(500, Math.floor(parsedLimit)))
        : undefined;

    const live = await opencodeManager.ensureLiveSession(session.id);
    if ('error' in live) {
      return c.json({ messages: [], offline: true, error: live.error, nextCursor: null, hasMore: false });
    }
    try {
      const [page, questions] = await Promise.all([
        live.client.getMessagesWithStatus(
          live.remoteSessionId,
          session.workspacePath ?? undefined,
          { limit, cursor }
        ),
        cursor
          ? Promise.resolve([])
          : live.client.listPendingQuestions(
              live.remoteSessionId,
              session.workspacePath ?? undefined
            ),
      ]);
      if (!cursor && page.latestIsIdle && questions.length === 0 && session.status === 'running') {
        const updated = repo.updateSessionRuntimeState(session.id, 'idle', 0, {
          touchActivity: false,
        });
        if (updated) events.publish('session.changed', updated);
        void github.autoDetectForSession(session.id).catch(() => {});
      }
      return c.json({
        messages: page.messages,
        questions,
        offline: false,
        status: !cursor && page.latestIsIdle && questions.length === 0 ? 'idle' : session.status,
        nextCursor: page.nextCursor,
        hasMore: page.hasMore,
      });
    } catch (err) {
      return c.json({
        messages: [],
        questions: [],
        offline: true,
        error: (err as Error).message,
        nextCursor: null,
        hasMore: false,
      });
    }
  });

  app.post('/api/sessions/:id/prompt', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const body = (await c.req.json()) as {
      text?: string;
      model?: string;
      files?: unknown[];
      skills?: unknown[];
      delivery?: unknown;
    };
    const delivery =
      body.delivery !== undefined ? PromptDeliveryModeSchema.parse(body.delivery) : undefined;
    const text = (body.text || '').trim();
    const files = Array.isArray(body.files)
      ? body.files.map((f) => PromptAttachmentSchema.parse(f))
      : [];
    const skills = Array.isArray(body.skills)
      ? body.skills.map((s) => PromptSkillAttachmentSchema.parse(s))
      : [];
    if (!text && files.length === 0) {
      return c.json({ error: 'Prompt text or attachment is required' }, 400);
    }
    for (const f of files) {
      if (!f.dataUrl.startsWith('data:')) {
        return c.json({ error: 'Attachments must be base64 data URLs' }, 400);
      }
      // OpenCode v2 supports up to 20 MB per attachment (~27 MB base64)
      if (f.dataUrl.length > 28 * 1024 * 1024) {
        return c.json({ error: `Attachment "${f.name || 'image'}" exceeds 20 MB limit.` }, 413);
      }
    }

    const live = await opencodeManager.ensureLiveSession(session.id);
    if ('error' in live) {
      return c.json({ error: live.error }, 503);
    }

    const updated = repo.updateSessionRuntimeState(session.id, 'running');
    if (updated) events.publish('session.changed', updated);

    let shouldAutoSummarize = false;
    if (!session.titleLocked && isDefaultSessionTitle(session.title)) {
      try {
        const existingMsgs = await live.client.getMessages(
          live.remoteSessionId,
          session.workspacePath ?? undefined
        );
        shouldAutoSummarize = !existingMsgs.some((m) => m.role === 'user');
      } catch {
        shouldAutoSummarize = false;
      }
    }

    await live.client.sendPrompt(live.remoteSessionId, text, {
      model: body.model ?? session.model,
      directory: session.workspacePath ?? undefined,
      async: true,
      files,
      skills,
      delivery,
    });

    if (shouldAutoSummarize) {
      void opencodeManager.autoSummarizeTitle(
        session.id,
        text || `Image: ${files[0]?.name || 'Screenshot'}`
      );
    }

    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/abort', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const client = opencodeManager.getClient(session.hostId);
    if (client) {
      await client.abortSession(session.opencodeSessionId, session.workspacePath ?? undefined).catch(() => {});
    }
    const updated = repo.updateSessionRuntimeState(session.id, 'idle', 0);
    if (updated) events.publish('session.changed', updated);
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/permissions/:permissionId', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const permissionId = c.req.param('permissionId');
    const body = (await c.req.json()) as { response?: 'once' | 'always' | 'reject' };
    const response = body.response || 'once';
    const client = opencodeManager.getClient(session.hostId);
    if (!client) return c.json({ error: 'Host not connected' }, 503);

    await client.respondPermission(
      session.opencodeSessionId,
      permissionId,
      response,
      session.workspacePath ?? undefined
    );
    const remaining = Math.max(0, session.pendingApprovalCount - 1);
    const updated = repo.updateSessionRuntimeState(
      session.id,
      remaining > 0 ? 'waiting_approval' : 'running',
      remaining
    );
    if (updated) events.publish('session.changed', updated);
    repo.logAudit('permission.respond', String(c.get('actor' as never) ?? 'user'), {
      sessionId: session.id,
      permissionId,
      response,
    });
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/questions/:requestId/reply', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const requestId = c.req.param('requestId');
    const body = (await c.req.json()) as {
      source?: 'form' | 'question';
      answers?: string[][];
      answerMap?: Record<string, unknown>;
    };
    if (!Array.isArray(body.answers)) {
      return c.json({ error: 'answers (string[][]) is required' }, 400);
    }
    const client = opencodeManager.getClient(session.hostId);
    if (!client) return c.json({ error: 'Host not connected' }, 503);

    await client.replyQuestion(session.opencodeSessionId, requestId, {
      source: body.source,
      answers: body.answers,
      answerMap: body.answerMap,
      directory: session.workspacePath ?? undefined,
    });
    const updated = repo.updateSessionRuntimeState(session.id, 'running', 0);
    if (updated) events.publish('session.changed', updated);
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/questions/:requestId/reject', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const requestId = c.req.param('requestId');
    const body = (await c.req.json().catch(() => ({}))) as { source?: 'form' | 'question' };
    const client = opencodeManager.getClient(session.hostId);
    if (!client) return c.json({ error: 'Host not connected' }, 503);

    await client.rejectQuestion(session.opencodeSessionId, requestId, {
      source: body.source,
      directory: session.workspacePath ?? undefined,
    });
    const updated = repo.updateSessionRuntimeState(session.id, 'running', 0);
    if (updated) events.publish('session.changed', updated);
    return c.json({ ok: true });
  });

  app.get('/api/sessions/:id/skills', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const client = opencodeManager.getClient(session.hostId);
    if (!client) return c.json({ skills: [] });
    const skills = await client.listSkills(session.workspacePath ?? undefined);
    return c.json({ skills });
  });

  app.get('/api/sessions/:id/diff', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const client = opencodeManager.getClient(session.hostId);
    if (!client) return c.json({ diffs: [] });
    const diffs = await client.getDiff(session.opencodeSessionId, session.workspacePath ?? undefined);
    return c.json({ diffs });
  });

  // --- Session GitHub Links ---
  app.post('/api/sessions/:id/links', async (c) => {
    const sessionId = c.req.param('id');
    const session = repo.getSession(sessionId);
    if (!session) return c.json({ error: 'Session not found' }, 404);

    const body = CreateSessionLinkInputSchema.parse(await c.req.json());
    const parsed = body.url
      ? parseGitHubUrl(body.url)
      : body.repo && body.kind && body.number
        ? { repo: body.repo, kind: body.kind, number: body.number }
        : null;

    if (!parsed) {
      return c.json(
        { error: 'Provide a valid GitHub PR/Issue URL or { repo, kind, number }.' },
        400
      );
    }

    const link = await github.linkToSession(sessionId, parsed, false);
    return c.json({ link }, 201);
  });

  app.get('/api/sessions/:id/links/suggestions', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const result = await github.listSuggestionsForSession(session.id);
    return c.json(result);
  });

  app.post('/api/sessions/:id/links/detect', async (c) => {
    const result = await github.autoDetectForSession(c.req.param('id'), { force: true });
    return c.json(result);
  });

  app.post('/api/sessions/:id/links/:linkId/refresh', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const existing = session.links.find((l) => l.id === c.req.param('linkId'));
    if (!existing) return c.json({ error: 'Link not found' }, 404);
    const link = await github.linkToSession(
      session.id,
      { repo: existing.repo, kind: existing.kind, number: existing.number },
      existing.autoDetected
    );
    return c.json({ link });
  });

  app.delete('/api/sessions/:id/links/:linkId', (c) => {
    const ok = repo.deleteSessionLink(c.req.param('linkId'));
    if (!ok) return c.json({ error: 'Link not found' }, 404);
    events.publish('link.updated', { id: c.req.param('linkId'), deleted: true });
    return c.json({ ok: true });
  });

  app.post('/api/sessions/:id/links/:linkId/prompt-action', async (c) => {
    const session = repo.getSession(c.req.param('id'));
    if (!session) return c.json({ error: 'Session not found' }, 404);
    const link = session.links.find((l) => l.id === c.req.param('linkId'));
    if (!link) return c.json({ error: 'Link not found' }, 404);

    const body = (await c.req.json()) as { action?: 'inject_context' | 'address_reviews'; sendNow?: boolean };
    const prompt = await github.buildPromptFromLink(link, body.action || 'inject_context');

    if (body.sendNow) {
      const client = opencodeManager.getClient(session.hostId);
      if (!client) return c.json({ error: 'Host not connected', prompt }, 503);
      await client.sendPrompt(session.opencodeSessionId, prompt, {
        model: session.model,
        directory: session.workspacePath ?? undefined,
        async: true,
      });
      const updated = repo.updateSessionRuntimeState(session.id, 'running');
      if (updated) events.publish('session.changed', updated);
    }
    return c.json({ prompt, sent: Boolean(body.sendNow) });
  });

  // --- Desktop Workspace Layouts ---
  app.get('/api/layouts', (c) => c.json({ layouts: repo.listLayouts() }));

  app.post('/api/layouts', async (c) => {
    const body = (await c.req.json()) as {
      id?: string;
      name: string;
      scope?: 'global' | 'folder';
      folderId?: string | null;
      dockviewJson: Record<string, unknown>;
    };
    if (!body.name || !body.dockviewJson) {
      return c.json({ error: 'name and dockviewJson are required' }, 400);
    }
    const layout = repo.saveLayout(body);
    return c.json({ layout }, 201);
  });

  app.delete('/api/layouts/:id', (c) => {
    const ok = repo.deleteLayout(c.req.param('id'));
    if (!ok) return c.json({ error: 'Layout not found' }, 404);
    return c.json({ ok: true });
  });

  // --- iPhone PWA Web Push ---
  app.get('/api/push/vapid-key', (c) => c.json({ publicKey: push.getPublicKey() }));

  app.post('/api/push/subscribe', async (c) => {
    const body = PushSubscriptionInputSchema.parse(await c.req.json());
    const result = repo.savePushSubscription(body);
    return c.json(result, 201);
  });

  app.post('/api/push/test', async (c) => {
    const res = await push.notifyAll({
      title: 'OpenCode Studio',
      body: 'iPhone PWA Web Push is active and ready for tool approvals & automations!',
      url: '/',
      tag: 'test-push',
    });
    return c.json(res);
  });
}
