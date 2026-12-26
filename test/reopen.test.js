// 닫기 → 바로 다시 열기, 폴더 고르기(최근·검색·새 폴더)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/server.js';
import { findDirs } from '../src/paths.js';

const H = { Authorization: 'Bearer t', 'Content-Type': 'application/json' };
const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
async function setup(opts = {}) {
  const home = mkdtempSync(join(tmpdir(), 'reopen-'));
  for (const d of ['Project/yeah/src', 'Project/yeah-lab', 'Project/node_modules/yeah', '.hid/yeah', 'work']) mkdirSync(join(home, d), { recursive: true });
  const st = { procs: [], live: [], pane: '❯', past: [{ id: ID, cwd: join(home, 'work'), title: '작업', mtime: Date.now() }], home };
  const tmux = {
    list: async () => st.live.map((name) => ({ name, cwd: home, created: 1 })),
    start: async (n) => { st.live.push(n); st.onStart?.(n); }, capture: async () => st.pane, sendKeys: async () => {},
    kill: async (n) => { if (!st.live.includes(n)) throw new Error("can't find session"); st.live = st.live.filter((x) => x !== n); st.onKill?.(); },
  };
  const srv = createServer({ token: 't', tmux, home, listPast: async () => st.past.map((x) => ({ ...x })), claudeNew: () => [], claudeResume: () => [],
    runningElsewhere: () => false, sessionIdOf: () => '', processes: () => st.procs, auth: {}, ...opts });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const call = async (p, body) => { const r = await fetch(base + p, { method: body ? 'POST' : 'GET', headers: H, body: body && JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  return { st, call, done: () => { srv.close(); rmSync(home, { recursive: true, force: true }); } };
}

test('닫자마자 이어하기: 기록이 방금 갱신됐어도 살아 있는 프로세스가 없으면 바로 열린다', async () => {
  const { st, call, done } = await setup();
  try {
    st.live = ['cc-x']; st.procs = [{ pid: 1, sessionId: ID, tmux: 'cc-x', status: 'idle' }];
    st.onKill = () => setTimeout(() => { st.procs = []; }, 300);   // claude는 창이 닫힌 뒤 잠시 더 산다
    const closing = call('/api/sessions/close', { name: 'cc-x' });
    await new Promise((r) => setTimeout(r, 50));
    const re = await call('/api/sessions/resume', { id: ID });     // 끝나기 전에 눌러도 기다렸다 연다
    assert.equal(re.status, 200, re.error);
    assert.deepEqual(await closing, { status: 200, ok: true, id: ID, resumable: true });
  } finally { done(); }
});

test('살아 있는 세션은 이어하기 409, 목록에 elsewhere 표시', async () => {
  const { st, call, done } = await setup();
  try {
    st.procs = [{ pid: 1, sessionId: ID, tmux: '', status: 'busy' }];
    assert.equal((await call('/api/sessions/resume', { id: ID })).status, 409);
    assert.equal((await call('/api/sessions')).past[0].elsewhere, true);
  } finally { done(); }
});

test('이미 사라진 세션 닫기는 성공, 상태는 목록에 나온다', async () => {
  const { st, call, done } = await setup();
  try {
    assert.equal((await call('/api/sessions/close', { name: 'cc-gone' })).status, 200);
    st.live = ['cc-x']; st.procs = [{ pid: 1, sessionId: ID, tmux: 'cc-x', status: 'busy' }];
    const j = await call('/api/sessions');
    assert.equal(j.running[0].status, 'busy'); assert.equal(j.running[0].title, '작업'); assert.equal(j.past.length, 0);
  } finally { done(); }
});

test('켜자마자 죽으면 성공이라 하지 않고 화면에 남은 이유를 알린다', async () => {
  const { st, call, done } = await setup({ startWaitMs: 2000 });
  try {
    st.pane = 'No conversation found\n'; st.onStart = () => setTimeout(() => { st.live = []; }, 400);
    const r = await call('/api/sessions/resume', { id: ID });
    assert.equal(r.status, 502); assert.match(r.error, /No conversation found/);
    st.pane = '❯'; st.onStart = null;
    assert.equal((await call('/api/sessions/resume', { id: ID })).status, 200);   // 실패가 다음 시도를 막지 않는다
  } finally { done(); }
});

test('폴더가 지워진 세션: 목록에 gone, 이어하기는 폴더 이름을 알려 준다', async () => {
  const { st, call, done } = await setup();
  try {
    rmSync(join(st.home, 'work'), { recursive: true });
    assert.equal((await call('/api/sessions')).past[0].gone, true);
    const r = await call('/api/sessions/resume', { id: ID });
    assert.equal(r.status, 400); assert.match(r.error, /~\/work/);
  } finally { done(); }
});

test('최근 폴더: 최신순, 중복·없는 폴더·홈 밖 임시 폴더 제외', async () => {
  const { st, call, done } = await setup();
  try {
    const h = st.home;
    st.past = ['Project/yeah', 'work', 'Project/yeah', 'nope'].map((d, i) => ({ id: 'i' + i, cwd: join(h, d), title: 't', mtime: 9 - i }));
    st.past.push({ id: 'z', cwd: mkdtempSync(join(tmpdir(), 'scratch-')), title: 't', mtime: 1 });
    assert.deepEqual((await call('/api/sessions')).recentDirs, ['~/Project/yeah', '~/work']);
  } finally { done(); }
});

test('폴더 검색: 어디서든 이름으로, 숨김·node_modules 제외, 정확한 이름 먼저', async () => {
  const { st, call, done } = await setup();
  try {
    assert.deepEqual(findDirs('YEAH', st.home).map((e) => e.path), ['~/Project/yeah', '~/Project/yeah-lab']);
    assert.equal((await call('/api/dirs/find?q=yeah')).entries.length, 2);
    assert.deepEqual((await call('/api/dirs/find?q=')).entries, []);
  } finally { done(); }
});

test('새 폴더: 만들고 경로를 돌려준다, 이상한 이름·중복은 거부', async () => {
  const { st, call, done } = await setup();
  try {
    assert.deepEqual(await call('/api/dirs', { parent: '~/work', name: ' 새 폴더 ' }), { status: 200, path: '~/work/새 폴더' });
    assert.ok(existsSync(join(st.home, 'work/새 폴더')));
    assert.equal((await call('/api/dirs', { parent: '~/work', name: '새 폴더' })).status, 409);
    for (const name of ['', '..', 'a/b', '.', 5]) assert.equal((await call('/api/dirs', { parent: '~/work', name })).status, 400, String(name));
    assert.equal((await call('/api/dirs', { parent: '~/none', name: 'x' })).status, 400);
  } finally { done(); }
});
