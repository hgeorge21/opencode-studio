import { type ChildProcess, spawn } from 'node:child_process';
import type { WebSocket } from 'ws';
import type { StudioRepository } from '../db/repo.ts';
import type { SshHostManager } from './manager.ts';

/**
 * Bridges an interactive local or SSH terminal session to xterm.js over WebSocket.
 * On Linux, uses `script -qfc` for a real PTY without needing native C++ addons.
 */
export function attachTerminalSocket(
  ws: WebSocket,
  hostId: string,
  cwd: string | undefined,
  repo: StudioRepository,
  sshManager: SshHostManager
): void {
  const host = repo.getHost(hostId);
  if (!host) {
    ws.send(`\r\n[opencode-studio] Unknown host: ${hostId}\r\n`);
    ws.close();
    return;
  }

  let proc: ChildProcess;

  if (host.kind === 'local') {
    if (process.platform === 'win32') {
      proc = spawn('powershell.exe', ['-NoLogo'], {
        cwd: cwd || process.env.USERPROFILE,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } else {
      const shell = process.env.SHELL || '/bin/bash';
      proc = spawn('script', ['-qfc', shell, '/dev/null'], {
        cwd: cwd || process.env.HOME,
        env: { ...process.env, TERM: 'xterm-256color' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }
  } else {
    const dest = sshManager.getSshDestination(host);
    const baseArgs = sshManager.buildSshBaseArgs(host);
    const remoteCmd = cwd ? `cd '${cwd.replace(/'/g, `'\\''`)}' && exec \${SHELL:-/bin/bash} -l` : undefined;
    const sshArgs = ['-tt', ...baseArgs, dest, ...(remoteCmd ? [remoteCmd] : [])];
    proc = spawn('ssh', sshArgs, {
      env: { ...process.env, TERM: 'xterm-256color' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  }

  proc.stdout?.on('data', (chunk: Buffer) => {
    if (ws.readyState === ws.OPEN) ws.send(chunk.toString('utf8'));
  });
  proc.stderr?.on('data', (chunk: Buffer) => {
    if (ws.readyState === ws.OPEN) ws.send(chunk.toString('utf8'));
  });

  proc.on('exit', (code) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(`\r\n[terminal exited with code ${code ?? 0}]\r\n`);
      ws.close();
    }
  });

  ws.on('message', (raw) => {
    const text = raw.toString('utf8');
    try {
      const msg = JSON.parse(text) as { type?: string; data?: string };
      if (msg.type === 'input' && typeof msg.data === 'string') {
        proc.stdin?.write(msg.data);
        return;
      }
      if (msg.type === 'resize') {
        return;
      }
    } catch {
      // Raw text fallback
    }
    proc.stdin?.write(text);
  });

  ws.on('close', () => {
    proc.kill('SIGTERM');
  });
}
