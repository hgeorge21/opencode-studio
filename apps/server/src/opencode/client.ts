import type {
  MessagePart,
  PendingQuestion,
  PromptAttachment,
  PromptSkillAttachment,
  ProviderInfo,
  SessionMessage,
  SkillInfo,
  UsageModelStats,
  UsageSummary,
  UsageTokenBreakdown,
} from '@opencode-studio/shared';

export interface OpenCodeClientOptions {
  baseUrl: string;
  password?: string | null;
}

export interface OpenCodeSessionSummary {
  id: string;
  title: string;
  directory?: string;
  parentId?: string;
  metadata?: Record<string, unknown>;
  time?: { created?: number; updated?: number };
}

export interface OpenCodeRawEvent {
  type: string;
  properties?: Record<string, unknown>;
}

export class OpenCodeHttpClient {
  readonly baseUrl: string;
  private readonly authHeader: string | null;
  private apiPrefix: '/api' | '' | null = null;

  constructor(opts: OpenCodeClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.authHeader = opts.password
      ? `Basic ${Buffer.from(`opencode:${opts.password}`).toString('base64')}`
      : null;
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const h: Record<string, string> = {
      Accept: 'application/json',
      ...extra,
    };
    if (this.authHeader) {
      h.Authorization = this.authHeader;
    }
    return h;
  }

