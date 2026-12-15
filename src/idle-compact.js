// 오래 쉬는 큰 세션을 캐시가 만료되기 전에 /compact 한다.
// 프롬프트 캐시(구독 메인 대화 TTL 1시간)가 살아 있을 때 압축하면 컨텍스트를 읽기 단가로 처리하고,
// 돌아온 첫 턴에는 요약본만 다시 쓰면 된다. 만료 뒤에 하면 전체를 다시 써야 해서 이득이 없으므로,
// 쉰 지 IDLE_MIN~IDLE_MAX 사이일 때만 보낸다(IDLE_MAX를 넘기면 건너뜀).
// 대화 기록(.jsonl)의 마지막 수정 시각을 '마지막 요청 이후 시간'으로 본다.
import { statSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { lastContextTokens, lastLimit } from './limits.js';

const RULE = /^─{10,}.*─$/;
// 빈손으로 입력을 기다리는 화면인가. 대화 본문에 속지 않도록 마지막 입력창(구분선 두 줄 사이)과 그 아래 줄만 본다.
// ❯는 질문·권한 창의 선택 커서로도 쓰여, 거기에 Enter를 보내면 선택지를 대신 고른다.
// 하단의 '↓ to manage'는 백그라운드 작업(shell·monitor·agent)이 도는 중이라는 표시.
export function readyForInput(pane) {
  const lines = pane.trimEnd().split('\n').map((l) => l.trimEnd());
  const rules = lines.flatMap((l, i) => (RULE.test(l) ? [i] : []));
  const [top, bottom] = rules.slice(-2);
  if (bottom === undefined || !lines[top + 1].startsWith('❯')) return false;
  return !/esc to interrupt|↓ to manage|esc to cancel/i.test(lines.slice(bottom + 1).join('\n'));
}

const IDLE_MIN = 50 * 60_000, IDLE_MAX = 57 * 60_000, MIN_CTX = 150_000;

export function createIdleCompactor({
  tmux, idsByTmux, projectsDir, minCtx = MIN_CTX, idleMin = IDLE_MIN, idleMax = IDLE_MAX,
  now = () => Date.now(), log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  findFile, mtimeOf = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } },
}) {
  const done = new Map();   // 세션 이름 → 압축을 보낸 시점의 기록 수정 시각(같은 유휴 구간에 한 번만)
  const find = findFile || ((id) => {
    try {
      for (const d of readdirSync(projectsDir)) { const f = join(projectsDir, d, `${id}.jsonl`); if (existsSync(f)) return f; }
    } catch { /* 없음 */ }
    return null;
  });

  const tick = async () => {
    const running = await tmux.list().catch(() => []);
    const ids = idsByTmux();
    for (const name of done.keys()) if (!running.some((s) => s.name === name)) done.delete(name);
    for (const s of running) {
      const id = ids.get(s.name); if (!id) continue;
      const file = find(id); if (!file) continue;
      const mtime = mtimeOf(file); if (!mtime) continue;
      const idle = now() - mtime;
      if (idle < idleMin || idle > idleMax) continue;
      if (done.get(s.name) === mtime) continue;
      if (lastLimit(file)) continue;   // 한도로 멈춘 세션은 limits.js가 맡는다
      const ctx = lastContextTokens(file);
      if (ctx < minCtx) continue;
      const pane = await tmux.capture(s.name).catch(() => '');
      if (!readyForInput(pane)) continue;   // 일하는 중, 백그라운드 작업 중, 또는 입력창이 아님
      done.set(s.name, mtime);
      await tmux.sendKeys(s.name, ['C-u']);   // 입력창에 쓰다 만 글이 있으면 지우고 보낸다(이어 붙는 것 방지)
      await tmux.sendText(s.name, '/compact'); await sleep(300); await tmux.sendKeys(s.name, ['Enter']);
      log(`[idle-compact] ${s.name}: ${Math.round(idle / 60_000)}분 쉼, 컨텍스트 ${Math.round(ctx / 1000)}k — 캐시 만료 전 /compact`);
    }
  };
  return { tick };
}
