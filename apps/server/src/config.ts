import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface StudioConfig {
  port: number;
  host: string;
  dataDir: string;
  dbPath: string;
  sshSocketDir: string;
  localOpencodeUrl: string;
  localOpencodePassword: string;
  requireTailscaleAuth: boolean;
  allowedTailscaleUsers: string[];
  githubToken: string;
  vapidSubject: string;
  secretKeyFile: string;
  webDistDir: string;
}

export function loadConfig(): StudioConfig {
  const dataDir =
    process.env.STUDIO_DATA_DIR ||
    path.join(os.homedir(), '.local', 'share', 'opencode-studio');

  fs.mkdirSync(dataDir, { recursive: true });
  const sshSocketDir = path.join(dataDir, 'ssh-sockets');
  fs.mkdirSync(sshSocketDir, { recursive: true });

  const allowedUsersRaw = process.env.ALLOWED_TAILSCALE_USERS || '';
  const allowedTailscaleUsers = allowedUsersRaw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  return {
    port: Number(process.env.PORT || 3737),
    host: process.env.HOST || '127.0.0.1',
    dataDir,
    dbPath: process.env.STUDIO_DB_PATH || path.join(dataDir, 'studio.db'),
    sshSocketDir,
    localOpencodeUrl: (process.env.LOCAL_OPENCODE_URL || 'http://127.0.0.1:4096').replace(/\/+$/, ''),
    localOpencodePassword:
      process.env.LOCAL_OPENCODE_PASSWORD || process.env.OPENCODE_SERVER_PASSWORD || '',
    requireTailscaleAuth: process.env.REQUIRE_TAILSCALE_AUTH === 'true',
    allowedTailscaleUsers,
    githubToken: process.env.GITHUB_TOKEN || '',
    vapidSubject: process.env.VAPID_SUBJECT || 'mailto:admin@example.com',
    secretKeyFile: path.join(dataDir, '.studio-secret.key'),
    webDistDir: path.resolve(import.meta.dirname, '../../web/dist'),
  };
}
