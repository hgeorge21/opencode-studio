# OpenCode Studio

[![CI](https://github.com/hgeorge21/opencode-studio/actions/workflows/ci.yml/badge.svg)](https://github.com/hgeorge21/opencode-studio/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

A self-hosted **Web-GUI** and **iPhone PWA** for [OpenCode](https://opencode.ai), built to run 24/7 on your **Linux machine** (**Bun** + `systemd --user`) and accessed privately from your PC and iPhone over **Tailscale** — with no open ports or public internet exposure.

---

## How It Works

```text
  PC Browser (Split Panels) / iPhone PWA (Push & Mobile Shell)
                              │
             Private Encrypted HTTPS (Tailscale Serve)
                              │
                              ▼
       OpenCode Studio Control Plane (127.0.0.1:3737)
       ├── Serves the Web-GUI & iPhone PWA
       ├── SQLite metadata, folders, layouts & encrypted vault
       ├── SSE live updates + WebSocket PTY terminals (/ws/terminal)
       ├── GitHub PR/Issue sync, Cron/Webhook Automations & Web Push
       │
       ├──► Local OpenCode Server (127.0.0.1:4096)
       └──► Remote SSH Hosts (OpenSSH ControlMaster + -L tunnels)
```

Everything stays bound to `127.0.0.1` on your Linux host. **Tailscale Serve** provides private tailnet-only access, identity authentication (`Tailscale-User-Login`), and automatic Let's Encrypt HTTPS (required for iPhone PWA installation and iOS Web Push).

---

## Features

- **Google AI Ultra & Multi-Provider Support**: Connects to OpenCode's native `Google AI Ultra plan` (`/connect`) and standard API-key providers, with per-session model selection and token/cost usage stats in Settings.
- **Color-Coded Nested Folders**: Unlimited folder/subfolder nesting with color rails, a pinned *Needs Attention* section for pending questions/approvals, smart views (*Running*, *Approvals*, *Pinned*, *PRs*, *Archived*), desktop drag-and-drop, and a touch-friendly mobile sheet.
- **Git Branch Sessions & Prompt Attachments**: Create sessions directly on an existing or new git branch, lock custom session titles, queue follow-up messages while busy, reply to interactive OpenCode questions/tool approvals, and attach images or files.
- **Desktop Split Panels (`dockview-react`)**: Drag sessions onto any pane edge alongside live diffs, resizable `xterm.js` PTY terminals, and the GitHub PR inspector, and save named layouts. Lazily loaded on desktop only so iPhone stays fast.
- **GitHub PR & Issue Linking**: Auto-detects open PRs and closing issues from your session's git branch (local or remote SSH), shows live CI/review badges, and offers 1-click *Inject Context* and *Address Review Comments*.
- **Remote SSH Hosts**: Imports `~/.ssh/config` and Tailscale peers (`tailscale status --json`), multiplexes connections via OpenSSH `ControlMaster`, runs headless `opencode serve` over `-L` tunnels, and includes interactive SSH terminals.
- **24/7 Automations & iOS Shortcuts**: Timezone-aware cron schedules, manual triggers, and authenticated webhooks that launch sessions in chosen folders and send iPhone Web Push alerts.
- **Multi-Host Plugin Manager**: Manage npm, Git, and local `.opencode/plugins/` across local and SSH hosts with a validated `opencode.jsonc` editor and `.bak` backups.
- **iPhone PWA**: Full-screen standalone iOS shell with Dynamic Island / Home Indicator safe areas, keyboard anchoring, automatic SSE catch-up on resume, and iOS 16.4+ Web Push notifications.

---

## Easy Setup (Linux + Tailscale)

### Step 1: Set up Tailscale for Private Access

We strongly recommend **[Tailscale](https://tailscale.com)** so your OpenCode Studio instance is privately accessible only to your own devices with automatic HTTPS (no port forwarding, reverse proxy config, or public exposure):

1. Install and sign in to Tailscale on your **Linux host**, **PC**, and **iPhone**:
   ```bash
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```
2. In your [Tailscale Admin Console → DNS](https://login.tailscale.com/admin/dns), enable **MagicDNS** and **HTTPS Certificates** (required for `tailscale serve` and iPhone Web Push).

### Step 2: Clone and Run the One-Command Installer

On your Linux host:

```bash
git clone https://github.com/hgeorge21/opencode-studio.git ~/opencode-studio
bash ~/opencode-studio/deploy/install-linux.sh
```

The installer automatically:
- Installs **Bun** and **OpenCode** if not already installed.
- Installs dependencies and builds the Web-GUI / PWA.
- Generates `~/.config/opencode-studio/env` with a random server password and Tailscale auth enabled.
- Installs and starts `opencode-serve.service` and `opencode-studio.service` via `systemd --user` (with `loginctl enable-linger` so they stay up 24/7).
- Exposes `http://127.0.0.1:3737` privately over your tailnet via `tailscale serve --bg` and prints your `https://<host>.<tailnet>.ts.net` URL.

### Step 3: Connect Your AI Provider (and Optional GitHub CLI)

```bash
# Authenticate OpenCode (e.g. Google AI Ultra plan or API key provider)
opencode
# Inside OpenCode, run: /connect

# Optional: log in to GitHub CLI for PR/Issue linking
gh auth login
```

### Step 4: Open on PC and iPhone

- **PC Browser**: Open `https://<your-host>.<your-tailnet>.ts.net` (supports drag-and-drop split panels).
- **iPhone PWA**: Open the same URL in **Safari**, tap **Share → Add to Home Screen**, open the installed app, and enable Web Push in **More → Settings**.

---

## Without Tailscale

If you are on a corporate/private network where you don't need Tailscale, install with `--no-tailscale` (the installer also skips Tailscale automatically if `tailscale` isn't installed and sets `REQUIRE_TAILSCALE_AUTH=false`):

```bash
git clone https://github.com/hgeorge21/opencode-studio.git ~/opencode-studio
bash ~/opencode-studio/deploy/install-linux.sh --no-tailscale
```

Then connect using whichever access pattern fits your network:

### 1. SSH Port Forwarding (Easiest & Recommended)

Keep `HOST=127.0.0.1` and `PORT=3737` on the Linux host so nothing is exposed to the network, and forward the port from your laptop:

```bash
ssh -L 3737:127.0.0.1:3737 <user>@<your-linux-host>
```

Open **`http://127.0.0.1:3737`** in your browser. API, SSE live updates, and `/ws/terminal` WebSockets all work over the tunnel. *(Desktop only; iOS Web Push requires HTTPS.)*

### 2. Reverse Proxy with HTTPS & Auth (Nginx / Caddy / Traefik / SSO)

Keep `HOST=127.0.0.1` and `PORT=3737` and place your HTTPS + authentication proxy in front of it. Make sure **WebSockets** (`/ws/terminal`) are upgraded and **buffering is disabled** for SSE (`/api/events`). Example Nginx location block:

```nginx
location / {
    proxy_pass http://127.0.0.1:3737;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_buffering off;       # required for SSE (/api/events)
    proxy_read_timeout 3600s;  # keep SSE and WebSocket terminals open
}
```

> If your proxy injects an authenticated user header (after stripping any client-sent header), you can map it to `Tailscale-User-Login` and keep `REQUIRE_TAILSCALE_AUTH=true` + `ALLOWED_TAILSCALE_USERS` for allowlist enforcement.

### 3. Direct Private IP / Port Forward

Only if firewall/security-group rules restrict port `3737` strictly to your own device: edit `~/.config/opencode-studio/env` to set `HOST=0.0.0.0` (or your private interface IP) and `REQUIRE_TAILSCALE_AUTH=false`, then restart:

```bash
systemctl --user restart opencode-studio
```

> **Security note:** With `REQUIRE_TAILSCALE_AUTH=false`, OpenCode Studio does not prompt for a login. Do not bind to `0.0.0.0` on a shared network without firewall restrictions or an authenticating reverse proxy in front.

---

## Updating & Managing Services

To update to the latest version on your Linux host:

```bash
cd ~/opencode-studio
git pull
bash ~/opencode-studio/deploy/install-linux.sh
```

Useful `systemd --user` commands:

```bash
# Check status
systemctl --user status opencode-serve opencode-studio

# Restart services (e.g. after editing ~/.config/opencode-studio/env)
systemctl --user restart opencode-serve opencode-studio

# Follow live logs
journalctl --user -u opencode-studio -f
journalctl --user -u opencode-serve -f

# Check your Tailscale HTTPS URL
tailscale serve status
```

---

## Tagging Folders from Spawned Agent Sessions

Agents that spawn new OpenCode conversations (via `tools.opencode.session.create`, `subagent`, or OpenCode's `POST /api/session`) can automatically file them into sidebar folders (creating nested folders on demand if they don't exist yet):

1. **Title tag** (works with any agent/tool): prefix the session title with `[folder:Path/To/Folder]`:
   ```ts
   await tools.opencode.session.create({
     title: '[folder:Mika/ep_002] 06_packaging',
     directory: '/home/user/projects/mika',
     prompt: '...',
   });
   ```
   OpenCode Studio strips `[folder:...]` from the displayed title (`06_packaging`) and places the session under `Mika → ep_002`.
2. **OpenCode v2 `metadata`**: pass `metadata: { studioFolder: 'Mika/ep_002' }` (or `{ studioFolderId: 'fld_...' }`) to `POST /api/session`.
3. **Subagent inheritance**: child sessions spawned with `parentID` automatically inherit their parent session's folder unless tagged otherwise.

*(Auto-filing only applies when a session is first synced, so manually moving a session later is never overwritten.)*

---

## Configuration

The installer creates `~/.config/opencode-studio/env` (mode `600`). You can edit it anytime and restart the service:

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3737` | Control Plane port |
| `HOST` | `127.0.0.1` | Bind address (keep `127.0.0.1` behind Tailscale Serve) |
| `LOCAL_OPENCODE_URL` | `http://127.0.0.1:4096` | Local `opencode serve` URL |
| `LOCAL_OPENCODE_PASSWORD` | *(auto-generated)* | Password shared with local `opencode serve` |
| `REQUIRE_TAILSCALE_AUTH` | `true` *(installer)* | Require `Tailscale-User-Login` header on `/api/*` and `/ws/terminal` |
| `ALLOWED_TAILSCALE_USERS` | `""` | Optional comma-separated allowlist of Tailscale emails (blank allows anyone on your tailnet) |
| `GITHUB_TOKEN` | `""` | Optional GitHub PAT (falls back to `gh auth token` automatically) |
| `STUDIO_DATA_DIR` | `~/.local/share/opencode-studio` | Directory for SQLite DB, SSH control sockets, and encryption key |
| `VAPID_SUBJECT` | `mailto:admin@example.com` | Contact URI for iOS Web Push VAPID keys |

See [.env.example](./.env.example) for a full template.

---

## Local Development (Contributors)

If you want to hack on the UI or server locally (macOS, Linux, or Windows with Bun or Node.js `>= 22`):

```bash
bun install

# Terminal 1: Control Plane on http://127.0.0.1:3737
bun run dev:server
# (or with Node 22+: npm run dev:server:node)

# Terminal 2: Vite Dev Server on http://127.0.0.1:5173 (proxies /api and /ws to :3737)
bun run --cwd apps/web dev
```

Run checks and tests:

```bash
# Bun
bun run --cwd packages/shared typecheck
bun run --cwd apps/server typecheck
bun run --cwd apps/web typecheck
bun test apps/server/test/server.test.ts
bun run --cwd apps/web build

# Node 22+
npm run typecheck
npm test
npm run build
```

---

## Repository Structure

```text
opencode-studio/
├── apps/
│   ├── server/           # Hono Control Plane API, SQLite, SSH/PTY, GitHub, Automations, Push
│   └── web/              # React 19 + Vite + Tailwind v4 Web-GUI & iPhone PWA
├── packages/
│   └── shared/           # Shared TypeScript types and Zod schemas
├── deploy/               # Linux installer, systemd --user units, Tailscale Serve script
├── scripts/              # Icon generator + release bump, packaging, and smoke-test scripts
├── docs/                 # Release process documentation (RELEASING.md)
└── .github/              # CI, Prepare Release PR, and Release GitHub Actions workflows
```

---

## CI/CD & Releases

- **CI (`.github/workflows/ci.yml`)**: Runs on PRs and pushes to `main`, verifying typechecks, tests, builds on Node 22 & Bun, and a release tarball smoke test.
- **Prepare Release (`.github/workflows/prepare-release.yml`)**: Run from **GitHub → Actions → Prepare Release → Run workflow** to bump workspace versions and lockfiles in lockstep and open a `release/vX.Y.Z` PR.
- **Release (`.github/workflows/release.yml`)**: Merging a `release/vX.Y.Z` PR automatically runs full tests, packages and smoke-tests `opencode-studio-<tag>.tar.gz` + `SHA256SUMS.txt` + `build-info.json`, tags `vX.Y.Z`, and publishes the GitHub Release.

See [docs/RELEASING.md](./docs/RELEASING.md) for details (including installing directly from a release tarball).

---

## Troubleshooting

- **`tailscale serve` asks to enable Serve or HTTPS**: Open your [Tailscale Admin Console → DNS](https://login.tailscale.com/admin/dns) and turn on **MagicDNS** and **HTTPS Certificates**, then re-run `bash ~/opencode-studio/deploy/tailscale-serve.sh`.
- **Sessions show offline**: Check `systemctl --user status opencode-serve` and `curl -sf http://127.0.0.1:3737/api/health`.
- **iOS Web Push notifications don't appear**: Make sure you access OpenCode Studio over its `https://*.ts.net` URL and launch it from the **Home Screen** icon (not inside Safari).
- **GitHub PR badges aren't showing**: Run `gh auth status` on the Linux host (or set `GITHUB_TOKEN` in `~/.config/opencode-studio/env` and restart `opencode-studio`).

---

## License

MIT — see [LICENSE](./LICENSE).