  private async requestRaw<T>(
    method: string,
    fullPath: string,
    body?: unknown,
    directory?: string
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${fullPath}`);
    const extraHeaders: Record<string, string> = {};
    if (directory) {
      url.searchParams.set('directory', directory);
      extraHeaders['x-opencode-directory'] = directory;
    }
    if (body !== undefined) {
      extraHeaders['Content-Type'] = 'application/json';
    }
    const res = await fetch(url, {
      method,
      headers: this.headers(Object.keys(extraHeaders).length > 0 ? extraHeaders : undefined),
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`OpenCode ${method} ${fullPath} failed (${res.status}): ${text.slice(0, 300)}`);
    }
    if (res.status === 204) return undefined as T;
    if (!contentType.includes('application/json')) {
      throw new Error(
        `OpenCode ${method} ${fullPath} returned non-JSON (${contentType || 'unknown'})`
      );
    }
    return (await res.json()) as T;
  }

  private async ensurePrefix(): Promise<'/api' | ''> {
    if (this.apiPrefix !== null) return this.apiPrefix;
    const h = await this.health();
    if (this.apiPrefix !== null) return this.apiPrefix;
    if (!h.healthy) return '/api';
    return '/api';
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    directory?: string
  ): Promise<T> {
    const prefix = await this.ensurePrefix();
    return this.requestRaw<T>(method, `${prefix}${path}`, body, directory);
  }

  /**
   * Auto-detects OpenCode v2 (`/api/info` -> `/api` prefix) vs OpenCode v1 (`/global/health` -> root prefix).
   */
  async health(): Promise<{ healthy: boolean; version: string | null; error?: string }> {
    let lastError = '';

    // 1. OpenCode v2 (Rust/Rune v2 API): GET /api/info
    try {
      const data = await this.requestRaw<Record<string, unknown>>('GET', '/api/info');
      this.apiPrefix = '/api';
      return {
        healthy: true,
        version: typeof data.version === 'string' ? data.version : null,
      };
    } catch (err) {
      lastError = (err as Error).message;
      if (lastError.includes('(401)') || lastError.includes('(403)')) {
        return { healthy: false, version: null, error: lastError };
      }
    }

    // 2. OpenCode v1 fallback: GET /global/health
    try {
      const data = await this.requestRaw<Record<string, unknown>>('GET', '/global/health');
      this.apiPrefix = '';
      return {
        healthy: data.healthy !== false,
        version: typeof data.version === 'string' ? data.version : null,
      };
    } catch (err) {
      lastError = (err as Error).message;
    }

    return { healthy: false, version: null, error: lastError };
  }

  async listSessions(directory?: string): Promise<OpenCodeSessionSummary[]> {
    const data = await this.request<unknown>('GET', '/session', undefined, directory);
    const list = unwrapArray(data, ['data', 'sessions', 'items']);
    const results: OpenCodeSessionSummary[] = [];
    for (const item of list) {
      const obj = item as Record<string, unknown>;
      const id = extractSessionId(obj);
      if (!id) continue;
      const loc =
        obj.location && typeof obj.location === 'object'
          ? (obj.location as Record<string, unknown>)
          : undefined;
      const dir = loc?.directory ?? obj.directory;
      const parentId =
        typeof obj.parentID === 'string' && obj.parentID.trim()
          ? obj.parentID.trim()
          : typeof obj.parentId === 'string' && obj.parentId.trim()
            ? obj.parentId.trim()
            : undefined;
      const metadata =
        obj.metadata && typeof obj.metadata === 'object' && !Array.isArray(obj.metadata)
          ? (obj.metadata as Record<string, unknown>)
          : undefined;
      results.push({
        id,
        title: String(obj.title ?? 'Untitled Session'),
        directory: dir ? String(dir) : undefined,
        parentId,
        metadata,
        time: obj.time as OpenCodeSessionSummary['time'],
      });
    }
    return results;
  }

  async createSession(title?: string, directory?: string): Promise<OpenCodeSessionSummary> {
    const prefix = await this.ensurePrefix();
    const body: Record<string, unknown> = {};
    if (title) body.title = title;
    if (prefix === '/api' && directory) {
      body.location = { directory };
    }
    const data = await this.requestRaw<Record<string, unknown>>(
      'POST',
      `${prefix}/session`,
      body,
      prefix === '/api' ? undefined : directory
    );
    const id = extractSessionId(data);
    if (!id) {
      throw new Error(
        `OpenCode POST /session did not return a valid session id (got keys: ${Object.keys(data || {}).join(', ') || 'none'})`
      );
    }
    const inner =
      (data.session as Record<string, unknown> | undefined) ??
      (data.data as Record<string, unknown> | undefined) ??
      data;
    const loc =
      inner.location && typeof inner.location === 'object'
        ? (inner.location as Record<string, unknown>)
        : undefined;
    const dir = loc?.directory ?? inner.directory;
    return {
      id,
      title: String(inner.title ?? title ?? 'New Session'),
      directory: dir ? String(dir) : directory,
    };
  }

  async deleteSession(sessionId: string, directory?: string): Promise<void> {
    await this.request('DELETE', `/session/${encodeURIComponent(sessionId)}`, undefined, directory);
  }

  async getSession(sessionId: string, directory?: string): Promise<OpenCodeSessionSummary | null> {
    try {
      const data = await this.request<Record<string, unknown>>(
        'GET',
        `/session/${encodeURIComponent(sessionId)}`,
        undefined,
        directory
      );
      const inner =
        (data.session as Record<string, unknown> | undefined) ??
        (data.data as Record<string, unknown> | undefined) ??
        data;
      const id = extractSessionId(inner);
      if (!id) return null;
      const loc =
        inner.location && typeof inner.location === 'object'
          ? (inner.location as Record<string, unknown>)
          : undefined;
      const dir = loc?.directory ?? inner.directory;
      const parentId =
        typeof inner.parentID === 'string' && inner.parentID.trim()
          ? inner.parentID.trim()
          : typeof inner.parentId === 'string' && inner.parentId.trim()
            ? inner.parentId.trim()
            : undefined;
      const metadata =
        inner.metadata && typeof inner.metadata === 'object' && !Array.isArray(inner.metadata)
          ? (inner.metadata as Record<string, unknown>)
          : undefined;
      return {
        id,
        title: String(inner.title ?? ''),
        directory: dir ? String(dir) : directory,
        parentId,
        metadata,
      };
    } catch {
      return null;
    }
  }

  async getMessages(sessionId: string, directory?: string): Promise<SessionMessage[]> {
    const { messages } = await this.getMessagesWithStatus(sessionId, directory);
    return messages;
  }

  async getMessagesWithStatus(
    sessionId: string,
    directory?: string,
    opts?: { limit?: number; cursor?: string }
  ): Promise<{
    messages: SessionMessage[];
    latestIsIdle: boolean;
    nextCursor: string | null;
    hasMore: boolean;
  }> {
    const prefix = await this.ensurePrefix();
    const limit =
      opts?.limit && Number.isFinite(opts.limit)
        ? Math.max(1, Math.min(500, Math.floor(opts.limit)))
        : 200;
    const params = new URLSearchParams();
    if (prefix === '/api' || opts?.limit) {
      params.set('limit', String(limit));
    }
    if (opts?.cursor) {
      params.set('cursor', opts.cursor);
    }
    const qs = params.toString();
    const endpoint = `/session/${encodeURIComponent(sessionId)}/message${qs ? `?${qs}` : ''}`;

    const raw = await this.request<unknown>('GET', endpoint, undefined, directory);
    const list = unwrapArray(raw, ['data', 'messages', 'items']);
    const firstEntry = list[0] as Record<string, unknown> | undefined;
    const latestIsIdle = Boolean(firstEntry && String(firstEntry.type ?? '') === 'idle');

    let nextCursor: string | null = null;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const cursorObj = (raw as Record<string, unknown>).cursor;
      if (cursorObj && typeof cursorObj === 'object') {
        const nextVal = (cursorObj as Record<string, unknown>).next;
        if (typeof nextVal === 'string' && nextVal.trim()) {
          nextCursor = nextVal.trim();
        }
      }
    }
    // OpenCode v2 may still emit cursor.next on a final partial page (< limit); guard with list.length >= limit
    const hasMore = Boolean(nextCursor) && list.length >= limit;

    const normalized: SessionMessage[] = [];
    for (const entry of list) {
      const msg = normalizeOpenCodeMessage(sessionId, entry as Record<string, unknown>);
      if (msg) normalized.push(msg);
    }
    // OpenCode v2 returns messages newest-first; sort chronologically oldest -> newest
    normalized.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { messages: normalized, latestIsIdle, nextCursor: hasMore ? nextCursor : null, hasMore };
  }

  async switchModel(sessionId: string, model: string, directory?: string): Promise<void> {
    const modelObj = parseModelRef(model);
    if (!modelObj) return;
    const prefix = await this.ensurePrefix();
    if (prefix !== '/api') return;
    const encoded = encodeURIComponent(sessionId);
    const modelPayload: Record<string, string> = {
      providerID: modelObj.providerID,
      id: modelObj.id,
    };
    if (modelObj.variant) modelPayload.variant = modelObj.variant;
    await this.requestRaw('POST', `/api/session/${encoded}/model`, { model: modelPayload }, directory);
  }

  async sendPrompt(
    sessionId: string,
    text: string,
    opts?: {
      model?: string | null;
      directory?: string;
      async?: boolean;
      files?: PromptAttachment[];
      skills?: PromptSkillAttachment[];
      delivery?: 'steer' | 'queue';
    }
  ): Promise<unknown> {
    const modelObj = parseModelRef(opts?.model);
    const attachments = (opts?.files ?? []).filter((f) => f.dataUrl?.startsWith('data:'));
    const skills = (opts?.skills ?? []).filter((s) => Boolean(s.id?.trim()));
    const safeText = text.trim() || (attachments.length > 0 ? 'See attached image.' : '');

    const v2Body: Record<string, unknown> = { text: safeText };
    if (opts?.delivery) {
      v2Body.delivery = opts.delivery;
    }
    if (skills.length > 0) {
      v2Body.skills = skills.map((s) => ({
        id: s.id,
        ...(s.mention ? { mention: s.mention } : {}),
      }));
    }
    if (attachments.length > 0) {
      v2Body.files = attachments.map((f) => ({
        uri: f.dataUrl,
        ...(f.name ? { name: f.name } : {}),
      }));
    }

    const v1Parts: Record<string, unknown>[] = [];
    if (safeText) v1Parts.push({ type: 'text', text: safeText });
    for (const f of attachments) {
      v1Parts.push({
        type: 'file',
        mime: f.mime,
        url: f.dataUrl,
        ...(f.name ? { filename: f.name } : {}),
      });
    }
    const v1Body: Record<string, unknown> = { parts: v1Parts };
    if (modelObj) v1Body.model = { providerID: modelObj.providerID, modelID: modelObj.modelID };

    const prefix = await this.ensurePrefix();
    if (prefix === '/api' && opts?.model && modelObj) {
      await this.switchModel(sessionId, opts.model, opts.directory).catch(() => {});
    }
    const encoded = encodeURIComponent(sessionId);
    const attempts: Array<{ ep: string; body: Record<string, unknown> }> =
      prefix === '/api'
        ? [
            { ep: `/api/session/${encoded}/prompt`, body: v2Body },
            { ep: `/api/session/${encoded}/prompt_async`, body: v1Body },
            { ep: `/api/session/${encoded}/message`, body: v1Body },
          ]
        : opts?.async
          ? [
              { ep: `/session/${encoded}/prompt_async`, body: v1Body },
              { ep: `/session/${encoded}/prompt`, body: v2Body },
              { ep: `/session/${encoded}/message`, body: v1Body },
            ]
          : [
              { ep: `/session/${encoded}/message`, body: v1Body },
              { ep: `/session/${encoded}/prompt`, body: v2Body },
            ];

    let lastErr: unknown;
    for (const attempt of attempts) {
      try {
        return await this.requestRaw('POST', attempt.ep, attempt.body, opts?.directory);
      } catch (err) {
        lastErr = err;
        const msg = (err as Error).message;
        if (!msg.includes('(404)') && !msg.includes('(405)') && !msg.includes('non-JSON')) {
          throw err;
        }
      }
    }
    throw lastErr;
  }

  async abortSession(sessionId: string, directory?: string): Promise<void> {
    const encoded = encodeURIComponent(sessionId);
    const prefix = await this.ensurePrefix();
    const endpoints =
      prefix === '/api'
        ? [`/api/session/${encoded}/interrupt`, `/api/session/${encoded}/abort`]
        : [`/session/${encoded}/abort`, `/api/session/${encoded}/interrupt`];

    let lastErr: unknown;
    for (const ep of endpoints) {
      try {
        await this.requestRaw('POST', ep, {}, directory);
        return;
      } catch (err) {
        lastErr = err;
        const msg = (err as Error).message;
        if (!msg.includes('(404)') && !msg.includes('(405)')) {
          throw err;
        }
      }
    }
    if (lastErr) throw lastErr;
  }

  async respondPermission(
    sessionId: string,
    permissionId: string,
    response: 'once' | 'always' | 'reject',
    directory?: string
  ): Promise<void> {
    await this.request(
      'POST',
      `/session/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}`,
      { response },
      directory
    );
  }

  async listPendingQuestions(sessionId: string, directory?: string): Promise<PendingQuestion[]> {
    const encoded = encodeURIComponent(sessionId);

    // 1. OpenCode v2.6+ Session Forms API: GET /api/session/{sessionID}/form
    try {
      const raw = await this.request<unknown>('GET', `/session/${encoded}/form`, undefined, directory);
      const list = unwrapArray(raw, ['data', 'forms', 'items']);
      const forms: PendingQuestion[] = [];
      for (const item of list) {
        const obj = item as Record<string, unknown>;
        const status = String(obj.status ?? 'pending').toLowerCase();
        if (status === 'replied' || status === 'cancelled' || status === 'canceled' || status === 'settled' || status === 'completed') {
          continue;
        }
        const formId = String(obj.id ?? obj.formID ?? '');
        if (!formId) continue;

        const parsedQuestions = parseFormQuestions(obj);
        if (parsedQuestions.length > 0) {
          forms.push({
            id: formId,
            sessionId,
            source: 'form',
            questions: parsedQuestions,
          });
        }
      }
      if (forms.length > 0) return forms;
    } catch {
      // Fall through to legacy /question endpoints
    }

    // 2. Legacy / alternate Question endpoints
    for (const ep of ['/question', `/session/${encoded}/question`, '/experimental/question']) {
      try {
        const raw = await this.request<unknown>('GET', ep, undefined, directory);
        const list = unwrapArray(raw, ['data', 'questions', 'items']);
        const out: PendingQuestion[] = [];
        for (const item of list) {
          const obj = item as Record<string, unknown>;
          const reqId = String(obj.id ?? obj.requestID ?? '');
          const sid = String(obj.sessionID ?? obj.sessionId ?? sessionId);
          if (!reqId || (sid && sid !== sessionId)) continue;
          const parsedQuestions = parseFormQuestions(obj);
          if (parsedQuestions.length === 0) continue;
          out.push({
            id: reqId,
            sessionId: sid,
            source: 'question',
            questions: parsedQuestions,
          });
        }
        if (out.length > 0) return out;
      } catch {
        // Try next endpoint
      }
    }
    return [];
  }

  async replyQuestion(
    sessionId: string,
    requestId: string,
    opts: {
      source?: 'form' | 'question';
      answers: string[][];
      answerMap?: Record<string, unknown>;
      directory?: string;
    }
  ): Promise<void> {
    const encSes = encodeURIComponent(sessionId);
    const encReq = encodeURIComponent(requestId);
    const isForm = opts.source !== 'question';

    const attempts: Array<{ ep: string; body: Record<string, unknown> }> = [];
    if (isForm) {
      if (opts.answerMap && Object.keys(opts.answerMap).length > 0) {
        attempts.push({
          ep: `/session/${encSes}/form/${encReq}/reply`,
          body: { answer: opts.answerMap },
        });
      }
      attempts.push(
        {
          ep: `/session/${encSes}/form/${encReq}/reply`,
          body: { answers: opts.answers },
        },
        {
          ep: `/session/${encSes}/form/${encReq}/reply`,
          body: { answer: opts.answers.length === 1 ? opts.answers[0]?.[0] ?? '' : opts.answers },
        }
      );
    }

    attempts.push(
      { ep: `/question/${encReq}/reply`, body: { answers: opts.answers } },
      {
        ep: `/question/${encReq}/reply`,
        body: { answers: opts.answers.map((a) => ({ answer: a.join(', ') })) },
      }
    );

    let lastErr: unknown;
    for (const attempt of attempts) {
      try {
        await this.request('POST', attempt.ep, attempt.body, opts.directory);
        return;
      } catch (err) {
        lastErr = err;
        const msg = (err as Error).message;
        if (
          !msg.includes('(400)') &&
          !msg.includes('(404)') &&
          !msg.includes('InvalidRequestError') &&
          !msg.includes('non-JSON')
        ) {
          throw err;
        }
      }
    }
    throw lastErr;
  }

  async rejectQuestion(
    sessionId: string,
    requestId: string,
    opts?: { source?: 'form' | 'question'; directory?: string }
  ): Promise<void> {
    const encSes = encodeURIComponent(sessionId);
    const encReq = encodeURIComponent(requestId);
    if (opts?.source !== 'question') {
      try {
        await this.request(
          'DELETE',
          `/session/${encSes}/form/${encReq}?message=Dismissed`,
          undefined,
          opts?.directory
        );
        return;
      } catch {
        // Fallback to /question reject
      }
    }
    await this.request('POST', `/question/${encReq}/reject`, {}, opts?.directory);
  }

  async getDiff(sessionId: string, directory?: string): Promise<Array<{ file: string; diff: string }>> {
    try {
      const data = await this.request<unknown>(
        'GET',
        `/session/${encodeURIComponent(sessionId)}/diff`,
        undefined,
        directory
      );
      const list = unwrapArray(data, ['data', 'diffs', 'files']);
      return list.map((item) => {
        const obj = item as Record<string, unknown>;
        return {
          file: String(obj.file ?? obj.path ?? 'unknown'),
          diff: String(obj.diff ?? obj.patch ?? ''),
        };
      });
    } catch {
      return [];
    }
  }

  async readFile(filePath: string, directory?: string): Promise<string> {
    const data = await this.request<{ content?: string }>(
      'GET',
      `/file/content?path=${encodeURIComponent(filePath)}`,
      undefined,
      directory
    );
    return data.content ?? '';
  }

  async getConfig(directory?: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('GET', '/config', undefined, directory);
  }

  async patchConfig(patch: Record<string, unknown>, directory?: string): Promise<Record<string, unknown>> {
    return this.request<Record<string, unknown>>('PATCH', '/config', patch, directory);
  }

  async listSkills(directory?: string): Promise<SkillInfo[]> {
    for (const ep of ['/skill', '/skills']) {
      try {
        const raw = await this.request<unknown>('GET', ep, undefined, directory);
        const list = unwrapArray(raw, ['data', 'skills', 'items']);
        const seen = new Set<string>();
        const parsed: SkillInfo[] = [];
        for (const item of list) {
          if (!item || typeof item !== 'object') continue;
          const obj = item as Record<string, unknown>;
          const id = String(obj.id ?? obj.name ?? '').trim();
          if (!id || seen.has(id)) continue;
          seen.add(id);
          parsed.push({
            id,
            name: String(obj.name ?? id),
            description: typeof obj.description === 'string' ? obj.description : undefined,
            path: typeof obj.path === 'string' ? obj.path : undefined,
          });
        }
        // Prioritize project/local skills over built-in `skill://` skills, alphabetically within each group
        return parsed.sort((a, b) => {
          const aBuiltin = a.path?.startsWith('skill://') ? 1 : 0;
          const bBuiltin = b.path?.startsWith('skill://') ? 1 : 0;
          if (aBuiltin !== bBuiltin) return aBuiltin - bBuiltin;
          return a.id.localeCompare(b.id);
        });
      } catch {
        // Try next skill endpoint
      }
    }
    return [];
  }

  async listProviders(): Promise<ProviderInfo[]> {
    let raw: unknown = null;
    for (const ep of ['/provider', '/config/providers', '/providers']) {
      try {
        raw = await this.request<unknown>('GET', ep);
        if (raw) break;
      } catch {
        // Try next provider endpoint
      }
    }
    if (!raw || typeof raw !== 'object') return [];

    // OpenCode v2 separates /api/provider and /api/model; optionally fetch models catalog too
    const modelsByProvider = new Map<string, Array<{ id: string; name: string; contextWindow?: number }>>();
    for (const mEp of ['/model', '/models']) {
      try {
        const mRaw = await this.request<unknown>('GET', mEp);
        const mList = unwrapArray(mRaw, ['data', 'models', 'items']);
        if (mList.length > 0) {
          for (const item of mList) {
            const m = item as Record<string, unknown>;
            const pId = String(m.providerID ?? m.provider ?? '');
            const mId = String(m.id ?? m.modelID ?? '');
            if (!pId || !mId) continue;
            const fullId = mId.includes('/') ? mId : `${pId}/${mId}`;
            const arr = modelsByProvider.get(pId) ?? [];
            arr.push({
              id: fullId,
              name: String(m.name ?? mId),
              contextWindow:
                m.limit && typeof m.limit === 'object'
                  ? Number((m.limit as Record<string, unknown>).context ?? 0) || undefined
                  : undefined,
            });
            modelsByProvider.set(pId, arr);
          }
          break;
        }
      } catch {
        // Ignore if endpoint doesn't exist
      }
    }

    const objRaw = raw as Record<string, unknown>;
    const connectedIds = new Set<string>(
      Array.isArray(objRaw.connected) ? (objRaw.connected as string[]) : []
    );

    // Handle array, { data: [...] } (v2.6.7), { all: [...] }, { providers: [...] }, or { providers: { [id]: {...} } }
    let entries: Array<[string, Record<string, unknown>]> = [];
    if (Array.isArray(raw)) {
      entries = (raw as Record<string, unknown>[]).map((p, idx) => [String(p.id ?? idx), p]);
    } else if (Array.isArray(objRaw.data)) {
      entries = (objRaw.data as Record<string, unknown>[]).map((p, idx) => [String(p.id ?? idx), p]);
    } else if (Array.isArray(objRaw.all)) {
      entries = (objRaw.all as Record<string, unknown>[]).map((p, idx) => [String(p.id ?? idx), p]);
    } else if (Array.isArray(objRaw.providers)) {
      entries = (objRaw.providers as Record<string, unknown>[]).map((p, idx) => [
        String(p.id ?? idx),
        p,
      ]);
    } else if (objRaw.providers && typeof objRaw.providers === 'object') {
      entries = Object.entries(objRaw.providers as Record<string, Record<string, unknown>>);
    } else {
      entries = Object.entries(objRaw).filter(
        ([k, v]) =>
          k !== 'connected' && k !== 'default' && k !== 'location' && Boolean(v) && typeof v === 'object'
      ) as Array<[string, Record<string, unknown>]>;
    }

    const parsed: ProviderInfo[] = entries.map(([key, p]) => {
      const id = String(p.id ?? key);
      const name = String(p.name ?? id);
      const lower = `${id} ${name}`.toLowerCase();
      const isUltra =
        lower.includes('ultra') || lower.includes('google-ai-plan') || lower.includes('google-ai-ultra');
      const isGoogle = lower.includes('google') || lower.includes('gemini');

      const modelsRaw = p.models && typeof p.models === 'object' ? p.models : {};
      const modelPairs: Array<[string, Record<string, unknown>]> = Array.isArray(modelsRaw)
        ? (modelsRaw as Record<string, unknown>[]).map((m, i) => [String(m.id ?? i), m])
        : Object.entries(modelsRaw as Record<string, Record<string, unknown>>);

      let models: ProviderInfo['models'] = modelPairs.map(([mKey, m]) => {
        const rawModelId = String(m.id ?? mKey);
        const fullId = rawModelId.includes('/') ? rawModelId : `${id}/${rawModelId}`;
        return {
          id: fullId,
          name: String(m.name ?? rawModelId),
          contextWindow:
            m.limit && typeof m.limit === 'object'
              ? Number((m.limit as Record<string, unknown>).context ?? 0) || undefined
              : undefined,
        };
      });

      if (models.length === 0 && modelsByProvider.has(id)) {
        models = modelsByProvider.get(id)!;
      }

      if (models.length === 0 && isUltra) {
        models = [
          { id: `${id}/gemini-helium`, name: 'Gemini Helium (Ultra)' },
          { id: `${id}/gemini-neon`, name: 'Gemini Neon (Ultra)' },
          { id: `${id}/gemini-carbon`, name: 'Gemini Carbon (Ultra)' },
        ];
      }

      const activation = String(p.activation ?? '').toLowerCase();
      const isConnected =
        p.status === 'connected' ||
        activation === 'enabled' ||
        activation === 'auto' ||
        p.authenticated === true ||
        Boolean(p.connected) ||
        connectedIds.has(id);

      return {
        id,
        name,
        connected: isConnected,
        authMethod: isUltra ? 'google_ai_ultra' : isGoogle ? 'api_key' : 'unknown',
        privacyNote: isUltra
          ? 'Google AI Ultra 3P allowance uses Google Unpaid Services Terms (prompts may be used to improve models).'
          : undefined,
        models,
      };
    });

    // Prioritize Google AI Ultra and connected providers
    return parsed.sort((a, b) => {
      const aScore = (a.authMethod === 'google_ai_ultra' ? 2 : 0) + (a.connected ? 1 : 0);
      const bScore = (b.authMethod === 'google_ai_ultra' ? 2 : 0) + (b.connected ? 1 : 0);
      return bScore - aScore;
    });
  }

  async getUsageStats(opts?: {
    from?: number;
    to?: number;
    timezone?: string;
  }): Promise<Omit<UsageSummary, 'hostId' | 'limits' | 'error'> | null> {
    const prefix = await this.ensurePrefix();
    if (prefix !== '/api') return null;

    const params = new URLSearchParams({ tools: 'summary' });
    if (opts?.from !== undefined && Number.isFinite(opts.from)) {
      params.set('from', String(Math.floor(opts.from)));
    }
    if (opts?.to !== undefined && Number.isFinite(opts.to)) {
      params.set('to', String(Math.floor(opts.to)));
    }
    if (opts?.timezone) {
      params.set('timezone', opts.timezone);
    }

    const raw = await this.requestRaw<Record<string, unknown>>(
      'GET',
      `/api/experimental/session/stats?${params.toString()}`
    );
    const data =
      raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object'
        ? (raw.data as Record<string, unknown>)
        : raw;
    if (!data || typeof data !== 'object') return null;

    const parseTokens = (t: unknown): UsageTokenBreakdown => {
      const obj = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
      const cache = (obj.cache && typeof obj.cache === 'object' ? obj.cache : {}) as Record<
        string,
        unknown
      >;
      return {
        input: Number(obj.input ?? 0),
        output: Number(obj.output ?? 0),
        reasoning: Number(obj.reasoning ?? 0),
        cacheRead: Number(cache.read ?? obj.cacheRead ?? 0),
        cacheWrite: Number(cache.write ?? obj.cacheWrite ?? 0),
      };
    };

    const modelsRaw = Array.isArray(data.models) ? data.models : [];
    const models: UsageModelStats[] = modelsRaw.map((entry) => {
      const m = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
      const ref = (m.model && typeof m.model === 'object' ? m.model : {}) as Record<
        string,
        unknown
      >;
      return {
        providerId: String(ref.providerID ?? 'unknown'),
        modelId: String(ref.id ?? 'unknown'),
        variant: ref.variant ? String(ref.variant) : undefined,
        steps: Number(m.steps ?? 0),
        tokens: parseTokens(m.tokens),
        cost: Number(m.cost ?? 0),
      };
    });

    const toolsObj = (data.tools && typeof data.tools === 'object' ? data.tools : {}) as Record<
      string,
      unknown
    >;
    const totals = (
      toolsObj.totals && typeof toolsObj.totals === 'object' ? toolsObj.totals : {}
    ) as Record<string, unknown>;

    const rangeObj =
      data.range && typeof data.range === 'object'
        ? (data.range as Record<string, unknown>)
        : undefined;
    const range =
      rangeObj && Number.isFinite(Number(rangeObj.from)) && Number.isFinite(Number(rangeObj.to))
        ? { from: Number(rangeObj.from), to: Number(rangeObj.to) }
        : undefined;

    const activityRaw = Array.isArray(data.activity) ? data.activity : [];
    const activity = activityRaw
      .map((a) => {
        const obj = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
        return { date: String(obj.date ?? ''), steps: Number(obj.steps ?? 0) };
      })
      .filter((a) => a.date);

    return {
      range,
      sessions: Number(data.sessions ?? 0),
      subagents: Number(data.subagents ?? 0),
      prompts: Number(data.prompts ?? 0),
      steps: Number(data.steps ?? 0),
      activeDays: Number(data.activeDays ?? 0),
      streak: Number(data.streak ?? 0),
      cost: Number(data.cost ?? 0),
      tokens: parseTokens(data.tokens),
      tools: {
        calls: Number(totals.calls ?? 0),
        succeeded: Number(totals.succeeded ?? 0),
        failed: Number(totals.failed ?? 0),
        unfinished: Number(totals.unfinished ?? 0),
      },
      models,
      activity,
    };
  }

  async getUsageLimits(): Promise<UsageSummary['limits']> {
    const prefix = await this.ensurePrefix();
    if (prefix !== '/api') return null;

    try {
      const raw = await this.requestRaw<Record<string, unknown>>(
        'GET',
        '/api/experimental/usage/limits'
      );
      const data =
        raw && typeof raw === 'object' && 'data' in raw
          ? (raw.data as Record<string, unknown> | null)
          : (raw as Record<string, unknown> | null);
      if (!data || typeof data !== 'object') return null;

      const ws =
        data.workspace && typeof data.workspace === 'object'
          ? (data.workspace as Record<string, unknown>)
          : undefined;
      const parseMeter = (m: unknown) => {
        const obj = (m && typeof m === 'object' ? m : {}) as Record<string, unknown>;
        return {
          percent: Number(obj.percent ?? 0),
          limited: Boolean(obj.limited),
          resetsAt: Number(obj.resetsAt ?? 0),
        };
      };
      const goRaw =
        data.go && typeof data.go === 'object' ? (data.go as Record<string, unknown>) : undefined;
      const budgetsRaw = Array.isArray(data.budgets) ? data.budgets : [];

      return {
        workspaceName: ws?.name ? String(ws.name) : undefined,
        usageURL: ws?.usageURL ? String(ws.usageURL) : undefined,
        go: goRaw
          ? {
              rolling: parseMeter(goRaw.rolling),
              weekly: parseMeter(goRaw.weekly),
              monthly: parseMeter(goRaw.monthly),
            }
          : undefined,
        budgets: budgetsRaw.map((b) => {
          const obj = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
          return {
            id: String(obj.id ?? ''),
            spent: Number(obj.spent ?? 0),
            limit: Number(obj.limit ?? 0),
            resetsAt: Number(obj.resetsAt ?? 0),
          };
        }),
      };
    } catch {
      return null;
    }
  }

  /**
   * Opens the OpenCode SSE event stream (`/api/event` or `/api/global/event` on v2; `/event` or `/global/event` on v1).
   */
  async subscribeEvents(
    signal: AbortSignal,
    onEvent: (event: OpenCodeRawEvent) => void
  ): Promise<void> {
    const prefix = await this.ensurePrefix();
    const candidates =
      prefix === '/api'
        ? ['/api/event', '/api/global/event', '/global/event', '/event']
        : ['/event', '/global/event', '/api/event'];

    let res: Response | null = null;
    for (const ep of candidates) {
      const attempt = await fetch(`${this.baseUrl}${ep}`, {
        method: 'GET',
        headers: this.headers({ Accept: 'text/event-stream' }),
        signal,
      });
      const ct = (attempt.headers.get('content-type') || '').toLowerCase();
      if (attempt.ok && attempt.body && ct.includes('text/event-stream')) {
        res = attempt;
        break;
      }
      await attempt.body?.cancel().catch(() => {});
    }

    if (!res || !res.body) {
      throw new Error(`OpenCode SSE endpoint not found at ${this.baseUrl} (prefix='${prefix}')`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() ?? '';

      for (const chunk of chunks) {
        const dataLines = chunk
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trim());
        if (dataLines.length === 0) continue;
        try {
          const parsed = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
          const inner =
            parsed.payload && typeof parsed.payload === 'object'
              ? (parsed.payload as Record<string, unknown>)
              : parsed;
          if (inner && typeof inner.type === 'string') {
            onEvent({
              type: inner.type,
              properties:
                (inner.properties as Record<string, unknown> | undefined) ??
                (inner.data as Record<string, unknown> | undefined) ??
                inner,
            });
          }
        } catch {
          // Ignore malformed SSE heartbeats
        }
      }
    }
  }
}

