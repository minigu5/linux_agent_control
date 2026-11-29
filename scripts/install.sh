#!/usr/bin/env bash
# 컨테이너에 패널 실행에 필요한 것(tmux, node, claude)을 홈 디렉터리 기준으로 설치. sudo 불필요(tmux 제외).
set -euo pipefail
command -v tmux >/dev/null || { echo "tmux가 없습니다: sudo apt-get install -y tmux"; exit 1; }
if ! command -v node >/dev/null; then
  V=v22.11.0
  curl -fsSL "https://nodejs.org/dist/$V/node-$V-linux-x64.tar.gz" | tar -xz -C "$HOME/.local"
  ln -sfn "$HOME/.local/node-$V-linux-x64" "$HOME/.local/node"
fi
export PATH="$HOME/.local/node/bin:$HOME/.local/npm/bin:$PATH"
npm config set prefix "$HOME/.local/npm"
command -v claude >/dev/null || npm i -g @anthropic-ai/claude-code
echo "완료. 한 번 로그인: claude   그 다음: PANEL_TOKEN=... scripts/start-panel.sh"
