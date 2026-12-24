import type { MessagePart, PendingQuestion, ProviderInfo, SessionMessage } from '@opencode-studio/shared';

export interface OpenCodeClientOptions {
  baseUrl: string;
  password?: string | null;
}

export interface OpenCodeSessionSummary {
  id: string;
  title: string;
  directory?: string;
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
    if (directory) {
      url.searchParams.set('directory', directory);
    }
    const res = await fetch(url, {
      method,
      headers: this.headers(
        body !== undefined ? { 'Content-Type': 'application/json' } : undefined
      ),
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
      results.push({
        id,
        title: String(obj.title ?? 'Untitled Session'),
        directory: obj.directory ? String(obj.directory) : undefined,
        time: obj.time as OpenCodeSessionSummary['time'],
      });
    }
    return results;
  }

  async createSession(title?: string, directory?: string): Promise<OpenCodeSessionSummary> {
    const data = await this.request<Record<string, unknown>>(
      'POST',
      '/session',
      title ? { title } : {},
      directory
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
    return {
      id,
      title: String(inner.title ?? title ?? 'New Session'),
      directory: inner.directory ? String(inner.directory) : directory,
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
      return {
        id,
        title: String(inner.title ?? ''),
        directory: inner.directory ? String(inner.directory) : directory,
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
    directory?: string
  ): Promise<{ messages: SessionMessage[]; latestIsIdle: boolean }> {
    const raw = await this.request<unknown>(
      'GET',
      `/session/${encodeURIComponent(sessionId)}/message`,
      undefined,
      directory
    );
    const list = unwrapArray(raw, ['data', 'messages', 'items']);
    const firstEntry = list[0] as Record<string, unknown> | undefined;
    const latestIsIdle = Boolean(firstEntry && String(firstEntry.type ?? '') === 'idle');

    const normalized: SessionMessage[] = [];
    for (const entry of list) {
      const msg = normalizeOpenCodeMessage(sessionId, entry as Record<string, unknown>);
      if (msg) normalized.push(msg);
    }
    // OpenCode v2 returns messages newest-first; sort chronologically oldest -> newest
    normalized.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { messages: normalized, latestIsIdle };
  }

  async sendPrompt(
    sessionId: string,
    text: string,
    opts?: { model?: string | null; directory?: string; async?: boolean }
  ): Promise<unknown> {
    const modelObj = (() => {
      if (!opts?.model) return undefined;
      const slash = opts.model.indexOf('/');
      if (slash > 0) {
        const providerID = opts.model.slice(0, slash);
        const modelID = opts.model.slice(slash + 1);
        return {
          providerID,
          modelID,
          id: modelID,
        };
      }
      return undefined;
    })();

    const v2Body: Record<string, unknown> = { text };
    if (modelObj) v2Body.model = { providerID: modelObj.providerID, id: modelObj.id };

    const v1Body: Record<string, unknown> = { parts: [{ type: 'text', text }] };
    if (modelObj) v1Body.model = { providerID: modelObj.providerID, modelID: modelObj.modelID };

    const prefix = await this.ensurePrefix();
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
    await this.request('POST', `/session/${encodeURIComponent(sessionId)}/abort`, {}, directory);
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

  // Skip v2 turn-status markers like { type: "idle", outcome: "succeeded" }
  const entryType = String(info.type ?? info.role ?? '');
  if (entryType === 'idle' || entryType === 'status' || entryType === 'heartbeat') {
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

    if (pType !== 'text') continue;

    const rawText = String(p.text ?? p.content ?? '');
    const cleanedText = rawText
      .replace(/<(think|thought|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
      .trim();
    if (cleanedText) {
      parts.push({ id, type: 'text', text: cleanedText });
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
