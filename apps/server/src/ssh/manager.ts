import { type ChildProcess, execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Host } from '@opencode-studio/shared';
import type { StudioConfig } from '../config.ts';
import type { SecretVault } from '../crypto.ts';
import type { StudioRepository } from '../db/repo.ts';
import type { StudioEventBus } from '../events.ts';
import type { OpenCodeManager } from '../opencode/manager.ts';

const execFileAsync = promisify(execFile);

interface ActiveTunnel {
  hostId: string;
  localPort: number;
  tunnelProc: ChildProcess;
  controlPath: string;
}

export interface RemoteDirectoryEntry {
  name: string;
  path: string;
  isDir: boolean;
  isGitRepo: boolean;
}

async function allocateEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Could not allocate local port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

export class SshHostManager {
  private readonly tunnels = new Map<string, ActiveTunnel>();
  private readonly config: StudioConfig;
  private readonly repo: StudioRepository;
  private readonly vault: SecretVault;
  private readonly events: StudioEventBus;
  private readonly opencodeManager: OpenCodeManager;

  constructor(
    config: StudioConfig,
    repo: StudioRepository,
    vault: SecretVault,
    events: StudioEventBus,
    opencodeManager: OpenCodeManager
  ) {
    this.config = config;
    this.repo = repo;
    this.vault = vault;
    this.events = events;
    this.opencodeManager = opencodeManager;
  }

  getLocalTunnelPort(hostId: string): number | null {
    return this.tunnels.get(hostId)?.localPort ?? null;
  }

  buildSshBaseArgs(host: Host): string[] {
    const args: string[] = [
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=3',
      '-o',
      'StrictHostKeyChecking=accept-new',
    ];

    if (process.platform !== 'win32') {
      const controlPath = path.join(this.config.sshSocketDir, `${host.id}.sock`);
      args.push('-o', 'ControlMaster=auto', '-o', 'ControlPersist=10m', '-o', `ControlPath=${controlPath}`);
    }

    if (host.port && host.port !== 22) {
      args.push('-p', String(host.port));
    }
    if (host.identityFile) {
      args.push('-i', host.identityFile);
    }
    if (host.proxyJump) {
      args.push('-J', host.proxyJump);
    }
    return args;
  }

  getSshDestination(host: Host): string {
    if (host.sshAlias) return host.sshAlias;
    const target = host.hostname || host.name;
    return host.username ? `${host.username}@${target}` : target;
  }

  async execRemote(host: Host, command: string, timeoutMs = 20_000): Promise<{ stdout: string; stderr: string }> {
    if (host.kind === 'local') {
      const shell = process.platform === 'win32' ? 'powershell.exe' : '/bin/sh';
      const shellArgs = process.platform === 'win32' ? ['-NoProfile', '-Command', command] : ['-lc', command];
      return execFileAsync(shell, shellArgs, { timeout: timeoutMs });
    }

    const args = [...this.buildSshBaseArgs(host), this.getSshDestination(host), command];
    return execFileAsync('ssh', args, { timeout: timeoutMs });
  }

