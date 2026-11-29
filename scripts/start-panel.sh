#!/usr/bin/env bash
# 사용: PANEL_TOKEN=비밀 [PANEL_HOST=<tailscale ip>] [PANEL_PORT=8787] scripts/start-panel.sh
set -euo pipefail
: "${PANEL_TOKEN:?PANEL_TOKEN 환경변수가 필요합니다}"
export PATH="$HOME/.local/node/bin:$HOME/.local/npm/bin:$PATH"
cd "$(dirname "$0")/.."
exec node src/server.js
