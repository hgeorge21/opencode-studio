import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DiscoveredHost } from '@opencode-studio/shared';

const execFileAsync = promisify(execFile);

/**
 * Parses ~/.ssh/config into candidate remote host entries (skipping wildcard blocks).
 */
export function parseSshConfigText(content: string): DiscoveredHost[] {
  const hosts: DiscoveredHost[] = [];
  let current: DiscoveredHost | null = null;

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const match = line.match(/^(\S+)\s+(.+)$/);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = match[2]!.trim().replace(/^"(.*)"$/, '$1');

    if (key === 'host') {
      if (current) hosts.push(current);
      const aliases = value.split(/\s+/).filter((a) => !a.includes('*') && !a.includes('?'));
      const first = aliases[0];
      if (!first) {
        current = null;
        continue;
      }
      current = {
        source: 'ssh_config',
        name: first,
        sshAlias: first,
        hostname: first,
        port: 22,
      };
      continue;
    }

    if (!current) continue;
    if (key === 'hostname') current.hostname = value;
    else if (key === 'user') current.username = value;
    else if (key === 'port') current.port = Number(value) || 22;
    else if (key === 'identityfile') current.identityFile = value;
    else if (key === 'proxyjump') current.proxyJump = value;
  }

  if (current) hosts.push(current);
  return hosts;
}

export function discoverSshConfigHosts(configPath?: string): DiscoveredHost[] {
  const target = configPath || path.join(os.homedir(), '.ssh', 'config');
  if (!fs.existsSync(target)) return [];
  try {
    const text = fs.readFileSync(target, 'utf8');
    return parseSshConfigText(text);
  } catch {
    return [];
  }
}

export async function discoverTailscalePeers(): Promise<DiscoveredHost[]> {
  try {
    const { stdout } = await execFileAsync('tailscale', ['status', '--json'], {
      timeout: 5000,
    });
    const parsed = JSON.parse(stdout) as {
      Peer?: Record<
        string,
        {
          HostName?: string;
          DNSName?: string;
          TailscaleIPs?: string[];
          Online?: boolean;
          OS?: string;
        }
      >;
    };
    if (!parsed.Peer) return [];

    return Object.values(parsed.Peer)
      .filter((p) => p.HostName && (p.DNSName || p.TailscaleIPs?.[0]))
      .map((p) => ({
        source: 'tailscale' as const,
        name: p.HostName!,
        hostname: (p.DNSName || p.TailscaleIPs![0]!).replace(/\.$/, ''),
        port: 22,
        online: Boolean(p.Online),
        os: p.OS,
      }));
  } catch {
    return [];
  }
}
