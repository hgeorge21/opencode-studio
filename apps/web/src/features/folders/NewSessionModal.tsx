import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowUp,
  ChevronRight,
  Folder as FolderIcon,
  FolderGit2,
  FolderOpen,
  GitBranch,
  Home,
  Loader2,
  Search,
  Server,
} from 'lucide-react';
import type { SessionMeta } from '@opencode-studio/shared';
import { Modal } from '../../components/Modal.tsx';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';

interface NewSessionModalProps {
  open: boolean;
  defaultFolderId: string | null;
  onClose: () => void;
  onCreated: (session: SessionMeta) => void;
}

interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
  isGitRepo: boolean;
}

function parentDirectory(p: string): string {
  const trimmed = p.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '/';
  const idx = trimmed.lastIndexOf('/');
  if (idx <= 0) return '/';
  return trimmed.slice(0, idx);
}

function baseName(p: string): string {
  const trimmed = p.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '/';
  const idx = trimmed.lastIndexOf('/');
  return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

const CREATE_BRANCH_SENTINEL = '__create_new_branch__';

export function NewSessionModal({
  open,
  defaultFolderId,
  onClose,
  onCreated,
}: NewSessionModalProps) {
  const { folders, hosts, sessions, refreshFoldersAndSessions } = useStudio();
  const [folderId, setFolderId] = useState<string | null>(defaultFolderId);
  const [hostId, setHostId] = useState('local');
  const [currentPath, setCurrentPath] = useState('');
  const [pathInput, setPathInput] = useState('');
  const [filter, setFilter] = useState('');
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [loading, setLoading] = useState(false);

  // Git branch state for the currently selected workspace folder
  const [isGitRepo, setIsGitRepo] = useState(false);
  const [currentBranch, setCurrentBranch] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[]>([]);
  const [selectedBranch, setSelectedBranch] = useState('');
  const [newBranchName, setNewBranchName] = useState('');
  const [branchesLoading, setBranchesLoading] = useState(false);

  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadBranches = useCallback(async (targetHostId: string, dirPath: string) => {
    if (!dirPath) {
      setIsGitRepo(false);
      setCurrentBranch(null);
      setBranches([]);
      setSelectedBranch('');
      return;
    }
    setBranchesLoading(true);
    try {
      const res = await api.listHostBranches(targetHostId, dirPath);
      setIsGitRepo(res.isGitRepo);
      setCurrentBranch(res.currentBranch);
      setBranches(res.branches);
      setSelectedBranch(res.currentBranch || res.branches[0] || '');
      setNewBranchName('');
    } catch {
      setIsGitRepo(false);
      setCurrentBranch(null);
      setBranches([]);
      setSelectedBranch('');
    } finally {
      setBranchesLoading(false);
    }
  }, []);

  const loadDirectory = useCallback(
    async (targetHostId: string, dir?: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.browseHost(targetHostId, dir);
        const resolved = res.path || dir || '';
        setCurrentPath(resolved);
        setPathInput(resolved);
        setEntries(res.entries.filter((e) => e.isDir));
        void loadBranches(targetHostId, resolved);
      } catch (err) {
        setError((err as Error).message);
        setEntries([]);
        setIsGitRepo(false);
        setCurrentBranch(null);
        setBranches([]);
        setSelectedBranch('');
      } finally {
        setLoading(false);
      }
    },
    [loadBranches]
  );

  useEffect(() => {
    if (!open) return;
    const folder = defaultFolderId ? folders.find((f) => f.id === defaultFolderId) : null;
    const initialHostId = folder?.defaultHostId || 'local';
    const host = hosts.find((h) => h.id === initialHostId);
    setFolderId(defaultFolderId);
    setHostId(initialHostId);
    setFilter('');
    setNewBranchName('');
    void loadDirectory(initialHostId, host?.defaultWorkspace || undefined);
  }, [open, defaultFolderId, folders, hosts, loadDirectory]);

  const recentWorkspaces = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    for (const s of sessions) {
      if (s.hostId !== hostId || !s.workspacePath) continue;
      if (seen.has(s.workspacePath)) continue;
      seen.add(s.workspacePath);
      list.push(s.workspacePath);
      if (list.length >= 5) break;
    }
    return list;
  }, [sessions, hostId]);

  const visibleEntries = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, filter]);

  const isCreatingBranch = selectedBranch === CREATE_BRANCH_SENTINEL;
  const effectiveBranch = isCreatingBranch ? newBranchName.trim() : selectedBranch.trim();

  const handleStart = async (overridePath?: string) => {
    if (creating) return;
    const targetWorkspace = (overridePath ?? pathInput.trim()) || currentPath || undefined;
    const usingCurrentFolder = !overridePath || overridePath === currentPath;
    if (usingCurrentFolder && isGitRepo && isCreatingBranch && !effectiveBranch) {
      setError('Enter a name for the new branch.');
      return;
    }

    setCreating(true);
    setError(null);
    try {
      const folder = folderId ? folders.find((f) => f.id === folderId) : null;
      const { session } = await api.createSession({
        hostId,
        folderId,
        workspacePath: targetWorkspace,
        gitBranch: usingCurrentFolder && isGitRepo && effectiveBranch ? effectiveBranch : undefined,
        createBranch: usingCurrentFolder && isGitRepo && isCreatingBranch ? true : undefined,
        model: folder?.defaultModel || undefined,
        title: 'New Session',
      });
      await refreshFoldersAndSessions();
      onClose();
      onCreated(session);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <Modal open={open} title="New Chat — Host, Folder & Branch" onClose={onClose} widthClass="max-w-xl">
      <div className="space-y-3 text-xs">
        {/* Host + Sidebar Folder + Branch */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="flex items-center gap-1 text-[11px] font-medium text-slate-400">
              <Server className="h-3 w-3" />
              Host
            </span>
            <select
              value={hostId}
              onChange={(e) => {
                const nextHostId = e.target.value;
                const nextHost = hosts.find((h) => h.id === nextHostId);
                setHostId(nextHostId);
                setFilter('');
                void loadDirectory(nextHostId, nextHost?.defaultWorkspace || undefined);
              }}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[16px] text-slate-100 outline-none focus:border-blue-500 sm:text-xs"
            >
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                  {h.status === 'connected' ? '' : ` (${h.status})`}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="flex items-center gap-1 text-[11px] font-medium text-slate-400">
              <FolderIcon className="h-3 w-3" />
              Sidebar Folder
            </span>
            <select
              value={folderId || ''}
              onChange={(e) => setFolderId(e.target.value || null)}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[16px] text-slate-100 outline-none focus:border-blue-500 sm:text-xs"
            >
              <option value="">Uncategorized</option>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="flex items-center gap-1 text-[11px] font-medium text-slate-400">
              <GitBranch className="h-3 w-3" />
              Branch
            </span>
            {branchesLoading ? (
              <div className="flex h-[34px] items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 text-[11px] text-slate-400">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>Checking...</span>
              </div>
            ) : isGitRepo ? (
              <select
                value={selectedBranch}
                onChange={(e) => setSelectedBranch(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[16px] text-slate-100 outline-none focus:border-blue-500 sm:text-xs"
              >
                {branches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                    {b === currentBranch ? ' (current)' : ''}
                  </option>
                ))}
                <option value={CREATE_BRANCH_SENTINEL}>+ New branch...</option>
              </select>
            ) : (
              <div
                title="Select a git repository folder below to pick or create a branch"
                className="flex h-[34px] items-center rounded-lg border border-slate-800/80 bg-slate-900/50 px-2.5 text-[11px] text-slate-500"
              >
                Not a git repo
              </div>
            )}
          </label>
        </div>

        {/* Inline New Branch Name Input */}
        {isGitRepo && isCreatingBranch && (
          <div className="flex items-center gap-2 rounded-xl border border-blue-500/40 bg-blue-500/10 px-3 py-2">
            <GitBranch className="h-3.5 w-3.5 shrink-0 text-blue-300" />
            <input
              type="text"
              autoFocus
              value={newBranchName}
              onChange={(e) => setNewBranchName(e.target.value)}
              placeholder="feature/my-new-branch"
              className="min-w-0 flex-1 bg-transparent font-mono text-[16px] text-slate-100 placeholder-slate-500 outline-none sm:text-xs"
            />
            <span className="shrink-0 text-[10px] text-blue-300">
              from {currentBranch || 'HEAD'}
            </span>
          </div>
        )}

        {/* Recent Workspaces */}
        {recentWorkspaces.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] font-medium text-slate-500">Recent Folders</div>
            <div className="flex flex-wrap gap-1.5">
              {recentWorkspaces.map((wp) => (
                <button
                  key={wp}
                  type="button"
                  onClick={() => {
                    setFilter('');
                    void loadDirectory(hostId, wp);
                  }}
                  title={`Open ${wp}`}
                  className={`inline-flex max-w-full items-center gap-1 rounded-lg border px-2 py-1 text-[11px] transition ${
                    currentPath === wp
                      ? 'border-blue-500/70 bg-blue-600/20 text-blue-200'
                      : 'border-slate-700/80 bg-slate-900/90 text-slate-200 hover:border-blue-500/60 hover:bg-blue-600/15 hover:text-blue-200'
                  }`}
                >
                  <FolderOpen className="h-3 w-3 shrink-0 text-blue-400" />
                  <span className="truncate font-mono">{baseName(wp)}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Workspace Folder Navigation Bar */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-medium text-slate-400">Workspace Folder on Disk</div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (pathInput.trim()) {
                setFilter('');
                void loadDirectory(hostId, pathInput.trim());
              }
            }}
            className="flex items-center gap-1.5"
          >
            <button
              type="button"
              title="Home directory"
              onClick={() => {
                setFilter('');
                void loadDirectory(hostId, '$HOME');
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white"
            >
              <Home className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              title="Parent directory"
              disabled={!currentPath || currentPath === '/'}
              onClick={() => {
                setFilter('');
                void loadDirectory(hostId, parentDirectory(currentPath));
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 text-slate-300 hover:bg-slate-800 hover:text-white disabled:opacity-40"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <input
              type="text"
              value={pathInput}
              onChange={(e) => setPathInput(e.target.value)}
              placeholder="/path/to/workspace"
              className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[16px] text-slate-100 outline-none focus:border-blue-500 sm:text-xs"
            />
            <button
              type="submit"
              className="shrink-0 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
            >
              Go
            </button>
          </form>
        </div>

        {/* Subfolder Filter */}
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter subfolders..."
            className="w-full rounded-lg border border-slate-800 bg-slate-900/80 py-1.5 pl-8 pr-3 text-[16px] text-slate-200 placeholder-slate-500 outline-none focus:border-blue-500 sm:text-xs"
          />
        </div>

        {error && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-300">
            {error}
          </div>
        )}

        {/* Directory List */}
        <div className="max-h-56 space-y-1 overflow-y-auto rounded-xl border border-slate-800/90 bg-[#0b0f18] p-1.5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>Loading folders...</span>
            </div>
          ) : visibleEntries.length === 0 ? (
            <p className="py-6 text-center text-slate-500">
              {entries.length === 0
                ? 'No subfolders in this directory.'
                : 'No folders match your filter.'}
            </p>
          ) : (
            visibleEntries.map((entry) => (
              <div
                key={entry.path}
                className="flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition hover:bg-slate-800/70"
              >
                <button
                  type="button"
                  onClick={() => {
                    setFilter('');
                    void loadDirectory(hostId, entry.path);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left text-slate-200 hover:text-blue-300"
                >
                  {entry.isGitRepo ? (
                    <FolderGit2 className="h-4 w-4 shrink-0 text-emerald-400" />
                  ) : (
                    <FolderOpen className="h-4 w-4 shrink-0 text-slate-400" />
                  )}
                  <span className="truncate font-medium">{entry.name}</span>
                  {entry.isGitRepo && (
                    <span className="shrink-0 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-medium text-emerald-300">
                      git
                    </span>
                  )}
                  <ChevronRight className="ml-auto h-3.5 w-3.5 shrink-0 text-slate-600" />
                </button>
                <button
                  type="button"
                  disabled={creating}
                  onClick={() => void handleStart(entry.path)}
                  className="shrink-0 rounded-md bg-blue-600/20 px-2.5 py-1 text-[11px] font-medium text-blue-300 transition hover:bg-blue-600/35 hover:text-white disabled:opacity-40"
                >
                  Start
                </button>
              </div>
            ))
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span
              className="truncate font-mono text-[11px] text-slate-400"
              title={currentPath}
            >
              {currentPath || '$HOME'}
            </span>
            {isGitRepo && effectiveBranch && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                <GitBranch className="h-2.5 w-2.5" />
                {effectiveBranch}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300 hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => void handleStart()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-1.5 font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {creating && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Start in {currentPath ? baseName(currentPath) : 'Folder'}</span>
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
