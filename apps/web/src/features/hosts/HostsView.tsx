import React, { useState } from 'react';
import {
  Download,
  FolderGit2,
  FolderOpen,
  Plug,
  Plus,
  RefreshCw,
  Server,
  Terminal,
  Trash2,
  Unplug,
} from 'lucide-react';
import type { DiscoveredHost } from '@opencode-studio/shared';
import { Modal } from '../../components/Modal.tsx';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';

interface HostsViewProps {
  onOpenTerminal?: (hostId: string, cwd?: string | null) => void;
}

export function HostsView({ onOpenTerminal }: HostsViewProps) {
  const { hosts, refreshHosts, refreshFoldersAndSessions } = useStudio();
  const [addOpen, setAddOpen] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredHost[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [busyHostId, setBusyHostId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Form state
  const [name, setName] = useState('');
  const [sshAlias, setSshAlias] = useState('');
  const [hostname, setHostname] = useState('');
  const [username, setUsername] = useState('');
  const [port, setPort] = useState(22);
  const [identityFile, setIdentityFile] = useState('');
  const [proxyJump, setProxyJump] = useState('');
  const [useTailscaleSsh, setUseTailscaleSsh] = useState(true);
  const [remotePort, setRemotePort] = useState(4096);
  const [defaultWorkspace, setDefaultWorkspace] = useState('');

  // Remote workspace browser modal
  const [browseHostId, setBrowseHostId] = useState<string | null>(null);
  const [browsePath, setBrowsePath] = useState<string>('');
  const [browseEntries, setBrowseEntries] = useState<
    Array<{ name: string; path: string; isDir: boolean; isGitRepo: boolean }>
  >([]);

  const handleDiscover = async () => {
    setDiscovering(true);
    try {
      const res = await api.discoverHosts();
      setDiscovered(res.discovered);
    } finally {
      setDiscovering(false);
    }
  };

  const handleAddHost = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.createHost({
        name: name.trim(),
        kind: 'ssh',
        sshAlias: sshAlias.trim() || undefined,
        hostname: hostname.trim() || undefined,
        username: username.trim() || undefined,
        port,
        identityFile: identityFile.trim() || undefined,
        proxyJump: proxyJump.trim() || undefined,
        useTailscaleSsh,
        remoteOpencodePort: remotePort,
        defaultWorkspace: defaultWorkspace.trim() || undefined,
      });
      await refreshHosts();
      setAddOpen(false);
      setName('');
      setSshAlias('');
      setHostname('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleConnect = async (hostId: string, autoInstall = false) => {
    setBusyHostId(hostId);
    setError(null);
    try {
      await api.connectHost(hostId, autoInstall);
      await refreshHosts();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusyHostId(null);
    }
  };

  const openBrowser = async (hostId: string, targetPath?: string) => {
    setBrowseHostId(hostId);
    setBrowsePath(targetPath || '');
    const res = await api.browseHost(hostId, targetPath);
    setBrowseEntries(res.entries);
  };

  return (
    <div className="h-full overflow-y-auto bg-[#0d111a] p-4 sm:p-6">
      <div className="mx-auto max-w-5xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-100">SSH Remote Hosts</h1>
            <p className="text-xs text-slate-400">
              Connect from your local host to other machines via OpenSSH / Tailscale SSH, bootstrap{' '}
              <code>opencode serve</code>, and tunnel sessions securely.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleDiscover()}
              disabled={discovering}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${discovering ? 'animate-spin' : ''}`} />
              Import ~/.ssh & Tailscale
            </button>
            <button
              type="button"
              onClick={() => setAddOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
            >
              <Plus className="h-3.5 w-3.5" />
              Add SSH Host
            </button>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
            {error}
          </div>
        )}

        {/* Discovered Peers */}
        {discovered.length > 0 && (
          <div className="rounded-2xl border border-slate-800 bg-[#121722] p-4">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">
              Discovered Hosts ({discovered.length})
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {discovered.map((d) => (
                <div
                  key={`${d.source}-${d.name}-${d.hostname}`}
                  className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-slate-200">{d.name}</div>
                    <div className="truncate font-mono text-[10px] text-slate-500">
                      {d.source} · {d.hostname}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await api.createHost({
                        name: d.name,
                        kind: 'ssh',
                        sshAlias: d.sshAlias,
                        hostname: d.hostname,
                        username: d.username,
                        port: d.port,
                        identityFile: d.identityFile,
                        proxyJump: d.proxyJump,
                        useTailscaleSsh: d.source === 'tailscale',
                        remoteOpencodePort: 4096,
                      });
                      await refreshHosts();
                    }}
                    className="rounded-md bg-blue-600/20 px-2 py-1 text-[11px] font-medium text-blue-300 hover:bg-blue-600/30"
                  >
                    Import
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Registered Hosts */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {hosts.map((host) => {
            const connected = host.status === 'connected';
            const busy = busyHostId === host.id || host.status === 'connecting';
            return (
              <div
                key={host.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-800 bg-[#121722] p-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div
                        className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                          connected
                            ? 'bg-emerald-500/15 text-emerald-400'
                            : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        <Server className="h-4 w-4" />
                      </div>
                      <div>
                        <h3 className="text-sm font-semibold text-slate-100">{host.name}</h3>
                        <p className="font-mono text-[11px] text-slate-400">
                          {host.kind === 'local'
                            ? 'Local Control Plane Host'
                            : `${host.username ? `${host.username}@` : ''}${host.sshAlias || host.hostname}:${host.port}`}
                        </p>
                      </div>
                    </div>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        connected
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : host.status === 'error'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {host.status}
                    </span>
                  </div>

                  {host.statusMessage && (
                    <p className="mt-2.5 text-xs text-slate-400">{host.statusMessage}</p>
                  )}
                  <div className="mt-2 flex flex-wrap gap-2 text-[10px] text-slate-500">
                    {host.opencodeVersion && <span>OpenCode {host.opencodeVersion}</span>}
                    {host.localTunnelPort && (
                      <span className="font-mono text-cyan-400">
                        tunnel 127.0.0.1:{host.localTunnelPort} → :{host.remoteOpencodePort}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-800/80 pt-3">
                  {connected ? (
                    host.kind === 'ssh' && (
                      <button
                        type="button"
                        onClick={async () => {
                          await api.disconnectHost(host.id);
                          await refreshHosts();
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                      >
                        <Unplug className="h-3.5 w-3.5" />
                        Disconnect
                      </button>
                    )
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleConnect(host.id, false)}
                        className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Plug className="h-3.5 w-3.5" />
                        {busy ? 'Connecting...' : 'Connect'}
                      </button>
                      {host.kind === 'ssh' && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleConnect(host.id, true)}
                          className="inline-flex items-center gap-1 rounded-lg border border-blue-500/40 bg-blue-500/15 px-2.5 py-1.5 text-xs text-blue-300 hover:bg-blue-500/25"
                        >
                          <Download className="h-3.5 w-3.5" />
                          Bootstrap OpenCode
                        </button>
                      )}
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => void openBrowser(host.id, host.defaultWorkspace || undefined)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    Workspaces
                  </button>

                  {onOpenTerminal && (
                    <button
                      type="button"
                      onClick={() => onOpenTerminal(host.id, host.defaultWorkspace)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
                    >
                      <Terminal className="h-3.5 w-3.5" />
                      SSH Shell
                    </button>
                  )}

                  {host.kind === 'ssh' && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (confirm(`Remove host "${host.name}"?`)) {
                          await api.deleteHost(host.id);
                          await refreshHosts();
                        }
                      }}
                      className="ml-auto rounded-lg p-1.5 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Add SSH Host Modal */}
      <Modal open={addOpen} title="Add Remote SSH Host" onClose={() => setAddOpen(false)}>
        <form onSubmit={handleAddHost} className="space-y-3 text-xs">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-slate-300">Display Name</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., gpu-workstation"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-300">SSH Config Alias (optional)</label>
              <input
                value={sshAlias}
                onChange={(e) => setSshAlias(e.target.value)}
                placeholder="Host alias in ~/.ssh/config"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="col-span-2">
              <label className="mb-1 block text-slate-300">Hostname / Tailscale DNS</label>
              <input
                value={hostname}
                onChange={(e) => setHostname(e.target.value)}
                placeholder="macbook.tailnet.ts.net or 100.x.x.x"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-300">SSH Port</label>
              <input
                type="number"
                value={port}
                onChange={(e) => setPort(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-slate-300">Username</label>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="ubuntu"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-300">Remote OpenCode Port</label>
              <input
                type="number"
                value={remotePort}
                onChange={(e) => setRemotePort(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-slate-300">Identity File (optional)</label>
              <input
                value={identityFile}
                onChange={(e) => setIdentityFile(e.target.value)}
                placeholder="~/.ssh/id_ed25519"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-300">ProxyJump (optional)</label>
              <input
                value={proxyJump}
                onChange={(e) => setProxyJump(e.target.value)}
                placeholder="bastion-host"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-slate-300">Default Workspace Path</label>
            <input
              value={defaultWorkspace}
              onChange={(e) => setDefaultWorkspace(e.target.value)}
              placeholder="/home/user/projects"
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-slate-100"
            />
          </div>

          <label className="flex items-center gap-2 text-slate-400">
            <input
              type="checkbox"
              checked={useTailscaleSsh}
              onChange={(e) => setUseTailscaleSsh(e.target.checked)}
            />
            Connect via Tailscale SSH when available
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              className="rounded-lg border border-slate-700 px-3 py-2 text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500"
            >
              Save Host
            </button>
          </div>
        </form>
      </Modal>

      {/* Remote Directory Picker Modal */}
      <Modal
        open={Boolean(browseHostId)}
        title={`Browse Remote Workspaces (${browsePath || '$HOME'})`}
        onClose={() => setBrowseHostId(null)}
      >
        <div className="space-y-2 text-xs">
          <div className="max-h-80 space-y-1 overflow-y-auto">
            {browseEntries
              .filter((e) => e.isDir)
              .map((entry) => (
                <div
                  key={entry.path}
                  className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-3 py-2"
                >
                  <button
                    type="button"
                    onClick={() => browseHostId && void openBrowser(browseHostId, entry.path)}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left text-slate-200 hover:text-blue-300"
                  >
                    {entry.isGitRepo ? (
                      <FolderGit2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    ) : (
                      <FolderOpen className="h-4 w-4 shrink-0 text-slate-400" />
                    )}
                    <span className="truncate">{entry.name}</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!browseHostId) return;
                      await api.createSession({
                        hostId: browseHostId,
                        workspacePath: entry.path,
                        title: entry.name,
                      });
                      await refreshFoldersAndSessions();
                      setBrowseHostId(null);
                    }}
                    className="rounded-md bg-blue-600/20 px-2.5 py-1 text-[11px] font-medium text-blue-300 hover:bg-blue-600/35"
                  >
                    Start Session
                  </button>
                </div>
              ))}
          </div>
        </div>
      </Modal>
    </div>
  );
}
