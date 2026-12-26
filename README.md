# linux_agent_control

폰에서 컨테이너의 Claude Code 세션을 열고·닫고·이어하기(/resume) 하는 최소 웹 패널.
대화는 Claude 앱의 Remote Control로, 이 패널은 세션 관리만 한다.

## 컨테이너에 설치 (한 번)
1. `scripts/install.sh` (tmux는 미리 필요) → `claude`로 로그인 한 번.
2. `PANEL_TOKEN=<긴 비밀> PANEL_HOST=<Tailscale IP> scripts/start-panel.sh`
   - `PANEL_HOST` 기본값은 `127.0.0.1`(밖에서 안 보임). 폰에서 쓰려면 Tailscale IP로 바인딩.
3. 폰 브라우저에서 `http://<Tailscale IP>:8787` → 토큰 입력.

## 인증
- 기본: `PANEL_TOKEN`(토큰 입력). 외부 서비스에 의존하지 않는다.
- 선택: 다른 서비스가 서명한 링크로 로그인시키려면 `PANEL_LINK_KEY`(서명 키), `PANEL_AUTH_URL`(인증을 시작하는 주소), `PANEL_AUTH_LABEL`(버튼 글자, 기본 "링크로 인증하기")을 설정한다. 설정하지 않으면 이 기능은 꺼져 있다.

## Claude 계정 전환
패널 맨 위 계정 칸에서 현재 계정(이메일·플랜)을 보고 로그아웃·로그인할 수 있다. 로그인은 `claude auth login`을 전용 tmux 세션(`cc-authlogin`)에서 돌려, 패널에 뜬 링크를 폰에서 열어 허용한 뒤 나온 코드를 붙여넣으면 끝난다. 로그아웃하면 실행 중인 세션도 계정을 잃어 멈춘다.

## 비슷한 프로젝트와 차이
[purplemux](https://github.com/9018/purplemux)·[Agentboard](https://github.com/gbasin/agentboard)·[Codeman](https://github.com/Ark0N/Codeman)·[CloudCLI UI](https://github.com/siteboon/claudecodeui) 등은 웹에서 터미널·대화 화면을 직접 보여 준다.
이 패널은 화면을 만들지 않고 `claude --remote-control`로 세션을 띄워 **대화는 Claude 앱**에서 하고, 패널은 열기·닫기·이어하기(폴더별 이전 세션 목록)만 맡는다. 그래서 작고 의존성이 없다.

## 동작
- 새 세션 = tmux 세션 `cc-*` 하나 = `claude --remote-control` 하나.
- 이전 세션 = `~/.claude/projects/*/*.jsonl`. [이어하기]는 그 세션의 폴더에서 `claude --resume <id>`.
- 폴더 고르기: [새 세션]을 누르면 최근 폴더, 이름 검색(홈 아래 4단계), 경로 직접 입력, 둘러보기, 새 폴더 만들기가 한 창에 있다. 아래에 보이는 폴더에서 시작한다.
- 닫기 = `tmux kill-session` 뒤 claude가 완전히 끝날 때까지(최대 6초) 기다린다. 쉬는 세션은 묻지 않고 닫고 [다시 열기]를 보여 주며, 작업 중이면 먼저 묻는다.
- 이어하기를 막는 기준은 "살아 있는 claude가 그 세션을 쓰는가"이다(`~/.claude/sessions/<pid>.json`과 실행 인자). 대화 기록의 수정 시각으로 판단하지 않는다 — claude는 꺼질 때도 기록을 써서, 닫은 직후 45초 동안 다시 열 수 없던 원인이었다.
- 열자마자 claude가 꺼지면 성공으로 표시하지 않고 창에 남은 글을 이유로 보여 준다.
- 새 폴더 신뢰 확인창은 자동으로 [신뢰함]을 보낸다(2초마다 확인). 끄려면 `PANEL_AUTOTRUST=0` — 그러면 화면의 [신뢰하고 시작] 버튼으로 직접 누른다.
- 세션마다 cgroup 메모리 상한(기본 8G, `PANEL_SESSION_MEM_MAX`, `0`이면 끔). 넘으면 그 세션 안의 가장 큰 프로그램만 죽고 다른 세션·패널은 산다. 유닛에 `Delegate=memory pids`·`OOMPolicy=continue`가 필요하다 — `deploy/systemd/`를 `scripts/install-systemd.sh`로 설치(패널은 재시작하지 않음, Delegate는 다음 재시작부터). 세션마다 프로세스(스레드) 수 상한도 건다(기본 2000, `PANEL_SESSION_PIDS_MAX`, `0`이면 끔) — chromium 고아가 쌓여 유닛 TasksMax(당시 1500, 지금 8000)를 채우던 사고(2026-12-13) 방지.
- 5시간·주간 사용량 한도로 멈춘 세션은 한도가 풀린 2분 뒤 이어하라는 말을 자동으로 보낸다(대화 기록의 마지막이 한도 오류인 세션만, 30초마다 확인). 작업 중에 끊긴 것이므로 컨텍스트가 커도 `/compact` 없이 바로 이어가며, 한도 상태인 세션은 아래의 쉬는 세션 압축에서도 빠진다. 끄려면 `PANEL_AUTOCONTINUE=0`.
- 쉬는 큰 세션은 캐시 만료 전에 압축한다: 대화 기록이 50~57분 동안 안 바뀌었고 컨텍스트가 150k 이상이면 `/compact`를 보낸다(1분마다 확인, 구독 메인 대화 캐시 TTL 1시간 전제 — 만료 뒤에 압축하면 이득이 없어 57분 넘으면 건너뜀). Claude Code 내장 `idleCompaction`은 발동 시점을 보장 못 해 `settings.json`에서 꺼 둔다. 보내기 전에 Ctrl+U로 입력줄을 지운다(쓰다 만 글이 있으면 사라짐). 끄려면 `PANEL_IDLECOMPACT=0`.
- 자동 재부팅: 반영할 업데이트(`/var/run/reboot-required` 또는 패널 `src/` 변경)가 있고, 모든 claude(패널 밖에서 띄운 것 포함)가 idle인 채 1시간 동안 세션·대화 기록·코드에 변화가 없으면 `sudo -n systemctl reboot`. 작업 중·질문이나 권한 확인 대기·백그라운드 작업이 있으면 하지 않는다. 6시간 안에 두 번 하지 않는다. 패키지는 설치하지 않는다. 패널 밖의 세션은 자동으로 되살아나지 않는다(대화 기록은 남는다). 진행 상황은 패널 로그 `[auto-reboot]`. 끄려면 `PANEL_AUTOREBOOT=0`.
- 이전 세션마다 ⋯ 메뉴: 고정(맨 위)·이름 바꾸기·숨기기. 제목·폴더 검색, 시간순/폴더별 보기. 30개씩 불러오고 [더보기]로 이어 읽는다. 말 한 번 없이 끈 빈 세션은 목록에서 뺀다(기록 파일은 그대로). 이 설정은 `~/.panel-meta.json`(`PANEL_META`)에 따로 저장한다.
- Claude Code는 `cleanupPeriodDays`(기본 30일, 공식 문서로 재확인 필요)보다 오래된 대화 기록을 지운다. 패널은 목록을 조회할 때마다 기록이 사라진 세션의 고정·이름·숨김 설정도 같이 지운다.

## 개발
`npm test` (의존성 없음, Node 20+).
