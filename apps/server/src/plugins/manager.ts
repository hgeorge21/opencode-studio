import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OpenCodePlugin } from '@opencode-studio/shared';
import type { StudioRepository } from '../db/repo.ts';
import type { StudioEventBus } from '../events.ts';
import type { OpenCodeManager } from '../opencode/manager.ts';
import type { SshHostManager } from '../ssh/manager.ts';

/**
 * Strips // and /* *\/ comments + trailing commas from JSONC so we can parse opencode.jsonc safely.
 */
export function parseJsonc(text: string): Record<string, unknown> {
  const withoutComments = text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const withoutTrailingCommas = withoutComments.replace(/,\s*([}\]])/g, '$1');
  const trimmed = withoutTrailingCommas.trim();
  if (!trimmed) return {};
  return JSON.parse(trimmed) as Record<string, unknown>;
}

function classifyPluginSource(spec: string): OpenCodePlugin['source'] {
  if (spec.startsWith('http://') || spec.startsWith('https://') || spec.startsWith('git+') || spec.includes('github.com')) {
    return 'git';
  }
  if (spec.startsWith('./') || spec.startsWith('/') || spec.startsWith('file:')) {
    return 'local';
  }
  return 'npm';
}

export class PluginManager {
  private readonly repo: StudioRepository;
  private readonly events: StudioEventBus;
  private readonly sshManager: SshHostManager;
  private readonly opencodeManager: OpenCodeManager;

  constructor(
    repo: StudioRepository,
    events: StudioEventBus,
    sshManager: SshHostManager,
    opencodeManager: OpenCodeManager
  ) {
    this.repo = repo;
    this.events = events;
    this.sshManager = sshManager;
    this.opencodeManager = opencodeManager;
  }

  private getConfigFilePath(scope: 'global' | 'project', workspacePath?: string): string {
    if (scope === 'project' && workspacePath) {
      return path.posix.join(workspacePath, 'opencode.jsonc');
    }
    return '~/.config/opencode/opencode.jsonc';
  }

