# 세션 패널 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 폰에서 컨테이너 Claude Code 세션 목록 보기·새 세션·닫기·resume을 하는 최소 웹 패널.

**Architecture:** 컨테이너 안 Node 데몬(내장 http만)이 tmux로 `claude`(RC 켠 상태)를 띄우고 죽인다. 과거 세션은 `~/.claude/projects/*/*.jsonl`에서 읽는다. 정적 index.html 한 장이 JSON API를 호출한다.

**Tech Stack:** Node 20+ (ESM, `node:test`, 외부 의존성 0), tmux, vanilla JS.

**Spec:** docs/superpowers/specs/2026-11-29-session-panel-design.md

## Global Constraints

- 의존성 0: `package.json`에 dependencies 없음. 프레임워크·빌드 단계 없음.
- UI는 `public/index.html` 한 파일, 큰 버튼, 목록/새 세션/닫기/이어하기 외 기능 없음.
- 모든 API는 `Authorization: Bearer <PANEL_TOKEN>` 필수. `PANEL_TOKEN` 없으면 서버 기동 거부.
- 바인딩 주소는 `PANEL_HOST`(기본 `127.0.0.1`), 포트 `PANEL_PORT`(기본 8787). 공개 바인딩 기본값 금지.
- tmux 세션 이름 접두사 `cc-`. 패널은 `cc-` 세션만 목록·종료 대상으로 삼는다.
- 사용자 대상 문구는 한국어.
- 닫기는 UI에서 확인 한 번(`confirm`) 거친다.

## Review Focus

1. 작업 폴더에 `../`, 공백, 따옴표, `;` 포함 → 셸 주입 없이 거부 또는 안전 처리 (tmux 인자는 배열로 전달, 셸 미경유).
2. 세션 id/이름에 이상한 문자 → 정규식 `^[A-Za-z0-9-]+$`만 허용.
3. 토큰 없음/틀림 → 401, 타이밍 안전 비교.
4. jsonl이 비었거나 깨진 줄, 첫 사용자 메시지 없음 → 목록에서 죽지 않고 제목 "(제목 없음)".
5. tmux가 없거나 서버 안 떠 있음(`no server running`) → 빈 목록, 500 아님.

---

### Task 1: 테스트 컨테이너 + RC 실행 명령 실측

**Files:**
- Create: `docker/Dockerfile.test`, `docker/test-up.sh`, `src/config.js`, `docs/rc-command-notes.md`

**Interfaces:**
- Produces: `src/config.js`가 `export const CLAUDE_NEW = (name) => string[]`, `export const CLAUDE_RESUME = (id) => string[]` (claude 실행 argv 배열, 첫 원소 `claude`) 를 내보낸다. 이후 task가 사용.

- [ ] **Step 1:** `docker/Dockerfile.test`: `ubuntu:22.04` + tmux, curl, Node 20, `@anthropic-ai/claude-code` 전역 설치. `docker/test-up.sh`는 이미지 빌드 후 `-v $PWD:/app -v claude-home:/root/.claude` 로 상시 컨테이너 `cc-test` 기동.
- [ ] **Step 2:** 실행: `bash docker/test-up.sh && docker exec cc-test claude --version` — 버전 출력되면 통과.
- [ ] **Step 3 (사용자 필요):** 사용자가 `! docker exec -it cc-test claude` 로 로그인 한 번.
- [ ] **Step 4:** 컨테이너에서 후보를 실측: `tmux new -d -s t1 'claude --remote-control'`(혹은 `claude remote-control --spawn session`) 후 `tmux capture-pane -p -t t1`로 RC URL/연결 표시와 폰 앱 노출 여부 확인. 되는 명령과 `--resume <id>` 결합 방식을 `docs/rc-command-notes.md`에 기록.
- [ ] **Step 5:** 확정 명령을 `src/config.js`에 반영. 커밋 `feat: test container and RC command`.

### Task 2: tmux 래퍼

**Files:** Create `src/tmux.js`; Test `test/tmux.test.js`

**Interfaces:**
- Consumes: 없음 (`node:child_process`의 `execFile`, 테스트에서는 주입 가능한 `run` 함수)
- Produces: `createTmux(run = execFileRun) => { list(): Promise<{name:string, cwd:string, created:number}[]>, start(name:string, cwd:string, argv:string[]): Promise<void>, kill(name:string): Promise<void> }`. `list`는 `cc-` 접두사만 반환. `start`/`kill`은 이름 검증 실패 시 `Error('bad name')`.

- [ ] **Step 1:** 테스트(가짜 `run`): `no server running` stderr → `list()`가 `[]`; `cc-a`, `other` 출력 중 `cc-a`만 반환; `start('cc-x', '/tmp', ['claude'])`이 `['tmux','new-session','-d','-s','cc-x','-c','/tmp','claude']`로 호출(셸 문자열 아님); `kill('x;rm')` → `bad name` reject; 접두사 없는 `kill('other')`도 reject.
- [ ] **Step 2:** `node --test test/tmux.test.js` → FAIL.
- [ ] **Step 3:** 구현. `list`는 `tmux list-sessions -F '#{session_name}|#{session_path}|#{session_created}'`.
- [ ] **Step 4:** 테스트 PASS 확인, 커밋.

