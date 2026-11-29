# linux_agent_control

폰에서 컨테이너의 Claude Code 세션을 열고·닫고·이어하기(/resume) 하는 최소 웹 패널.
대화는 Claude 앱의 Remote Control로, 이 패널은 세션 관리만 한다.

## 컨테이너에 설치 (한 번)
1. `scripts/install.sh` (tmux는 미리 필요) → `claude`로 로그인 한 번.
2. `PANEL_TOKEN=<긴 비밀> PANEL_HOST=<Tailscale IP> scripts/start-panel.sh`
   - `PANEL_HOST` 기본값은 `127.0.0.1`(밖에서 안 보임). 폰에서 쓰려면 Tailscale IP로 바인딩.
3. 폰 브라우저에서 `http://<Tailscale IP>:8787` → 토큰 입력.

## 동작
- 새 세션 = tmux 세션 `cc-*` 하나 = `claude --remote-control` 하나.
- 이전 세션 = `~/.claude/projects/*/*.jsonl`. [이어하기]는 그 세션의 폴더에서 `claude --resume <id>`.
- 닫기 = `tmux kill-session`.

## 개발
`npm test` (의존성 없음, Node 20+).
