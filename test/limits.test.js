import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseReset, lastLimit, lastContextTokens, createLimitResumer } from '../src/limits.js';

const T = (s) => Date.parse(s);

test('parseReset: 시각만 — 같은 날 / 다음 날', () => {
  assert.equal(parseReset("You've hit your 5-hour limit · resets 3:20am (UTC)", T('2026-12-02T03:11:25Z')), T('2026-12-02T03:20:00Z'));
  assert.equal(parseReset('resets 1am (UTC)', T('2026-12-02T22:00:00Z')), T('2026-12-03T01:00:00Z'));
  assert.equal(parseReset('resets 12pm (UTC)', T('2026-12-02T10:00:00Z')), T('2026-12-02T12:00:00Z'));
});

test('parseReset: 날짜 포함·다른 시간대', () => {
  assert.equal(parseReset("You've hit your weekly limit · resets Dec 5, 10pm (UTC)", T('2026-12-03T00:00:00Z')), T('2026-12-05T22:00:00Z'));
  assert.equal(parseReset('resets 3am (Asia/Seoul)', T('2026-12-02T10:00:00Z')), T('2026-12-02T18:00:00Z'));
  assert.equal(parseReset('resets Jan 2, 9am (UTC)', T('2026-12-30T00:00:00Z')), T('2027-01-02T09:00:00Z'));
  assert.equal(parseReset('no idea', 0), null);
  assert.equal(parseReset('resets 3am (Mars/Base)', 0), null);
});

const line = (o) => JSON.stringify(o) + '\n';
const limitMsg = (uuid, ts, text) => line({ type: 'assistant', uuid, timestamp: ts, error: 'rate_limit', isApiErrorMessage: true, message: { content: [{ type: 'text', text }] } });

test('lastLimit: 마지막 대화가 한도 오류일 때만', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'lim-')), 's.jsonl');
  writeFileSync(f, line({ type: 'user', uuid: 'u1', message: { content: 'hi' } }) + limitMsg('a1', '2026-12-02T03:11:25Z', 'resets 3:20am (UTC)') + line({ type: 'system', uuid: 's' }));
  assert.equal(lastLimit(f).uuid, 'a1');
  appendFileSync(f, line({ type: 'user', uuid: 'u2', message: { content: 'go' } }));
  assert.equal(lastLimit(f), null);
});

function rig({ pane = '❯ ', clock }) {
  const f = join(mkdtempSync(join(tmpdir(), 'lim-')), 's.jsonl');
  writeFileSync(f, limitMsg('a1', '2026-12-02T03:11:25Z', "You've hit your 5-hour limit · resets 3:20am (UTC)"));
  const calls = [];
  const tmux = {
    list: async () => [{ name: 'cc-a' }],
    capture: async () => pane,
    sendText: async (n, t) => calls.push(['text', n, t]),
    sendKeys: async (n, k) => calls.push(['keys', n, k]),
  };
  const r = createLimitResumer({ tmux, idsByTmux: () => new Map([['cc-a', 'S']]), findFile: () => f, now: () => clock.t, log: () => {}, sleep: async () => {} });
  return { r, calls, f };
}

test('resumer: 풀리기 전엔 기다리고, 풀린 뒤(+2분) 한 번만 보낸다', async () => {
  const clock = { t: T('2026-12-02T03:21:00Z') };
  const { r, calls } = rig({ clock });
  await r.tick(); assert.equal(calls.length, 0);
  clock.t = T('2026-12-02T03:22:30Z');
  await r.tick(); assert.equal(calls.length, 2); assert.equal(calls[1][2][0], 'Enter');
  await r.tick(); assert.equal(calls.length, 2);
});

test('resumer: 일하는 중이면 보내지 않는다', async () => {
  const clock = { t: T('2026-12-02T05:00:00Z') };
  const { r, calls } = rig({ clock, pane: '✻ Working… (esc to interrupt)\n❯ ' });
  await r.tick(); assert.equal(calls.length, 0);
});

