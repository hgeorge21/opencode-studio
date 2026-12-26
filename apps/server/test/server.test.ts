import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStudioApp } from '../src/app.ts';
import { renderPromptTemplate } from '../src/automations/engine.ts';
import type { StudioConfig } from '../src/config.ts';
import { parseGitHubUrl, parseGitRemoteToRepo } from '../src/github/service.ts';
import { parseFolderTagFromTitle } from '../src/opencode/manager.ts';
import { parseJsonc } from '../src/plugins/manager.ts';
import { parseSshConfigText } from '../src/ssh/config-parser.ts';

function makeTempConfig(overrides?: Partial<StudioConfig>): { config: StudioConfig; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-studio-test-'));
  const sshSocketDir = path.join(dir, 'ssh');
  fs.mkdirSync(sshSocketDir, { recursive: true });
  return {
    dir,
    config: {
      port: 0,
      host: '127.0.0.1',
      dataDir: dir,
      dbPath: path.join(dir, 'studio.db'),
      sshSocketDir,
      localOpencodeUrl: 'http://127.0.0.1:49999',
      localOpencodePassword: '',
      requireTailscaleAuth: false,
      allowedTailscaleUsers: [],
      githubToken: '',
      vapidSubject: 'mailto:test@example.com',
      secretKeyFile: path.join(dir, '.key'),
      webDistDir: path.join(dir, 'nonexistent-dist'),
      ...overrides,
    },
  };
}