### Task 3: 과거 세션 읽기

**Files:** Create `src/history.js`; Test `test/history.test.js`

**Interfaces:**
- Produces: `listPast(projectsDir:string, limit=30) => Promise<{id:string, cwd:string, title:string, mtime:number}[]>` mtime 내림차순. `id`는 jsonl 파일명(확장자 제외), `cwd`는 줄 안의 `cwd` 필드, `title`은 첫 `type:"user"` 메시지 텍스트의 앞 60자.

- [ ] **Step 1:** 임시 폴더에 jsonl 3개(정상 / 빈 파일 / 깨진 줄 포함) 만드는 테스트: 정상은 제목·cwd 추출, 빈 파일은 `(제목 없음)`, 깨진 줄은 건너뛰고 크래시 없음, 없는 디렉터리는 `[]`, 최신순 정렬, `limit` 적용.
- [ ] **Step 2:** FAIL 확인 → 구현(파일은 앞 64KB만 읽어 첫 user 줄을 찾는다) → PASS, 커밋.

### Task 4: HTTP 서버 + API

**Files:** Create `src/server.js`; Test `test/server.test.js`

**Interfaces:**
- Consumes: Task 2 `createTmux`, Task 3 `listPast`, Task 1 `CLAUDE_NEW`/`CLAUDE_RESUME`
- Produces: `createServer({token, tmux, listPast, claudeNew, claudeResume, home}) => http.Server`. 라우트(JSON):
  - `GET /api/sessions` → `{running:[{name,cwd}], past:[{id,cwd,title,mtime}]}`
  - `POST /api/sessions` body `{cwd}` → `{name}` (이름 `cc-<epoch36>`)
  - `POST /api/sessions/resume` body `{id}` → `{name}`
  - `POST /api/sessions/close` body `{name}` → `{ok:true}`
  - `GET /` → `public/index.html` (토큰 불필요, 데이터 없음)
- 에러: 401 인증, 400 잘못된 입력(cwd는 절대경로·실존 디렉터리만), 그 외 500 `{error}`.

- [ ] **Step 1:** 가짜 tmux/listPast로 테스트: 토큰 없음·틀림 401; 정상 목록; `cwd:'../x'`·존재하지 않는 경로 400; `id:'a;b'` 400; close가 tmux.kill 호출; `GET /`은 200.
- [ ] **Step 2:** FAIL → 구현(`crypto.timingSafeEqual`) → PASS, 커밋.

### Task 5: 웹 UI

**Files:** Create `public/index.html`

- [ ] **Step 1:** 단일 파일, 모바일 viewport, 토큰 입력칸(localStorage 저장, 실패해도 동작). 구성: 상단 [새 세션] + 폴더 입력(기본 `/root` 또는 마지막 값); "실행 중" 목록(항목별 [닫기] → `confirm('닫을까요?')`); "이전 세션" 목록(항목별 [이어하기]). 5초 폴링 새로고침. 오류는 상단에 한국어 한 줄.
- [ ] **Step 2:** 서버를 컨테이너에서 띄워 `curl -H "Authorization: Bearer t" localhost:8787/api/sessions`로 JSON 확인, `docker exec`로 호스트 브라우저에서 `localhost:8787` 열어 화면 확인(포트 매핑 `-p 8787:8787`을 `test-up.sh`에 포함).
- [ ] **Step 3:** 커밋.

### Task 6: 컨테이너 통합 검증 + 설치 스크립트

**Files:** Create `scripts/install.sh`, `scripts/start-panel.sh`, `README.md`

- [ ] **Step 1:** `install.sh`: tmux·node 설치 확인 후 설치(apt), `start-panel.sh`: `PANEL_TOKEN` 필수 검사 후 `node src/server.js`. README에 server_connection Dockerfile에 넣을 줄과 Tailscale 바인딩(`PANEL_HOST=<tailscale ip>`) 설명.
- [ ] **Step 2:** 테스트 컨테이너에서 종단 확인: API로 새 세션 → `tmux ls`에 `cc-*` 존재 → 폰/Claude 앱(또는 claude.ai/code)에 세션 노출 확인(사용자 확인) → close → `tmux ls`에서 사라짐 → resume으로 같은 id 복귀.
- [ ] **Step 3:** `npm test`(= `node --test`) 전체 PASS 확인, 커밋.

---

**Self-review:** 스펙 목표(목록/새/닫기/resume/RC 노출/Tailscale+토큰)는 Task 1–6에 대응. 컨테이너 재시작 복구는 스펙대로 제외. 타입·이름은 Task 간 일치(`createTmux`, `listPast`, `CLAUDE_NEW/RESUME`).
