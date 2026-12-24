import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { ZodError } from 'zod';
import { createTailscaleAuthMiddleware } from './auth.ts';
import { AutomationEngine } from './automations/engine.ts';
import type { StudioConfig } from './config.ts';
import { SecretVault } from './crypto.ts';
import { StudioRepository } from './db/repo.ts';
import { runMigrations } from './db/schema.ts';
import { openSqlite, type SqlDatabase } from './db/sqlite.ts';
import { StudioEventBus } from './events.ts';
import { GitHubService } from './github/service.ts';
import { OpenCodeManager } from './opencode/manager.ts';
import { PluginManager } from './plugins/manager.ts';
import { PushNotificationService } from './push/service.ts';
import { registerCoreRoutes } from './routes/core.ts';
import { registerIntegrationRoutes } from './routes/integrations.ts';
import { SshHostManager } from './ssh/manager.ts';

export interface StudioServices {
  config: StudioConfig;
  db: SqlDatabase;
  repo: StudioRepository;
  vault: SecretVault;
  events: StudioEventBus;
  push: PushNotificationService;
  opencodeManager: OpenCodeManager;
  sshManager: SshHostManager;
  github: GitHubService;
  automations: AutomationEngine;
  plugins: PluginManager;
  shutdown: () => void;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export function createStudioApp(config: StudioConfig): { app: Hono; services: StudioServices } {
  const db = openSqlite(config.dbPath);
  runMigrations(db);

  const repo = new StudioRepository(db);
  repo.ensureLocalHost();

  const vault = new SecretVault(config.secretKeyFile);
  const events = new StudioEventBus();
  const push = new PushNotificationService(config, repo);
  const opencodeManager = new OpenCodeManager(config, repo, events, push);
  const sshManager = new SshHostManager(config, repo, vault, events, opencodeManager);
  const github = new GitHubService(config, repo, vault, events, sshManager);
  opencodeManager.setOnSessionSynced((sessionId) => {
    void github.autoDetectForSession(sessionId).catch(() => {});
  });
  opencodeManager.setOnSessionTurnComplete((sessionId) => {
    void github.autoDetectForSession(sessionId).catch(() => {});
  });
  const automations = new AutomationEngine(repo, events, opencodeManager, sshManager, push);
  const plugins = new PluginManager(repo, events, sshManager, opencodeManager);

  const services: StudioServices = {
    config,
    db,
    repo,
    vault,
    events,
    push,
    opencodeManager,
    sshManager,
    github,
    automations,
    plugins,
    shutdown: () => {
      automations.shutdown();
      github.shutdown();
      sshManager.shutdown();
      opencodeManager.shutdown();
      db.close();
    },
  };

  const app = new Hono();

  app.use(
    '/api/*',
    cors({
      origin: (origin) => origin || '*',
      allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
      credentials: true,
    })
  );

  app.use('/api/*', createTailscaleAuthMiddleware(config));

  app.onError((err, c) => {
    if (err instanceof ZodError) {
      return c.json({ error: 'Validation error', issues: err.issues }, 400);
    }
    return c.json({ error: err.message || 'Internal server error' }, 500);
  });

  registerCoreRoutes(app, services);
  registerIntegrationRoutes(app, services);

  // Serve built Vite PWA static files in production (single binary/process behind Tailscale Serve)
  app.get('*', (c) => {
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/ws/')) {
      return c.json({ error: 'Not found' }, 404);
    }
    if (!fs.existsSync(config.webDistDir)) {
      return c.text('OpenCode Studio API is running. Run the web frontend or `npm run build`.', 200);
    }
    const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
    const candidate = path.resolve(config.webDistDir, `.${reqPath}`);
    const safeTarget =
      candidate.startsWith(config.webDistDir) &&
      fs.existsSync(candidate) &&
      fs.statSync(candidate).isFile()
        ? candidate
        : path.join(config.webDistDir, 'index.html');

    const ext = path.extname(safeTarget).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const data = fs.readFileSync(safeTarget);
    return new Response(data, {
      headers: {
        'Content-Type': contentType,
        'Cache-Control': ext === '.html' || safeTarget.endsWith('sw.js') ? 'no-cache' : 'public, max-age=31536000, immutable',
      },
    });
  });

  return { app, services };
}
