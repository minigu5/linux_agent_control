# 폰용 Claude Code 세션 패널 — 설계

## 목적 / 이유
외부 PC의 docker 컨테이너에서 Claude Code를 Remote Control(RC)로 쓴다. RC는 대화는 되지만
세션 새로 열기·닫기·/resume은 터미널에서 해야 해서 컴퓨터에 접속해야 한다. 폰만으로 이 세 가지를 하게 한다.

## 목표
- 폰에서 세션 목록 보기 (실행 중 + 과거 세션)
- 새 세션 열기 (작업 폴더 선택)
- 세션 닫기
- 과거 세션 /resume
- 열린 세션은 Claude 앱 RC에 나타나 거기서 대화 (대화 UI는 만들지 않음)

## 비목표
- 대화·터미널 화면 대행, 다중 사용자, 컨테이너 생성(server_connection이 이미 담당), 화려한 UI

## 구성 (A안)
컨테이너 안 관리 데몬 1개 + 정적 웹페이지 1장.
- 데몬: Node, 의존성 없음(내장 http만). 세션 = tmux 세션 하나 = `claude` 프로세스 하나(RC 켠 상태).
  - 목록: `tmux ls`(실행 중) + `~/.claude/projects/*/*.jsonl`(과거, 마지막 수정순·첫 사용자 메시지로 제목)
  - 새 세션: tmux new-session -d -s <이름> -c <폴더> 'claude ...RC 켜기'
  - resume: 같은 방식으로 `claude --resume <id>`
  - 닫기: tmux kill-session
- 웹: 단일 index.html, 바닐라 JS, 큰 버튼 몇 개. 목록 / [새 세션] / 항목별 [닫기]·[이어하기]. 프레임워크·빌드 없음.
- 접속: Tailscale 주소에만 바인딩(공개 포트 없음) + 고정 토큰(환경변수) 필수.

## 대안과 선택
- A 웹 패널(선택) / B 메신저 봇 / C 폰 SSH+tmux. A가 가장 단순하고 입구를 나중에 B로 추가 가능.

## 제약
- 컨테이너에 tmux, node, claude 필요. Dockerfile에 이 레포의 설치 스크립트 추가.
- 세션 닫기는 프로세스 종료이므로 확인 버튼 한 번.

## 빌더 판단 / 미확인
- RC를 켠 채 claude를 띄우는 정확한 명령(`claude --remote-control`, `claude remote-control --spawn session` 등)은
  컨테이너에서 실측해 정한다. 이게 이 프로젝트의 가장 큰 위험이므로 첫 작업은 이것 검증.
- 컨테이너 재시작 시 세션 복구는 1차에서 제외(목록에서 이어하기로 수동 복구).
