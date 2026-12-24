import { serve } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { createStudioApp } from './app.ts';
import { loadConfig } from './config.ts';
import { attachTerminalSocket } from './ssh/terminal.ts';

const config = loadConfig();
const { app, services } = createStudioApp(config);

services.automations.start();
services.github.startLinkPolling();
void services.opencodeManager.startLocal().catch(() => {});

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    console.log(
      `[opencode-studio] Control Plane listening on http://${info.address}:${info.port} (db: ${config.dbPath})`
    );
  }
);

const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  if (url.pathname !== '/ws/terminal') {
    socket.destroy();
    return;
  }

  if (config.requireTailscaleAuth) {
    const tsLogin = String(req.headers['tailscale-user-login'] || '').trim().toLowerCase();
    if (
      !tsLogin ||
      (config.allowedTailscaleUsers.length > 0 && !config.allowedTailscaleUsers.includes(tsLogin))
    ) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
  }

  const hostId = url.searchParams.get('hostId') || 'local';
  const cwd = url.searchParams.get('cwd') || undefined;
  const cols = Number(url.searchParams.get('cols') || 0) || undefined;
  const rows = Number(url.searchParams.get('rows') || 0) || undefined;

  wss.handleUpgrade(req, socket, head, (ws) => {
    attachTerminalSocket(ws, hostId, cwd, services.repo, services.sshManager, { cols, rows });
  });
});

function gracefulShutdown(): void {
  console.log('\n[opencode-studio] Shutting down...');
  services.shutdown();
  wss.close();
  server.close();
  process.exit(0);
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
