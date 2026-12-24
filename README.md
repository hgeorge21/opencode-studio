# OpenCode Studio

A self-hosted **Web-GUI** and **iPhone PWA** for **OpenCode**, designed for always-on deployment on a **Linux server** (Bun + `systemd --user` + Tailscale Serve) with **Google AI Ultra** / Gemini support, **GitHub PR/Issue linking**, **color-coded nested session folders**, **PC-only drag-and-drop split panels**, **remote SSH hosts**, **24/7 automations**, and **multi-host plugin management**.

## Features

- **Google AI Ultra & Gemini Support**: Connects to OpenCode's native `Google AI Ultra plan` provider (`/connect`) as well as standard API-key providers, displaying model selection and privacy-tier indicators per session.
- **Color-Coded Nested Folders**: Unlimited folder/subfolder nesting with curated colors, vertical colored tree rails, smart views (*Running*, *Approvals*, *Pinned*, *PRs*, *Archived*), drag-and-drop organization on desktop, and a touch-friendly sheet on iPhone.
- **PC Web Only: Drag-and-Drop Split Panels**: Powered by `dockview-react` (strictly gated to `pointer: fine` & `>= 1024px` and lazily code-split so iPhone stays fast). Drag sessions from the sidebar onto any pane edge to split side-by-side with live Diffs, `xterm.js` SSH terminals, and the GitHub PR Inspector, and save named layouts to SQLite.
- **GitHub PR & Issue Linking**: Auto-detects open PRs and closing issues from your session's git branch (on local or remote SSH hosts), supports linking multiple PRs/Issues per session, shows live CI/review badges, and offers 1-click *Inject Context* and *Address Review Comments* actions.
- **Remote SSH Hosts**: Imports `~/.ssh/config` and Tailscale peers (`tailscale status --json`), connects via multiplexed OpenSSH (`ControlMaster`), bootstraps/attaches headless `opencode serve` on remote `127.0.0.1`, forwards ports securely over `-L` tunnels, and provides an interactive SSH terminal + remote workspace browser.
- **24/7 Automations & iOS Shortcuts**: Timezone-aware cron schedules, manual triggers, and authenticated webhook URLs (for iPhone Shortcuts / Siri) that spin up OpenCode sessions inside designated colored folders and send iPhone Web Push notifications.
- **Multi-Host Plugin Manager**: Manage npm, Git, and local `.opencode/plugins/` across your local server and connected SSH hosts with a validated `opencode.jsonc` editor and automatic `.bak` backups.
- **iPhone PWA**: Standalone full-screen iOS shell with Dynamic Island / Home Indicator safe-area handling, `visualViewport` keyboard anchoring, `visibilitychange` SSE catch-up reconnect, and iOS 16.4+ Web Push notifications for tool approvals.

## Local Development (Windows / macOS / Linux)

```bash
npm install
# Terminal 1: Control Plane (uses built-in node:sqlite on Node 22+, or bun:sqlite on Bun)
npm run dev:server:node
# Terminal 2: Vite Frontend + PWA
npm run dev:web
```

Run tests and full build:

```bash
npm test
npm run typecheck
npm run build
```

## Deploying to an Always-On Linux Host (Bun + Tailscale)

1. Clone this repository on your Linux host at `~/opencode-studio`.
2. Run the bootstrap script:
   ```bash
   bash ~/opencode-studio/deploy/install-linux.sh
   ```
3. Authenticate your **Google AI Ultra** subscription (or preferred provider) inside OpenCode on the host:
   ```bash
   opencode
   # Inside OpenCode, run: /connect -> Google AI Ultra plan
   ```
4. Open `https://<your-host>.<your-tailnet>.ts.net` on your PC browser for split panels, or on iPhone Safari (tap **Share → Add to Home Screen**, then enable Web Push in **More → Settings**).

## CI/CD & Releases

- **CI** (`.github/workflows/ci.yml`) runs on pull requests and pushes to `main`, verifying typechecks, tests, and builds on both Node 22 (`node:sqlite`) and Bun (`bun:sqlite`), plus a release tarball smoke test.
- **Prepare Release** (`.github/workflows/prepare-release.yml`) is a one-click `workflow_dispatch` action that bumps all workspace manifests and lockfiles in lockstep and opens a `release/vX.Y.Z` PR against `main`.
- **Release** (`.github/workflows/release.yml`) runs automatically when a `release/vX.Y.Z` PR is merged into `main` (and also supports `workflow_dispatch` or pushing a `v*` tag). It validates versions, runs full Node + Bun tests, packages and smoke-tests `opencode-studio-<tag>.tar.gz` + `SHA256SUMS.txt` + `build-info.json`, creates the `vX.Y.Z` tag, and publishes the GitHub Release.
- See [docs/RELEASING.md](./docs/RELEASING.md) for the full release checklist and tarball install instructions.

## License

MIT — see [LICENSE](./LICENSE).
