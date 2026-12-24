import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitHubLinkKind, SessionLink } from '@opencode-studio/shared';
import type { StudioConfig } from '../config.ts';
import type { SecretVault } from '../crypto.ts';
import type { StudioRepository } from '../db/repo.ts';
import type { StudioEventBus } from '../events.ts';
import type { SshHostManager } from '../ssh/manager.ts';

const execFileAsync = promisify(execFile);

export interface ParsedGitHubRef {
  repo: string;
  kind: GitHubLinkKind;
  number: number;
}

export function parseGitHubUrl(url: string): ParsedGitHubRef | null {
  const m = url
    .trim()
    .match(/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/(pull|issues)\/(\d+)/i);
  if (!m) return null;
  return {
    repo: m[1]!,
    kind: m[2]!.toLowerCase() === 'pull' ? 'pr' : 'issue',
    number: Number(m[3]),
  };
}

export function parseGitRemoteToRepo(remoteUrl: string): string | null {
  const trimmed = remoteUrl.trim().replace(/\.git$/, '');
  const sshMatch = trimmed.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i);
  return sshMatch ? sshMatch[1]! : null;
}

export interface GitHubItemDetails {
  repo: string;
  kind: GitHubLinkKind;
  number: number;
  url: string;
  title: string;
  body: string;
  state: string;
  ciStatus: SessionLink['ciStatus'];
  reviewState: SessionLink['reviewState'];
  unresolvedThreads: number;
  labels: string[];
  author: string;
  headBranch?: string;
  baseBranch?: string;
  reviewComments: Array<{ path: string; line?: number; author: string; body: string }>;
}

export class GitHubService {
  private cachedGhCliToken: string | null = null;
  private readonly config: StudioConfig;
  private readonly repo: StudioRepository;
  private readonly vault: SecretVault;
  private readonly events: StudioEventBus;
  private readonly sshManager: SshHostManager;

  constructor(
    config: StudioConfig,
    repo: StudioRepository,
    vault: SecretVault,
    events: StudioEventBus,
    sshManager: SshHostManager
  ) {
    this.config = config;
    this.repo = repo;
    this.vault = vault;
    this.events = events;
    this.sshManager = sshManager;
  }

  async getToken(): Promise<string | null> {
    const stored = this.vault.decrypt(this.repo.getSetting('github_token_enc'));
    if (stored) return stored;
    if (this.config.githubToken) return this.config.githubToken;
    if (this.cachedGhCliToken) return this.cachedGhCliToken;

    try {
      const { stdout } = await execFileAsync('gh', ['auth', 'token'], { timeout: 3000 });
      const tok = stdout.trim();
      if (tok) {
        this.cachedGhCliToken = tok;
        return tok;
      }
    } catch {
      // gh CLI not installed or not authenticated
    }
    return null;
  }

  setToken(token: string): void {
    const trimmed = token.trim();
    if (!trimmed) {
      this.repo.setSetting('github_token_enc', '');
      return;
    }
    this.repo.setSetting('github_token_enc', this.vault.encrypt(trimmed));
  }

  async getAuthStatus(): Promise<{ configured: boolean; user?: string; source?: string }> {
    const token = await this.getToken();
    if (!token) return { configured: false };
    try {
      const data = await this.ghFetch<{ login?: string }>('/user', token);
      return {
        configured: true,
        user: data.login,
        source: this.repo.getSetting('github_token_enc')
          ? 'studio_pat'
          : this.config.githubToken
            ? 'env'
            : 'gh_cli',
      };
    } catch {
      return { configured: true, source: 'invalid_token' };
    }
  }

  private async ghFetch<T>(apiPath: string, token: string): Promise<T> {
    const res = await fetch(`https://api.github.com${apiPath}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'opencode-studio',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`GitHub API ${apiPath} failed (${res.status}): ${text.slice(0, 200)}`);
    }
    return (await res.json()) as T;
  }

  async fetchItemDetails(ref: ParsedGitHubRef): Promise<GitHubItemDetails> {
    const token = await this.getToken();
    if (!token) {
      return {
        repo: ref.repo,
        kind: ref.kind,
        number: ref.number,
        url: `https://github.com/${ref.repo}/${ref.kind === 'pr' ? 'pull' : 'issues'}/${ref.number}`,
        title: `${ref.kind === 'pr' ? 'PR' : 'Issue'} #${ref.number} (configure GitHub token for live status)`,
        body: '',
        state: 'open',
        ciStatus: 'unknown',
        reviewState: 'none',
        unresolvedThreads: 0,
        labels: [],
        author: 'unknown',
        reviewComments: [],
      };
    }

