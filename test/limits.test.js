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

const R = '─'.repeat(40);
const box = (footer = '  ⏵⏵ bypass permissions on', input = '❯ ') => [R, input, R, footer].join('\n');

function rig({ pane = box(), clock }) {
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
  await r.tick(); assert.equal(calls.length, 3); assert.deepEqual(calls[0][2], ['C-u']); assert.equal(calls[2][2][0], 'Enter');
  await r.tick(); assert.equal(calls.length, 3);
});

test('resumer: 일하는 중이면 보내지 않는다', async () => {
  const clock = { t: T('2026-12-02T05:00:00Z') };
  const { r, calls } = rig({ clock, pane: box('  ⏵⏵ bypass permissions on · esc to interrupt') });
  await r.tick(); assert.equal(calls.length, 0);
});

test('resumer: 보낸 뒤 또 한도면 20분 안엔 다시 안 보낸다', async () => {
  const clock = { t: T('2026-12-02T05:00:00Z') };
  const { r, calls, f } = rig({ clock });
  await r.tick(); assert.equal(calls.length, 3);
  appendFileSync(f, line({ type: 'user', uuid: 'u', message: { content: 'go' } }) + limitMsg('a2', '2026-12-02T05:00:05Z', 'resets 3:20am (UTC)'));
  clock.t = T('2026-12-02T05:10:00Z');
  await r.tick(); assert.equal(calls.length, 3);
});

const usageMsg = (n) => line({ type: 'assistant', uuid: 'x' + n, message: { content: [], usage: { input_tokens: 2, cache_read_input_tokens: n, cache_creation_input_tokens: 10 } } });

test('lastContextTokens: 마지막 응답의 입력 토큰 합, 한도 오류 메시지는 건너뜀', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'lim-')), 's.jsonl');
  writeFileSync(f, usageMsg(100) + usageMsg(200_000) + limitMsg('a1', '2026-12-02T03:11:25Z', 'resets 3:20am (UTC)'));
  assert.equal(lastContextTokens(f), 200_012);
  assert.equal(lastContextTokens(join(tmpdir(), 'nope.jsonl')), 0);
});

test('resumer: 컨텍스트가 커도 /compact 없이 바로 이어하기', async () => {
  const clock = { t: T('2026-12-02T05:00:00Z') };
  const { r, calls, f } = rig({ clock });
  writeFileSync(f, usageMsg(400_000) + limitMsg('a1', '2026-12-02T03:11:25Z', "resets 3:20am (UTC)"));
  await r.tick(); assert.equal(calls.length, 3); assert.match(calls[1][2], /한도가 풀렸어/);
});

test('lastLimit: 한도 오류 뒤에 쌓인 백그라운드 작업 알림은 무시한다', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'lim-')), 's.jsonl');
  writeFileSync(f, limitMsg('a1', '2026-12-02T03:11:25Z', 'resets 3:20am (UTC)')
    + line({ type: 'user', uuid: 'n1', origin: { kind: 'task-notification' }, message: { content: '<task-notification>…' } }));
  assert.equal(lastLimit(f)?.uuid, 'a1');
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

test('lastLimit: 한도 뒤에 친 내장 명령(/model, /compact 등)은 대화를 이은 게 아니다', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'lim-')), 's.jsonl');
  const user = (content, extra = {}) => line({ type: 'user', uuid: 'c', message: { content }, ...extra });
  writeFileSync(f, limitMsg('a1', '2026-12-02T03:11:25Z', 'resets 3:20am (UTC)')
    + user('This session is being continued from a previous conversation…', { isCompactSummary: true })
    + user('<artifact-content-authored-by-others/>\n…')
    + user('<local-command-caveat>…', { isMeta: true })
    + user('<command-name>/compact</command-name>\n<command-message>compact</command-message>')
    + user('<local-command-stdout>Compacted</local-command-stdout>'));
  assert.equal(lastLimit(f)?.uuid, 'a1');
  appendFileSync(f, user('<command-message>ship</command-message>', { origin: { kind: 'human' } }));
  assert.equal(lastLimit(f), null);
});

test('resumer: 선택창이나 자동 이어하기 대기 화면에는 보내지 않는다', async () => {
  for (const pane of ['What do you want to do?\n❯ 1. Stop and wait\n  2. Upgrade\nEnter to confirm · Esc to cancel', box('  Continuing automatically at 3:45pm · esc to cancel')]) {
    const { r, calls } = rig({ clock: { t: T('2026-12-02T05:00:00Z') }, pane });
    await r.tick(); assert.deepEqual(calls, [], pane);
  }
});

test('resumer: 백그라운드 작업이 남아 있어도 이어한다', async () => {
  const { r, calls } = rig({ clock: { t: T('2026-12-02T05:00:00Z') }, pane: box('  ⏵⏵ bypass permissions on · 1 shell · ↓ to manage') });
  await r.tick(); assert.equal(calls.length, 3);
});
