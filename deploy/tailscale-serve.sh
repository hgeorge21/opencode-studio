#!/usr/bin/env bash
set -euo pipefail

# Exposes OpenCode Studio privately over your Tailnet with automatic Let's Encrypt HTTPS
# Required for iPhone PWA installation + iOS 16.4+ Web Push notifications.
tailscale serve --bg http://127.0.0.1:3737
tailscale serve status
echo ""
echo "Open the https://<your-host>.<your-tailnet>.ts.net URL above on your PC or iPhone Safari!"
