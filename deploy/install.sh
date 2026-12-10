#!/usr/bin/env bash
# Install pi-telegram as a systemd user service on this host.
# Idempotent: safe to re-run after pulling changes.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
unit="$unit_dir/pi-telegram.service"

command -v node >/dev/null || { echo "node not found on PATH" >&2; exit 1; }
node_bin="$(command -v node)"

[[ -f "$repo/.env" ]] || { echo "missing $repo/.env — copy .env.example and fill it" >&2; exit 1; }

echo "==> building"
cd "$repo"
npm ci --no-audit --no-fund
npm run build

echo "==> workspace"
workspace="$(sed -n 's/^AGENT_WORKSPACE=//p' "$repo/.env" | tail -1)"
workspace="${workspace:-$HOME/agent-workspace}"
mkdir -p "$workspace" "$HOME/.pi-telegram"
echo "    $workspace"

echo "==> unit"
mkdir -p "$unit_dir"
sed -e "s|__NODE__|$node_bin|" -e "s|__REPO__|$repo|" \
  "$repo/deploy/pi-telegram.service" > "$unit"

systemctl --user daemon-reload
systemctl --user enable --now pi-telegram.service
systemctl --user --no-pager status pi-telegram.service | head -12

cat <<EOF

==> done
logs:    journalctl --user -u pi-telegram -f
restart: systemctl --user restart pi-telegram
survive logout (once): loginctl enable-linger \$USER
EOF
