import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSupervisor } from '../src/supervisor.js';

function setup({ running = [], panes = {}, state, idsByTmux, listPast = async () => [], titleOf } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'sup-'));
  const statePath = join(dir, 'state.json');
  if (state) writeFileSync(statePath, JSON.stringify(state));
  const calls = [];
  let n = 0;
  const tmux = {
    list: async () => running.map((name) => ({ name, cwd: '/w' })),
    capture: async (name) => panes[name] ?? '',
    start: async (name, cwd, argv) => { calls.push(['start', name, cwd, argv]); running.push(name); panes[name] = '❯ '; },
    sendText: async (name, t) => calls.push(['text', name, t]),
    sendKeys: async (name, k) => calls.push(['keys', name, k]),
  };
  const sup = createSupervisor({
    tmux, statePath, listPast, idsByTmux, titleOf, newName: () => `cc-new${++n}`,
    claudeResume: (id, name, title) => ['claude', '--resume', id, '--remote-control', name, title],
    sleep: async () => {}, log: () => {}, staggerMs: 0,
  });
  return { sup, calls, running, panes };
}

test('시작 때 죽어 있던 쉬는 세션은 말 없이 다시 띄운다', async () => {
  const { sup, calls } = setup({ state: { sessions: { 'cc-a': { id: 'S1', cwd: '/w', busy: false, tries: [] } } } });
  await sup.recoverAll();
  assert.deepEqual(calls.map((c) => c[0]), ['start']);
  assert.deepEqual(calls[0][3].slice(0, 3), ['claude', '--resume', 'S1']);
  assert.ok(sup.snapshot().sessions['cc-new1']);
  assert.equal(sup.snapshot().sessions['cc-a'], undefined);
});

test('작업 중이던 세션은 다시 띄운 뒤 이어하라는 말을 보낸다', async () => {
  const { sup, calls } = setup({ state: { sessions: { 'cc-a': { id: 'S1', cwd: '/w', busy: true, tries: [] } } } });
  await sup.recoverAll();
  assert.deepEqual(calls.map((c) => c[0]), ['start', 'text', 'keys']);
  assert.match(calls[1][2], /이어서/);
});

test('이미 살아 있는 세션은 건드리지 않는다', async () => {
  const { sup, calls } = setup({ running: ['cc-a'], state: { sessions: { 'cc-a': { id: 'S1', cwd: '/w', busy: true, tries: [] } } } });
  await sup.recoverAll();
  assert.equal(calls.length, 0);
});

test('tick: 작업 중 표시를 기록하고, 작업 중에 사라지면 되살린다', async () => {
  const { sup, calls, running, panes } = setup({ running: ['cc-a'], panes: { 'cc-a': '... esc to interrupt' } });
  sup.track('cc-a', { id: 'S1', cwd: '/w' });
  await sup.tick();
  assert.equal(sup.snapshot().sessions['cc-a'].busy, true);
  running.splice(0, 1); // 세션이 사라짐
  await sup.tick();
  assert.deepEqual(calls.map((c) => c[0]), ['start', 'text', 'keys']);
});

test('tick: 쉬는 중에 사라진 세션은 사용자가 끝낸 것이라 되살리지 않는다', async () => {
  const { sup, calls, running } = setup({ running: ['cc-a'], panes: { 'cc-a': '❯ ' } });
  sup.track('cc-a', { id: 'S1', cwd: '/w' });
  await sup.tick();
  running.splice(0, 1);
  await sup.tick();
  assert.equal(calls.length, 0);
  assert.equal(sup.snapshot().sessions['cc-a'], undefined);
});

test('forget한 세션은 되살리지 않는다', async () => {
  const { sup, calls } = setup({ state: { sessions: { 'cc-a': { id: 'S1', cwd: '/w', busy: true, tries: [] } } } });
  sup.load(); sup.forget('cc-a');
  await sup.recoverAll();
  assert.equal(calls.length, 0);
});

test('stop 뒤에는 사라진 세션을 지우지도 되살리지도 않는다', async () => {
  const { sup, calls, running } = setup({ running: ['cc-a'], panes: { 'cc-a': 'esc to interrupt' } });
  sup.track('cc-a', { id: 'S1', cwd: '/w' });
  await sup.tick();
  sup.stop(); running.splice(0, 1);
  await sup.tick();
  assert.equal(calls.length, 0);
  assert.ok(sup.snapshot().sessions['cc-a']);
});

test('10분 안에 3번 실패하면 포기한다', async () => {
  const t = Date.now();
  const { sup, calls } = setup({ state: { sessions: { 'cc-a': { id: 'S1', cwd: '/w', busy: false, tries: [t, t, t] } } } });
  await sup.recoverAll();
  assert.equal(calls.length, 0);
});

test('id를 모르면 건너뛴다', async () => {
  const { sup, calls } = setup({ state: { sessions: { 'cc-a': { id: '', cwd: '/w', busy: true, tries: [] } } } });
  await sup.recoverAll();
  assert.equal(calls.length, 0);
});

test('tick: claude가 쓴 세션 파일의 id를 쓴다(같은 폴더에 세션 둘이어도)', async () => {
  const ids = new Map([['cc-a', 'A1'], ['cc-b', 'B1']]);
  const { sup } = setup({ running: ['cc-a', 'cc-b'], idsByTmux: () => ids });
  await sup.tick();
  assert.equal(sup.snapshot().sessions['cc-a'].id, 'A1');
  assert.equal(sup.snapshot().sessions['cc-b'].id, 'B1');
  ids.set('cc-a', 'A2');                                // /clear 등으로 대화 id가 바뀜
  await sup.tick();
  assert.equal(sup.snapshot().sessions['cc-a'].id, 'A2');
});

test('tick: 세션 파일에 없는 세션만 폴더 짐작 — 같은 폴더의 다른 세션 대화를 가져오지 않는다', async () => {
  const listPast = async () => [{ id: 'A1', cwd: '/w', mtime: 2 }];
  const { sup } = setup({ running: ['cc-a', 'cc-b'], idsByTmux: () => new Map([['cc-a', 'A1']]), listPast });
  await sup.tick();
  assert.equal(sup.snapshot().sessions['cc-b'].id, '');
});

test('자동으로 되살릴 때도 제목을 넘긴다', async () => {
  const { sup, calls } = setup({ state: { sessions: { 'cc-a': { id: 'S1', cwd: '/w', busy: false, tries: [] } } }, titleOf: async (id) => `제목-${id}` });
  await sup.recoverAll();
  assert.equal(calls[0][3][5], '제목-S1');
});
