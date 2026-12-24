import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  GitPullRequest,
  MessageSquareCode,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { SessionLink } from '@opencode-studio/shared';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';

interface PrInspectorPaneProps {
  sessionId: string;
  link?: SessionLink;
}

export function PrInspectorPane({ sessionId, link }: PrInspectorPaneProps) {
  const { sessions, refreshFoldersAndSessions } = useStudio();
  const session = sessions.find((s) => s.id === sessionId);
  const activeLink = link || session?.links[0];
  const [details, setDetails] = useState<Awaited<ReturnType<typeof api.getGitHubDetails>>['details'] | null>(
    null
  );
  const [loading, setLoading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!activeLink) {
      setDetails(null);
      return;
    }
    setLoading(true);
    api
      .getGitHubDetails(activeLink.repo, activeLink.kind, activeLink.number)
      .then((res) => setDetails(res.details))
      .catch(() => setDetails(null))
      .finally(() => setLoading(false));
  }, [activeLink?.id, activeLink?.repo, activeLink?.kind, activeLink?.number]);

  if (!activeLink) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-xs text-slate-500">
        No PR or Issue linked to this session yet. Use the "Link PR/Issue" button in the session header.
      </div>
    );
  }

  const runAction = async (action: 'inject_context' | 'address_reviews') => {
    setStatusMsg('Sending to OpenCode...');
    try {
      await api.runLinkPromptAction(sessionId, activeLink.id, action, true);
      setStatusMsg('Dispatched to OpenCode session!');
    } catch (err) {
      setStatusMsg((err as Error).message);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto bg-[#0d111a] p-4 text-slate-200">
      <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <GitPullRequest className="h-4 w-4 text-emerald-400" />
            <span className="font-mono">
              {activeLink.repo}#{activeLink.number}
            </span>
            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] uppercase">
              {activeLink.state}
            </span>
          </div>
          <h3 className="mt-1 text-sm font-semibold text-slate-100">
            {details?.title || activeLink.title}
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <a
            href={activeLink.url}
            target="_blank"
            rel="noreferrer"
            className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
            title="Open on GitHub"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <button
            type="button"
            title="Unlink"
            onClick={async () => {
              await api.deleteSessionLink(sessionId, activeLink.id);
              await refreshFoldersAndSessions();
            }}
            className="rounded-lg border border-slate-700 p-1.5 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* 1-Click OpenCode Agent Actions */}
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => void runAction('inject_context')}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600/20 px-3 py-1.5 text-xs font-medium text-blue-300 ring-1 ring-blue-500/40 hover:bg-blue-600/30"
        >
          <Send className="h-3.5 w-3.5" />
          Inject Context into Prompt
        </button>
        {activeLink.kind === 'pr' && (
          <button
            type="button"
            onClick={() => void runAction('address_reviews')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600/20 px-3 py-1.5 text-xs font-medium text-purple-300 ring-1 ring-purple-500/40 hover:bg-purple-600/30"
          >
            <MessageSquareCode className="h-3.5 w-3.5" />
            Address Review Comments ({details?.reviewComments.length ?? activeLink.unresolvedThreads})
          </button>
        )}
      </div>

      {statusMsg && <p className="mt-2 text-xs text-cyan-300">{statusMsg}</p>}

      {loading ? (
        <p className="mt-4 text-xs text-slate-500">Syncing live details from GitHub...</p>
      ) : details ? (
        <div className="mt-4 space-y-4 text-xs">
          {details.kind === 'pr' && (
            <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-slate-900/60 p-3">
              <div>
                <span className="text-slate-500">CI Checks:</span>{' '}
                <span className="inline-flex items-center gap-1 font-medium">
                  {details.ciStatus === 'success' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                  {details.ciStatus === 'failure' && <XCircle className="h-3.5 w-3.5 text-rose-400" />}
                  {details.ciStatus}
                </span>
              </div>
              <div>
                <span className="text-slate-500">Review:</span>{' '}
                <span className="font-medium text-slate-200">{details.reviewState}</span>
              </div>
              {details.headBranch && (
                <div className="col-span-2 font-mono text-[11px] text-slate-400">
                  {details.headBranch} → {details.baseBranch}
                </div>
              )}
            </div>
          )}

          <div>
            <h4 className="mb-1.5 font-semibold uppercase tracking-wider text-slate-500">Description</h4>
            <pre className="whitespace-pre-wrap rounded-xl border border-slate-800 bg-slate-900/50 p-3 font-sans text-xs leading-relaxed text-slate-300">
              {details.body || 'No description provided.'}
            </pre>
          </div>

          {details.reviewComments.length > 0 && (
            <div>
              <h4 className="mb-2 font-semibold uppercase tracking-wider text-slate-500">
                Review Comments ({details.reviewComments.length})
              </h4>
              <div className="space-y-2">
                {details.reviewComments.map((c, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-slate-800 bg-slate-900/70 p-3"
                  >
                    <div className="mb-1 flex items-center justify-between text-[11px] text-slate-400">
                      <span className="font-mono text-cyan-300">
                        {c.path}
                        {c.line ? `:${c.line}` : ''}
                      </span>
                      <span>@{c.author}</span>
                    </div>
                    <p className="whitespace-pre-wrap text-slate-200">{c.body}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