function parseFormQuestions(obj: Record<string, unknown>): PendingQuestion['questions'] {
  // Shape A: { questions: [{ header, question, multiple, options }] }
  if (Array.isArray(obj.questions)) {
    return (obj.questions as Record<string, unknown>[]).map((q, idx) => ({
      key: String(q.id ?? q.key ?? q.name ?? `q_${idx}`),
      header: q.header ? String(q.header) : undefined,
      question: String(q.question ?? q.title ?? q.header ?? 'Choose an option'),
      multiple: Boolean(q.multiple),
      options: Array.isArray(q.options)
        ? (q.options as Record<string, unknown>[]).map((o) => ({
            label: String(o.label ?? o.value ?? o),
            value: o.value !== undefined ? String(o.value) : String(o.label ?? o),
            description: o.description ? String(o.description) : undefined,
          }))
        : [],
    }));
  }

  // Shape B: { fields: [{ id/name, label, description, multiple, options }] }
  if (Array.isArray(obj.fields)) {
    return (obj.fields as Record<string, unknown>[]).map((f, idx) => ({
      key: String(f.name ?? f.id ?? f.key ?? `field_${idx}`),
      header: f.header ? String(f.header) : undefined,
      question: String(f.label ?? f.title ?? f.question ?? f.name ?? 'Input required'),
      multiple: Boolean(f.multiple || f.type === 'multiselect'),
      options: Array.isArray(f.options)
        ? (f.options as Array<Record<string, unknown> | string>).map((o) =>
            typeof o === 'string'
              ? { label: o, value: o }
              : {
                  label: String(o.label ?? o.value ?? ''),
                  value: o.value !== undefined ? String(o.value) : String(o.label ?? ''),
                  description: o.description ? String(o.description) : undefined,
                }
          )
        : [],
    }));
  }

  // Shape C: JSON Schema { schema: { properties: { [key]: { title, description, enum, oneOf } } } }
  const schema = (obj.schema as Record<string, unknown> | undefined) ?? obj;
  const props = schema.properties as Record<string, Record<string, unknown>> | undefined;
  if (props && typeof props === 'object') {
    return Object.entries(props).map(([key, prop]) => {
      const enumVals = Array.isArray(prop.enum) ? (prop.enum as unknown[]) : [];
      const oneOf = Array.isArray(prop.oneOf) ? (prop.oneOf as Record<string, unknown>[]) : [];
      const items = prop.items as Record<string, unknown> | undefined;
      const multiEnum = items && Array.isArray(items.enum) ? (items.enum as unknown[]) : [];
      const options =
        oneOf.length > 0
          ? oneOf.map((o) => ({
              label: String(o.title ?? o.const ?? ''),
              value: String(o.const ?? o.title ?? ''),
              description: o.description ? String(o.description) : undefined,
            }))
          : (enumVals.length > 0 ? enumVals : multiEnum).map((v) => ({
              label: String(v),
              value: String(v),
            }));

      return {
        key,
        header: obj.title ? String(obj.title) : undefined,
        question: String(prop.title ?? prop.description ?? key),
        multiple: prop.type === 'array',
        options,
      };
    });
  }

  return [];
}

