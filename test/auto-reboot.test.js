import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAutoReboot } from '../src/auto-reboot.js';
import { loadable } from '../src/auto-reboot-system.js';

const MIN = 60_000, HOUR = 60 * MIN;
const IDLE_PANE = ['done', '─'.repeat(40), '❯ ', '─'.repeat(40), '  ⏵⏵ bypass permissions on'].join('\n');

function setup(over = {}) {
  const w = {
    t: 1_000 * HOUR, reboots: 0, saved: 0, stops: 0, resumes: 0, logs: [],
    required: true, code: 1, codeOk: true, last: 0, rebootError: null,
    sessions: [{ sessionId: 'a', tmux: 'cc-a', status: 'idle' }],
    panes: { 'cc-a': IDLE_PANE }, mtimes: { a: 5 },
  };
  Object.assign(w, over);
  const ar = createAutoReboot({
    tmux: { list: async () => Object.keys(w.panes).map((name) => ({ name })), capture: async (n) => w.panes[n] ?? '' },
    sessions: () => w.sessions,
    transcriptMtime: (id) => w.mtimes[id] || 0,
    rebootRequired: () => w.required,
    codeMtime: () => w.code,
    codeOk: async () => w.codeOk,
    lastReboot: () => w.last,
    saveReboot: (t) => { w.last = t; w.saved++; },
    reboot: async () => { if (w.rebootError) throw new Error(w.rebootError); w.reboots++; },
    supervisor: { stop: () => w.stops++, resume: () => w.resumes++ },
    now: () => w.t, sleep: async () => {}, log: (m) => w.logs.push(m),
  });
  const run = async (minutes) => { for (let i = 0; i < minutes; i++) { await ar.tick(); w.t += MIN; } };
  return { w, run };
}

test('적용할 것이 있고 1시간 내내 멈춰 있으면 한 번 재부팅', async () => {
  const { w, run } = setup();
  await run(60);
  assert.equal(w.reboots, 0);
  await run(5);
  assert.equal(w.reboots, 1);
  assert.equal(w.stops, 1);
  assert.equal(w.saved, 1);
});

test('적용할 업데이트가 없으면 재부팅하지 않는다', async () => {
  const { w, run } = setup({ required: false });
  await run(180);
  assert.equal(w.reboots, 0);
});

test('켠 뒤에 코드가 바뀌면 적용할 업데이트로 본다', async () => {
  const { w, run } = setup({ required: false });
  w.code = w.t + 1;
  await run(62);
  assert.equal(w.reboots, 1);
});

for (const [label, over] of [
  ['작업 중인 세션', { sessions: [{ sessionId: 'a', tmux: 'cc-a', status: 'busy' }] }],
  ['답을 기다리는 세션', { sessions: [{ sessionId: 'a', tmux: 'cc-a', status: 'waiting' }] }],
  ['패널 밖의 작업 중 세션', { sessions: [{ sessionId: 'z', tmux: '', status: 'busy' }] }],
  ['백그라운드 작업이 도는 화면', { panes: { 'cc-a': IDLE_PANE + ' · ↓ to manage' } }],
]) {
  test(`${label}이 있으면 재부팅하지 않는다`, async () => {
    const { w, run } = setup(over);
    await run(180);
    assert.equal(w.reboots, 0);
  });
}

test('대화 기록이 바뀌거나 세션이 생기면 1시간을 다시 센다', async () => {
  const { w, run } = setup();
  await run(50);
  w.mtimes.a = 6;
  await run(50);
  w.panes['cc-b'] = IDLE_PANE;
  await run(50);
  assert.equal(w.reboots, 0);
  await run(15);
  assert.equal(w.reboots, 1);
});

test('6시간 안에 이미 자동 재부팅했으면 다시 하지 않는다', async () => {
  const { w, run } = setup();
  w.last = w.t - HOUR;
  await run(120);
  assert.equal(w.reboots, 0);
  assert.ok(w.logs.some((l) => l.includes('보류')));
});

test('불러올 수 없는 코드면 재부팅하지 않는다', async () => {
  const { w, run } = setup({ codeOk: false });
  await run(120);
  assert.equal(w.reboots, 0);
});

test('재부팅 명령이 실패하면 supervisor를 다시 켠다', async () => {
  const { w, run } = setup({ rebootError: 'no sudo' });
  await run(62);
  assert.equal(w.resumes, 1);
  assert.equal(w.last, 0);
  assert.ok(w.logs.some((l) => l.includes('no sudo')));
});

test('loadable: 지금 src/는 통과하고, 없는 이름을 가져다 쓰면 실패', async () => {
  const src = fileURLToPath(new URL('../src/', import.meta.url));
  assert.equal(await loadable(readdirSync(src).filter((f) => f.endsWith('.js')).map((f) => join(src, f))), true);
  const dir = mkdtempSync(join(tmpdir(), 'ar-'));
  writeFileSync(join(dir, 'a.mjs'), 'export const x = 1;');
  writeFileSync(join(dir, 'b.mjs'), "import { y } from './a.mjs';");
  assert.equal(await loadable([join(dir, 'a.mjs'), join(dir, 'b.mjs')]), false);
  rmSync(dir, { recursive: true });
});