    if (ref.kind === 'issue') {
      const issue = await this.ghFetch<Record<string, unknown>>(
        `/repos/${ref.repo}/issues/${ref.number}`,
        token
      );
      const labels = Array.isArray(issue.labels)
        ? (issue.labels as Array<{ name?: string }>).map((l) => l.name || '').filter(Boolean)
        : [];
      return {
        repo: ref.repo,
        kind: 'issue',
        number: ref.number,
        url: String(issue.html_url),
        title: String(issue.title ?? `Issue #${ref.number}`),
        body: String(issue.body ?? ''),
        state: String(issue.state ?? 'open'),
        ciStatus: 'unknown',
        reviewState: 'none',
        unresolvedThreads: 0,
        labels,
        author: String((issue.user as { login?: string } | undefined)?.login ?? 'unknown'),
        reviewComments: [],
      };
    }

    // Pull Request + CI checks + reviews + review comments
    const pr = await this.ghFetch<Record<string, unknown>>(
      `/repos/${ref.repo}/pulls/${ref.number}`,
      token
    );
    const head = (pr.head as { sha?: string; ref?: string } | undefined) ?? {};
    const base = (pr.base as { ref?: string } | undefined) ?? {};

    let ciStatus: SessionLink['ciStatus'] = 'unknown';
    if (head.sha) {
      try {
        const checks = await this.ghFetch<{
          check_runs?: Array<{ status: string; conclusion: string | null }>;
        }>(`/repos/${ref.repo}/commits/${head.sha}/check-runs`, token);
        const runs = checks.check_runs ?? [];
        if (runs.length > 0) {
          if (runs.some((r) => r.status !== 'completed')) {
            ciStatus = 'pending';
          } else if (
            runs.some((r) =>
              ['failure', 'timed_out', 'action_required', 'cancelled'].includes(r.conclusion ?? '')
            )
          ) {
            ciStatus = 'failure';
          } else {
            ciStatus = 'success';
          }
        }
      } catch {
        ciStatus = 'unknown';
      }
    }

    let reviewState: SessionLink['reviewState'] = 'none';
    let reviewComments: GitHubItemDetails['reviewComments'] = [];
    try {
      const reviews = await this.ghFetch<Array<{ state: string }>>(
        `/repos/${ref.repo}/pulls/${ref.number}/reviews`,
        token
      );
      const states = reviews.map((r) => r.state.toUpperCase());
      if (states.includes('CHANGES_REQUESTED')) reviewState = 'changes_requested';
      else if (states.includes('APPROVED')) reviewState = 'approved';
      else if (states.includes('COMMENTED')) reviewState = 'commented';
      else reviewState = 'review_required';

      const comments = await this.ghFetch<
        Array<{ path?: string; line?: number; body?: string; user?: { login?: string } }>
      >(`/repos/${ref.repo}/pulls/${ref.number}/comments?per_page=30`, token);
      reviewComments = comments.map((c) => ({
        path: c.path || 'unknown',
        line: c.line,
        author: c.user?.login || 'reviewer',
        body: c.body || '',
      }));
    } catch {
      // Ignore review fetch errors
    }

    const labels = Array.isArray(pr.labels)
      ? (pr.labels as Array<{ name?: string }>).map((l) => l.name || '').filter(Boolean)
      : [];

    const state = pr.merged ? 'merged' : pr.draft ? 'draft' : String(pr.state ?? 'open');

