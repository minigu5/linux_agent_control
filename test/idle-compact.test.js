import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIdleCompactor } from '../src/idle-compact.js';

const MIN = 60_000;
// 입력창: 구분선 두 줄 사이의 ❯ (아래는 화면 하단 줄)
const R = '─'.repeat(40);
const box = (footer = '  ⏵⏵ bypass permissions on (shift+tab to cycle)', title = R) => `● 끝났습니다\n${title}\n❯ \n${R}\n${footer}\n`;

const usage = (n) => JSON.stringify({ type: 'assistant', uuid: 'u', timestamp: '2026-12-14T00:00:00Z', message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 10, cache_read_input_tokens: n, cache_creation_input_tokens: 0 } } }) + '\n';

function setup({ ctx = 150_000, pane = box(), mtime = 1_000_000, content } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'idle-'));
  const f = join(dir, 'S.jsonl'); writeFileSync(f, content ?? usage(ctx));
  const sent = [], clock = { t: mtime };
  const tmux = {
    list: async () => [{ name: 'cc-a' }], capture: async () => pane,
    sendText: async (_n, t) => sent.push(t), sendKeys: async (_n, k) => sent.push(k.join('+')),
  };
  const c = createIdleCompactor({ tmux, idsByTmux: () => new Map([['cc-a', 'S']]), findFile: () => f, mtimeOf: () => mtime,
    now: () => clock.t, log: () => {}, sleep: async () => {} });
  return { c, sent, clock, mtime };
}

test('50~57분 쉰 큰 세션이면 /compact를 한 번만 보낸다', async () => {
  const { c, sent, clock, mtime } = setup();
  clock.t = mtime + 49 * MIN; await c.tick(); assert.deepEqual(sent, []);
  clock.t = mtime + 51 * MIN; await c.tick(); assert.deepEqual(sent, ['C-u', '/compact', 'Enter']);
  clock.t = mtime + 52 * MIN; await c.tick(); assert.equal(sent.length, 3);   // 같은 유휴 구간엔 다시 안 보냄
});

test('57분을 넘기면 캐시가 곧 만료라 건너뛴다', async () => {
  const { c, sent, clock, mtime } = setup();
  clock.t = mtime + 58 * MIN; await c.tick(); assert.deepEqual(sent, []);
});

test('컨텍스트가 100k 미만이면 건너뛴다', async () => {
  const { c, sent, clock, mtime } = setup({ ctx: 60_000 });
  clock.t = mtime + 51 * MIN; await c.tick(); assert.deepEqual(sent, []);
});

test('일하는 중이거나 입력창이 아니면 건너뛴다', async () => {
  for (const pane of [box('  ⏵⏵ bypass permissions on · esc to interrupt'), 'no prompt here\n']) {
    const { c, sent, clock, mtime } = setup({ pane });
    clock.t = mtime + 51 * MIN; await c.tick(); assert.deepEqual(sent, []);
  }
});

test('한도로 멈춘 세션은 건드리지 않는다', async () => {
  const limit = JSON.stringify({ type: 'assistant', uuid: 'L', timestamp: '2026-12-14T00:00:00Z', error: 'rate_limit', isApiErrorMessage: true, message: { content: [{ type: 'text', text: 'resets 3am (UTC)' }] } }) + '\n';
  const { c, sent, clock, mtime } = setup({ content: usage(150_000) + limit });
  clock.t = mtime + 51 * MIN; await c.tick(); assert.deepEqual(sent, []);
});

// 아래 화면들은 Claude Code 2.1.345에서 떠 본 모양
test('백그라운드 작업(shell·monitor·agent)이 도는 동안에는 보내지 않는다', async () => {
  for (const footer of ['  ⏸ manual mode on · 1 shell · ↓ to manage', '  ⏸ manual mode on · 1 shell, 1 monitor · ↓ to manage',
    '  ⏸ manual mode on · 1 shell · /tasks to see subagents · ↓ to manage']) {
    const { c, sent, clock, mtime } = setup({ pane: box(footer) });
    clock.t = mtime + 51 * MIN; await c.tick(); assert.deepEqual(sent, [], footer);
  }
});

test('질문·권한·확인 창의 선택 커서 ❯는 입력창이 아니다', async () => {
  for (const pane of [
    `❯ 물어봐\n${R}\n  Ask · A 또는 B\n  ❯ 1. A\n    2. B\n  ↑/↓ to navigate · enter to select · esc to cancel\n`,
    `${R}\n Security guide\n ❯ No, exit\n   Yes, I trust this folder\n enter to confirm · esc to cancel\n`,
    `${R}\n❯ 1. A\n${R}\n  4. Chat about this\n  enter to select · esc to cancel\n`,
  ]) {
    const { c, sent, clock, mtime } = setup({ pane });
    clock.t = mtime + 51 * MIN; await c.tick(); assert.deepEqual(sent, [], pane);
  }
});

test('구분선에 제목이 붙은 입력창도 알아보고, 대화 본문의 문구에는 속지 않는다', async () => {
  const pane = '● 화면에 "↓ to manage"와 "esc to cancel"이 보입니다\n' + box(undefined, `${R} 학교 고객 예산 ─`);
  const { c, sent, clock, mtime } = setup({ pane });
  clock.t = mtime + 51 * MIN; await c.tick(); assert.deepEqual(sent, ['C-u', '/compact', 'Enter']);
});
