import crypto from 'node:crypto';
import os from 'node:os';
import {
  DEFAULT_FOLDER_COLOR,
  FOLDER_COLORS,
  type Automation,
  type AutomationRun,
  type CreateAutomationInput,
  type CreateFolderInput,
  type CreateHostInput,
  type Folder,
  type Host,
  type HostStatus,
  type PushSubscriptionInput,
  type SessionLink,
  type SessionMeta,
  type SessionStatus,
  type UpdateFolderInput,
  type UpdateSessionInput,
  type WorkspaceLayout,
} from '@opencode-studio/shared';
import type { SqlDatabase } from './sqlite.ts';

function nowIso(): string {
  return new Date().toISOString();
}

function isNewerTimestamp(candidate: string, current: string): boolean {
  const tc = Date.parse(candidate);
  const tcur = Date.parse(current);
  if (Number.isFinite(tc) && Number.isFinite(tcur)) {
    return tc > tcur;
  }
  return candidate > current;
}

function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export class StudioRepository {
  private readonly db: SqlDatabase;
  constructor(db: SqlDatabase) {
    this.db = db;
  }

  // --- Settings ---
  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
      )
      .run(key, value, nowIso());
  }

  logAudit(action: string, actor: string, details?: Record<string, unknown>): void {
    this.db
      .prepare('INSERT INTO audit_log (action, actor, details_json, created_at) VALUES (?, ?, ?, ?)')
      .run(action, actor, details ? JSON.stringify(details) : null, nowIso());
  }

  // --- Hosts ---
  ensureLocalHost(defaultWorkspace?: string): Host {
    const existing = this.getHost('local');
    if (existing) return existing;
    const createdAt = nowIso();
    const localLabel = `${os.hostname()} (local)`;
    this.db
      .prepare(
        `INSERT INTO hosts (id, name, kind, hostname, port, remote_opencode_port, default_workspace, status, created_at)
         VALUES ('local', ?, 'local', '127.0.0.1', 22, 4096, ?, 'disconnected', ?)`
      )
      .run(localLabel, defaultWorkspace ?? null, createdAt);
    return this.getHost('local')!;
  }

  listHosts(): Host[] {
    const rows = this.db.prepare('SELECT * FROM hosts ORDER BY kind ASC, name ASC').all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => this.mapHost(r));
  }

  getHost(id: string): Host | null {
    const row = this.db.prepare('SELECT * FROM hosts WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapHost(row) : null;
  }

  getHostEncryptedPassword(id: string): string | null {
    const row = this.db
      .prepare('SELECT opencode_password_enc FROM hosts WHERE id = ?')
      .get(id) as { opencode_password_enc: string | null } | undefined;
    return row?.opencode_password_enc ?? null;
  }

  setHostEncryptedPassword(id: string, encrypted: string): void {
    this.db
      .prepare('UPDATE hosts SET opencode_password_enc = ? WHERE id = ?')
      .run(encrypted, id);
  }

  createHost(input: CreateHostInput): Host {
    const id = newId('host');
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO hosts (
          id, name, kind, ssh_alias, hostname, port, username, identity_file,
          proxy_jump, use_tailscale_ssh, remote_opencode_port, default_workspace,
          status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'disconnected', ?)`
      )
      .run(
        id,
        input.name,
        input.kind,
        input.sshAlias ?? null,
        input.hostname ?? null,
        input.port,
        input.username ?? null,
        input.identityFile ?? null,
        input.proxyJump ?? null,
        input.useTailscaleSsh ? 1 : 0,
        input.remoteOpencodePort,
        input.defaultWorkspace ?? null,
        createdAt
      );
    return this.getHost(id)!;
  }

  updateHostStatus(
    id: string,
    status: HostStatus,
    opts?: { message?: string | null; opencodeVersion?: string | null }
  ): Host | null {
    const lastSeen = status === 'connected' ? nowIso() : null;
    this.db
      .prepare(
        `UPDATE hosts SET
          status = ?,
          status_message = ?,
          opencode_version = COALESCE(?, opencode_version),
          last_seen_at = COALESCE(?, last_seen_at)
        WHERE id = ?`
      )
      .run(status, opts?.message ?? null, opts?.opencodeVersion ?? null, lastSeen, id);
    return this.getHost(id);
  }

  deleteHost(id: string): boolean {
    if (id === 'local') return false;
    const res = this.db.prepare('DELETE FROM hosts WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  private mapHost(row: Record<string, unknown>): Host {
    return {
      id: String(row.id),
      name: String(row.name),
      kind: row.kind as Host['kind'],
      sshAlias: (row.ssh_alias as string | null) ?? null,
      hostname: (row.hostname as string | null) ?? null,
      port: Number(row.port ?? 22),
      username: (row.username as string | null) ?? null,
      identityFile: (row.identity_file as string | null) ?? null,
      proxyJump: (row.proxy_jump as string | null) ?? null,
      useTailscaleSsh: Boolean(row.use_tailscale_ssh),
      remoteOpencodePort: Number(row.remote_opencode_port ?? 4096),
      defaultWorkspace: (row.default_workspace as string | null) ?? null,
      status: (row.status as HostStatus) ?? 'disconnected',
      statusMessage: (row.status_message as string | null) ?? null,
      opencodeVersion: (row.opencode_version as string | null) ?? null,
      lastSeenAt: (row.last_seen_at as string | null) ?? null,
      createdAt: String(row.created_at),
    };
  }

  // --- Folders ---
  listFolders(): Folder[] {
    const rows = this.db
      .prepare('SELECT * FROM folders ORDER BY sort_order ASC, name ASC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapFolder(r));
  }

  getFolder(id: string): Folder | null {
    const row = this.db.prepare('SELECT * FROM folders WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapFolder(row) : null;
  }

  createFolder(input: CreateFolderInput): Folder {
    const id = newId('fld');
    const createdAt = nowIso();
    const maxRow = this.db
      .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM folders WHERE parent_id IS ?')
      .get(input.parentId ?? null) as { m: number };
    const sortOrder = Number(maxRow?.m ?? -1) + 1;

    this.db
      .prepare(
        `INSERT INTO folders (
          id, parent_id, name, color, icon, sort_order, is_collapsed,
          inherit_color, default_host_id, default_model, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.parentId ?? null,
        input.name,
        input.color,
        input.icon,
        sortOrder,
        input.inheritColor ? 1 : 0,
        input.defaultHostId ?? null,
        input.defaultModel ?? null,
        createdAt
      );
    return this.getFolder(id)!;
  }

  wouldCreateFolderCycle(folderId: string, newParentId: string | null): boolean {
    if (!newParentId) return false;
    if (folderId === newParentId) return true;
    let cursor: string | null = newParentId;
    const seen = new Set<string>([folderId]);
    while (cursor) {
      if (seen.has(cursor)) return true;
      seen.add(cursor);
      const parent = this.getFolder(cursor);
      cursor = parent?.parentId ?? null;
    }
    return false;
  }

  updateFolder(id: string, patch: UpdateFolderInput): Folder | null {
    const existing = this.getFolder(id);
    if (!existing) return null;

    if (patch.parentId !== undefined && this.wouldCreateFolderCycle(id, patch.parentId)) {
      throw new Error('Cannot move a folder into itself or one of its descendants.');
    }

    const nextParentId = patch.parentId !== undefined ? patch.parentId : existing.parentId;
    this.db
      .prepare(
        `UPDATE folders SET
          parent_id = ?,
          name = ?,
          color = ?,
          icon = ?,
          sort_order = ?,
          is_collapsed = ?,
          inherit_color = ?,
          default_host_id = ?,
          default_model = ?
        WHERE id = ?`
      )
      .run(
        nextParentId,
        patch.name ?? existing.name,
        patch.color ?? existing.color,
        patch.icon ?? existing.icon,
        patch.sortOrder ?? existing.sortOrder,
        patch.isCollapsed !== undefined ? (patch.isCollapsed ? 1 : 0) : existing.isCollapsed ? 1 : 0,
        patch.inheritColor !== undefined
          ? patch.inheritColor
            ? 1
            : 0
          : existing.inheritColor
            ? 1
            : 0,
        patch.defaultHostId !== undefined ? patch.defaultHostId : existing.defaultHostId ?? null,
        patch.defaultModel !== undefined ? patch.defaultModel : existing.defaultModel ?? null,
        id
      );

    return this.getFolder(id);
  }

  deleteFolder(id: string): boolean {
    const res = this.db.prepare('DELETE FROM folders WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  /**
   * Resolves a slash-separated folder path (e.g. "Mika/ep_002"), reusing existing
   * folders case-insensitively and creating any missing segments along the path.
   */
  ensureFolderPath(folderPath: string): { folder: Folder | null; createdAny: boolean } {
    const segments = folderPath
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 6);
    if (segments.length === 0) return { folder: null, createdAny: false };

    let parentId: string | null = null;
    let current: Folder | null = null;
    let createdAny = false;

    for (const seg of segments) {
      const name = seg.slice(0, 60);
      const siblings = this.listFolders().filter((f) => f.parentId === parentId);
      const match = siblings.find((f) => f.name.toLowerCase() === name.toLowerCase());
      if (match) {
        current = match;
        parentId = match.id;
        continue;
      }

      // Deterministic curated color based on segment name
      let hash = 0;
      for (let i = 0; i < name.length; i += 1) {
        hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
      }
      const palette = FOLDER_COLORS.filter((c) => c.id !== 'slate');
      const color = palette[hash % palette.length]?.hex ?? DEFAULT_FOLDER_COLOR;

      current = this.createFolder({
        parentId,
        name,
        color,
        icon: 'folder',
        inheritColor: true,
      });
      parentId = current.id;
      createdAny = true;
    }

    return { folder: current, createdAny };
  }

  private mapFolder(row: Record<string, unknown>): Folder {
    return {
      id: String(row.id),
      parentId: (row.parent_id as string | null) ?? null,
      name: String(row.name),
      color: String(row.color),
      icon: String(row.icon ?? 'folder'),
      sortOrder: Number(row.sort_order ?? 0),
      isCollapsed: Boolean(row.is_collapsed),
      inheritColor: row.inherit_color === undefined ? true : Boolean(row.inherit_color),
      defaultHostId: (row.default_host_id as string | null) ?? null,
      defaultModel: (row.default_model as string | null) ?? null,
      createdAt: String(row.created_at),
    };
  }

  // --- Sessions ---
  listSessions(opts?: { includeArchived?: boolean }): SessionMeta[] {
    const sql = opts?.includeArchived
      ? 'SELECT * FROM session_meta ORDER BY pinned DESC, last_activity_at DESC, created_at DESC'
      : 'SELECT * FROM session_meta WHERE archived = 0 ORDER BY pinned DESC, last_activity_at DESC, created_at DESC';
    const rows = this.db.prepare(sql).all() as Record<string, unknown>[];
    const linksBySession = this.groupLinksBySession();
    return rows.map((r) => this.mapSession(r, linksBySession.get(String(r.id)) ?? []));
  }

  getSession(id: string): SessionMeta | null {
    const row = this.db.prepare('SELECT * FROM session_meta WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const links = this.listSessionLinks(id);
    return this.mapSession(row, links);
  }

  getSessionByRemoteId(hostId: string, opencodeSessionId: string): SessionMeta | null {
    const row = this.db
      .prepare('SELECT * FROM session_meta WHERE host_id = ? AND opencode_session_id = ?')
      .get(hostId, opencodeSessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    return this.mapSession(row, this.listSessionLinks(String(row.id)));
  }

  upsertSession(input: {
    hostId: string;
    opencodeSessionId: string;
    title: string;
    folderId?: string | null;
    workspacePath?: string | null;
    gitBranch?: string | null;
    model?: string | null;
    providerTier?: SessionMeta['providerTier'];
    status?: SessionStatus;
    createdAt?: string;
    lastActivityAt?: string;
    preserveTimestamps?: boolean;
  }): SessionMeta {
    const existing = this.getSessionByRemoteId(input.hostId, input.opencodeSessionId);
    const ts = nowIso();
    if (existing) {
      const nextLastActivity = input.preserveTimestamps
        ? input.lastActivityAt && isNewerTimestamp(input.lastActivityAt, existing.lastActivityAt)
          ? input.lastActivityAt
          : null
        : input.lastActivityAt ?? ts;
      this.db
        .prepare(
          `UPDATE session_meta SET
            workspace_path = COALESCE(?, workspace_path),
            git_branch = COALESCE(?, git_branch),
            model = COALESCE(?, model),
            status = COALESCE(?, status),
            last_activity_at = COALESCE(?, last_activity_at)
          WHERE id = ?`
        )
        .run(
          input.workspacePath ?? null,
          input.gitBranch ?? null,
          input.model ?? null,
          input.status ?? null,
          nextLastActivity,
          existing.id
        );
      return this.getSession(existing.id)!;
    }

    const id = newId('ses');
    const createdAt = input.createdAt || ts;
    const lastActivityAt = input.lastActivityAt || createdAt;
    this.db
      .prepare(
        `INSERT INTO session_meta (
          id, host_id, opencode_session_id, folder_id, title, workspace_path,
          git_branch, model, provider_tier, status, last_activity_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.hostId,
        input.opencodeSessionId,
        input.folderId ?? null,
        input.title,
        input.workspacePath ?? null,
        input.gitBranch ?? null,
        input.model ?? null,
        input.providerTier ?? 'google_ai_ultra',
        input.status ?? 'idle',
        lastActivityAt,
        createdAt
      );
    return this.getSession(id)!;
  }

  updateSession(id: string, patch: UpdateSessionInput): SessionMeta | null {
    const existing = this.getSession(id);
    if (!existing) return null;

    const hasTitlePatch = patch.title !== undefined && patch.title.trim().length > 0;
    const nextTitle = hasTitlePatch ? patch.title!.trim() : existing.title;
    const nextTitleLocked = hasTitlePatch ? 1 : existing.titleLocked ? 1 : 0;

    this.db
      .prepare(
        `UPDATE session_meta SET
          folder_id = ?,
          title = ?,
          title_locked = ?,
          color_override = ?,
          pinned = ?,
          archived = ?,
          sort_order = ?,
          model = ?
        WHERE id = ?`
      )
      .run(
        patch.folderId !== undefined ? patch.folderId : existing.folderId,
        nextTitle,
        nextTitleLocked,
        patch.colorOverride !== undefined ? patch.colorOverride : existing.colorOverride ?? null,
        patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned ? 1 : 0,
        patch.archived !== undefined ? (patch.archived ? 1 : 0) : existing.archived ? 1 : 0,
        patch.sortOrder ?? existing.sortOrder,
        patch.model !== undefined ? patch.model : existing.model ?? null,
        id
      );

    return this.getSession(id);
  }

  /**
   * Atomically updates an unlocked default session title from auto-summarization.
   * Never overwrites a manually renamed session even under concurrent requests.
   */
  setAutoSessionTitle(id: string, title: string): SessionMeta | null {
    const trimmed = title.trim();
    if (!trimmed) return null;
    const res = this.db
      .prepare(
        `UPDATE session_meta SET
          title = ?
        WHERE id = ?
          AND title_locked = 0
          AND lower(trim(title)) IN ('', 'new session', 'untitled session')`
      )
      .run(trimmed, id);
    if (Number(res.changes) === 0) return null;
    return this.getSession(id);
  }

  touchSessionActivity(id: string, at?: string): SessionMeta | null {
    const existing = this.getSession(id);
    if (!existing) return null;
    const nextTs = at || nowIso();
    if (!isNewerTimestamp(nextTs, existing.lastActivityAt)) {
      return existing;
    }
    this.db
      .prepare('UPDATE session_meta SET last_activity_at = ? WHERE id = ?')
      .run(nextTs, id);
    return this.getSession(id);
  }

  updateSessionRuntimeState(
    id: string,
    status: SessionStatus,
    pendingApprovalCount?: number,
    opts?: { touchActivity?: boolean }
  ): SessionMeta | null {
    if (opts?.touchActivity === false) {
      this.db
        .prepare(
          `UPDATE session_meta SET
            status = ?,
            pending_approval_count = COALESCE(?, pending_approval_count)
          WHERE id = ?`
        )
        .run(status, pendingApprovalCount ?? null, id);
    } else {
      this.db
        .prepare(
          `UPDATE session_meta SET
            status = ?,
            pending_approval_count = COALESCE(?, pending_approval_count),
            last_activity_at = ?
          WHERE id = ?`
        )
        .run(status, pendingApprovalCount ?? null, nowIso(), id);
    }
    return this.getSession(id);
  }

  replaceOpencodeSessionId(id: string, opencodeSessionId: string): SessionMeta | null {
    this.db
      .prepare('UPDATE session_meta SET opencode_session_id = ?, last_activity_at = ? WHERE id = ?')
      .run(opencodeSessionId, nowIso(), id);
    return this.getSession(id);
  }

  deleteSession(id: string): boolean {
    const res = this.db.prepare('DELETE FROM session_meta WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  private mapSession(row: Record<string, unknown>, links: SessionLink[]): SessionMeta {
    return {
      id: String(row.id),
      hostId: String(row.host_id),
      opencodeSessionId: String(row.opencode_session_id),
      folderId: (row.folder_id as string | null) ?? null,
      title: String(row.title),
      titleLocked: Boolean(row.title_locked),
      colorOverride: (row.color_override as string | null) ?? null,
      pinned: Boolean(row.pinned),
      archived: Boolean(row.archived),
      sortOrder: Number(row.sort_order ?? 0),
      workspacePath: (row.workspace_path as string | null) ?? null,
      gitBranch: (row.git_branch as string | null) ?? null,
      model: (row.model as string | null) ?? null,
      providerTier: (row.provider_tier as SessionMeta['providerTier']) ?? 'google_ai_ultra',
      status: (row.status as SessionStatus) ?? 'idle',
      pendingApprovalCount: Number(row.pending_approval_count ?? 0),
      lastActivityAt: String(row.last_activity_at),
      createdAt: String(row.created_at),
      links,
    };
  }

  // --- Session Links (PRs / Issues) ---
  listSessionLinks(sessionMetaId: string): SessionLink[] {
    const rows = this.db
      .prepare('SELECT * FROM session_links WHERE session_meta_id = ? ORDER BY kind ASC, number DESC')
      .all(sessionMetaId) as Record<string, unknown>[];
    return rows.map((r) => this.mapLink(r));
  }

  listAllSessionLinks(): SessionLink[] {
    const rows = this.db
      .prepare('SELECT * FROM session_links ORDER BY kind ASC, number DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapLink(r));
  }

  syncSessionLinksByRef(input: {
    repo: string;
    kind: SessionLink['kind'];
    number: number;
    url: string;
    title: string;
    state: string;
    ciStatus: SessionLink['ciStatus'];
    reviewState: SessionLink['reviewState'];
    unresolvedThreads: number;
    labels: string[];
  }): SessionLink[] {
    const existingRows = this.db
      .prepare(
        `SELECT * FROM session_links
         WHERE provider = 'github' AND lower(repo) = lower(?) AND kind = ? AND number = ?`
      )
      .all(input.repo, input.kind, input.number) as Record<string, unknown>[];

    if (existingRows.length === 0) return [];

    const syncedAt = nowIso();
    const labelsJson = JSON.stringify(input.labels);
    const changed: SessionLink[] = [];

    for (const raw of existingRows) {
      const prev = this.mapLink(raw);
      const didChange =
        prev.state !== input.state ||
        prev.ciStatus !== input.ciStatus ||
        prev.reviewState !== input.reviewState ||
        prev.title !== input.title ||
        prev.unresolvedThreads !== input.unresolvedThreads ||
        JSON.stringify(prev.labels) !== labelsJson;

      this.db
        .prepare(
          `UPDATE session_links SET
            url = ?, title = ?, state = ?, ci_status = ?, review_state = ?,
            unresolved_threads = ?, labels_json = ?, synced_at = ?
          WHERE id = ?`
        )
        .run(
          input.url,
          input.title,
          input.state,
          input.ciStatus,
          input.reviewState,
          input.unresolvedThreads,
          labelsJson,
          syncedAt,
          prev.id
        );

      if (didChange) {
        const updatedRow = this.db
          .prepare('SELECT * FROM session_links WHERE id = ?')
          .get(prev.id) as Record<string, unknown>;
        changed.push(this.mapLink(updatedRow));
      }
    }

    return changed;
  }

  private groupLinksBySession(): Map<string, SessionLink[]> {
    const rows = this.db
      .prepare('SELECT * FROM session_links ORDER BY kind ASC, number DESC')
      .all() as Record<string, unknown>[];
    const map = new Map<string, SessionLink[]>();
    for (const r of rows) {
      const link = this.mapLink(r);
      const list = map.get(link.sessionMetaId) ?? [];
      list.push(link);
      map.set(link.sessionMetaId, list);
    }
    return map;
  }

  upsertSessionLink(input: Omit<SessionLink, 'id' | 'syncedAt'>): SessionLink {
    const syncedAt = nowIso();
    const existing = this.db
      .prepare(
        `SELECT id FROM session_links
         WHERE session_meta_id = ? AND provider = ? AND kind = ? AND repo = ? AND number = ?`
      )
      .get(input.sessionMetaId, input.provider, input.kind, input.repo, input.number) as
      | { id: string }
      | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE session_links SET
            url = ?, title = ?, state = ?, ci_status = ?, review_state = ?,
            unresolved_threads = ?, labels_json = ?, synced_at = ?
          WHERE id = ?`
        )
        .run(
          input.url,
          input.title,
          input.state,
          input.ciStatus,
          input.reviewState,
          input.unresolvedThreads,
          JSON.stringify(input.labels),
          syncedAt,
          existing.id
        );
      const row = this.db.prepare('SELECT * FROM session_links WHERE id = ?').get(existing.id) as Record<
        string,
        unknown
      >;
      return this.mapLink(row);
    }

    const id = newId('lnk');
    this.db
      .prepare(
        `INSERT INTO session_links (
          id, session_meta_id, provider, kind, repo, number, url, title, state,
          ci_status, review_state, unresolved_threads, labels_json, auto_detected, synced_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.sessionMetaId,
        input.provider,
        input.kind,
        input.repo,
        input.number,
        input.url,
        input.title,
        input.state,
        input.ciStatus,
        input.reviewState,
        input.unresolvedThreads,
        JSON.stringify(input.labels),
        input.autoDetected ? 1 : 0,
        syncedAt
      );
    const row = this.db.prepare('SELECT * FROM session_links WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    return this.mapLink(row);
  }

  deleteSessionLink(linkId: string): boolean {
    const res = this.db.prepare('DELETE FROM session_links WHERE id = ?').run(linkId);
    return Number(res.changes) > 0;
  }

  private mapLink(row: Record<string, unknown>): SessionLink {
    let labels: string[] = [];
    try {
      labels = JSON.parse(String(row.labels_json ?? '[]'));
    } catch {
      labels = [];
    }
    return {
      id: String(row.id),
      sessionMetaId: String(row.session_meta_id),
      provider: 'github',
      kind: row.kind as SessionLink['kind'],
      repo: String(row.repo),
      number: Number(row.number),
      url: String(row.url),
      title: String(row.title),
      state: String(row.state),
      ciStatus: (row.ci_status as SessionLink['ciStatus']) ?? 'unknown',
      reviewState: (row.review_state as SessionLink['reviewState']) ?? 'none',
      unresolvedThreads: Number(row.unresolved_threads ?? 0),
      labels,
      autoDetected: Boolean(row.auto_detected),
      syncedAt: String(row.synced_at),
    };
  }

  // --- Workspace Layouts ---
  listLayouts(): WorkspaceLayout[] {
    const rows = this.db
      .prepare('SELECT * FROM workspace_layouts ORDER BY updated_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapLayout(r));
  }

  saveLayout(input: {
    id?: string;
    name: string;
    scope?: 'global' | 'folder';
    folderId?: string | null;
    dockviewJson: Record<string, unknown>;
  }): WorkspaceLayout {
    const id = input.id || newId('lay');
    const updatedAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO workspace_layouts (id, name, scope, folder_id, dockview_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           scope = excluded.scope,
           folder_id = excluded.folder_id,
           dockview_json = excluded.dockview_json,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        input.name,
        input.scope ?? 'global',
        input.folderId ?? null,
        JSON.stringify(input.dockviewJson),
        updatedAt
      );
    const row = this.db.prepare('SELECT * FROM workspace_layouts WHERE id = ?').get(id) as Record<
      string,
      unknown
    >;
    return this.mapLayout(row);
  }

  deleteLayout(id: string): boolean {
    const res = this.db.prepare('DELETE FROM workspace_layouts WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  private mapLayout(row: Record<string, unknown>): WorkspaceLayout {
    return {
      id: String(row.id),
      name: String(row.name),
      scope: (row.scope as WorkspaceLayout['scope']) ?? 'global',
      folderId: (row.folder_id as string | null) ?? null,
      dockviewJson: JSON.parse(String(row.dockview_json ?? '{}')),
      updatedAt: String(row.updated_at),
    };
  }

  // --- Automations ---
  listAutomations(): Automation[] {
    const rows = this.db
      .prepare('SELECT * FROM automations ORDER BY created_at DESC')
      .all() as Record<string, unknown>[];
    return rows.map((r) => this.mapAutomation(r));
  }

  getAutomation(id: string): Automation | null {
    const row = this.db.prepare('SELECT * FROM automations WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAutomation(row) : null;
  }

  createAutomation(input: CreateAutomationInput): Automation {
    const id = newId('aut');
    const createdAt = nowIso();
    const triggerConfig = {
      ...input.triggerConfig,
      webhookToken:
        input.triggerType === 'webhook'
          ? input.triggerConfig.webhookToken || crypto.randomBytes(20).toString('hex')
          : input.triggerConfig.webhookToken,
    };

    this.db
      .prepare(
        `INSERT INTO automations (
          id, name, enabled, trigger_type, trigger_config_json, host_id,
          workspace_path, folder_id, model, prompt_template, approval_policy,
          allowed_tools_json, notify_push, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.name,
        input.enabled ? 1 : 0,
        input.triggerType,
        JSON.stringify(triggerConfig),
        input.hostId,
        input.workspacePath ?? null,
        input.folderId ?? null,
        input.model ?? null,
        input.promptTemplate,
        input.approvalPolicy,
        JSON.stringify(input.allowedTools),
        input.notifyPush ? 1 : 0,
        createdAt
      );
    return this.getAutomation(id)!;
  }

  updateAutomation(id: string, patch: Partial<CreateAutomationInput>): Automation | null {
    const existing = this.getAutomation(id);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE automations SET
          name = ?, enabled = ?, trigger_type = ?, trigger_config_json = ?,
          host_id = ?, workspace_path = ?, folder_id = ?, model = ?,
          prompt_template = ?, approval_policy = ?, allowed_tools_json = ?, notify_push = ?
        WHERE id = ?`
      )
      .run(
        patch.name ?? existing.name,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.triggerType ?? existing.triggerType,
        JSON.stringify(patch.triggerConfig ?? existing.triggerConfig),
        patch.hostId ?? existing.hostId,
        patch.workspacePath !== undefined ? patch.workspacePath : existing.workspacePath ?? null,
        patch.folderId !== undefined ? patch.folderId : existing.folderId ?? null,
        patch.model !== undefined ? patch.model : existing.model ?? null,
        patch.promptTemplate ?? existing.promptTemplate,
        patch.approvalPolicy ?? existing.approvalPolicy,
        JSON.stringify(patch.allowedTools ?? existing.allowedTools),
        patch.notifyPush !== undefined ? (patch.notifyPush ? 1 : 0) : existing.notifyPush ? 1 : 0,
        id
      );
    return this.getAutomation(id);
  }

  setAutomationRunTimestamps(id: string, lastRunAt: string | null, nextRunAt: string | null): void {
    this.db
      .prepare(
        'UPDATE automations SET last_run_at = COALESCE(?, last_run_at), next_run_at = ? WHERE id = ?'
      )
      .run(lastRunAt, nextRunAt, id);
  }

  deleteAutomation(id: string): boolean {
    const res = this.db.prepare('DELETE FROM automations WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }

  createAutomationRun(input: {
    automationId: string;
    sessionMetaId?: string | null;
    status: AutomationRun['status'];
    triggerPayload?: Record<string, unknown> | null;
  }): AutomationRun {
    const id = newId('run');
    const startedAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO automation_runs (
          id, automation_id, session_meta_id, status, started_at, trigger_payload_json
        ) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        input.automationId,
        input.sessionMetaId ?? null,
        input.status,
        startedAt,
        input.triggerPayload ? JSON.stringify(input.triggerPayload) : null
      );
    return this.getAutomationRun(id)!;
  }

  updateAutomationRun(
    id: string,
    patch: {
      sessionMetaId?: string | null;
      status?: AutomationRun['status'];
      finishedAt?: string | null;
      summary?: string | null;
      error?: string | null;
    }
  ): AutomationRun | null {
    const existing = this.getAutomationRun(id);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE automation_runs SET
          session_meta_id = COALESCE(?, session_meta_id),
          status = ?,
          finished_at = COALESCE(?, finished_at),
          summary = COALESCE(?, summary),
          error = COALESCE(?, error)
        WHERE id = ?`
      )
      .run(
        patch.sessionMetaId ?? null,
        patch.status ?? existing.status,
        patch.finishedAt ?? null,
        patch.summary ?? null,
        patch.error ?? null,
        id
      );
    return this.getAutomationRun(id);
  }

  getAutomationRun(id: string): AutomationRun | null {
    const row = this.db.prepare('SELECT * FROM automation_runs WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapAutomationRun(row) : null;
  }

  listAutomationRuns(automationId?: string, limit = 50): AutomationRun[] {
    const rows = automationId
      ? (this.db
          .prepare(
            'SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY started_at DESC LIMIT ?'
          )
          .all(automationId, limit) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM automation_runs ORDER BY started_at DESC LIMIT ?')
          .all(limit) as Record<string, unknown>[]);
    return rows.map((r) => this.mapAutomationRun(r));
  }

  private mapAutomation(row: Record<string, unknown>): Automation {
    return {
      id: String(row.id),
      name: String(row.name),
      enabled: Boolean(row.enabled),
      triggerType: row.trigger_type as Automation['triggerType'],
      triggerConfig: JSON.parse(String(row.trigger_config_json ?? '{}')),
      hostId: String(row.host_id),
      workspacePath: (row.workspace_path as string | null) ?? null,
      folderId: (row.folder_id as string | null) ?? null,
      model: (row.model as string | null) ?? null,
      promptTemplate: String(row.prompt_template),
      approvalPolicy: (row.approval_policy as Automation['approvalPolicy']) ?? 'ask_push',
      allowedTools: JSON.parse(String(row.allowed_tools_json ?? '[]')),
      notifyPush: Boolean(row.notify_push),
      lastRunAt: (row.last_run_at as string | null) ?? null,
      nextRunAt: (row.next_run_at as string | null) ?? null,
      createdAt: String(row.created_at),
    };
  }

  private mapAutomationRun(row: Record<string, unknown>): AutomationRun {
    return {
      id: String(row.id),
      automationId: String(row.automation_id),
      sessionMetaId: (row.session_meta_id as string | null) ?? null,
      status: row.status as AutomationRun['status'],
      startedAt: String(row.started_at),
      finishedAt: (row.finished_at as string | null) ?? null,
      summary: (row.summary as string | null) ?? null,
      error: (row.error as string | null) ?? null,
      triggerPayload: row.trigger_payload_json
        ? JSON.parse(String(row.trigger_payload_json))
        : null,
    };
  }

  // --- Push Subscriptions ---
  savePushSubscription(input: PushSubscriptionInput): { id: string } {
    const id = newId('psh');
    this.db
      .prepare(
        `INSERT INTO push_subscriptions (id, endpoint, p256dh, auth, device_label, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           p256dh = excluded.p256dh,
           auth = excluded.auth,
           device_label = COALESCE(excluded.device_label, push_subscriptions.device_label)`
      )
      .run(id, input.endpoint, input.keys.p256dh, input.keys.auth, input.deviceLabel ?? null, nowIso());
    return { id };
  }

  listPushSubscriptions(): Array<{
    id: string;
    endpoint: string;
    p256dh: string;
    auth: string;
    deviceLabel: string | null;
  }> {
    const rows = this.db.prepare('SELECT * FROM push_subscriptions').all() as Record<
      string,
      unknown
    >[];
    return rows.map((r) => ({
      id: String(r.id),
      endpoint: String(r.endpoint),
      p256dh: String(r.p256dh),
      auth: String(r.auth),
      deviceLabel: (r.device_label as string | null) ?? null,
    }));
  }

  deletePushSubscriptionByEndpoint(endpoint: string): void {
    this.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  }
}