test('resumer: 보낸 뒤 또 한도면 20분 안엔 다시 안 보낸다', async () => {
  const clock = { t: T('2026-12-02T05:00:00Z') };
  const { r, calls, f } = rig({ clock });
  await r.tick(); assert.equal(calls.length, 2);
  appendFileSync(f, line({ type: 'user', uuid: 'u', message: { content: 'go' } }) + limitMsg('a2', '2026-12-02T05:00:05Z', 'resets 3:20am (UTC)'));
  clock.t = T('2026-12-02T05:10:00Z');
  await r.tick(); assert.equal(calls.length, 2);
});

const usageMsg = (n) => line({ type: 'assistant', uuid: 'x' + n, message: { content: [], usage: { input_tokens: 2, cache_read_input_tokens: n, cache_creation_input_tokens: 10 } } });

test('lastContextTokens: 마지막 응답의 입력 토큰 합, 한도 오류 메시지는 건너뜀', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'lim-')), 's.jsonl');
  writeFileSync(f, usageMsg(100) + usageMsg(200_000) + limitMsg('a1', '2026-12-02T03:11:25Z', 'resets 3:20am (UTC)'));
  assert.equal(lastContextTokens(f), 200_012);
  assert.equal(lastContextTokens(join(tmpdir(), 'nope.jsonl')), 0);
});

test('resumer: 컨텍스트 150k 이상이면 /compact 먼저, 끝난 뒤 이어하라는 말', async () => {
  const clock = { t: T('2026-12-02T05:00:00Z') };
  const f = join(mkdtempSync(join(tmpdir(), 'lim-')), 's.jsonl');
  writeFileSync(f, usageMsg(160_000) + limitMsg('a1', '2026-12-02T03:11:25Z', "resets 3:20am (UTC)"));
  const calls = []; let pane = '❯ ';
  const tmux = { list: async () => [{ name: 'cc-a' }], capture: async () => pane,
    sendText: async (n, t) => calls.push(t), sendKeys: async () => {} };
  const r = createLimitResumer({ tmux, idsByTmux: () => new Map([['cc-a', 'S']]), findFile: () => f, now: () => clock.t, log: () => {}, sleep: async () => {} });
  await r.tick(); assert.deepEqual(calls, ['/compact']);
  clock.t += 30_000; pane = '✻ Compacting conversation… (esc to interrupt)';
  await r.tick(); assert.equal(calls.length, 1);
  clock.t += 30_000; pane = '❯ ';
  await r.tick(); assert.equal(calls.length, 2); assert.match(calls[1], /한도가 풀렸어/);
  await r.tick(); assert.equal(calls.length, 2);
});

test('resumer: 150k 미만이면 /compact 없이 바로 이어하기', async () => {
  const clock = { t: T('2026-12-02T05:00:00Z') };
  const { r, calls, f } = rig({ clock });
  writeFileSync(f, usageMsg(100_000) + limitMsg('a1', '2026-12-02T03:11:25Z', "resets 3:20am (UTC)"));
  await r.tick(); assert.equal(calls.length, 2); assert.match(calls[0][2], /한도가 풀렸어/);
});

test('lastContextTokens: 압축 경계 뒤에는 압축 전 usage를 무시한다', async () => {
  const { writeFileSync, mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { lastContextTokens } = await import('../src/limits.js');
  const f = join(mkdtempSync(join(tmpdir(), 'lc-')), 's.jsonl');
  writeFileSync(f, [
    { type: 'assistant', message: { usage: { input_tokens: 1, cache_read_input_tokens: 200000 } } },
    { type: 'system', subtype: 'compact_boundary', compactMetadata: { postTokens: 13000 } },
  ].map((o) => JSON.stringify(o)).join('\n') + '\n');
  const assert = (await import('node:assert')).default;
  assert.equal(lastContextTokens(f), 13000);
});
