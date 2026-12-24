# OpenCode Studio

[![CI](https://github.com/hgeorge21/opencode-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/hgeorge21/opencode-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A self-hosted **Web-GUI** and **iPhone PWA** for [OpenCode](https://opencode.ai), built for always-on Linux hosts (**Bun** + `systemd --user` + **Tailscale Serve**) as well as local development on **Node.js 22+**.

---

## Architecture at a Glance

```text
  PC Browser (Split Panels) / iPhone PWA (Push & Mobile Shell)
                              │
                   HTTPS (Tailscale Serve)
                              │
                              ▼
       OpenCode Studio Control Plane (127.0.0.1:3737)
       ├── Serves prebuilt Vite PWA (apps/web/dist)
       ├── SQLite metadata, folders, layouts & encrypted vault
       ├── SSE live updates + WebSocket PTY terminals (/ws/terminal)
       ├── GitHub PR/Issue sync, Cron/Webhook Automations & Web Push
       │
       ├──► Local OpenCode Server (127.0.0.1:4096)
       └──► Remote SSH Hosts (OpenSSH ControlMaster + -L tunnels)
```

---

## Features

- **Multi-Provider & Google AI Ultra / Gemini Support**: Connects to OpenCode's native `Google AI Ultra plan` (`/connect`) and standard API-key providers, displaying model selectors, privacy-tier badges, and token/cost usage statistics in Settings.
- **Color-Coded Nested Session Folders**: Unlimited folder/subfolder nesting with color rails, smart views (*Inbox*, *Running*, *Approvals*, *Pinned*, *PRs*, *Archived*), desktop drag-and-drop, and a touch-friendly mobile sheet.
- **Git Branch Session Creation & Attachments**: Start sessions directly on an existing or newly created git branch, lock custom session titles, queue follow-up messages while a turn is busy, reply to interactive OpenCode questions/tool approvals, and attach images or files in the prompt composer.
- **Desktop Split Panels (`dockview-react`)**: Lazily code-split and gated to desktop (`pointer: fine` & `>= 1024px`) so mobile stays lightweight. Drag sessions onto any pane edge alongside live diffs, resizable `xterm.js` PTY terminals, and the GitHub PR inspector, and save named layouts to SQLite.
- **GitHub PR & Issue Linking**: Auto-detects open PRs and closing issues from the session's git branch (local or remote SSH), displays CI/review badges, and provides 1-click *Inject Context* and *Address Review Comments* actions.
- **Remote SSH Hosts**: Imports `~/.ssh/config` and Tailscale peers (`tailscale status --json`), multiplexes connections via OpenSSH `ControlMaster`, bootstraps or attaches headless `opencode serve` on remote `127.0.0.1`, and provides interactive SSH terminals + remote workspace browsing.
- **24/7 Automations & iOS Shortcuts**: Timezone-aware cron schedules, manual triggers, and authenticated webhook URLs that launch sessions inside designated folders and send Web Push alerts.
- **Multi-Host Plugin Manager**: Manage npm, Git, and local `.opencode/plugins/` across local and SSH hosts with a validated `opencode.jsonc` editor and automatic `.bak` backups.
- **iPhone PWA**: Full-screen standalone iOS shell with Dynamic Island / Home Indicator safe-area support, keyboard viewport anchoring, automatic SSE catch-up on resume, and iOS 16.4+ Web Push notifications.

---

## Prerequisites

| Requirement | Version / Notes |
| --- | --- |
| **Runtime** | [Bun](https://bun.sh) 1.x (recommended for Linux production; uses `bun:sqlite`) **or** [Node.js](https://nodejs.org) `>= 22.0.0` (uses built-in `node:sqlite`) |
| **OpenCode CLI** | Installed and authenticated (`opencode`) |
| **Tailscale** *(optional)* | Required for HTTPS Tailscale Serve, identity auth, and iOS Web Push |
| **GitHub CLI (`gh`)** *(optional)* | Used as fallback for GitHub PR/Issue sync if `GITHUB_TOKEN` is unset |

---

## Quick Start

### Option A: Run from a GitHub Release Tarball (Recommended for Production)

Every GitHub Release attaches a self-contained bundle (`opencode-studio-<tag>.tar.gz`) that already includes the prebuilt production Web PWA (`apps/web/dist`) and Linux `systemd` templates (`deploy/`).

```bash
# 1. Download opencode-studio-<tag>.tar.gz and SHA256SUMS.txt from GitHub Releases
sha256sum -c SHA256SUMS.txt

# 2. Extract and install production dependencies only
tar -xzf opencode-studio-<tag>.tar.gz
cd opencode-studio-<tag>
bun install --frozen-lockfile --production

# 3. Copy and edit environment configuration (optional)
cp .env.example .env

# 4. Start the Control Plane (serves both API and built Web PWA on http://127.0.0.1:3737)
bun run apps/server/src/index.ts
```

> Using Node 22 instead of Bun? Run `npm ci --omit=dev` and start with `node --experimental-strip-types apps/server/src/index.ts`.

---

### Option B: Always-On Linux Server (`systemd --user` + Tailscale Serve)

1. Clone the repository on your Linux host:
   ```bash
   git clone https://github.com/hgeorge21/opencode-studio.git ~/opencode-studio
   ```
2. Run the bootstrap script (installs Bun and OpenCode if missing, builds the Web PWA, generates `~/.config/opencode-studio/env`, enables `opencode-serve.service` and `opencode-studio.service`, enables user linger, and configures `tailscale serve`):
   ```bash
   bash ~/opencode-studio/deploy/install-linux.sh
   ```
3. Authenticate your AI provider inside OpenCode on the host:
   ```bash
   opencode
   # Inside OpenCode, run: /connect -> Google AI Ultra plan (or your preferred provider)
   ```
4. *(Optional)* Log in to GitHub CLI for PR/Issue integration:
   ```bash
   gh auth login
   ```
5. Open `https://<your-host>.<your-tailnet>.ts.net` on desktop, or on iPhone Safari tap **Share → Add to Home Screen**, open the installed app, and enable Web Push in **More → Settings**.

#### Managing Services on Linux

```bash
# Check service status
systemctl --user status opencode-serve opencode-studio

# Restart after config or code updates
systemctl --user restart opencode-serve opencode-studio

# Follow logs
journalctl --user -u opencode-studio -f
journalctl --user -u opencode-serve -f
```

---

### Option C: Local Development (macOS / Linux / Windows)

```bash
git clone https://github.com/hgeorge21/opencode-studio.git
cd opencode-studio

# Install workspace dependencies (use either bun or npm)
bun install
# or: npm install
```

Start the Control Plane and Vite dev server in two terminals:

```bash
# Terminal 1: Control Plane on http://127.0.0.1:3737
bun run dev:server
# or with Node 22+:
# npm run dev:server:node

# Terminal 2: Vite Frontend + PWA on http://127.0.0.1:5173 (proxies /api and /ws to :3737)
bun run --cwd apps/web dev
# or:
# npm run dev:web
```

Make sure a local OpenCode headless server is running if you want live sessions:

```bash
opencode serve --hostname 127.0.0.1 --port 4096
```

Then open **http://127.0.0.1:5173** in your browser.

---

## Configuration

Copy `.env.example` or edit `~/.config/opencode-studio/env` (when using `systemd`). All settings have safe local defaults:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3737` | HTTP/WebSocket port for the Control Plane |
| `HOST` | `127.0.0.1` | Bind address (keep `127.0.0.1` behind Tailscale Serve or a reverse proxy) |
| `STUDIO_DATA_DIR` | `~/.local/share/opencode-studio` | Directory for SQLite DB, SSH control sockets, and encryption key |
| `STUDIO_DB_PATH` | `<STUDIO_DATA_DIR>/studio.db` | Override path for the SQLite database file |
| `LOCAL_OPENCODE_URL` | `http://127.0.0.1:4096` | Base URL for the local `opencode serve` instance |
| `LOCAL_OPENCODE_PASSWORD` | `""` | Password for local `opencode serve` (also falls back to `OPENCODE_SERVER_PASSWORD`) |
| `STUDIO_SECRET_KEY` | *(auto-generated)* | Optional encryption key for stored credentials (otherwise persisted in `<STUDIO_DATA_DIR>/.studio-secret.key`) |
| `REQUIRE_TAILSCALE_AUTH` | `false` | Require `Tailscale-User-Login` identity header on `/api/*` and `/ws/terminal` (`true` recommended behind `tailscale serve`) |
| `ALLOWED_TAILSCALE_USERS` | `""` | Comma-separated allowlist of Tailscale logins (blank allows any member of your tailnet when auth is enabled) |
| `GITHUB_TOKEN` | `""` | GitHub PAT for PR/Issue integration (falls back to `gh auth token` if unset) |
| `VAPID_SUBJECT` | `mailto:admin@example.com` | Contact URI included in Web Push VAPID claims |

---

## Repository Structure

```text
opencode-studio/
├── apps/
│   ├── server/           # Hono Control Plane API, SQLite repo, SSH/PTY, GitHub, Automations, Push
│   └── web/              # React 19 + Vite + Tailwind v4 Web-GUI & iPhone PWA
├── packages/
│   └── shared/           # Shared TypeScript types and Zod schemas (@opencode-studio/shared)
├── deploy/               # Linux bootstrap script, systemd --user units, Tailscale Serve helper
├── scripts/              # Icon generator + release bump, packaging, and smoke-test scripts
├── docs/                 # Operational documentation (RELEASING.md)
└── .github/              # CI, Prepare Release PR, and Release GitHub Actions workflows
```

---

## Testing & Verification

Run typechecks, unit/integration tests, and production builds locally:

```bash
# With Node 22+ / npm
npm run typecheck
npm test
npm run build

# With Bun
bun run --cwd packages/shared typecheck
bun run --cwd apps/server typecheck
bun run --cwd apps/web typecheck
bun test apps/server/test/server.test.ts
bun run --cwd apps/web build
```

Verify release packaging and end-to-end tarball smoke testing locally:

```bash
bun run release:check
bun run release:package
bun run release:verify
```

---

## CI/CD & Releases

- **CI (`.github/workflows/ci.yml`)**: Runs automatically on PRs and pushes to `main`, verifying lockstep versions, typechecks, server tests, and builds on both **Node 22** (`node:sqlite`) and **Bun** (`bun:sqlite`), plus a full release tarball boot smoke test.
- **Prepare Release (`.github/workflows/prepare-release.yml`)**: Trigger from **GitHub → Actions → Prepare Release → Run workflow** (or `gh workflow run prepare-release.yml -f bump=patch`). Bumps all workspace `package.json` files and lockfiles in lockstep, verifies tests, and opens a `release/vX.Y.Z` PR against `main`.
- **Release (`.github/workflows/release.yml`)**: Runs automatically when a `release/vX.Y.Z` PR is merged into `main` (also supports `workflow_dispatch` and `v*` tags). Re-runs all tests, packages and smoke-tests `opencode-studio-<tag>.tar.gz` + `SHA256SUMS.txt` + `build-info.json`, creates tag `vX.Y.Z`, and publishes the GitHub Release.

See [docs/RELEASING.md](./docs/RELEASING.md) for the complete release guide.

---

## Troubleshooting

- **Control Plane starts but sessions show offline**: Confirm `opencode serve` is listening on `127.0.0.1:4096` and that `LOCAL_OPENCODE_PASSWORD` matches `OPENCODE_SERVER_PASSWORD`:
  ```bash
  curl -sf http://127.0.0.1:3737/api/health
  ```
- **HTTP `401` on `/api/*` locally**: Ensure `REQUIRE_TAILSCALE_AUTH=false` when accessing `http://127.0.0.1:3737` directly without Tailscale Serve.
- **iOS Web Push notifications don't appear**: iOS requires HTTPS (via `tailscale serve`) **and** opening the app from the Home Screen icon (**Share → Add to Home Screen**), not directly inside Safari.
- **GitHub PR badges aren't loading**: Either set `GITHUB_TOKEN` in your env file or authenticate `gh auth login` on the host running OpenCode Studio.

---

## License

MIT — see [LICENSE](./LICENSE).
