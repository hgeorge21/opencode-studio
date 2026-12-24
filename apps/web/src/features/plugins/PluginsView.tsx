import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Puzzle, RefreshCw, Save, Trash2 } from 'lucide-react';
import type { OpenCodePlugin } from '@opencode-studio/shared';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';

export function PluginsView() {
  const { hosts } = useStudio();
  const [hostId, setHostId] = useState('local');
  const [scope, setScope] = useState<'global' | 'project'>('global');
  const [workspacePath, setWorkspacePath] = useState('');
  const [plugins, setPlugins] = useState<OpenCodePlugin[]>([]);
  const [spec, setSpec] = useState('');
  const [configPath, setConfigPath] = useState('');
  const [rawConfig, setRawConfig] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [pRes, cRes] = await Promise.all([
        api.listPlugins(hostId, scope, workspacePath || undefined),
        api.getPluginConfig(hostId, scope, workspacePath || undefined),
      ]);
      setPlugins(pRes.plugins);
      setConfigPath(cRes.path);
      setRawConfig(cRes.content);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [hostId, scope, workspacePath]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleInstall = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!spec.trim()) return;
    setError(null);
    try {
      const res = await api.installPlugin(hostId, spec.trim(), scope, workspacePath || undefined);
      setPlugins(res.plugins);
      setSpec('');
      const cfg = await api.getPluginConfig(hostId, scope, workspacePath || undefined);
      setRawConfig(cfg.content);
      setStatus('Plugin added to opencode.jsonc');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[#0d111a] p-4 sm:p-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-100">OpenCode Plugin Manager</h1>
            <p className="text-xs text-slate-400">
              Manage npm, Git, and local <code>.opencode/plugins</code> across your local server
              and connected SSH hosts.
            </p>
          </div>
          <button
            type="button"
            onClick={async () => {
              const res = await api.reloadHostPlugins(hostId);
              setStatus(res.message);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Reload OpenCode Server
          </button>
        </div>

        {/* Scope & Host Selector */}
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-slate-800 bg-[#121722] p-3 text-xs">
          <select
            value={hostId}
            onChange={(e) => setHostId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100"
          >
            {hosts.map((h) => (
              <option key={h.id} value={h.id}>
                Host: {h.name}
              </option>
            ))}
          </select>

          <select
            value={scope}
            onChange={(e) => setScope(e.target.value as 'global' | 'project')}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-slate-100"
          >
            <option value="global">Global (~/.config/opencode)</option>
            <option value="project">Project Workspace</option>
          </select>

          {scope === 'project' && (
            <input
              value={workspacePath}
              onChange={(e) => setWorkspacePath(e.target.value)}
              placeholder="/path/to/repo"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-slate-100"
            />
          )}
        </div>

        {status && <p className="text-xs text-emerald-400">{status}</p>}
        {error && <p className="text-xs text-rose-400">{error}</p>}

        {/* Install Form */}
        <form onSubmit={handleInstall} className="flex gap-2">
          <input
            value={spec}
            onChange={(e) => setSpec(e.target.value)}
            placeholder="npm package (e.g. @opencode/plugin-name) or Git URL"
            className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-blue-500"
          />
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Install Plugin
          </button>
        </form>

        {/* Installed Plugins */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {plugins.length === 0 ? (
            <div className="col-span-full rounded-2xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
              No plugins configured in <code>{configPath}</code> yet.
            </div>
          ) : (
            plugins.map((plugin) => (
              <div
                key={plugin.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[#121722] p-3 text-xs"
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Puzzle className="h-4 w-4 shrink-0 text-purple-400" />
                  <div className="min-w-0">
                    <div className="truncate font-semibold text-slate-100">{plugin.name}</div>
                    <div className="truncate font-mono text-[10px] text-slate-500">
                      {plugin.source} · {plugin.spec}
                    </div>
                  </div>
                </div>
                {plugin.source !== 'local' && (
                  <button
                    type="button"
                    onClick={async () => {
                      const res = await api.removePlugin(
                        hostId,
                        plugin.spec,
                        scope,
                        workspacePath || undefined
                      );
                      setPlugins(res.plugins);
                      const cfg = await api.getPluginConfig(hostId, scope, workspacePath || undefined);
                      setRawConfig(cfg.content);
                    }}
                    className="rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))
          )}
        </div>

        {/* Raw opencode.jsonc Editor */}
        <div className="rounded-2xl border border-slate-800 bg-[#121722] p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-xs text-slate-400">{configPath}</span>
            <button
              type="button"
              onClick={async () => {
                setError(null);
                try {
                  await api.savePluginConfig(hostId, rawConfig, scope, workspacePath || undefined);
                  await load();
                  setStatus('Saved opencode.jsonc (backup written to .bak)');
                } catch (err) {
                  setError((err as Error).message);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600/20 px-3 py-1.5 text-xs font-medium text-emerald-300 hover:bg-emerald-600/35"
            >
              <Save className="h-3.5 w-3.5" />
              Validate & Save JSONC
            </button>
          </div>
          <textarea
            rows={12}
            value={rawConfig}
            onChange={(e) => setRawConfig(e.target.value)}
            className="w-full rounded-xl border border-slate-800 bg-[#090d14] p-3 font-mono text-xs text-slate-200 outline-none focus:border-blue-500"
          />
        </div>
      </div>
    </div>
  );
}
