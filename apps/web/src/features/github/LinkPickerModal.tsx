import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  CircleDot,
  GitBranch,
  GitPullRequest,
  Link2,
  Loader2,
  RefreshCw,
  Search,
} from 'lucide-react';
import { Modal } from '../../components/Modal.tsx';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';

interface LinkPickerModalProps {
  open: boolean;
  sessionId: string;
  onClose: () => void;
}

type SuggestionsResponse = Awaited<ReturnType<typeof api.getSessionLinkSuggestions>>;

export function LinkPickerModal({ open, sessionId, onClose }: LinkPickerModalProps) {
  const { refreshFoldersAndSessions } = useStudio();
  const [url, setUrl] = useState('');
  const [query, setQuery] = useState('');
  const [searchScope, setSearchScope] = useState<'repo' | 'mine' | 'all'>('mine');
  const [kindFilter, setKindFilter] = useState<'all' | 'pr' | 'issue'>('all');
  const [suggestions, setSuggestions] = useState<SuggestionsResponse | null>(null);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);
  const [results, setResults] = useState<
    Array<{ kind: 'pr' | 'issue'; repo: string; number: number; title: string; state: string; url: string }>
  >([]);
  const [searchedOnce, setSearchedOnce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [linkingKey, setLinkingKey] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSuggestions = useCallback(async () => {
    setLoadingSuggestions(true);
    setError(null);
    try {
      const data = await api.getSessionLinkSuggestions(sessionId);
      setSuggestions(data);
      setSearchScope((prev) => {
        if (data.detectedRepo && prev === 'mine') return 'repo';
        if (!data.detectedRepo && prev === 'repo') return 'mine';
        return prev;
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoadingSuggestions(false);
    }
  }, [sessionId]);

  useEffect(() => {
    if (!open) return;
    setInfo(null);
    setError(null);
    setResults([]);
    setSearchedOnce(false);
    void loadSuggestions();
  }, [open, loadSuggestions]);

  const handleLinkUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      await api.addSessionLink(sessionId, { url: url.trim() });
      await refreshFoldersAndSessions();
      setUrl('');
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleLinkItem = async (item: { repo: string; kind: 'pr' | 'issue'; number: number }) => {
    const key = `${item.repo}#${item.kind}#${item.number}`;
    setLinkingKey(key);
    setError(null);
    setInfo(null);
    try {
      await api.addSessionLink(sessionId, {
        repo: item.repo,
        kind: item.kind,
        number: item.number,
      });
      await refreshFoldersAndSessions();
      setSuggestions((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) =>
                it.repo === item.repo && it.kind === item.kind && it.number === item.number
                  ? { ...it, alreadyLinked: true }
                  : it
              ),
            }
          : prev
      );
      setInfo(`Linked ${item.repo}#${item.number}.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLinkingKey(null);
    }
  };

  const handleSearch = async () => {
    if (!query.trim()) return;
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const repoArg = searchScope === 'repo' ? suggestions?.detectedRepo : undefined;
      const res = await api.searchGitHub(query.trim(), repoArg, searchScope);
      setResults(res.items);
      setSearchedOnce(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAutoDetect = async () => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const res = await api.detectSessionLinks(sessionId);
      await refreshFoldersAndSessions();
      if (res.links.length > 0) {
        onClose();
        return;
      }
      setInfo(res.reason || 'No PR matched the current git branch. Select an open PR or Issue below.');
      await loadSuggestions();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const filteredSuggestions = (suggestions?.items ?? []).filter(
    (item) => kindFilter === 'all' || item.kind === kindFilter
  );
  const prCount = (suggestions?.items ?? []).filter((i) => i.kind === 'pr').length;
  const issueCount = (suggestions?.items ?? []).filter((i) => i.kind === 'issue').length;

  return (
    <Modal open={open} title="Link GitHub PR or Issue" onClose={onClose}>
      <div className="space-y-4">
        {/* Auto-detect bar */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-200">
                Auto-detect from git branch
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                {suggestions?.detectedRepo ? (
                  <>
                    <span className="font-mono text-slate-300">{suggestions.detectedRepo}</span>
                    {suggestions.detectedBranch && (
                      <span className="inline-flex items-center gap-1 rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                        <GitBranch className="h-2.5 w-2.5" />
                        {suggestions.detectedBranch}
                      </span>
                    )}
                  </>
                ) : suggestions && suggestions.detectedRepos.length > 0 ? (
                  <span>
                    {suggestions.detectedRepos.length} local repo
                    {suggestions.detectedRepos.length === 1 ? '' : 's'} found in workspace
                  </span>
                ) : (
                  <span>Matches open PRs for your checked-out branch</span>
                )}
              </div>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAutoDetect()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />
              Auto-Detect
            </button>
          </div>
        </div>

        {info && (
          <div className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-200">
            {info}
          </div>
        )}
        {error && (
          <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        {/* Open PRs & Issues from detected repo(s) / user account */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-slate-300">
              {suggestions?.detectedRepo
                ? `Open in ${suggestions.detectedRepo}`
                : suggestions?.user
                  ? `Open PRs & Issues (@${suggestions.user})`
                  : 'Open PRs & Issues'}
            </span>
            <div className="flex items-center gap-1 text-[11px]">
              {(
                [
                  ['all', `All (${suggestions?.items.length ?? 0})`],
                  ['pr', `PRs (${prCount})`],
                  ['issue', `Issues (${issueCount})`],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setKindFilter(val)}
                  className={`rounded-md px-2 py-0.5 transition ${
                    kindFilter === val
                      ? 'bg-blue-600/25 text-blue-300 ring-1 ring-blue-500/40'
                      : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {loadingSuggestions ? (
            <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/40 px-3 py-4 text-xs text-slate-400">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Loading open PRs & Issues from GitHub...
            </div>
          ) : suggestions && !suggestions.configured ? (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-200">
              GitHub is not connected. Add a Personal Access Token in <strong>Settings</strong> or run{' '}
              <code className="rounded bg-slate-900 px-1 py-0.5">gh auth login</code> on your host.
            </div>
          ) : filteredSuggestions.length > 0 ? (
            <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
              {filteredSuggestions.map((item) => {
                const key = `${item.repo}#${item.kind}#${item.number}`;
                const isLinking = linkingKey === key;
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={isLinking}
                    onClick={() => void handleLinkItem(item)}
                    className={`flex w-full items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-xs transition ${
                      item.matchesBranch
                        ? 'border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/15'
                        : 'border-slate-800 bg-slate-900/80 hover:border-blue-500/50 hover:bg-slate-800/90'
                    }`}
                  >
                    {item.kind === 'pr' ? (
                      <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                    ) : (
                      <CircleDot className="h-3.5 w-3.5 shrink-0 text-blue-400" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-medium text-slate-100">{item.title}</span>
                        {item.matchesBranch && (
                          <span className="shrink-0 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                            current branch
                          </span>
                        )}
                        {item.draft && (
                          <span className="shrink-0 rounded bg-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300">
                            draft
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10px] text-slate-400">
                        <span className="font-mono">
                          {item.repo}#{item.number}
                        </span>
                        {item.headBranch && (
                          <span className="font-mono text-slate-500">
                            {item.headBranch} → {item.baseBranch || 'main'}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 text-[11px] font-medium">
                      {isLinking ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-400" />
                      ) : item.alreadyLinked ? (
                        <span className="inline-flex items-center gap-1 text-emerald-400">
                          <Check className="h-3 w-3" />
                          Linked
                        </span>
                      ) : (
                        <span className="text-blue-400">Link</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-800 bg-slate-900/40 px-3 py-3 text-xs text-slate-500">
              No open {kindFilter === 'pr' ? 'PRs' : kindFilter === 'issue' ? 'issues' : 'PRs or issues'} found.
              Use Search or paste a GitHub URL below.
            </div>
          )}
        </div>

        {/* Scoped Search */}
        <div className="space-y-2 border-t border-slate-800 pt-3">
          <div className="flex items-center justify-between gap-2">
            <label className="block text-xs font-medium text-slate-300">Search GitHub</label>
            <div className="flex items-center gap-1 text-[10px]">
              {suggestions?.detectedRepo && (
                <button
                  type="button"
                  onClick={() => setSearchScope('repo')}
                  className={`rounded px-1.5 py-0.5 ${
                    searchScope === 'repo'
                      ? 'bg-blue-600/25 text-blue-300 ring-1 ring-blue-500/40'
                      : 'text-slate-400 hover:bg-slate-800'
                  }`}
                >
                  This repo
                </button>
              )}
              <button
                type="button"
                onClick={() => setSearchScope('mine')}
                className={`rounded px-1.5 py-0.5 ${
                  searchScope === 'mine'
                    ? 'bg-blue-600/25 text-blue-300 ring-1 ring-blue-500/40'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
              >
                My repos
              </button>
              <button
                type="button"
                onClick={() => setSearchScope('all')}
                className={`rounded px-1.5 py-0.5 ${
                  searchScope === 'all'
                    ? 'bg-blue-600/25 text-blue-300 ring-1 ring-blue-500/40'
                    : 'text-slate-400 hover:bg-slate-800'
                }`}
              >
                All GitHub
              </button>
            </div>
          </div>

          <div className="flex gap-2">
            <input
              type="text"
              placeholder="e.g., release, is:pr is:closed, fix auth"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSearch();
                }
              }}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-blue-500"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSearch()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
            >
              <Search className="h-3.5 w-3.5" />
              Search
            </button>
          </div>

          {results.length > 0 ? (
            <div className="max-h-44 space-y-1 overflow-y-auto pt-1">
              {results.map((item) => (
                <button
                  key={`${item.repo}-${item.kind}-${item.number}`}
                  type="button"
                  onClick={() => void handleLinkItem(item)}
                  className="flex w-full items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-left text-xs hover:border-blue-500/50 hover:bg-slate-800"
                >
                  {item.kind === 'pr' ? (
                    <GitPullRequest className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <CircleDot className="h-3.5 w-3.5 shrink-0 text-blue-400" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-slate-200">{item.title}</div>
                    <div className="text-[10px] text-slate-500">
                      {item.repo}#{item.number} · {item.state}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          ) : searchedOnce ? (
            <p className="text-[11px] text-slate-500">No matching PRs or issues found.</p>
          ) : null}
        </div>

        {/* Paste GitHub URL */}
        <form onSubmit={handleLinkUrl} className="space-y-2 border-t border-slate-800 pt-3">
          <label className="block text-xs font-medium text-slate-300">Or paste GitHub URL</label>
          <div className="flex gap-2">
            <input
              type="url"
              placeholder="https://github.com/owner/repo/pull/123"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-blue-500"
            />
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
            >
              <Link2 className="h-3.5 w-3.5" />
              Link
            </button>
          </div>
        </form>
      </div>
    </Modal>
  );
}
