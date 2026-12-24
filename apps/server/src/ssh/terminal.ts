import { type ChildProcess, spawn } from 'node:child_process';
import type { WebSocket } from 'ws';
import type { StudioRepository } from '../db/repo.ts';
import type { SshHostManager } from './manager.ts';

/**
 * Tiny zero-dependency Python3 PTY bridge that provides true Linux/macOS PTY allocation
 * with live TIOCSWINSZ + SIGWINCH window resizing for both local shells and `ssh -tt`.
 * Stdin expects newline-delimited JSON: {"t":"i","d":"..."} or {"t":"r","c":120,"r":32}.
 */
const PYTHON_PTY_BRIDGE = `
import fcntl, json, os, pty, select, signal, struct, sys, termios

cols = int(sys.argv[1])
rows = int(sys.argv[2])
cmd = sys.argv[3:]

pid, master_fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = "xterm-256color"
    os.environ["COLORTERM"] = "truecolor"
    os.execvp(cmd[0], cmd)

def set_winsize(r, c):
    try:
        fcntl.ioctl(master_fd, termios.TIOCSWINSZ, struct.pack("HHHH", max(4, r), max(20, c), 0, 0))
        os.kill(pid, signal.SIGWINCH)
    except OSError:
        pass

set_winsize(rows, cols)
stdin_fd = sys.stdin.fileno()
stdout_fd = sys.stdout.fileno()
in_buf = b""

while True:
    try:
        rlist, _, _ = select.select([master_fd, stdin_fd], [], [], 0.25)
    except (OSError, ValueError):
        break

    if master_fd in rlist:
        try:
            data = os.read(master_fd, 8192)
            if not data:
                break
            os.write(stdout_fd, data)
        except OSError:
            break

    if stdin_fd in rlist:
        try:
            chunk = os.read(stdin_fd, 8192)
            if not chunk:
                break
            in_buf += chunk
            while b"\\n" in in_buf:
                line, in_buf = in_buf.split(b"\\n", 1)
                if not line:
                    continue
                try:
                    msg = json.loads(line.decode("utf-8"))
                    if msg.get("t") == "r":
                        set_winsize(int(msg.get("r", 24)), int(msg.get("c", 80)))
                    elif msg.get("t") == "i":
                        os.write(master_fd, msg.get("d", "").encode("utf-8"))
                except Exception:
                    pass
        except OSError:
            break

    try:
        wpid, _ = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            break
    except ChildProcessError:
        break

try:
    os.kill(pid, signal.SIGTERM)
except OSError:
    pass
`;

export function attachTerminalSocket(
  ws: WebSocket,
  hostId: string,
  cwd: string | undefined,
  repo: StudioRepository,
  sshManager: SshHostManager,
  initialSize?: { cols?: number; rows?: number }
): void {
  const host = repo.getHost(hostId);
  if (!host) {
    ws.send(`\r\n[opencode-studio] Unknown host: ${hostId}\r\n`);
    ws.close();
    return;
  }

  const cols = Math.max(20, Math.min(500, initialSize?.cols || 120));
  const rows = Math.max(4, Math.min(200, initialSize?.rows || 32));

  let proc: ChildProcess;
  let usesJsonBridge = false;

  if (process.platform === 'win32') {
    if (host.kind === 'local') {
      proc = spawn('powershell.exe', ['-NoLogo'], {
        cwd: cwd || process.env.USERPROFILE,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } else {
      const dest = sshManager.getSshDestination(host);
      const baseArgs = sshManager.buildSshBaseArgs(host);
      const remoteCmd = cwd
        ? `cd '${cwd.replace(/'/g, `'\\''`)}' && exec \${SHELL:-/bin/bash} -l`
        : undefined;
      proc = spawn('ssh', ['-tt', ...baseArgs, dest, ...(remoteCmd ? [remoteCmd] : [])], {
        env: { ...process.env, TERM: 'xterm-256color' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    }
  } else {
    usesJsonBridge = true;
    let targetCmd: string[];
    let spawnCwd: string | undefined;

    if (host.kind === 'local') {
      const shell = process.env.SHELL || '/bin/bash';
      targetCmd = [shell, '-l'];
      spawnCwd = cwd || process.env.HOME;
    } else {
      const dest = sshManager.getSshDestination(host);
      const baseArgs = sshManager.buildSshBaseArgs(host);
      const remoteCmd = cwd
        ? `cd '${cwd.replace(/'/g, `'\\''`)}' && exec \${SHELL:-/bin/bash} -l`
        : undefined;
      targetCmd = ['ssh', '-tt', ...baseArgs, dest, ...(remoteCmd ? [remoteCmd] : [])];
      spawnCwd = process.env.HOME;
    }

    proc = spawn('python3', ['-u', '-c', PYTHON_PTY_BRIDGE, String(cols), String(rows), ...targetCmd], {
      cwd: spawnCwd,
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
      const msg = JSON.parse(text) as { type?: string; data?: string; cols?: number; rows?: number };
      if (msg.type === 'resize' && msg.cols && msg.rows) {
        if (usesJsonBridge) {
          proc.stdin?.write(`${JSON.stringify({ t: 'r', c: msg.cols, r: msg.rows })}\n`);
        }
        return;
      }
      if (msg.type === 'input' && typeof msg.data === 'string') {
        if (usesJsonBridge) {
          proc.stdin?.write(`${JSON.stringify({ t: 'i', d: msg.data })}\n`);
        } else {
          proc.stdin?.write(msg.data);
        }
        return;
      }
    } catch {
      // Raw text fallback
    }

    if (usesJsonBridge) {
      proc.stdin?.write(`${JSON.stringify({ t: 'i', d: text })}\n`);
    } else {
      proc.stdin?.write(text);
    }
  });

  ws.on('close', () => {
    proc.kill('SIGTERM');
  });
}
