import React, { useState } from 'react';
import { CircleDot, GitPullRequest, Link2, RefreshCw, Search } from 'lucide-react';
import { Modal } from '../../components/Modal.tsx';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';

interface LinkPickerModalProps {
  open: boolean;
  sessionId: string;
  onClose: () => void;
}

export function LinkPickerModal({ open, sessionId, onClose }: LinkPickerModalProps) {
  const { refreshFoldersAndSessions } = useStudio();
  const [url, setUrl] = useState('');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<
    Array<{ kind: 'pr' | 'issue'; repo: string; number: number; title: string; state: string; url: string }>
  >([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLinkUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setError(null);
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

  const handleSearch = async () => {
    if (!query.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.searchGitHub(query.trim());
      setResults(res.items);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAutoDetect = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.detectSessionLinks(sessionId);
      await refreshFoldersAndSessions();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} title="Link GitHub PR or Issue" onClose={onClose}>
      <div className="space-y-4">
        <form onSubmit={handleLinkUrl} className="space-y-2">
          <label className="block text-xs font-medium text-slate-300">Paste GitHub URL</label>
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

        <div className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2">
          <span className="text-xs text-slate-400">
            Detect open PR & closing issues from git branch
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleAutoDetect()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <RefreshCw className="h-3 w-3" />
            Auto-Detect
          </button>
        </div>

        <div className="space-y-2">
          <label className="block text-xs font-medium text-slate-300">Search GitHub PRs & Issues</label>
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="e.g., is:pr is:open fix auth"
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
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
            >
              <Search className="h-3.5 w-3.5" />
              Search
            </button>
          </div>

          {results.length > 0 && (
            <div className="max-h-56 space-y-1 overflow-y-auto pt-1">
              {results.map((item) => (
                <button
                  key={`${item.repo}-${item.number}`}
                  type="button"
                  onClick={async () => {
                    await api.addSessionLink(sessionId, {
                      repo: item.repo,
                      kind: item.kind,
                      number: item.number,
                    });
                    await refreshFoldersAndSessions();
                    onClose();
                  }}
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
          )}
        </div>

        {error && <p className="text-xs text-rose-400">{error}</p>}
      </div>
    </Modal>
  );
}