  /**
   * Antigravity-style remote connection flow:
   * 1) Verify SSH reachability & check if `opencode` is installed.
   * 2) Ensure `opencode serve` is running on remote 127.0.0.1:<remoteOpencodePort> with password.
   * 3) Open SSH local port forward `-L 127.0.0.1:<ephemeral>:127.0.0.1:<remoteOpencodePort>`.
   * 4) Register the tunneled endpoint in OpenCodeManager for live SSE multiplexing.
   */
  async connectHost(hostId: string, opts?: { autoInstall?: boolean }): Promise<Host> {
    const host = this.repo.getHost(hostId);
    if (!host) throw new Error(`Host ${hostId} not found`);

    if (host.kind === 'local') {
      await this.opencodeManager.startLocal();
      return this.repo.getHost(hostId)!;
    }

    this.disconnectHost(hostId);
    const connecting = this.repo.updateHostStatus(hostId, 'connecting', {
      message: 'Establishing SSH connection & checking remote OpenCode...',
    });
    if (connecting) this.events.publish('host.status', connecting);

    try {
      // 1. Check remote opencode binary
      let version = '';
      try {
        const res = await this.execRemote(host, 'command -v opencode >/dev/null && opencode --version || echo MISSING');
        version = res.stdout.trim();
      } catch (err) {
        throw new Error(`SSH connection failed: ${(err as Error).message}`);
      }

      if (!version || version.includes('MISSING')) {
        if (opts?.autoInstall) {
          await this.execRemote(host, 'curl -fsSL https://opencode.ai/install | bash', 120_000);
          const check = await this.execRemote(host, 'opencode --version');
          version = check.stdout.trim();
        } else {
          const failed = this.repo.updateHostStatus(hostId, 'error', {
            message: 'opencode is not installed on remote host. Click "Bootstrap OpenCode" to install it.',
          });
          if (failed) this.events.publish('host.status', failed);
          return failed!;
        }
      }

      // 2. Get or create per-host OpenCode server password
      let password = this.vault.decrypt(this.repo.getHostEncryptedPassword(hostId));
      if (!password) {
        password = crypto.randomBytes(24).toString('base64url');
        this.repo.setHostEncryptedPassword(hostId, this.vault.encrypt(password));
      }

      // 3. Ensure remote headless opencode serve is running on 127.0.0.1:<port>
      const remotePort = host.remoteOpencodePort || 4096;
      const startScript = [
        `if ! curl -sf -u "opencode:${password}" http://127.0.0.1:${remotePort}/api/info >/dev/null 2>&1 && ! curl -sf http://127.0.0.1:${remotePort}/global/health >/dev/null 2>&1; then`,
        `  mkdir -p "$HOME/.local/state/opencode-studio"`,
        `  nohup env OPENCODE_SERVER_USERNAME=opencode OPENCODE_SERVER_PASSWORD='${password}' opencode serve --hostname 127.0.0.1 --port ${remotePort} >"$HOME/.local/state/opencode-studio/opencode-${remotePort}.log" 2>&1 </dev/null &`,
        `  for i in 1 2 3 4 5 6 7 8 9 10; do`,
        `    curl -sf -u "opencode:${password}" http://127.0.0.1:${remotePort}/api/info >/dev/null 2>&1 && break`,
        `    sleep 0.5`,
        `  done`,
        `fi`,
        `curl -sf -u "opencode:${password}" http://127.0.0.1:${remotePort}/api/info || true`,
      ].join('\n');

      await this.execRemote(host, startScript, 30_000);

      // 4. Open SSH local port forward tunnel
      const localPort = await allocateEphemeralPort();
      const controlPath = path.join(this.config.sshSocketDir, `${host.id}.sock`);
      const tunnelArgs = [
        ...this.buildSshBaseArgs(host),
        '-N',
        '-o',
        'ExitOnForwardFailure=yes',
        '-L',
        `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
        this.getSshDestination(host),
      ];

      const tunnelProc = spawn('ssh', tunnelArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderrBuf = '';
      tunnelProc.stderr?.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf8').slice(0, 400);
      });

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => resolve(), 900);
        tunnelProc.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`SSH tunnel exited (${code}): ${stderrBuf}`));
        });
      });

      this.tunnels.set(hostId, { hostId, localPort, tunnelProc, controlPath });

      tunnelProc.on('exit', () => {
        if (this.tunnels.get(hostId)?.tunnelProc === tunnelProc) {
          this.tunnels.delete(hostId);
          this.opencodeManager.unregisterHost(hostId);
          const updated = this.repo.updateHostStatus(hostId, 'disconnected', {
            message: 'SSH tunnel closed',
          });
          if (updated) this.events.publish('host.status', updated);
        }
      });

      // 5. Wire into OpenCodeManager
      await this.opencodeManager.registerHost(hostId, `http://127.0.0.1:${localPort}`, password);
      const connected = this.repo.updateHostStatus(hostId, 'connected', {
        message: `Tunneled via 127.0.0.1:${localPort} -> remote:${remotePort}`,
        opencodeVersion: version,
      });
      if (connected) this.events.publish('host.status', connected);
      return connected!;
    } catch (err) {
      const errored = this.repo.updateHostStatus(hostId, 'error', {
        message: (err as Error).message,
      });
      if (errored) this.events.publish('host.status', errored);
      throw err;
    }
  }

  disconnectHost(hostId: string): void {
    const active = this.tunnels.get(hostId);
    if (active) {
      active.tunnelProc.kill('SIGTERM');
      this.tunnels.delete(hostId);
    }
    if (hostId !== 'local') {
      this.opencodeManager.unregisterHost(hostId);
      const updated = this.repo.updateHostStatus(hostId, 'disconnected', {
        message: 'Disconnected by user',
      });
      if (updated) this.events.publish('host.status', updated);
    }
  }

  async browseRemoteDirectory(hostId: string, dirPath?: string): Promise<RemoteDirectoryEntry[]> {
    const host = this.repo.getHost(hostId);
    if (!host) throw new Error(`Host ${hostId} not found`);
    const target = dirPath?.trim() || '$HOME';

    if (host.kind === 'local' && process.platform === 'win32') {
      const resolved = target === '$HOME' ? process.env.USERPROFILE || 'C:\\' : target;
      const fs = await import('node:fs');
      const entries = fs.readdirSync(resolved, { withFileTypes: true });
      return entries
        .filter((e) => !e.name.startsWith('.'))
        .slice(0, 100)
        .map((e) => {
          const full = path.join(resolved, e.name);
          const isDir = e.isDirectory();
          return {
            name: e.name,
            path: full,
            isDir,
            isGitRepo: isDir && fs.existsSync(path.join(full, '.git')),
          };
        });
    }

    const escaped = target === '$HOME' ? '"$HOME"' : `'${target.replace(/'/g, `'\\''`)}'`;
    const cmd = `cd ${escaped} && pwd && ls -1Ap | head -n 120 | while IFS= read -r f; do
      name="\${f%/}"
      case "$f" in
        */)
          if [ -d "$name/.git" ]; then echo "GIT|$name"; else echo "DIR|$name"; fi
          ;;
        *) echo "FILE|$name" ;;
      esac
    done`;

    const { stdout } = await this.execRemote(host, cmd, 10_000);
    const lines = stdout.split(/\r?\n/).filter(Boolean);
    const base = lines.shift() || target;
    return lines
      .map((line) => {
        const [kind, name] = line.split('|');
        if (!name || name.startsWith('.')) return null;
        return {
          name,
          path: path.posix.join(base, name),
          isDir: kind === 'DIR' || kind === 'GIT',
          isGitRepo: kind === 'GIT',
        };
      })
      .filter((x): x is RemoteDirectoryEntry => x !== null);
  }

  shutdown(): void {
    for (const hostId of this.tunnels.keys()) {
      this.disconnectHost(hostId);
    }
  }
}
