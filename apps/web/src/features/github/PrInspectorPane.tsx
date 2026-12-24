import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  CircleDot,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Link2,
  MessageSquareCode,
  RefreshCw,
  Send,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { SessionLink } from '@opencode-studio/shared';
import { api } from '../../lib/api.ts';
import { useStudio } from '../../store/studio.tsx';
import { LinkPickerModal } from './LinkPickerModal.tsx';

interface PrInspectorPaneProps {
  sessionId: string;
  link?: SessionLink;
}

export function PrInspectorPane({ sessionId, link }: PrInspectorPaneProps) {
  const { sessions, refreshFoldersAndSessions } = useStudio();
  const session = sessions.find((s) => s.id === sessionId);
  const links = session?.links ?? [];
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(link?.id ?? null);
  const [linkPickerOpen, setLinkPickerOpen] = useState(false);

  useEffect(() => {
    if (link?.id) setSelectedLinkId(link.id);
  }, [link?.id]);

  const activeLink =
    links.find((l) => l.id === selectedLinkId) ||
    (link && links.find((l) => l.id === link.id)) ||
    links[0] ||
    link;

  const [details, setDetails] = useState<Awaited<ReturnType<typeof api.getGitHubDetails>>['details'] | null>(
    null
  );
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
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

  const handleRefresh = async () => {
    if (!activeLink) return;
    setRefreshing(true);
    setStatusMsg(null);
    try {
      await api.refreshSessionLink(sessionId, activeLink.id);
      const res = await api.getGitHubDetails(activeLink.repo, activeLink.kind, activeLink.number);
      setDetails(res.details);
      await refreshFoldersAndSessions();
    } catch (err) {
      setStatusMsg((err as Error).message);
    } finally {
      setRefreshing(false);
    }
  };

  if (!activeLink) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <GitPullRequest className="h-8 w-8 text-slate-600" />
        <div className="max-w-xs space-y-1">
          <p className="text-sm font-medium text-slate-200">No PR or Issue linked yet</p>
          <p className="text-xs text-slate-500">
            Browse open PRs &amp; Issues from your repo or GitHub account, auto-detect from your branch, or paste a URL.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setLinkPickerOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500"
        >
          <Link2 className="h-3.5 w-3.5" />
          Link GitHub PR / Issue
        </button>
        <LinkPickerModal
          open={linkPickerOpen}
          sessionId={sessionId}
          onClose={() => setLinkPickerOpen(false)}
        />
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
      {links.length > 1 && (
        <div className="mb-3 flex flex-wrap gap-1.5 border-b border-slate-800/80 pb-2.5">
          {links.map((item) => {
            const isSelected = item.id === activeLink.id;
            const isMerged = item.kind === 'pr' && item.state === 'merged';
            const isClosed = item.state === 'closed';
            const pillStyle = isMerged
              ? isSelected
                ? 'border-purple-500/70 bg-purple-500/25 text-purple-200'
                : 'border-purple-500/35 bg-purple-500/10 text-purple-300 hover:bg-purple-500/20'
              : isClosed
                ? isSelected
                  ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                  : 'border-rose-500/30 bg-rose-500/10 text-rose-300 hover:bg-rose-500/15'
                : isSelected
                  ? 'border-blue-500/50 bg-blue-600/20 text-blue-200'
                  : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200';
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSelectedLinkId(item.id)}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${pillStyle}`}
              >
                {item.kind === 'pr' ? (
                  isMerged ? (
                    <GitMerge className="h-3 w-3 text-purple-400" />
                  ) : isClosed ? (
                    <GitPullRequestClosed className="h-3 w-3 text-rose-400" />
                  ) : item.state === 'draft' ? (
                    <GitPullRequestDraft className="h-3 w-3 text-slate-400" />
                  ) : (
                    <GitPullRequest className="h-3 w-3 text-emerald-400" />
                  )
                ) : (
                  <CircleDot className="h-3 w-3 text-blue-400" />
                )}
                <span>#{item.number}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="flex items-start justify-between gap-3 border-b border-slate-800 pb-3">
        <div className="min-w-0">
          {(() => {
            const effectiveState = details?.state || activeLink.state;
            const isMerged = activeLink.kind === 'pr' && effectiveState === 'merged';
            const isClosed = effectiveState === 'closed';
            const isDraft = effectiveState === 'draft';
            const badgeClass = isMerged
              ? 'border border-purple-500/50 bg-purple-500/25 text-purple-200'
              : isClosed
                ? 'border border-rose-500/40 bg-rose-500/15 text-rose-300'
                : isDraft
                  ? 'border border-slate-600 bg-slate-700/60 text-slate-300'
                  : 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300';
            return (
              <div className="flex items-center gap-2 text-xs text-slate-400">
                {activeLink.kind === 'pr' ? (
                  isMerged ? (
                    <GitMerge className="h-4 w-4 text-purple-400" />
                  ) : isClosed ? (
                    <GitPullRequestClosed className="h-4 w-4 text-rose-400" />
                  ) : isDraft ? (
                    <GitPullRequestDraft className="h-4 w-4 text-slate-400" />
                  ) : (
                    <GitPullRequest className="h-4 w-4 text-emerald-400" />
                  )
                ) : (
                  <CircleDot className="h-4 w-4 text-blue-400" />
                )}
                <span className="font-mono">
                  {activeLink.repo}#{activeLink.number}
                </span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium uppercase ${badgeClass}`}>
                  {effectiveState}
                </span>
              </div>
            );
          })()}
          <h3 className="mt-1 text-sm font-semibold text-slate-100">
            {details?.title || activeLink.title}
          </h3>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            title="Link another PR / Issue"
            onClick={() => setLinkPickerOpen(true)}
            className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800"
          >
            <Link2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            title="Refresh live GitHub status"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
            className="rounded-lg border border-slate-700 p-1.5 text-slate-300 hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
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

      <LinkPickerModal
        open={linkPickerOpen}
        sessionId={sessionId}
        onClose={() => setLinkPickerOpen(false)}
      />
    </div>
  );
}