function parseModelRef(
  model?: string | null
): { providerID: string; id: string; modelID: string; variant?: string } | undefined {
  if (!model) return undefined;
  const hash = model.indexOf('#');
  const base = hash > 0 ? model.slice(0, hash) : model;
  const variant = hash > 0 ? model.slice(hash + 1) : undefined;
  const slash = base.indexOf('/');
  if (slash <= 0) return undefined;
  const providerID = base.slice(0, slash);
  const id = base.slice(slash + 1);
  if (!providerID || !id) return undefined;
  return variant ? { providerID, id, modelID: id, variant } : { providerID, id, modelID: id };
}

function unwrapArray(raw: unknown, keys: string[]): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const k of keys) {
      if (Array.isArray(obj[k])) return obj[k] as unknown[];
    }
  }
  return [];
}

function extractSessionId(obj: Record<string, unknown> | null | undefined): string | null {
  if (!obj || typeof obj !== 'object') return null;
  const candidates = [
    obj.id,
    obj.sessionID,
    (obj.session as Record<string, unknown> | undefined)?.id,
    (obj.data as Record<string, unknown> | undefined)?.id,
    (obj.info as Record<string, unknown> | undefined)?.id,
  ];
  for (const val of candidates) {
    if (typeof val === 'string' && val.trim() && val !== 'undefined' && val !== 'null') {
      return val.trim();
    }
  }
  return null;
}

