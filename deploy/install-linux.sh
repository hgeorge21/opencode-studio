#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$HOME/opencode-studio"
USE_TAILSCALE="auto"

for arg in "$@"; do
  case "$arg" in
    --no-tailscale)
      USE_TAILSCALE="false"
      ;;
    --tailscale)
      USE_TAILSCALE="true"
      ;;
    -h|--help)
      echo "Usage: bash deploy/install-linux.sh [REPO_DIR] [--no-tailscale]"
      exit 0
      ;;
    *)
      REPO_DIR="$arg"
      ;;
  esac
done

if [ "$USE_TAILSCALE" = "auto" ]; then
  if command -v tailscale >/dev/null 2>&1; then
    USE_TAILSCALE="true"
  else
    USE_TAILSCALE="false"
  fi
fi

echo "==> 1. Checking Bun & OpenCode..."
command -v bun >/dev/null 2>&1 || {
  echo "Installing Bun..."
  curl -fsSL https://bun.sh/install | bash
  export PATH="$HOME/.bun/bin:$PATH"
}

command -v opencode >/dev/null 2>&1 || {
  echo "Installing OpenCode..."
  curl -fsSL https://opencode.ai/install | bash
  export PATH="$HOME/.opencode/bin:$PATH"
}

echo "==> 2. Installing dependencies & building Web PWA..."
cd "$REPO_DIR"
bun install
bun run --cwd apps/web build

echo "==> 3. Configuring ~/.config/opencode-studio/env..."
mkdir -p "$HOME/.config/opencode-studio"
if [ ! -f "$HOME/.config/opencode-studio/env" ]; then
  PW=$(openssl rand -base64 24 | tr -dc 'A-Za-z0-9' | head -c 32)
  cat > "$HOME/.config/opencode-studio/env" <<EOF
PORT=3737
HOST=127.0.0.1
LOCAL_OPENCODE_URL=http://127.0.0.1:4096
OPENCODE_SERVER_USERNAME=opencode
OPENCODE_SERVER_PASSWORD=$PW
LOCAL_OPENCODE_PASSWORD=$PW
REQUIRE_TAILSCALE_AUTH=$USE_TAILSCALE
EOF
  chmod 600 "$HOME/.config/opencode-studio/env"
fi

echo "==> 4. Installing systemd --user services..."
mkdir -p "$HOME/.config/systemd/user"
BUN_BIN="$(command -v bun || echo "$HOME/.bun/bin/bun")"
OPENCODE_BIN="$(command -v opencode || echo "$HOME/.opencode/bin/opencode")"
echo "    Using bun:      $BUN_BIN"
echo "    Using opencode: $OPENCODE_BIN"

sed "s|%h/.opencode/bin/opencode|$OPENCODE_BIN|g" \
  "$REPO_DIR/deploy/opencode-serve.service" \
  > "$HOME/.config/systemd/user/opencode-serve.service"

sed -e "s|%h/.bun/bin/bun|$BUN_BIN|g" \
    -e "s|%h/opencode-studio|$REPO_DIR|g" \
  "$REPO_DIR/deploy/opencode-studio.service" \
  > "$HOME/.config/systemd/user/opencode-studio.service"

systemctl --user daemon-reload
systemctl --user enable opencode-serve.service opencode-studio.service
systemctl --user restart opencode-serve.service opencode-studio.service
loginctl enable-linger "$USER" || true

sleep 2
echo "==> Verifying local OpenCode & Control Plane..."
set -a; source "$HOME/.config/opencode-studio/env"; set +a
curl -sf -u "opencode:$LOCAL_OPENCODE_PASSWORD" http://127.0.0.1:4096/api/info && echo " (opencode v2 OK)" || echo "WARN: opencode-serve did not respond on :4096/api/info (check: journalctl --user -u opencode-serve -n 30)"
curl -sf http://127.0.0.1:3737/api/health && echo " (studio OK)" || echo "WARN: opencode-studio did not respond on :3737 (check: journalctl --user -u opencode-studio -n 30)"

if [ "$USE_TAILSCALE" = "true" ]; then
  echo "==> 5. Enabling Tailscale Serve HTTPS..."
  bash "$REPO_DIR/deploy/tailscale-serve.sh"
  echo ""
  echo "Done! Next steps:"
  echo "  1) Connect your AI provider inside OpenCode: run 'opencode' -> /connect"
  echo "  2) Ensure GitHub CLI is logged in: 'gh auth status'"
  echo "  3) Open your https://<host>.<tailnet>.ts.net URL on PC or iPhone Safari -> Share -> Add to Home Screen"
else
  echo "==> 5. Skipping Tailscale Serve (--no-tailscale or tailscale not installed)."
  echo ""
  echo "Done! Next steps (Without Tailscale):"
  echo "  1) Connect your AI provider inside OpenCode: run 'opencode' -> /connect"
  echo "  2) Ensure GitHub CLI is logged in: 'gh auth status'"
  echo "  3) Access from your laptop via SSH port forwarding:"
  echo "       ssh -L 3737:127.0.0.1:3737 <user>@<your-linux-host>"
  echo "     Then open http://127.0.0.1:3737 in your browser."
  echo "     (Or put an HTTPS reverse proxy with auth in front of http://127.0.0.1:3737.)"
fi