describe('opencode-studio server core', () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it('creates nested color-coded folders and rejects cycles', async () => {
    const { config, dir } = makeTempConfig();
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const r1 = await app.request('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Research', color: '#a855f7' }),
    });
    expect(r1.status).toBe(201);
    const parent = ((await r1.json()) as { folder: { id: string } }).folder;

    const r2 = await app.request('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Frontend', parentId: parent.id, color: '#10b981' }),
    });
    expect(r2.status).toBe(201);
    const child = ((await r2.json()) as { folder: { id: string; parentId: string } }).folder;
    expect(child.parentId).toBe(parent.id);

    // Attempting to reparent parent under child must fail with 400
    const cycleRes = await app.request(`/api/folders/${parent.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ parentId: child.id }),
    });
    expect(cycleRes.status).toBe(400);
  });

  it('creates sessions, moves them between folders, and links GitHub PRs/Issues', async () => {
    const { config, dir } = makeTempConfig();
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const folderRes = await app.request('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'PR Reviews', color: '#3b82f6' }),
    });
    const folderId = ((await folderRes.json()) as { folder: { id: string } }).folder.id;

    const sesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'Fix login flow', folderId }),
    });
    expect(sesRes.status).toBe(201);
    const session = ((await sesRes.json()) as { session: { id: string; folderId: string } }).session;
    expect(session.folderId).toBe(folderId);

    const linkRes = await app.request(`/api/sessions/${session.id}/links`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/acme/demo-app/pull/42' }),
    });
    expect(linkRes.status).toBe(201);
    const link = ((await linkRes.json()) as { link: { kind: string; number: number; repo: string } }).link;
    expect(link).toMatchObject({ kind: 'pr', repo: 'acme/demo-app', number: 42 });
  });

  it('enforces Tailscale identity headers when REQUIRE_TAILSCALE_AUTH is true', async () => {
    const { config, dir } = makeTempConfig({
      requireTailscaleAuth: true,
      allowedTailscaleUsers: ['alice@example.com'],
    });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const unauth = await app.request('/api/folders');
    expect(unauth.status).toBe(401);

    const forbidden = await app.request('/api/folders', {
      headers: { 'Tailscale-User-Login': 'bob@example.com' },
    });
    expect(forbidden.status).toBe(403);

    const allowed = await app.request('/api/folders', {
      headers: { 'Tailscale-User-Login': 'alice@example.com' },
    });
    expect(allowed.status).toBe(200);
  });

  it('parses ~/.ssh/config, GitHub URLs, JSONC, and prompt templates accurately', () => {
    const ssh = parseSshConfigText(`
      Host *
        ServerAliveInterval 60

      Host gpu-box
        HostName 100.64.0.12
        User devuser
        Port 2222
        IdentityFile ~/.ssh/id_ed25519
        ProxyJump bastion
    `);
    expect(ssh).toHaveLength(1);
    expect(ssh[0]).toMatchObject({
      sshAlias: 'gpu-box',
      hostname: '100.64.0.12',
      username: 'devuser',
      port: 2222,
      proxyJump: 'bastion',
    });

    expect(parseGitHubUrl('https://github.com/org/repo/issues/109')).toEqual({
      repo: 'org/repo',
      kind: 'issue',
      number: 109,
    });
    expect(parseGitRemoteToRepo('git@github.com:org/repo.git')).toBe('org/repo');

    const parsedJsonc = parseJsonc(`{
      // comment
      "plugin": ["@opencode/sample",],
    }`);
    expect(parsedJsonc).toEqual({ plugin: ['@opencode/sample'] });

    expect(renderPromptTemplate('Check {{repo}} on {{date}}', { repo: 'demo-app', date: '2026-12-23' })).toBe(
      'Check demo-app on 2026-12-23'
    );
  });

  it('auto-promotes offline sessions once OpenCode server becomes reachable', async () => {
    const http = await import('node:http');
    let createdCount = 0;
    const mockOpenCode = http.createServer((req, res) => {
      if (req.url === '/global/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ healthy: true, version: '1.2.3' }));
        return;
      }
      if (req.url === '/session' && req.method === 'POST') {
        createdCount += 1;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'ses_live_999', title: 'Recovered' }));
        return;
      }
      if (req.url === '/session/ses_live_999/message' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      if (req.url === '/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify([]));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockOpenCode.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockOpenCode.address() as { port: number };

    const { config, dir } = makeTempConfig({
      localOpencodeUrl: `http://127.0.0.1:${addr.port}`,
    });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      mockOpenCode.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    // Create a session before registering the local OpenCode client -> stored as offline_*
    const sesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'Created Offline' }),
    });
    const session = ((await sesRes.json()) as { session: { id: string; opencodeSessionId: string } })
      .session;
    expect(session.opencodeSessionId.startsWith('offline_')).toBe(true);

    // Now start local OpenCode connection and fetch messages -> should auto-promote!
    await services.opencodeManager.startLocal();
    const msgRes = await app.request(`/api/sessions/${session.id}/messages`);
    const msgBody = (await msgRes.json()) as { offline: boolean; messages: unknown[] };
    expect(msgBody.offline).toBe(false);
    expect(createdCount).toBe(1);
    expect(services.repo.getSession(session.id)?.opencodeSessionId).toBe('ses_live_999');
  });

  it('auto-detects OpenCode v2 (/api prefix) when root paths return HTML SPA', async () => {
    const http = await import('node:http');
    const mockV2 = http.createServer((req, res) => {
      if (req.url === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.6.7', hostname: 'dev-server' }));
        return;
      }
      if (req.url === '/api/provider') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            location: { directory: '/home/devuser' },
            data: [
              {
                id: 'opencode',
                name: 'OpenCode',
                activation: 'enabled',
              },
              {
                id: 'google-ai-plan',
                name: 'Google AI Ultra plan',
                activation: 'auto',
              },
            ],
          })
        );
        return;
      }
      if (req.url === '/api/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === '/api/session' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'ses_v2_42', title: 'v2 Session' }));
        return;
      }
      if (req.url?.startsWith('/api/session/ses_v2_42/message') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'msg_idle_1',
                time: { created: 1798076764090 },
                type: 'idle',
                outcome: 'succeeded',
              },
              {
                id: 'msg_asst_1',
                time: { created: 1798076762938 },
                type: 'assistant',
                model: { id: 'gemini-helium', providerID: 'google-ai-plan' },
                content: [
                  { type: 'reasoning', text: '' },
                  { type: 'text', text: 'Hey there! What are you working on today?' },
                ],
              },
              {
                id: 'msg_user_1',
                time: { created: 1798076761000 },
                type: 'user',
                content: [{ type: 'text', text: 'hi' }],
              },
            ],
          })
        );
        return;
      }
      if (req.url === '/api/session/ses_v2_42/prompt' && req.method === 'POST') {
        let raw = '';
        req.on('data', (chunk) => {
          raw += chunk.toString();
        });
        req.on('end', () => {
          const parsed = JSON.parse(raw) as { text?: string };
          if (typeof parsed.text !== 'string') {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ _tag: 'InvalidRequestError', message: 'Missing key at ["text"]' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      // Mimic Rune WASM SPA HTML fallback on unknown/root paths
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<!doctype html><html><body>OpenCode Web</body></html>');
    });

    await new Promise<void>((resolve) => mockV2.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockV2.address() as { port: number };

    const { config, dir } = makeTempConfig({
      localOpencodeUrl: `http://127.0.0.1:${addr.port}`,
    });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      mockV2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await services.opencodeManager.startLocal();
    const localHost = services.repo.getHost('local');
    expect(localHost?.status).toBe('connected');
    expect(localHost?.opencodeVersion).toBe('2.6.7');

    const provRes = await app.request('/api/hosts/local/providers');
    const provBody = (await provRes.json()) as {
      providers: Array<{ id: string; connected: boolean; models: Array<{ id: string }> }>;
    };
    expect(provBody.providers[0]).toMatchObject({
      id: 'google-ai-plan',
      connected: true,
    });
    expect(provBody.providers[0]?.models.length).toBeGreaterThan(0);

    const sesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'Test v2' }),
    });
    const session = ((await sesRes.json()) as { session: { id: string; opencodeSessionId: string } })
      .session;
    expect(session.opencodeSessionId).toBe('ses_v2_42');

    const promptRes = await app.request(`/api/sessions/${session.id}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'hello v2' }),
    });
    expect(promptRes.status).toBe(200);

    // Corrupt a session's remote ID to 'undefined' and confirm auto-recovery + v2 message parsing
    services.repo.replaceOpencodeSessionId(session.id, 'undefined');
    const recoveredMsg = await app.request(`/api/sessions/${session.id}/messages`);
    const recoveredBody = (await recoveredMsg.json()) as {
      offline: boolean;
      messages: Array<{ role: string; model?: string; parts: Array<{ text?: string }> }>;
    };
    expect(recoveredBody.offline).toBe(false);
    expect(services.repo.getSession(session.id)?.opencodeSessionId).toBe('ses_v2_42');
    // Should exclude 'idle' marker and sort user before assistant chronologically
    expect(recoveredBody.messages).toHaveLength(2);
    expect(recoveredBody.messages[0]?.role).toBe('user');
    expect(recoveredBody.messages[1]?.role).toBe('assistant');
    expect(recoveredBody.messages[1]?.model).toBe('google-ai-plan/gemini-helium');
    expect(recoveredBody.messages[1]?.parts[0]?.text).toBe('Hey there! What are you working on today?');
  });

  it('auto-summarizes session title from the first prompt and cleans up temp session', async () => {
    const http = await import('node:http');
    let deletedTemp = false;
    const mockV2 = http.createServer((req, res) => {
      if (req.url === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.6.7' }));
        return;
      }
      if (req.url === '/api/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === '/api/session' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c.toString()));
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { title?: string };
          const id = parsed.title === '__studio_title_summary__' ? 'ses_temp_sum' : 'ses_main_1';
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id, title: parsed.title || 'New Session' }));
        });
        return;
      }
      if (req.url === '/api/session/ses_temp_sum/prompt' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url?.startsWith('/api/session/ses_temp_sum/message') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'msg_sum_1',
                time: { created: Date.now() },
                type: 'assistant',
                content: [{ type: 'text', text: '"Configure Tailscale HTTPS Proxy."' }],
              },
            ],
          })
        );
        return;
      }
      if (req.url === '/api/session/ses_temp_sum' && req.method === 'DELETE') {
        deletedTemp = true;
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockV2.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockV2.address() as { port: number };
    const { config, dir } = makeTempConfig({ localOpencodeUrl: `http://127.0.0.1:${addr.port}` });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      mockV2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await services.opencodeManager.startLocal();
    const sesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'New Session' }),
    });
    const session = ((await sesRes.json()) as { session: { id: string } }).session;

    await services.opencodeManager.autoSummarizeTitle(
      session.id,
      'Help me set up Tailscale Serve HTTPS proxy on my Linux server'
    );

    expect(deletedTemp).toBe(true);
    expect(services.repo.getSession(session.id)?.title).toBe('Configure Tailscale HTTPS Proxy');
  });

  it('never overrides a manually renamed title or an existing session with user messages', async () => {
    const http = await import('node:http');
    let summarizeCalled = false;
    const mockV2 = http.createServer((req, res) => {
      if (req.url === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.6.7' }));
        return;
      }
      if (req.url === '/api/event') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return;
      }
      if (req.url === '/api/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === '/api/session' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => (body += c.toString()));
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}') as { title?: string };
          if (parsed.title === '__studio_title_summary__') summarizeCalled = true;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ id: 'ses_existing_1', title: parsed.title || 'New Session' }));
        });
        return;
      }
      if (req.url?.startsWith('/api/session/ses_existing_1/message') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'msg_u1',
                time: { created: Date.now() - 10000 },
                type: 'user',
                content: [{ type: 'text', text: 'First question' }],
              },
            ],
          })
        );
        return;
      }
      if (req.url?.startsWith('/api/session/ses_existing_1/prompt') && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockV2.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockV2.address() as { port: number };
    const { config, dir } = makeTempConfig({ localOpencodeUrl: `http://127.0.0.1:${addr.port}` });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      mockV2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await services.opencodeManager.startLocal();
    const sesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'New Session' }),
    });
    const session = ((await sesRes.json()) as { session: { id: string } }).session;

    // 1) Unlocked default title WITH existing user messages: prompt must NOT trigger auto-summarize
    const p1 = await app.request(`/api/sessions/${session.id}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Follow-up question from phone' }),
    });
    expect(p1.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
    expect(summarizeCalled).toBe(false);
    expect(services.repo.getSession(session.id)?.title).toBe('New Session');

    // 2) Manual rename locks title even if renamed to "New Session"
    const patchRes = await app.request(`/api/sessions/${session.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'My Custom Title' }),
    });
    expect(patchRes.status).toBe(200);
    expect(services.repo.getSession(session.id)?.titleLocked).toBe(true);
    expect(services.repo.setAutoSessionTitle(session.id, 'Overridden')).toBeNull();
    await services.opencodeManager.autoSummarizeTitle(session.id, 'Another phone prompt');
    expect(services.repo.getSession(session.id)?.title).toBe('My Custom Title');
  });

  it('detects GitHub repos for both repo workspaces and parent directories', async () => {
    const { execFileSync } = await import('node:child_process');
    const { config, dir } = makeTempConfig();
    const { app, services } = createStudioApp(config);

    const parentWs = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-studio-ws-'));
    const repoDir = path.join(parentWs, 'demo-app');
    fs.mkdirSync(repoDir, { recursive: true });
    execFileSync('git', ['init', '-b', 'feat/pr-demo'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/demo-app.git'], {
      cwd: repoDir,
      stdio: 'ignore',
    });

    cleanups.push(() => {
      services.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(parentWs, { recursive: true, force: true });
    });

    // 1) Session directly inside the git repo
    const repoSesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'Repo session', workspacePath: repoDir }),
    });
    const repoSession = ((await repoSesRes.json()) as { session: { id: string } }).session;

    const repoSuggestRes = await app.request(`/api/sessions/${repoSession.id}/links/suggestions`);
    expect(repoSuggestRes.status).toBe(200);
    const repoSuggest = (await repoSuggestRes.json()) as {
      detectedRepo?: string;
      detectedBranch?: string;
      detectedRepos: Array<{ repo: string; branch: string }>;
    };
    expect(repoSuggest.detectedRepo).toBe('acme/demo-app');
    expect(repoSuggest.detectedBranch).toBe('feat/pr-demo');
    expect(repoSuggest.detectedRepos).toEqual([{ repo: 'acme/demo-app', branch: 'feat/pr-demo' }]);

    // 2) Session in a parent directory containing child git repos
    const parentSesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'Parent session', workspacePath: parentWs }),
    });
    const parentSession = ((await parentSesRes.json()) as { session: { id: string } }).session;

    const parentSuggestRes = await app.request(`/api/sessions/${parentSession.id}/links/suggestions`);
    expect(parentSuggestRes.status).toBe(200);
    const parentSuggest = (await parentSuggestRes.json()) as {
      detectedRepo?: string;
      detectedRepos: Array<{ repo: string; branch: string }>;
    };
    expect(parentSuggest.detectedRepo).toBeUndefined();
    expect(parentSuggest.detectedRepos).toEqual([{ repo: 'acme/demo-app', branch: 'feat/pr-demo' }]);

    // 3) Detect endpoint always returns structured result with reason when 0 links found
    const detectRes = await app.request(`/api/sessions/${parentSession.id}/links/detect`, {
      method: 'POST',
    });
    expect(detectRes.status).toBe(200);
    const detectBody = (await detectRes.json()) as { links: unknown[]; reason?: string };
    expect(detectBody.links).toEqual([]);
    expect(typeof detectBody.reason).toBe('string');
  });

  it('syncs merged PR state across all linked sessions', () => {
    const { config, dir } = makeTempConfig();
    const { services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    const s1 = services.repo.upsertSession({
      hostId: 'local',
      opencodeSessionId: 'ses_sync_1',
      title: 'Session 1',
    });
    const s2 = services.repo.upsertSession({
      hostId: 'local',
      opencodeSessionId: 'ses_sync_2',
      title: 'Session 2',
    });

    for (const s of [s1, s2]) {
      services.repo.upsertSessionLink({
        sessionMetaId: s.id,
        provider: 'github',
        kind: 'pr',
        repo: 'acme/demo-app',
        number: 7,
        url: 'https://github.com/acme/demo-app/pull/7',
        title: 'Demo PR',
        state: 'open',
        ciStatus: 'pending',
        reviewState: 'review_required',
        unresolvedThreads: 0,
        labels: [],
        autoDetected: true,
      });
    }

    const changed = services.repo.syncSessionLinksByRef({
      repo: 'acme/demo-app',
      kind: 'pr',
      number: 7,
      url: 'https://github.com/acme/demo-app/pull/7',
      title: 'Demo PR',
      state: 'merged',
      ciStatus: 'success',
      reviewState: 'approved',
      unresolvedThreads: 0,
      labels: [],
    });

    expect(changed).toHaveLength(2);
    expect(changed.every((l) => l.state === 'merged')).toBe(true);
    expect(services.repo.getSession(s1.id)?.links[0]?.state).toBe('merged');
    expect(services.repo.getSession(s2.id)?.links[0]?.state).toBe('merged');

    // Re-syncing identical state should report 0 changes
    const unchanged = services.repo.syncSessionLinksByRef({
      repo: 'acme/demo-app',
      kind: 'pr',
      number: 7,
      url: 'https://github.com/acme/demo-app/pull/7',
      title: 'Demo PR',
      state: 'merged',
      ciStatus: 'success',
      reviewState: 'approved',
      unresolvedThreads: 0,
      labels: [],
    });
    expect(unchanged).toHaveLength(0);
  });

  it('persists prompt delivery mode setting and forwards delivery + v2 interrupt', async () => {
    const http = await import('node:http');
    let lastPromptBody: Record<string, unknown> | null = null;
    let interrupted = false;

    const mockV2 = http.createServer((req, res) => {
      if (req.url === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.6.7' }));
        return;
      }
      if (req.url === '/api/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === '/api/session' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'ses_v2_steer', title: 'Steer Test' }));
        return;
      }
      if (req.url?.startsWith('/api/session/ses_v2_steer/message') && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === '/api/session/ses_v2_steer/prompt' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => (raw += c.toString()));
        req.on('end', () => {
          lastPromptBody = JSON.parse(raw) as Record<string, unknown>;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      if (req.url === '/api/session/ses_v2_steer/interrupt' && req.method === 'POST') {
        interrupted = true;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ interrupted: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockV2.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockV2.address() as { port: number };

    const { config, dir } = makeTempConfig({ localOpencodeUrl: `http://127.0.0.1:${addr.port}` });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      mockV2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    // 1) Default setting is queue, can update to steer, rejects invalid values
    const get1 = await app.request('/api/settings');
    expect(get1.status).toBe(200);
    expect(await get1.json()).toEqual({ preferences: { promptDeliveryMode: 'queue' } });

    const put1 = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ promptDeliveryMode: 'steer' }),
    });
    expect(put1.status).toBe(200);
    expect(await put1.json()).toEqual({ preferences: { promptDeliveryMode: 'steer' } });

    const get2 = await app.request('/api/settings');
    expect(await get2.json()).toEqual({ preferences: { promptDeliveryMode: 'steer' } });

    const badPut = await app.request('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ promptDeliveryMode: 'invalid' }),
    });
    expect(badPut.status).toBe(400);

    // 2) Prompt forwards delivery="steer" to OpenCode v2 and abort hits /interrupt
    await services.opencodeManager.startLocal();
    const sesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'Steer Test' }),
    });
    const session = ((await sesRes.json()) as { session: { id: string } }).session;

    const pRes = await app.request(`/api/sessions/${session.id}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Change direction now', delivery: 'steer' }),
    });
    expect(pRes.status).toBe(200);
    expect(lastPromptBody).toMatchObject({ text: 'Change direction now', delivery: 'steer' });

    const abortRes = await app.request(`/api/sessions/${session.id}/abort`, { method: 'POST' });
    expect(abortRes.status).toBe(200);
    expect(interrupted).toBe(true);
  });

  it('auto-files spawned agent sessions via [folder:...] title tags, metadata, and parentID inheritance', async () => {
    expect(parseFolderTagFromTitle('[folder:Mika/ep_002] 06_packaging')).toEqual({
      folderPath: 'Mika/ep_002',
      cleanTitle: '06_packaging',
    });
    expect(parseFolderTagFromTitle('[WIP] Fix bug')).toEqual({
      folderPath: null,
      cleanTitle: '[WIP] Fix bug',
    });

    const http = await import('node:http');
    const remoteSessions = [
      // Child listed BEFORE parent to verify parent-first ordering
      {
        id: 'ses_child_1',
        parentID: 'ses_parent_1',
        title: 'Subagent worker',
        time: { created: 1798000002000, updated: 1798000002000 },
        location: { directory: '/home/dev/mika' },
      },
      {
        id: 'ses_parent_1',
        title: '[folder:Mika/ep_002] 06_packaging',
        time: { created: 1798000001000, updated: 1798000001000 },
        location: { directory: '/home/dev/mika' },
      },
      {
        id: 'ses_meta_1',
        title: 'Research run',
        metadata: { studioFolder: 'Research/NG' },
        time: { created: 1798000003000, updated: 1798000003000 },
        location: { directory: '/home/dev/cosmos' },
      },
      {
        id: 'ses_plain_1',
        title: '[WIP] Regular session',
        time: { created: 1798000004000, updated: 1798000004000 },
        location: { directory: '/home/dev' },
      },
    ];

    const mockV2 = http.createServer((req, res) => {
      if (req.url === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.6.7' }));
        return;
      }
      if (req.url === '/api/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: remoteSessions }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockV2.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockV2.address() as { port: number };
    const { config, dir } = makeTempConfig({ localOpencodeUrl: `http://127.0.0.1:${addr.port}` });
    const { services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      mockV2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await services.opencodeManager.startLocal();

    const folders = services.repo.listFolders();
    const mika = folders.find((f) => f.name === 'Mika' && f.parentId === null);
    const ep002 = folders.find((f) => f.name === 'ep_002' && f.parentId === mika?.id);
    const research = folders.find((f) => f.name === 'Research' && f.parentId === null);
    const ng = folders.find((f) => f.name === 'NG' && f.parentId === research?.id);
    expect(mika).toBeDefined();
    expect(ep002).toBeDefined();
    expect(ng).toBeDefined();

    const parent = services.repo.getSessionByRemoteId('local', 'ses_parent_1');
    const child = services.repo.getSessionByRemoteId('local', 'ses_child_1');
    const metaSes = services.repo.getSessionByRemoteId('local', 'ses_meta_1');
    const plain = services.repo.getSessionByRemoteId('local', 'ses_plain_1');

    expect(parent?.title).toBe('06_packaging');
    expect(parent?.folderId).toBe(ep002!.id);
    expect(child?.folderId).toBe(ep002!.id);
    expect(metaSes?.folderId).toBe(ng!.id);
    expect(plain?.folderId).toBeNull();
    expect(plain?.title).toBe('[WIP] Regular session');

    // Manually moving a session to Uncategorized must not be overwritten on re-sync
    services.repo.updateSession(parent!.id, { folderId: null });
    await services.opencodeManager.syncHostSessions('local');
    expect(services.repo.getSession(parent!.id)?.folderId).toBeNull();
  });

  it('paginates OpenCode v2 chat history with limit and cursor', async () => {
    const http = await import('node:http');
    const seenUrls: string[] = [];

    const mockV2 = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.6.7' }));
        return;
      }
      if (url.pathname === '/api/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (url.pathname === '/api/session' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'ses_v2_hist', title: 'History Test' }));
        return;
      }
      if (url.pathname === '/api/session/ses_v2_hist/message' && req.method === 'GET') {
        seenUrls.push(req.url || '');
        const cursor = url.searchParams.get('cursor');
        if (!cursor) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              data: [
                {
                  id: 'msg_3',
                  time: { created: 1798000003000 },
                  type: 'assistant',
                  content: [{ type: 'text', text: 'Latest reply' }],
                },
                {
                  id: 'msg_2',
                  time: { created: 1798000002000 },
                  type: 'user',
                  content: [{ type: 'text', text: 'Second question' }],
                },
              ],
              cursor: { next: 'cur_page_2' },
            })
          );
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'msg_1',
                time: { created: 1798000001000 },
                type: 'user',
                content: [{ type: 'text', text: 'Very first question' }],
              },
            ],
            cursor: { next: 'cur_empty_tail' },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockV2.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockV2.address() as { port: number };
    const { config, dir } = makeTempConfig({ localOpencodeUrl: `http://127.0.0.1:${addr.port}` });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      mockV2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await services.opencodeManager.startLocal();
    const sesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'History Test' }),
    });
    const session = ((await sesRes.json()) as { session: { id: string } }).session;

    const p1Res = await app.request(`/api/sessions/${session.id}/messages?limit=2`);
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as {
      messages: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(p1.messages.map((m) => m.id)).toEqual(['msg_2', 'msg_3']);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextCursor).toBe('cur_page_2');

    const p2Res = await app.request(
      `/api/sessions/${session.id}/messages?limit=2&cursor=${encodeURIComponent(p1.nextCursor!)}`
    );
    expect(p2Res.status).toBe(200);
    const p2 = (await p2Res.json()) as {
      messages: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(p2.messages.map((m) => m.id)).toEqual(['msg_1']);
    expect(p2.hasMore).toBe(false);
    expect(p2.nextCursor).toBeNull();
    expect(seenUrls.some((u) => u.includes('cursor=cur_page_2'))).toBe(true);
  });

  it('lists workspace skills via x-opencode-directory and forwards prompt skill attachments', async () => {
    const http = await import('node:http');
    let lastSkillDirHeader: string | undefined;
    let lastPromptBody: Record<string, unknown> | null = null;

    const mockV2 = http.createServer((req, res) => {
      const pathOnly = (req.url || '').split('?')[0];
      if (pathOnly === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.6.7' }));
        return;
      }
      if (pathOnly === '/api/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (pathOnly === '/api/session' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'ses_v2_skill', title: 'Skill Test' }));
        return;
      }
      if (pathOnly === '/api/skill' && req.method === 'GET') {
        lastSkillDirHeader = String(req.headers['x-opencode-directory'] || '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'opencode',
                name: 'OpenCode',
                description: 'Built-in OpenCode docs',
                path: 'skill://opencode/SKILL.md',
              },
              {
                id: 'autoresearch',
                name: 'Autoresearch',
                description: 'Project research workflow',
                path: '/home/dev/cosmos/.agents/skills/autoresearch/SKILL.md',
              },
            ],
          })
        );
        return;
      }
      if (pathOnly === '/api/session/ses_v2_skill/message' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (pathOnly === '/api/session/ses_v2_skill/prompt' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => (raw += c.toString()));
        req.on('end', () => {
          lastPromptBody = JSON.parse(raw) as Record<string, unknown>;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockV2.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockV2.address() as { port: number };
    const { config, dir } = makeTempConfig({ localOpencodeUrl: `http://127.0.0.1:${addr.port}` });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      mockV2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await services.opencodeManager.startLocal();
    const sesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        hostId: 'local',
        title: 'Skill Test',
        workspacePath: '/home/dev/cosmos',
      }),
    });
    const session = ((await sesRes.json()) as { session: { id: string } }).session;

    const skillsRes = await app.request(`/api/sessions/${session.id}/skills`);
    expect(skillsRes.status).toBe(200);
    const skillsBody = (await skillsRes.json()) as { skills: Array<{ id: string }> };
    expect(lastSkillDirHeader).toBe('/home/dev/cosmos');
    // Project skill sorted before built-in skill://
    expect(skillsBody.skills.map((s) => s.id)).toEqual(['autoresearch', 'opencode']);

    const pRes = await app.request(`/api/sessions/${session.id}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '/autoresearch run experiment',
        skills: [
          {
            id: 'autoresearch',
            mention: { start: 0, end: 13, text: '/autoresearch' },
          },
        ],
      }),
    });
    expect(pRes.status).toBe(200);
    expect(lastPromptBody).toMatchObject({
      text: '/autoresearch run experiment',
      skills: [{ id: 'autoresearch', mention: { start: 0, end: 13, text: '/autoresearch' } }],
    });
  });

  it('filters out synthetic background-result, system, skill, and switch internal messages', async () => {
    const http = await import('node:http');
    const mockV2 = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.6.7' }));
        return;
      }
      if (url.pathname === '/api/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (url.pathname === '/api/session' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'ses_v2_filter', title: 'Filter Test' }));
        return;
      }
      if (url.pathname === '/api/session/ses_v2_filter/message' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              { id: 'm_idle', time: { created: 106 }, type: 'idle' },
              {
                id: 'm_asst',
                time: { created: 105 },
                type: 'assistant',
                content: [{ type: 'text', text: 'Done!' }],
              },
              {
                id: 'm_synth',
                time: { created: 104 },
                type: 'synthetic',
                text: '<background-result kind="shell" status="completed">lots of stdout</background-result>',
              },
              {
                id: 'm_sys',
                time: { created: 103 },
                type: 'system',
                text: "Today's date is now: Fri Dec 25 2026",
              },
              {
                id: 'm_skill',
                time: { created: 102 },
                type: 'skill',
                skill: 'opencode',
                name: 'OpenCode',
                text: '# Huge skill body',
              },
              {
                id: 'm_switch',
                time: { created: 101 },
                type: 'model-switched',
                model: { id: 'gemini-4-neon', providerID: 'google-ai-plan' },
              },
              {
                id: 'm_user_bg',
                time: { created: 100 },
                type: 'user',
                content: [
                  {
                    type: 'text',
                    text: '<background-result kind="subagent">child output</background-result>',
                  },
                ],
              },
              {
                id: 'm_user',
                time: { created: 99 },
                type: 'user',
                content: [{ type: 'text', text: 'Run tests in background' }],
              },
            ],
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockV2.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockV2.address() as { port: number };
    const { config, dir } = makeTempConfig({ localOpencodeUrl: `http://127.0.0.1:${addr.port}` });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      services.shutdown();
      mockV2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await services.opencodeManager.startLocal();
    const sesRes = await app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hostId: 'local', title: 'Filter Test' }),
    });
    const session = ((await sesRes.json()) as { session: { id: string } }).session;

    const msgRes = await app.request(`/api/sessions/${session.id}/messages`);
    expect(msgRes.status).toBe(200);
    const body = (await msgRes.json()) as { messages: Array<{ id: string }> };
    expect(body.messages.map((m) => m.id)).toEqual(['m_user', 'm_asst']);
  });

  it('sorts sessions by most recent interaction while preserving monotonic lastActivityAt across syncs and events', async () => {
    const http = await import('node:http');
    let sseRes: import('node:http').ServerResponse | null = null;
    const t1 = Date.parse('2026-12-20T10:00:00.000Z');
    const t2 = Date.parse('2026-12-21T10:00:00.000Z');
    const t3 = Date.parse('2026-12-22T10:00:00.000Z');
    const t4 = Date.parse('2026-12-23T10:00:00.000Z');

    let remoteSessions = [
      {
        id: 'ses_older_created',
        title: 'Older Created',
        time: { created: t1, updated: t1 },
      },
      {
        id: 'ses_newer_created',
        title: 'Newer Created',
        time: { created: t2, updated: t2 },
      },
    ];

    const mockV2 = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/api/info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '2.6.7' }));
        return;
      }
      if (url.pathname === '/api/event' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(': connected\n\n');
        sseRes = res;
        return;
      }
      if (url.pathname === '/api/session' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: remoteSessions }));
        return;
      }
      if (url.pathname === '/api/session/ses_older_created/message' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'm_idle', time: { created: t2 }, type: 'idle' }] }));
        return;
      }
      if (url.pathname === '/api/session/ses_older_created/prompt' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockV2.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockV2.address() as { port: number };
    const { config, dir } = makeTempConfig({ localOpencodeUrl: `http://127.0.0.1:${addr.port}` });
    const { app, services } = createStudioApp(config);
    cleanups.push(() => {
      sseRes?.end();
      services.shutdown();
      mockV2.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });

    await services.opencodeManager.startLocal();

    // 1) Initial order: Newer Created before Older Created
    expect(services.repo.listSessions().map((s) => s.opencodeSessionId)).toEqual([
      'ses_newer_created',
      'ses_older_created',
    ]);

    const older = services.repo.getSessionByRemoteId('local', 'ses_older_created')!;
    const newer = services.repo.getSessionByRemoteId('local', 'ses_newer_created')!;

    // 2) Sync with newer remote.time.updated advances lastActivityAt and reorders list
    remoteSessions = [
      { id: 'ses_older_created', title: 'Older Created', time: { created: t1, updated: t3 } },
      { id: 'ses_newer_created', title: 'Newer Created', time: { created: t2, updated: t2 } },
    ];
    await services.opencodeManager.syncHostSessions('local');
    expect(services.repo.listSessions().map((s) => s.opencodeSessionId)).toEqual([
      'ses_older_created',
      'ses_newer_created',
    ]);
    expect(services.repo.getSession(older.id)?.lastActivityAt).toBe(new Date(t3).toISOString());

    // 3) Re-sync with older or missing remote.time.updated and background upsertSession must NOT downgrade
    remoteSessions = [
      { id: 'ses_older_created', title: 'Older Created', time: { created: t1, updated: t1 } },
      { id: 'ses_newer_created', title: 'Newer Created', time: { created: t2, updated: t2 } },
    ];
    await services.opencodeManager.syncHostSessions('local');
    services.repo.upsertSession({
      hostId: 'local',
      opencodeSessionId: 'ses_older_created',
      title: 'Older Created',
      gitBranch: 'feat/branch',
      preserveTimestamps: true,
    });
    expect(services.repo.getSession(older.id)?.lastActivityAt).toBe(new Date(t3).toISOString());
    expect(services.repo.getSession(older.id)?.gitBranch).toBe('feat/branch');

    // 4) Pinned sessions stay on top even with older lastActivityAt
    services.repo.updateSession(newer.id, { pinned: true });
    expect(services.repo.listSessions().map((s) => s.opencodeSessionId)).toEqual([
      'ses_newer_created',
      'ses_older_created',
    ]);
    services.repo.updateSession(newer.id, { pinned: false });

    // 5) GET /messages reconciling stale running -> idle does NOT bump lastActivityAt
    services.repo.updateSessionRuntimeState(older.id, 'running', 0, { touchActivity: false });
    const msgRes = await app.request(`/api/sessions/${older.id}/messages`);
    expect(msgRes.status).toBe(200);
    expect(services.repo.getSession(older.id)?.status).toBe('idle');
    expect(services.repo.getSession(older.id)?.lastActivityAt).toBe(new Date(t3).toISOString());

    // 6) SSE events: wait for stream, verify session.updated advances monotonically and duplicate idle does not bump
    await new Promise((r) => setTimeout(r, 40));
    expect(sseRes).not.toBeNull();
    const writeEvent = (payload: Record<string, unknown>) => {
      sseRes!.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    writeEvent({
      type: 'session.updated',
      properties: { info: { sessionID: 'ses_newer_created', time: { updated: t4 } } },
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(services.repo.getSession(newer.id)?.lastActivityAt).toBe(new Date(t4).toISOString());
    expect(services.repo.listSessions().map((s) => s.opencodeSessionId)).toEqual([
      'ses_newer_created',
      'ses_older_created',
    ]);

    // Older session.updated and duplicate session.idle on already-idle session must not bump
    writeEvent({
      type: 'session.updated',
      properties: { info: { sessionID: 'ses_older_created', time: { updated: t1 } } },
    });
    writeEvent({
      type: 'session.idle',
      properties: { sessionID: 'ses_older_created' },
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(services.repo.getSession(older.id)?.lastActivityAt).toBe(new Date(t3).toISOString());

    // message.created advances older session to top
    writeEvent({
      type: 'message.created',
      properties: { sessionID: 'ses_older_created' },
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(Date.parse(services.repo.getSession(older.id)!.lastActivityAt)).toBeGreaterThan(t4);
    expect(services.repo.listSessions().map((s) => s.opencodeSessionId)).toEqual([
      'ses_older_created',
      'ses_newer_created',
    ]);

    // 7) Sending a prompt via link prompt-action (sendNow: true) updates lastActivityAt
    const link = services.repo.upsertSessionLink({
      sessionMetaId: older.id,
      provider: 'github',
      kind: 'pr',
      repo: 'acme/demo-app',
      number: 1,
      url: 'https://github.com/acme/demo-app/pull/1',
      title: 'Demo PR',
      state: 'open',
      ciStatus: 'unknown',
      reviewState: 'none',
      unresolvedThreads: 0,
      labels: [],
      autoDetected: false,
    });
    services.github.buildPromptFromLink = async () => 'Context for PR #1';
    const beforePrompt = new Date(t2).toISOString();
    services.repo.upsertSession({
      hostId: 'local',
      opencodeSessionId: 'ses_older_created',
      title: 'Older Created',
      lastActivityAt: beforePrompt,
    });
    const paRes = await app.request(`/api/sessions/${older.id}/links/${link.id}/prompt-action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'inject_context', sendNow: true }),
    });
    expect(paRes.status).toBe(200);
    expect(Date.parse(services.repo.getSession(older.id)!.lastActivityAt)).toBeGreaterThan(t4);
  });
});