export function normalizeOpenCodeMessage(
  sessionId: string,
  entry: Record<string, unknown>
): SessionMessage | null {
  const info = (entry.info as Record<string, unknown> | undefined) ?? entry;

  // Skip OpenCode internal/control messages (turn status, background-result synthetic feeds,
  // system harness updates, skill dumps, compaction markers, and switch notices).
  const entryType = String(info.type ?? info.role ?? '').toLowerCase();
  if (
    entryType === 'idle' ||
    entryType === 'status' ||
    entryType === 'heartbeat' ||
    entryType === 'synthetic' ||
    entryType === 'system' ||
    entryType === 'skill' ||
    entryType === 'compaction' ||
    entryType === 'agent-switched' ||
    entryType === 'model-switched' ||
    entryType === 'location-switched'
  ) {
    return null;
  }

  const rawParts = Array.isArray(entry.parts)
    ? (entry.parts as Record<string, unknown>[])
    : Array.isArray(entry.content)
      ? (entry.content as Record<string, unknown>[])
      : typeof entry.text === 'string'
        ? [{ id: 't0', type: 'text', text: entry.text }]
        : typeof info.text === 'string'
          ? [{ id: 't0', type: 'text', text: info.text }]
          : [];

  const roleRaw = String(info.role ?? info.type ?? 'assistant');
  const role = roleRaw === 'user' || roleRaw === 'system' ? roleRaw : 'assistant';
  const createdMs =
    info.time && typeof info.time === 'object'
      ? Number((info.time as Record<string, unknown>).created ?? Date.now())
      : Date.now();

  const parts: MessagePart[] = [];
  for (let idx = 0; idx < rawParts.length; idx += 1) {
    const p = rawParts[idx]!;
    const pType = String(p.type ?? 'text').toLowerCase();
    const id = String(p.id ?? `part_${idx}`);
    if (
      pType === 'step-start' ||
      pType === 'step-finish' ||
      pType === 'snapshot' ||
      pType.includes('reason') ||
      pType.includes('think') ||
      pType.includes('thought') ||
      p.thought === true
    ) {
      continue;
    }

    if (pType === 'tool' || pType === 'tool-invocation' || pType === 'tool-call' || pType === 'tool-use') {
      const stateObj = (p.state as Record<string, unknown> | undefined) ?? {};
      const status = String(stateObj.status ?? p.status ?? 'completed');
      const toolState: MessagePart['toolState'] =
        status === 'running'
          ? 'running'
          : status === 'pending'
            ? 'pending'
            : status === 'error'
              ? 'error'
              : status === 'approval_required'
                ? 'approval_required'
                : 'completed';
      parts.push({
        id,
        type: 'tool',
        toolName: String(p.tool ?? p.name ?? p.toolName ?? 'tool'),
        toolState,
        toolInput: stateObj.input ?? p.input ?? p.args,
        toolOutput:
          typeof stateObj.output === 'string'
            ? stateObj.output
            : typeof p.output === 'string'
              ? p.output
              : stateObj.output
                ? JSON.stringify(stateObj.output, null, 2)
                : undefined,
        permissionId: p.permissionID ? String(p.permissionID) : undefined,
      });
      continue;
    }

    if (pType === 'file') {
      parts.push({ id, type: 'file', filePath: String(p.filename ?? p.path ?? '') });
      continue;
    }

    if (pType === 'image' || pType === 'file') {
      const mime = String(p.mime ?? p.mimeType ?? '');
      const urlVal = typeof p.url === 'string' ? p.url : typeof p.imageUrl === 'string' ? p.imageUrl : '';
      const rawData = typeof p.data === 'string' ? p.data : '';
      if (mime.startsWith('image/') && (urlVal || rawData)) {
        const imageUrl = urlVal || (rawData.startsWith('data:') ? rawData : `data:${mime};base64,${rawData}`);
        parts.push({
          id,
          type: 'image',
          imageUrl,
          mime,
          fileName: p.filename ? String(p.filename) : p.name ? String(p.name) : undefined,
        });
      }
      continue;
    }

    if (pType !== 'text') continue;

    const rawText = String(p.text ?? p.content ?? '');
    const cleanedText = rawText
      .replace(/<(think|thought|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
      .replace(/<background-result\b[^>]*>[\s\S]*?<\/background-result>/gi, '')
      .replace(/<system-update\b[^>]*>[\s\S]*?<\/system-update>/gi, '')
      .trim();
    if (cleanedText) {
      parts.push({ id, type: 'text', text: cleanedText });
    }
  }

  // OpenCode v2 stores user prompt attachments on entry.files / info.files
  const attachedFiles = Array.isArray(entry.files)
    ? (entry.files as Record<string, unknown>[])
    : Array.isArray(info.files)
      ? (info.files as Record<string, unknown>[])
      : [];
  for (let idx = 0; idx < attachedFiles.length; idx += 1) {
    const f = attachedFiles[idx]!;
    const mime = String(f.mime ?? '');
    const rawData = typeof f.data === 'string' ? f.data : '';
    const rawUri = typeof f.uri === 'string' ? f.uri : '';
    if (mime.startsWith('image/') && (rawData || rawUri.startsWith('data:'))) {
      const imageUrl = rawUri.startsWith('data:')
        ? rawUri
        : rawData.startsWith('data:')
          ? rawData
          : `data:${mime};base64,${rawData}`;
      parts.push({
        id: `file_${idx}`,
        type: 'image',
        imageUrl,
        mime,
        fileName: f.name ? String(f.name) : undefined,
      });
    }
  }

  if (parts.length === 0) return null;

  const modelObj = info.model as Record<string, unknown> | undefined;
  const model =
    modelObj && modelObj.providerID && (modelObj.modelID || modelObj.id)
      ? `${String(modelObj.providerID)}/${String(modelObj.modelID ?? modelObj.id)}`
      : typeof info.modelID === 'string'
        ? info.modelID
        : undefined;

  return {
    id: String(info.id ?? `msg_${createdMs}`),
    sessionId,
    role,
    createdAt: new Date(createdMs).toISOString(),
    model,
    parts,
  };
}
