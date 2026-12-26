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
  const trimmed = remoteUrl.trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const sshMatch = trimmed.match(/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/i);
  return sshMatch ? sshMatch[1]! : null;
}

export interface WorkspaceGitRepo {
  path: string;
  repo: string;
  branch: string;
}

export interface AutoDetectResult {
  links: SessionLink[];
  repo?: string;
  branch?: string;
  reposScanned: Array<{ repo: string; branch: string }>;
  reason?: string;
}

export interface GitHubSuggestionItem {
  kind: GitHubLinkKind;
  repo: string;
  number: number;
  title: string;
  state: string;
  url: string;
  headBranch?: string;
  baseBranch?: string;
  draft?: boolean;
  updatedAt?: string;
  matchesBranch?: boolean;
  alreadyLinked?: boolean;
}

export interface SessionLinkSuggestionsResult {
  configured: boolean;
  user?: string;
  detectedRepo?: string;
  detectedBranch?: string;
  detectedRepos: Array<{ repo: string; branch: string }>;
  items: GitHubSuggestionItem[];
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
  private cachedUserLogin: string | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private initialPollTimer: ReturnType<typeof setTimeout> | null = null;
  private syncInFlight = false;
  private readonly lastAutoDetectAt = new Map<string, number>();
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
    this.cachedUserLogin = null;
    if (!trimmed) {
      this.repo.setSetting('github_token_enc', '');
      return;
    }
    this.repo.setSetting('github_token_enc', this.vault.encrypt(trimmed));
  }

  private async getAuthenticatedUser(token: string): Promise<string | undefined> {
    if (this.cachedUserLogin) return this.cachedUserLogin;
    try {
      const data = await this.ghFetch<{ login?: string }>('/user', token);
      if (data.login) {
        this.cachedUserLogin = data.login;
        return data.login;
      }
    } catch {
      // ignore
    }
    return undefined;
  }

  async getAuthStatus(): Promise<{ configured: boolean; user?: string; source?: string }> {
    const token = await this.getToken();
    if (!token) return { configured: false };
    try {
      const data = await this.ghFetch<{ login?: string }>('/user', token);
      if (data.login) this.cachedUserLogin = data.login;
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
      const details: GitHubItemDetails = {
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
      this.syncPersistedLinks(details);
      return details;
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

    const rawState = String(pr.state ?? 'open').toLowerCase();
    const state =
      pr.merged || pr.merged_at
        ? 'merged'
        : rawState === 'closed'
          ? 'closed'
          : pr.draft
            ? 'draft'
            : rawState;

    const details: GitHubItemDetails = {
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
    this.syncPersistedLinks(details);
    return details;
  }

  private syncPersistedLinks(details: GitHubItemDetails): void {
    const changed = this.repo.syncSessionLinksByRef({
      repo: details.repo,
      kind: details.kind,
      number: details.number,
      url: details.url,
      title: details.title,
      state: details.state,
      ciStatus: details.ciStatus,
      reviewState: details.reviewState,
      unresolvedThreads: details.unresolvedThreads,
      labels: details.labels,
    });
    for (const updated of changed) {
      this.events.publish('link.updated', updated);
    }
  }

  startLinkPolling(intervalMs = 45_000): void {
    this.shutdown();
    this.initialPollTimer = setTimeout(() => {
      void this.refreshOpenLinks().catch(() => {});
    }, 5_000);
    this.pollTimer = setInterval(() => {
      void this.refreshOpenLinks().catch(() => {});
    }, intervalMs);
  }

  shutdown(): void {
    if (this.initialPollTimer) {
      clearTimeout(this.initialPollTimer);
      this.initialPollTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async refreshOpenLinks(): Promise<number> {
    if (this.syncInFlight) return 0;
    const token = await this.getToken();
    if (!token) return 0;

    this.syncInFlight = true;
    try {
      const allLinks = this.repo.listAllSessionLinks();
      const uniqueOpen = new Map<string, ParsedGitHubRef>();
      for (const link of allLinks) {
        if (link.provider !== 'github') continue;
        if (link.state !== 'open' && link.state !== 'draft') continue;
        const key = `${link.repo.toLowerCase()}#${link.kind}#${link.number}`;
        if (!uniqueOpen.has(key)) {
          uniqueOpen.set(key, { repo: link.repo, kind: link.kind, number: link.number });
        }
      }

      let checked = 0;
      for (const ref of uniqueOpen.values()) {
        try {
          await this.fetchItemDetails(ref);
          checked += 1;
        } catch {
          // Ignore individual link sync errors
        }
      }

      // Also detect newly created PRs on currently running or very recently active sessions
      const recentCutoff = Date.now() - 5 * 60_000;
      const activeSessions = this.repo
        .listSessions()
        .filter((s) => {
          if (s.archived || !s.workspacePath) return false;
          if (s.status === 'running') return true;
          const lastMs = Date.parse(s.lastActivityAt);
          return Number.isFinite(lastMs) && lastMs >= recentCutoff;
        })
        .slice(0, 5);

      for (const s of activeSessions) {
        try {
          await this.autoDetectForSession(s.id, { force: false });
        } catch {
          // Ignore individual session auto-detect errors
        }
      }

      return checked;
    } finally {
      this.syncInFlight = false;
    }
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

  async detectWorkspaceRepos(
    hostId: string,
    workspacePath: string | null | undefined
  ): Promise<{ primaryRepo: WorkspaceGitRepo | null; childRepos: WorkspaceGitRepo[] }> {
    if (!workspacePath) return { primaryRepo: null, childRepos: [] };
    const host = this.repo.getHost(hostId);
    if (!host) return { primaryRepo: null, childRepos: [] };

    try {
      const ws = workspacePath.replace(/'/g, `'\\''`);
      const cmd = [
        `ws='${ws}'`,
        'if [ -d "$ws" ]; then',
        '  cd "$ws" 2>/dev/null || exit 0',
        '  if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then',
        '    r=$(git remote get-url origin 2>/dev/null || true)',
        '    b=$(git branch --show-current 2>/dev/null || true)',
        '    printf "PRIMARY\\t%s\\t%s\\t%s\\n" "$ws" "$r" "$b"',
        '  else',
        '    count=0',
        '    for d in "$ws"/*; do',
        '      if [ -d "$d/.git" ]; then',
        '        r=$(git -C "$d" remote get-url origin 2>/dev/null || true)',
        '        b=$(git -C "$d" branch --show-current 2>/dev/null || true)',
        '        printf "CHILD\\t%s\\t%s\\t%s\\n" "$d" "$r" "$b"',
        '        count=$((count + 1))',
        '        if [ "$count" -ge 12 ]; then break; fi',
        '      fi',
        '    done',
        '  fi',
        'fi',
      ].join('\n');

      const { stdout } = await this.sshManager.execRemote(host, cmd, 8000);
      let primaryRepo: WorkspaceGitRepo | null = null;
      const childRepos: WorkspaceGitRepo[] = [];

      for (const rawLine of stdout.split('\n')) {
        const line = rawLine.trim();
        if (!line) continue;
        const [kind, dirPath = '', remoteUrl = '', branch = ''] = line.split('\t');
        const repoName = parseGitRemoteToRepo(remoteUrl);
        if (!repoName) continue;
        const entry: WorkspaceGitRepo = {
          path: dirPath,
          repo: repoName,
          branch: branch.trim(),
        };
        if (kind === 'PRIMARY') {
          primaryRepo = entry;
        } else if (kind === 'CHILD') {
          childRepos.push(entry);
        }
      }

      return { primaryRepo, childRepos };
    } catch {
      return { primaryRepo: null, childRepos: [] };
    }
  }

  private async linkPrAndClosingIssues(
    sessionMetaId: string,
    repoName: string,
    pr: { number: number; body?: string }
  ): Promise<SessionLink[]> {
    const created: SessionLink[] = [];
    created.push(
      await this.linkToSession(sessionMetaId, { repo: repoName, kind: 'pr', number: pr.number }, true)
    );
    const body = pr.body || '';
    const seenIssues = new Set<number>();
    const issueMatches = body.matchAll(/(?:fixes|closes|resolves)\s+#(\d+)/gi);
    for (const m of issueMatches) {
      const num = Number(m[1]);
      if (num > 0 && !seenIssues.has(num)) {
        seenIssues.add(num);
        try {
          created.push(
            await this.linkToSession(sessionMetaId, { repo: repoName, kind: 'issue', number: num }, true)
          );
        } catch {
          // Ignore invalid or inaccessible issue references
        }
      }
    }
    return created;
  }

  private async findBranchPrs(
    repoName: string,
    branch: string,
    token: string
  ): Promise<Array<{ number: number; body?: string }>> {
    const owner = repoName.split('/')[0];
    const direct = await this.ghFetch<Array<{ number: number; body?: string }>>(
      `/repos/${repoName}/pulls?head=${encodeURIComponent(`${owner}:${branch}`)}&state=all`,
      token
    );
    if (direct.length > 0) return direct;

    // For non-default branches (e.g. fork PRs), also check open PR head refs directly
    if (branch && !['main', 'master'].includes(branch)) {
      const openPrs = await this.ghFetch<
        Array<{ number: number; body?: string; head?: { ref?: string } }>
      >(`/repos/${repoName}/pulls?state=open&per_page=30`, token);
      return openPrs.filter((p) => p.head?.ref === branch);
    }
    return [];
  }

  async autoDetectForSession(
    sessionMetaId: string,
    opts?: { force?: boolean }
  ): Promise<AutoDetectResult> {
    const force = Boolean(opts?.force);
    const now = Date.now();
    const lastRun = this.lastAutoDetectAt.get(sessionMetaId) ?? 0;
    if (!force && now - lastRun < 15_000) {
      return { links: [], reposScanned: [], reason: 'Recently checked.' };
    }
    this.lastAutoDetectAt.set(sessionMetaId, now);

    const session = this.repo.getSession(sessionMetaId);
    if (!session) {
      return { links: [], reposScanned: [], reason: 'Session not found.' };
    }
    if (!session.workspacePath) {
      return {
        links: [],
        reposScanned: [],
        reason: 'Session has no workspace directory configured.',
      };
    }

    const token = await this.getToken();
    if (!token) {
      return {
        links: [],
        reposScanned: [],
        reason: 'GitHub is not connected. Add a token in Settings or run `gh auth login`.',
      };
    }

    const existingKeys = new Set(
      session.links.map((l) => `${l.repo.toLowerCase()}#${l.kind}#${l.number}`)
    );

    try {
      const { primaryRepo, childRepos } = await this.detectWorkspaceRepos(
        session.hostId,
        session.workspacePath
      );

      if (primaryRepo) {
        const reposScanned = [{ repo: primaryRepo.repo, branch: primaryRepo.branch }];
        if (primaryRepo.branch) {
          this.repo.upsertSession({
            hostId: session.hostId,
            opencodeSessionId: session.opencodeSessionId,
            title: session.title,
            gitBranch: primaryRepo.branch,
            preserveTimestamps: true,
          });
        }

        if (!primaryRepo.branch) {
          return {
            links: [],
            repo: primaryRepo.repo,
            reposScanned,
            reason: `${primaryRepo.repo} is in detached HEAD state. Pick an open PR or Issue below.`,
          };
        }

        const prs = await this.findBranchPrs(primaryRepo.repo, primaryRepo.branch, token);
        const created: SessionLink[] = [];
        for (const pr of prs.slice(0, 3)) {
          const prKey = `${primaryRepo.repo.toLowerCase()}#pr#${pr.number}`;
          if (!force && existingKeys.has(prKey)) continue;
          created.push(...(await this.linkPrAndClosingIssues(sessionMetaId, primaryRepo.repo, pr)));
        }

        if (created.length === 0) {
          return {
            links: [],
            repo: primaryRepo.repo,
            branch: primaryRepo.branch,
            reposScanned,
            reason: `No PR found for branch "${primaryRepo.branch}" in ${primaryRepo.repo}. Select an open PR or Issue below to link it.`,
          };
        }

        return {
          links: created,
          repo: primaryRepo.repo,
          branch: primaryRepo.branch,
          reposScanned,
        };
      }

      if (childRepos.length > 0) {
        const reposScanned = childRepos.map((r) => ({ repo: r.repo, branch: r.branch }));
        const created: SessionLink[] = [];
        // Check child repos currently on a non-default branch for matching PRs
        const nonDefault = childRepos.filter((r) => r.branch && !['main', 'master'].includes(r.branch));
        for (const child of nonDefault.slice(0, 6)) {
          try {
            const prs = await this.findBranchPrs(child.repo, child.branch, token);
            for (const pr of prs.slice(0, 2)) {
              const prKey = `${child.repo.toLowerCase()}#pr#${pr.number}`;
              if (!force && existingKeys.has(prKey)) continue;
              created.push(...(await this.linkPrAndClosingIssues(sessionMetaId, child.repo, pr)));
            }
          } catch {
            // ignore individual repo errors
          }
        }

        if (created.length === 0) {
          const repoList = childRepos
            .slice(0, 4)
            .map((r) => r.repo.split('/')[1] || r.repo)
            .join(', ');
          return {
            links: [],
            reposScanned,
            reason: `Workspace "${session.workspacePath}" is not a git repo (found ${childRepos.length} child repo${childRepos.length === 1 ? '' : 's'}: ${repoList}). Pick an open PR or Issue below to link it.`,
          };
        }

        return {
          links: created,
          reposScanned,
        };
      }

      return {
        links: [],
        reposScanned: [],
        reason: `Workspace "${session.workspacePath}" is not a GitHub repository. Pick from your open PRs/Issues below or paste a URL.`,
      };
    } catch (err) {
      return {
        links: [],
        reposScanned: [],
        reason: err instanceof Error ? err.message : 'Auto-detect failed.',
      };
    }
  }

  async listSuggestionsForSession(sessionMetaId: string): Promise<SessionLinkSuggestionsResult> {
    const session = this.repo.getSession(sessionMetaId);
    const token = await this.getToken();
    const { primaryRepo, childRepos } = session
      ? await this.detectWorkspaceRepos(session.hostId, session.workspacePath)
      : { primaryRepo: null, childRepos: [] };

    const detectedRepos = primaryRepo
      ? [{ repo: primaryRepo.repo, branch: primaryRepo.branch }]
      : childRepos.map((r) => ({ repo: r.repo, branch: r.branch }));

    if (!token) {
      return {
        configured: false,
        detectedRepo: primaryRepo?.repo,
        detectedBranch: primaryRepo?.branch || undefined,
        detectedRepos,
        items: [],
      };
    }

    const user = await this.getAuthenticatedUser(token);
    const linkedKeys = new Set(
      (session?.links ?? []).map((l) => `${l.repo.toLowerCase()}#${l.kind}#${l.number}`)
    );

    const items: GitHubSuggestionItem[] = [];
    const seen = new Set<string>();
    const addItem = (item: GitHubSuggestionItem) => {
      const key = `${item.repo.toLowerCase()}#${item.kind}#${item.number}`;
      if (seen.has(key)) return;
      seen.add(key);
      items.push({
        ...item,
        alreadyLinked: linkedKeys.has(key),
      });
    };

    const fetchRepoOpenItems = async (repoName: string, currentBranch?: string) => {
      const [prsRes, issuesRes] = await Promise.allSettled([
        this.ghFetch<
          Array<{
            number: number;
            title: string;
            state: string;
            draft?: boolean;
            html_url: string;
            updated_at?: string;
            head?: { ref?: string };
            base?: { ref?: string };
          }>
        >(`/repos/${repoName}/pulls?state=open&sort=updated&direction=desc&per_page=20`, token),
        this.ghFetch<
          Array<{
            number: number;
            title: string;
            state: string;
            html_url: string;
            updated_at?: string;
            pull_request?: unknown;
          }>
        >(`/repos/${repoName}/issues?state=open&sort=updated&direction=desc&per_page=20`, token),
      ]);

      if (prsRes.status === 'fulfilled') {
        for (const pr of prsRes.value) {
          addItem({
            kind: 'pr',
            repo: repoName,
            number: pr.number,
            title: pr.title,
            state: pr.draft ? 'draft' : pr.state,
            url: pr.html_url,
            headBranch: pr.head?.ref,
            baseBranch: pr.base?.ref,
            draft: Boolean(pr.draft),
            updatedAt: pr.updated_at,
            matchesBranch: Boolean(currentBranch && pr.head?.ref && pr.head.ref === currentBranch),
          });
        }
      }

      if (issuesRes.status === 'fulfilled') {
        for (const issue of issuesRes.value) {
          if (issue.pull_request) continue;
          addItem({
            kind: 'issue',
            repo: repoName,
            number: issue.number,
            title: issue.title,
            state: issue.state,
            url: issue.html_url,
            updatedAt: issue.updated_at,
          });
        }
      }
    };

    if (primaryRepo) {
      await fetchRepoOpenItems(primaryRepo.repo, primaryRepo.branch);
    } else if (childRepos.length > 0) {
      await Promise.allSettled(
        childRepos.slice(0, 6).map((child) => fetchRepoOpenItems(child.repo, child.branch))
      );
    }

    // Supplement with user's open PRs/Issues when not inside a specific repo (or if repo has none)
    if ((!primaryRepo || items.length === 0) && user) {
      try {
        const search = await this.ghFetch<{
          items?: Array<{
            number: number;
            title: string;
            state: string;
            draft?: boolean;
            html_url: string;
            updated_at?: string;
            pull_request?: unknown;
            repository_url: string;
          }>;
        }>(
          `/search/issues?q=${encodeURIComponent(`is:open involves:${user}`)}&sort=updated&order=desc&per_page=20`,
          token
        );
        for (const item of search.items ?? []) {
          const repoMatch = item.repository_url.match(/\/repos\/(.+)$/);
          const repoName = repoMatch ? repoMatch[1]! : 'unknown';
          addItem({
            kind: item.pull_request ? 'pr' : 'issue',
            repo: repoName,
            number: item.number,
            title: item.title,
            state: item.draft ? 'draft' : item.state,
            url: item.html_url,
            draft: Boolean(item.draft),
            updatedAt: item.updated_at,
          });
        }
      } catch {
        // ignore fallback search errors
      }
    }

    // Sort: branch-matching PRs first, then open PRs before issues, then most recently updated
    items.sort((a, b) => {
      if (Boolean(a.matchesBranch) !== Boolean(b.matchesBranch)) {
        return a.matchesBranch ? -1 : 1;
      }
      if (a.kind !== b.kind) {
        return a.kind === 'pr' ? -1 : 1;
      }
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });

    return {
      configured: true,
      user,
      detectedRepo: primaryRepo?.repo,
      detectedBranch: primaryRepo?.branch || undefined,
      detectedRepos,
      items,
    };
  }

  async searchGitHub(
    query: string,
    repo?: string,
    scope: 'repo' | 'mine' | 'all' = repo ? 'repo' : 'mine'
  ): Promise<Array<{
    kind: GitHubLinkKind;
    repo: string;
    number: number;
    title: string;
    state: string;
    url: string;
  }>> {
    const token = await this.getToken();
    if (!token) return [];

    let q = query.trim();
    const hasExplicitScope = /\b(?:repo|user|org):/i.test(q);
    if (!hasExplicitScope) {
      if (scope === 'repo' && repo) {
        q = `${q} repo:${repo}`;
      } else if (scope === 'mine') {
        const user = await this.getAuthenticatedUser(token);
        if (user) {
          q = `${q} involves:${user}`;
        }
      }
    }

    const data = await this.ghFetch<{
      items?: Array<{
        number: number;
        title: string;
        state: string;
        html_url: string;
        pull_request?: unknown;
        repository_url: string;
      }>;
    }>(`/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=15`, token);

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