  async readRawConfig(
    hostId: string,
    scope: 'global' | 'project' = 'global',
    workspacePath?: string
  ): Promise<{ path: string; content: string }> {
    const host = this.repo.getHost(hostId);
    if (!host) throw new Error(`Host ${hostId} not found`);

    if (host.kind === 'local') {
      const target =
        scope === 'project' && workspacePath
          ? path.join(workspacePath, 'opencode.jsonc')
          : path.join(os.homedir(), '.config', 'opencode', 'opencode.jsonc');
      const altJson = target.replace(/\.jsonc$/, '.json');
      if (fs.existsSync(target)) {
        return { path: target, content: fs.readFileSync(target, 'utf8') };
      }
      if (fs.existsSync(altJson)) {
        return { path: altJson, content: fs.readFileSync(altJson, 'utf8') };
      }
      return { path: target, content: '{\n  "plugin": []\n}\n' };
    }

    const remotePath =
      scope === 'project' && workspacePath
        ? `'${workspacePath.replace(/'/g, `'\\''`)}/opencode.jsonc'`
        : '"$HOME/.config/opencode/opencode.jsonc"';

    const { stdout } = await this.sshManager.execRemote(
      host,
      `if [ -f ${remotePath} ]; then cat ${remotePath}; else echo '{"plugin": []}'; fi`,
      10_000
    );
    return { path: this.getConfigFilePath(scope, workspacePath), content: stdout };
  }

  async writeRawConfig(
    hostId: string,
    content: string,
    scope: 'global' | 'project' = 'global',
    workspacePath?: string
  ): Promise<void> {
    // Validate JSONC before writing
    parseJsonc(content);

    const host = this.repo.getHost(hostId);
    if (!host) throw new Error(`Host ${hostId} not found`);

    if (host.kind === 'local') {
      const target =
        scope === 'project' && workspacePath
          ? path.join(workspacePath, 'opencode.jsonc')
          : path.join(os.homedir(), '.config', 'opencode', 'opencode.jsonc');
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (fs.existsSync(target)) {
        fs.copyFileSync(target, `${target}.bak`);
      }
      fs.writeFileSync(target, content, 'utf8');
    } else {
      const b64 = Buffer.from(content, 'utf8').toString('base64');
      const remotePath =
        scope === 'project' && workspacePath
          ? `'${workspacePath.replace(/'/g, `'\\''`)}/opencode.jsonc'`
          : '"$HOME/.config/opencode/opencode.jsonc"';
      await this.sshManager.execRemote(
        host,
        `mkdir -p "$(dirname ${remotePath})" && ([ -f ${remotePath} ] && cp ${remotePath} "${remotePath}.bak" || true) && printf '%s' '${b64}' | base64 -d > ${remotePath}`,
        10_000
      );
    }

    this.events.publish('plugin.changed', { hostId, scope });
  }

  async listPlugins(
    hostId: string,
    scope: 'global' | 'project' = 'global',
    workspacePath?: string
  ): Promise<OpenCodePlugin[]> {
    const { content } = await this.readRawConfig(hostId, scope, workspacePath);
    let parsed: Record<string, unknown> = {};
    try {
      parsed = parseJsonc(content);
    } catch {
      parsed = {};
    }

    const rawList = Array.isArray(parsed.plugin)
      ? parsed.plugin
      : Array.isArray(parsed.plugins)
        ? parsed.plugins
        : [];

    const plugins: OpenCodePlugin[] = rawList.map((entry, idx) => {
      if (typeof entry === 'string') {
        const cleanName = entry.replace(/^@/, '').split('@')[0] || entry;
        return {
          id: `${scope}_${idx}_${entry}`,
          name: cleanName,
          spec: entry,
          source: classifyPluginSource(entry),
          scope,
          enabled: true,
        };
      }
      const obj = entry as Record<string, unknown>;
      const spec = String(obj.package ?? obj.spec ?? obj.name ?? `plugin-${idx}`);
      return {
        id: `${scope}_${idx}_${spec}`,
        name: String(obj.name ?? spec),
        spec,
        source: classifyPluginSource(spec),
        scope,
        enabled: obj.enabled !== false,
        config: (obj.config as Record<string, unknown> | undefined) ?? undefined,
      };
    });

    // Also inspect local .opencode/plugins directory when scope is local
    const host = this.repo.getHost(hostId);
    if (host && host.kind === 'local') {
      const localDir =
        scope === 'project' && workspacePath
          ? path.join(workspacePath, '.opencode', 'plugins')
          : path.join(os.homedir(), '.config', 'opencode', 'plugins');
      if (fs.existsSync(localDir)) {
        for (const file of fs.readdirSync(localDir)) {
          if (file.endsWith('.ts') || file.endsWith('.js') || file.endsWith('.mjs')) {
            plugins.push({
              id: `local_${file}`,
              name: file,
              spec: path.join(localDir, file),
              source: 'local',
              scope,
              enabled: true,
            });
          }
        }
      }
    }

    return plugins;
  }

  async installPlugin(
    hostId: string,
    spec: string,
    scope: 'global' | 'project' = 'global',
    workspacePath?: string
  ): Promise<OpenCodePlugin[]> {
    const trimmed = spec.trim();
    if (!trimmed) throw new Error('Plugin package/git spec is required');

    const { content } = await this.readRawConfig(hostId, scope, workspacePath);
    const parsed = parseJsonc(content);
    const existing = Array.isArray(parsed.plugin) ? [...(parsed.plugin as unknown[])] : [];
    if (!existing.includes(trimmed)) {
      existing.push(trimmed);
    }
    parsed.plugin = existing;

    await this.writeRawConfig(hostId, `${JSON.stringify(parsed, null, 2)}\n`, scope, workspacePath);
    return this.listPlugins(hostId, scope, workspacePath);
  }

  async removePlugin(
    hostId: string,
    spec: string,
    scope: 'global' | 'project' = 'global',
    workspacePath?: string
  ): Promise<OpenCodePlugin[]> {
    const { content } = await this.readRawConfig(hostId, scope, workspacePath);
    const parsed = parseJsonc(content);
    const existing = Array.isArray(parsed.plugin) ? (parsed.plugin as unknown[]) : [];
    parsed.plugin = existing.filter((entry) => {
      if (typeof entry === 'string') return entry !== spec;
      const obj = entry as Record<string, unknown>;
      return String(obj.package ?? obj.spec ?? obj.name) !== spec;
    });

    await this.writeRawConfig(hostId, `${JSON.stringify(parsed, null, 2)}\n`, scope, workspacePath);
    return this.listPlugins(hostId, scope, workspacePath);
  }

  async reloadHostOpenCode(hostId: string): Promise<{ ok: boolean; message: string }> {
    const client = this.opencodeManager.getClient(hostId);
    if (!client) {
      return { ok: false, message: `Host '${hostId}' is not connected.` };
    }
    try {
      await client.patchConfig({});
      return { ok: true, message: 'Reloaded OpenCode configuration.' };
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }
}
