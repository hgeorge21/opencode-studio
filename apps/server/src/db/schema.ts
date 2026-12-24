import type { SqlDatabase } from './sqlite.ts';

export function runMigrations(db: SqlDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS hosts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('local', 'ssh')),
      ssh_alias TEXT,
      hostname TEXT,
      port INTEGER NOT NULL DEFAULT 22,
      username TEXT,
      identity_file TEXT,
      proxy_jump TEXT,
      use_tailscale_ssh INTEGER NOT NULL DEFAULT 0,
      remote_opencode_port INTEGER NOT NULL DEFAULT 4096,
      opencode_password_enc TEXT,
      default_workspace TEXT,
      status TEXT NOT NULL DEFAULT 'disconnected',
      status_message TEXT,
      opencode_version TEXT,
      last_seen_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#3b82f6',
      icon TEXT NOT NULL DEFAULT 'folder',
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_collapsed INTEGER NOT NULL DEFAULT 0,
      inherit_color INTEGER NOT NULL DEFAULT 1,
      default_host_id TEXT REFERENCES hosts(id) ON DELETE SET NULL,
      default_model TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS session_meta (
      id TEXT PRIMARY KEY,
      host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
      opencode_session_id TEXT NOT NULL,
      folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      title_locked INTEGER NOT NULL DEFAULT 0,
      color_override TEXT,
      pinned INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      workspace_path TEXT,
      git_branch TEXT,
      model TEXT,
      provider_tier TEXT NOT NULL DEFAULT 'google_ai_ultra',
      status TEXT NOT NULL DEFAULT 'idle',
      pending_approval_count INTEGER NOT NULL DEFAULT 0,
      last_activity_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE(host_id, opencode_session_id)
    );

    CREATE TABLE IF NOT EXISTS session_links (
      id TEXT PRIMARY KEY,
      session_meta_id TEXT NOT NULL REFERENCES session_meta(id) ON DELETE CASCADE,
      provider TEXT NOT NULL DEFAULT 'github',
      kind TEXT NOT NULL CHECK (kind IN ('pr', 'issue')),
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      url TEXT NOT NULL,
      title TEXT NOT NULL,
      state TEXT NOT NULL,
      ci_status TEXT NOT NULL DEFAULT 'unknown',
      review_state TEXT NOT NULL DEFAULT 'none',
      unresolved_threads INTEGER NOT NULL DEFAULT 0,
      labels_json TEXT NOT NULL DEFAULT '[]',
      auto_detected INTEGER NOT NULL DEFAULT 0,
      synced_at TEXT NOT NULL,
      UNIQUE(session_meta_id, provider, kind, repo, number)
    );

    CREATE TABLE IF NOT EXISTS workspace_layouts (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'global',
      folder_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
      dockview_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS automations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      trigger_type TEXT NOT NULL CHECK (trigger_type IN ('cron', 'github_poll', 'webhook', 'manual')),
      trigger_config_json TEXT NOT NULL,
      host_id TEXT NOT NULL REFERENCES hosts(id) ON DELETE CASCADE,
      workspace_path TEXT,
      folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
      model TEXT,
      prompt_template TEXT NOT NULL,
      approval_policy TEXT NOT NULL DEFAULT 'ask_push',
      allowed_tools_json TEXT NOT NULL DEFAULT '[]',
      notify_push INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      next_run_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS automation_runs (
      id TEXT PRIMARY KEY,
      automation_id TEXT NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
      session_meta_id TEXT REFERENCES session_meta(id) ON DELETE SET NULL,
      status TEXT NOT NULL,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      summary TEXT,
      error TEXT,
      trigger_payload_json TEXT
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      device_label TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      details_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_sessions_folder ON session_meta(folder_id, sort_order);
    CREATE INDEX IF NOT EXISTS idx_sessions_host ON session_meta(host_id);
    CREATE INDEX IF NOT EXISTS idx_links_session ON session_links(session_meta_id);
    CREATE INDEX IF NOT EXISTS idx_runs_automation ON automation_runs(automation_id, started_at DESC);
  `);

  // Safe migration for existing databases missing session_meta.title_locked
  try {
    db.exec(`ALTER TABLE session_meta ADD COLUMN title_locked INTEGER NOT NULL DEFAULT 0;`);
    db.exec(
      `UPDATE session_meta SET title_locked = 1 WHERE lower(trim(title)) NOT IN ('', 'new session', 'untitled session');`
    );
  } catch {
    // Column already exists
  }
}
