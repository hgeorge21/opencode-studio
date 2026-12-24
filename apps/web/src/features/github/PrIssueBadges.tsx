import {
  CheckCircle2,
  CircleDot,
  Clock,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  XCircle,
} from 'lucide-react';
import type { SessionLink } from '@opencode-studio/shared';

interface PrIssueBadgesProps {
  links: SessionLink[];
  compact?: boolean;
  onSelectLink?: (link: SessionLink) => void;
}

export function PrIssueBadges({ links, compact = false, onSelectLink }: PrIssueBadgesProps) {
  return (
    <div className="flex flex-wrap items-center gap-1">
      {links.map((link) => {
        const isPr = link.kind === 'pr';
        const stateColor =
          link.state === 'merged'
            ? 'bg-purple-500/25 text-purple-200 border-purple-500/50'
            : link.state === 'closed'
              ? 'bg-rose-500/15 text-rose-300 border-rose-500/35'
              : link.state === 'draft'
                ? 'bg-slate-700/60 text-slate-300 border-slate-600'
                : 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35';

        return (
          <button
            key={link.id}
            type="button"
            title={`${link.repo}#${link.number}: ${link.title}`}
            onClick={(e) => {
              e.stopPropagation();
              if (onSelectLink) onSelectLink(link);
              else window.open(link.url, '_blank', 'noopener');
            }}
            className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition hover:brightness-125 ${stateColor}`}
          >
            {isPr ? (
              link.state === 'merged' ? (
                <GitMerge className="h-3 w-3" />
              ) : link.state === 'closed' ? (
                <GitPullRequestClosed className="h-3 w-3" />
              ) : link.state === 'draft' ? (
                <GitPullRequestDraft className="h-3 w-3" />
              ) : (
                <GitPullRequest className="h-3 w-3" />
              )
            ) : (
              <CircleDot className="h-3 w-3" />
            )}
            <span>
              {compact ? `#${link.number}` : `${link.repo}#${link.number}`}
            </span>
            {isPr && link.ciStatus === 'success' && (
              <CheckCircle2 className="h-2.5 w-2.5 text-emerald-400" />
            )}
            {isPr && link.ciStatus === 'failure' && (
              <XCircle className="h-2.5 w-2.5 text-rose-400" />
            )}
            {isPr && link.ciStatus === 'pending' && (
              <Clock className="h-2.5 w-2.5 text-amber-400" />
            )}
          </button>
        );
      })}
    </div>
  );
}
