import { type ChildProcess, execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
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
    const res = await this.browseRemoteDirectoryWithPath(hostId, dirPath);
    return res.entries;
  }

  async browseRemoteDirectoryWithPath(
    hostId: string,
    dirPath?: string
  ): Promise<{ path: string; entries: RemoteDirectoryEntry[] }> {
    const host = this.repo.getHost(hostId);
    if (!host) throw new Error(`Host ${hostId} not found`);
    const target = dirPath?.trim() || '$HOME';

    if (host.kind === 'local') {
      const home = os.homedir();
      const expanded =
        target === '$HOME' || target === '~'
          ? home
          : target.startsWith('~/')
            ? path.join(home, target.slice(2))
            : target;
      const resolved = path.resolve(expanded);
      const dirents = fs.readdirSync(resolved, { withFileTypes: true });
      const entries: RemoteDirectoryEntry[] = [];
      for (const e of dirents) {
        if (e.name.startsWith('.')) continue;
        const full = path.join(resolved, e.name);
        let isDir = e.isDirectory();
        if (!isDir && e.isSymbolicLink()) {
          try {
            isDir = fs.statSync(full).isDirectory();
          } catch {
            isDir = false;
          }
        }
        entries.push({
          name: e.name,
          path: full,
          isDir,
          isGitRepo: isDir && fs.existsSync(path.join(full, '.git')),
        });
      }
      entries.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        if (a.isGitRepo !== b.isGitRepo) return a.isGitRepo ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
      return { path: resolved, entries: entries.slice(0, 200) };
    }

    const escaped =
      target === '$HOME' || target === '~'
        ? '"$HOME"'
        : target.startsWith('~/')
          ? `"$HOME/${target.slice(2).replace(/"/g, '\\"')}"`
          : `'${target.replace(/'/g, `'\\''`)}'`;
    const cmd = `cd ${escaped} && pwd && ls -1p | head -n 200 | while IFS= read -r f; do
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
    const entries = lines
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
      .filter((x): x is RemoteDirectoryEntry => x !== null)
      .sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
        if (a.isGitRepo !== b.isGitRepo) return a.isGitRepo ? -1 : 1;
        return a.name.localeCompare(b.name);
      });
    return { path: base, entries };
  }

  async listGitBranches(
    hostId: string,
    dirPath: string
  ): Promise<{ isGitRepo: boolean; currentBranch: string | null; branches: string[] }> {
    const host = this.repo.getHost(hostId);
    if (!host) throw new Error(`Host ${hostId} not found`);
    const target = dirPath?.trim();
    if (!target) return { isGitRepo: false, currentBranch: null, branches: [] };

    const parseBranchOutput = (currentRaw: string, refsRaw: string) => {
      const current = currentRaw.trim();
      const currentBranch = current && current !== 'HEAD' ? current : null;
      const seen = new Set<string>();
      const ordered: string[] = [];
      if (currentBranch) {
        seen.add(currentBranch);
        ordered.push(currentBranch);
      }
      for (const line of refsRaw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed === 'origin' || trimmed.endsWith('/HEAD')) continue;
        const normalized = trimmed.startsWith('origin/') ? trimmed.slice('origin/'.length) : trimmed;
        if (!normalized || normalized === 'HEAD' || seen.has(normalized)) continue;
        seen.add(normalized);
        ordered.push(normalized);
      }
      return { isGitRepo: true, currentBranch, branches: ordered };
    };

    if (host.kind === 'local') {
      const home = os.homedir();
      const expanded =
        target === '$HOME' || target === '~'
          ? home
          : target.startsWith('~/')
            ? path.join(home, target.slice(2))
            : target;
      const resolved = path.resolve(expanded);
      try {
        const { stdout: inside } = await execFileAsync(
          'git',
          ['-C', resolved, 'rev-parse', '--is-inside-work-tree'],
          { timeout: 5000 }
        );
        if (inside.trim() !== 'true') {
          return { isGitRepo: false, currentBranch: null, branches: [] };
        }
        const [{ stdout: curr }, { stdout: refs }] = await Promise.all([
          execFileAsync('git', ['-C', resolved, 'rev-parse', '--abbrev-ref', 'HEAD'], {
            timeout: 5000,
          }).catch(() => ({ stdout: '' })),
          execFileAsync(
            'git',
            [
              '-C',
              resolved,
              'for-each-ref',
              '--sort=-committerdate',
              '--format=%(refname:short)',
              'refs/heads',
              'refs/remotes/origin',
            ],
            { timeout: 5000 }
          ).catch(() => ({ stdout: '' })),
        ]);
        return parseBranchOutput(curr, refs);
      } catch {
        return { isGitRepo: false, currentBranch: null, branches: [] };
      }
    }

    const escaped =
      target === '$HOME' || target === '~'
        ? '"$HOME"'
        : target.startsWith('~/')
          ? `"$HOME/${target.slice(2).replace(/"/g, '\\"')}"`
          : `'${target.replace(/'/g, `'\\''`)}'`;
    const cmd = `cd ${escaped} && git rev-parse --is-inside-work-tree 2>/dev/null && echo "__CUR__" && git rev-parse --abbrev-ref HEAD 2>/dev/null && echo "__REFS__" && git for-each-ref --sort=-committerdate --format='%(refname:short)' refs/heads refs/remotes/origin 2>/dev/null`;
    try {
      const { stdout } = await this.execRemote(host, cmd, 10_000);
      if (!stdout.includes('true')) {
        return { isGitRepo: false, currentBranch: null, branches: [] };
      }
      const afterCur = stdout.split('__CUR__')[1] ?? '';
      const [currPart = '', refsPart = ''] = afterCur.split('__REFS__');
      return parseBranchOutput(currPart, refsPart);
    } catch {
      return { isGitRepo: false, currentBranch: null, branches: [] };
    }
  }

  async checkoutGitBranch(
    hostId: string,
    dirPath: string,
    branch: string,
    create = false
  ): Promise<string> {
    const cleanBranch = branch.trim();
    if (!cleanBranch || !/^[A-Za-z0-9._/-]+$/.test(cleanBranch) || cleanBranch.includes('..') || cleanBranch.startsWith('-')) {
      throw new Error(`Invalid git branch name: "${branch}"`);
    }
    const host = this.repo.getHost(hostId);
    if (!host) throw new Error(`Host ${hostId} not found`);

    const info = await this.listGitBranches(hostId, dirPath);
    if (!info.isGitRepo) {
      throw new Error(`"${dirPath}" is not a git repository.`);
    }
    if (!create && info.currentBranch === cleanBranch) {
      return cleanBranch;
    }

    if (host.kind === 'local') {
      const home = os.homedir();
      const expanded =
        dirPath === '$HOME' || dirPath === '~'
          ? home
          : dirPath.startsWith('~/')
            ? path.join(home, dirPath.slice(2))
            : dirPath;
      const resolved = path.resolve(expanded);
      const args = create ? ['-C', resolved, 'checkout', '-b', cleanBranch] : ['-C', resolved, 'checkout', cleanBranch];
      try {
        await execFileAsync('git', args, { timeout: 10_000 });
        return cleanBranch;
      } catch (err) {
        const stderr = (err as { stderr?: string }).stderr || (err as Error).message;
        throw new Error(`Failed to ${create ? 'create' : 'switch to'} branch "${cleanBranch}": ${stderr.trim()}`);
      }
    }

    const escapedDir =
      dirPath === '$HOME' || dirPath === '~'
        ? '"$HOME"'
        : dirPath.startsWith('~/')
          ? `"$HOME/${dirPath.slice(2).replace(/"/g, '\\"')}"`
          : `'${dirPath.replace(/'/g, `'\\''`)}'`;
    const escapedBranch = `'${cleanBranch.replace(/'/g, `'\\''`)}'`;
    const cmd = create
      ? `cd ${escapedDir} && git checkout -b ${escapedBranch}`
      : `cd ${escapedDir} && git checkout ${escapedBranch}`;
    try {
      await this.execRemote(host, cmd, 10_000);
      return cleanBranch;
    } catch (err) {
      const stderr = (err as { stderr?: string }).stderr || (err as Error).message;
      throw new Error(
        `Failed to ${create ? 'create' : 'switch to'} branch "${cleanBranch}": ${stderr.trim()}`
      );
    }
  }

  shutdown(): void {
    for (const hostId of this.tunnels.keys()) {
      this.disconnectHost(hostId);
    }
  }
}
