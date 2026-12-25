import { Hono } from 'hono';
import {
  CreateAutomationInputSchema,
  CreateHostInputSchema,
  PromptDeliveryModeSchema,
  StudioPreferencesSchema,
} from '@opencode-studio/shared';
import type { StudioServices } from '../app.ts';
import { discoverSshConfigHosts, discoverTailscalePeers } from '../ssh/config-parser.ts';

export function registerIntegrationRoutes(app: Hono, services: StudioServices): void {
  const { repo, events, sshManager, opencodeManager, github, automations, plugins } = services;

  // --- Hosts & Remote SSH ---
  app.get('/api/hosts', (c) => {
    const hosts = repo.listHosts().map((h) => ({
      ...h,
      localTunnelPort: sshManager.getLocalTunnelPort(h.id),
    }));
    return c.json({ hosts });
  });

  app.get('/api/hosts/discover', async (c) => {
    const [sshHosts, tsPeers] = await Promise.all([
      Promise.resolve(discoverSshConfigHosts()),
      discoverTailscalePeers(),
    ]);
    return c.json({ discovered: [...sshHosts, ...tsPeers] });
  });

  app.post('/api/hosts', async (c) => {
    const body = CreateHostInputSchema.parse(await c.req.json());
    const host = repo.createHost(body);
    repo.logAudit('host.create', String(c.get('actor' as never) ?? 'user'), {
      hostId: host.id,
      name: host.name,
    });
    events.publish('host.status', host);
    return c.json({ host }, 201);
  });

  app.delete('/api/hosts/:id', (c) => {
    const id = c.req.param('id');
    sshManager.disconnectHost(id);
    const ok = repo.deleteHost(id);
    if (!ok) return c.json({ error: 'Cannot delete local host or host not found' }, 400);
    return c.json({ ok: true });
  });

  app.post('/api/hosts/:id/connect', async (c) => {
    const id = c.req.param('id');
    const body = (await c.req.json().catch(() => ({}))) as { autoInstall?: boolean };
    try {
      const host = await sshManager.connectHost(id, { autoInstall: Boolean(body.autoInstall) });
      repo.logAudit('host.connect', String(c.get('actor' as never) ?? 'user'), { hostId: id });
      return c.json({ host });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 500);
    }
  });

  app.post('/api/hosts/:id/disconnect', (c) => {
    const id = c.req.param('id');
    sshManager.disconnectHost(id);
    return c.json({ ok: true });
  });

  app.get('/api/hosts/:id/browse', async (c) => {
    try {
      const res = await sshManager.browseRemoteDirectoryWithPath(c.req.param('id'), c.req.query('path'));
      return c.json(res);
    } catch (err) {
      return c.json({ error: (err as Error).message, path: c.req.query('path') || '', entries: [] }, 500);
    }
  });

  app.get('/api/hosts/:id/branches', async (c) => {
    const dir = c.req.query('path') || '';
    if (!dir.trim()) {
      return c.json({ isGitRepo: false, currentBranch: null, branches: [] });
    }
    try {
      const res = await sshManager.listGitBranches(c.req.param('id'), dir);
      return c.json(res);
    } catch (err) {
      return c.json({ isGitRepo: false, currentBranch: null, branches: [], error: (err as Error).message }, 500);
    }
  });

  app.get('/api/hosts/:id/providers', async (c) => {
    const providers = await opencodeManager.getProviders(c.req.param('id'));
    return c.json({ providers });
  });

  app.get('/api/hosts/:id/usage', async (c) => {
    const hostId = c.req.param('id');
    const fromParam = c.req.query('from');
    const toParam = c.req.query('to');
    const timezone = c.req.query('timezone') || undefined;
    const from = fromParam ? Number(fromParam) : undefined;
    const to = toParam ? Number(toParam) : undefined;
    const usage = await opencodeManager.getUsage(hostId, {
      from: Number.isFinite(from) ? from : undefined,
      to: Number.isFinite(to) ? to : undefined,
      timezone,
    });
    return c.json({ usage });
  });

  // --- Studio User Preferences ---
  const readPreferences = () => {
    const rawDelivery = repo.getSetting('prompt_delivery_mode');
    const parsedDelivery = PromptDeliveryModeSchema.safeParse(rawDelivery);
    return StudioPreferencesSchema.parse({
      promptDeliveryMode: parsedDelivery.success ? parsedDelivery.data : 'queue',
    });
  };

  app.get('/api/settings', (c) => {
    return c.json({ preferences: readPreferences() });
  });

  app.put('/api/settings', async (c) => {
    const body = StudioPreferencesSchema.partial().parse(await c.req.json());
    if (body.promptDeliveryMode) {
      repo.setSetting('prompt_delivery_mode', body.promptDeliveryMode);
    }
    const preferences = readPreferences();
    events.publish('settings.changed', preferences);
    return c.json({ preferences });
  });

  // --- GitHub Settings & Search ---
  app.get('/api/github/status', async (c) => {
    const status = await github.getAuthStatus();
    return c.json(status);
  });

  app.put('/api/github/token', async (c) => {
    const body = (await c.req.json()) as { token?: string };
    github.setToken(body.token || '');
    const status = await github.getAuthStatus();
    return c.json(status);
  });

  app.get('/api/github/search', async (c) => {
    const q = c.req.query('q') || '';
    const repoFilter = c.req.query('repo') || undefined;
    const scopeParam = c.req.query('scope');
    const scope: 'repo' | 'mine' | 'all' =
      scopeParam === 'all' || scopeParam === 'mine' || scopeParam === 'repo'
        ? scopeParam
        : repoFilter
          ? 'repo'
          : 'mine';
    if (!q.trim()) return c.json({ items: [] });
    const items = await github.searchGitHub(q, repoFilter, scope);
    return c.json({ items });
  });

  app.get('/api/github/details', async (c) => {
    const repoName = c.req.query('repo');
    const kind = c.req.query('kind') === 'issue' ? 'issue' : 'pr';
    const number = Number(c.req.query('number'));
    if (!repoName || !number) return c.json({ error: 'repo and number required' }, 400);
    const details = await github.fetchItemDetails({ repo: repoName, kind, number });
    return c.json({ details });
  });

  // --- Automations ---
  app.get('/api/automations', (c) => {
    return c.json({
      automations: repo.listAutomations(),
      runs: repo.listAutomationRuns(undefined, 40),
    });
  });

  app.post('/api/automations', async (c) => {
    const body = CreateAutomationInputSchema.parse(await c.req.json());
    const automation = repo.createAutomation(body);
    automations.syncSchedule(automation);
    return c.json({ automation: repo.getAutomation(automation.id) }, 201);
  });

  app.patch('/api/automations/:id', async (c) => {
    const id = c.req.param('id');
    const patch = (await c.req.json()) as Record<string, unknown>;
    const updated = repo.updateAutomation(id, patch);
    if (!updated) return c.json({ error: 'Automation not found' }, 404);
    automations.syncSchedule(updated);
    return c.json({ automation: repo.getAutomation(id) });
  });

  app.delete('/api/automations/:id', (c) => {
    const id = c.req.param('id');
    automations.unschedule(id);
    const ok = repo.deleteAutomation(id);
    if (!ok) return c.json({ error: 'Automation not found' }, 404);
    return c.json({ ok: true });
  });

  app.post('/api/automations/:id/run', async (c) => {
    const payload = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    try {
      const run = await automations.execute(c.req.param('id'), { trigger: 'manual', ...payload });
      return c.json({ run });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 500);
    }
  });

  // iOS Shortcuts / external webhook trigger (checks automation's per-automation bearer token)
  app.post('/api/automations/webhook/:id', async (c) => {
    const automation = repo.getAutomation(c.req.param('id'));
    if (!automation) return c.json({ error: 'Automation not found' }, 404);
    const expected = automation.triggerConfig.webhookToken;
    const auth = c.req.header('authorization') || '';
    const provided = auth.startsWith('Bearer ') ? auth.slice(7).trim() : c.req.query('token') || '';
    if (!expected || provided !== expected) {
      return c.json({ error: 'Invalid webhook bearer token' }, 401);
    }
    const payload = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const run = await automations.execute(automation.id, { trigger: 'webhook', ...payload });
    return c.json({ run });
  });

  app.get('/api/automations/runs', (c) => {
    const automationId = c.req.query('automationId') || undefined;
    return c.json({ runs: repo.listAutomationRuns(automationId, 60) });
  });

  // --- Plugins ---
  app.get('/api/plugins', async (c) => {
    const hostId = c.req.query('hostId') || 'local';
    const scope = c.req.query('scope') === 'project' ? 'project' : 'global';
    const workspacePath = c.req.query('workspacePath') || undefined;
    try {
      const list = await plugins.listPlugins(hostId, scope, workspacePath);
      return c.json({ plugins: list });
    } catch (err) {
      return c.json({ error: (err as Error).message, plugins: [] }, 500);
    }
  });

  app.post('/api/plugins', async (c) => {
    const body = (await c.req.json()) as {
      hostId?: string;
      spec: string;
      scope?: 'global' | 'project';
      workspacePath?: string;
    };
    try {
      const list = await plugins.installPlugin(
        body.hostId || 'local',
        body.spec,
        body.scope || 'global',
        body.workspacePath
      );
      repo.logAudit('plugin.install', String(c.get('actor' as never) ?? 'user'), {
        hostId: body.hostId || 'local',
        spec: body.spec,
      });
      return c.json({ plugins: list }, 201);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.delete('/api/plugins', async (c) => {
    const hostId = c.req.query('hostId') || 'local';
    const spec = c.req.query('spec') || '';
    const scope = c.req.query('scope') === 'project' ? 'project' : 'global';
    const workspacePath = c.req.query('workspacePath') || undefined;
    try {
      const list = await plugins.removePlugin(hostId, spec, scope, workspacePath);
      return c.json({ plugins: list });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.get('/api/plugins/config', async (c) => {
    const hostId = c.req.query('hostId') || 'local';
    const scope = c.req.query('scope') === 'project' ? 'project' : 'global';
    const workspacePath = c.req.query('workspacePath') || undefined;
    try {
      const cfg = await plugins.readRawConfig(hostId, scope, workspacePath);
      return c.json(cfg);
    } catch (err) {
      return c.json({ error: (err as Error).message }, 500);
    }
  });

  app.put('/api/plugins/config', async (c) => {
    const body = (await c.req.json()) as {
      hostId?: string;
      content: string;
      scope?: 'global' | 'project';
      workspacePath?: string;
    };
    try {
      await plugins.writeRawConfig(
        body.hostId || 'local',
        body.content,
        body.scope || 'global',
        body.workspacePath
      );
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: (err as Error).message }, 400);
    }
  });

  app.post('/api/plugins/reload', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { hostId?: string };
    const result = await plugins.reloadHostOpenCode(body.hostId || 'local');
    return c.json(result, result.ok ? 200 : 503);
  });
}