    return {
      repo: ref.repo,
      kind: 'pr',
      number: ref.number,
      url: String(pr.html_url),
      title: String(pr.title ?? `PR #${ref.number}`),
      body: String(pr.body ?? ''),
      state,
      ciStatus,
      reviewState,
      unresolvedThreads: reviewComments.length,
      labels,
      author: String((pr.user as { login?: string } | undefined)?.login ?? 'unknown'),
      headBranch: head.ref,
      baseBranch: base.ref,
      reviewComments,
    };
  }

  async linkToSession(
    sessionMetaId: string,
    ref: ParsedGitHubRef,
    autoDetected = false
  ): Promise<SessionLink> {
    const details = await this.fetchItemDetails(ref);
    const saved = this.repo.upsertSessionLink({
      sessionMetaId,
      provider: 'github',
      kind: details.kind,
      repo: details.repo,
      number: details.number,
      url: details.url,
      title: details.title,
      state: details.state,
      ciStatus: details.ciStatus,
      reviewState: details.reviewState,
      unresolvedThreads: details.unresolvedThreads,
      labels: details.labels,
      autoDetected,
    });
    this.events.publish('link.updated', saved);
    return saved;
  }

  async autoDetectForSession(sessionMetaId: string): Promise<SessionLink[]> {
    const session = this.repo.getSession(sessionMetaId);
    if (!session || !session.workspacePath) return [];
    const host = this.repo.getHost(session.hostId);
    if (!host) return [];

    const token = await this.getToken();
    if (!token) return [];

    try {
      const ws = session.workspacePath.replace(/'/g, `'\\''`);
      const { stdout } = await this.sshManager.execRemote(
        host,
        `cd '${ws}' && git remote get-url origin 2>/dev/null; echo "---"; git branch --show-current 2>/dev/null`,
        8000
      );
      const [remoteRaw, branchRaw] = stdout.split('---');
      const repoName = parseGitRemoteToRepo(remoteRaw || '');
      const branch = (branchRaw || '').trim();
      if (!repoName || !branch) return [];

      this.repo.upsertSession({
        hostId: session.hostId,
        opencodeSessionId: session.opencodeSessionId,
        title: session.title,
        gitBranch: branch,
      });

      const owner = repoName.split('/')[0];
      const prs = await this.ghFetch<Array<{ number: number; body?: string }>>(
        `/repos/${repoName}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=all`,
        token
      );

      const created: SessionLink[] = [];
      for (const pr of prs.slice(0, 3)) {
        created.push(
          await this.linkToSession(sessionMetaId, { repo: repoName, kind: 'pr', number: pr.number }, true)
        );
        // Also link closing issues mentioned in PR body (e.g., "Fixes #123")
        const body = pr.body || '';
        const issueMatches = body.matchAll(/(?:fixes|closes|resolves)\s+#(\d+)/gi);
        for (const m of issueMatches) {
          const num = Number(m[1]);
          if (num > 0) {
            created.push(
              await this.linkToSession(sessionMetaId, { repo: repoName, kind: 'issue', number: num }, true)
            );
          }
        }
      }
      return created;
    } catch {
      return [];
    }
  }

  async searchGitHub(query: string, repo?: string): Promise<Array<{
    kind: GitHubLinkKind;
    repo: string;
    number: number;
    title: string;
    state: string;
    url: string;
  }>> {
    const token = await this.getToken();
    if (!token) return [];
    const q = repo ? `${query} repo:${repo}` : query;
    const data = await this.ghFetch<{
      items?: Array<{
        number: number;
        title: string;
        state: string;
        html_url: string;
        pull_request?: unknown;
        repository_url: string;
      }>;
    }>(`/search/issues?q=${encodeURIComponent(q)}&per_page=15`, token);

    return (data.items ?? []).map((item) => {
      const repoMatch = item.repository_url.match(/\/repos\/(.+)$/);
      return {
        kind: item.pull_request ? 'pr' : 'issue',
        repo: repoMatch ? repoMatch[1]! : repo || 'unknown',
        number: item.number,
        title: item.title,
        state: item.state,
        url: item.html_url,
      };
    });
  }

  async buildPromptFromLink(
    link: SessionLink,
    action: 'inject_context' | 'address_reviews'
  ): Promise<string> {
    const details = await this.fetchItemDetails({
      repo: link.repo,
      kind: link.kind,
      number: link.number,
    });

    if (action === 'address_reviews' && details.kind === 'pr') {
      const threads =
        details.reviewComments.length > 0
          ? details.reviewComments
              .map(
                (c, i) =>
                  `${i + 1}. \`${c.path}${c.line ? `:${c.line}` : ''}\` (@${c.author}):\n   ${c.body}`
              )
              .join('\n\n')
          : '(No inline review comments found — check the PR conversation.)';

      return [
        `Please review and address the PR feedback on ${details.repo}#${details.number}: "${details.title}" (${details.url}).`,
        `CI status: ${details.ciStatus} | Review state: ${details.reviewState}`,
        '',
        '### Review Comments',
        threads,
        '',
        'Inspect the relevant files, propose/apply fixes, and run tests to verify.',
      ].join('\n');
    }

    return [
      `Context from GitHub ${details.kind.toUpperCase()} ${details.repo}#${details.number}: "${details.title}"`,
      `URL: ${details.url} | State: ${details.state} | Labels: ${details.labels.join(', ') || 'none'}`,
      '',
      '### Description',
      details.body || '(No description provided.)',
      '',
      'Please analyze this context and outline a concrete plan before making edits.',
    ].join('\n');
  }
}
