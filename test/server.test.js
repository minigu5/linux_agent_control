import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../src/server.js';

const HOME = mkdtempSync(join(tmpdir(), 'home-'));
for (const d of ['a', 'ab', 'b', '.hid', 'a/sub']) mkdirSync(join(HOME, d), { recursive: true });
writeFileSync(join(HOME, 'file.txt'), 'x');

const authCalls = [];
let srv, base; const killed = [], started = [], keys = [];
const tmux = {
  list: async () => [{ name: 'cc-a', cwd: '/tmp', created: 1 }, { name: 'cc-h', cwd: HOME + '/a', created: 2 }],
  start: async (n, c, a) => { started.push([n, c, a]); },
  kill: async (n) => { killed.push(n); },
  capture: async (n) => (n === 'cc-a' ? 'Quick safety check: Is this a project you created or one you trust?' : 'ready'),
  sendKeys: async (n, k) => { keys.push([n, k]); },
};
const H = { Authorization: 'Bearer t0k', 'Content-Type': 'application/json' };
const post = (p, b, h = H) => fetch(base + p, { method: 'POST', headers: h, body: JSON.stringify(b) });

before(async () => {
  srv = createServer({
    token: 't0k', tmux, home: HOME,
    listPast: async () => [{ id: 'abc', cwd: '/tmp', title: 't', mtime: 1 }, { id: 'h1', cwd: HOME, title: 'h', mtime: 0 }],
    claudeNew: (n) => ['claude', n], claudeResume: (id, n) => ['claude', id, n],
    auth: { state: async () => ({ loggedIn: true, email: 'a@b.c', login: null }), login: async () => { authCalls.push('login'); }, cancel: async () => { authCalls.push('cancel'); }, logout: async () => { authCalls.push('logout'); }, code: async (c) => (c === 'bad' ? 'bad' : c === 'none' ? 'none' : (authCalls.push('code:' + c), 'ok')) },
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => srv.close());

test('토큰 없음/틀림 → 401', async () => {
  assert.equal((await fetch(base + '/api/sessions')).status, 401);
  assert.equal((await fetch(base + '/api/sessions', { headers: { Authorization: 'Bearer nope' } })).status, 401);
});

test('GET /api/sessions', async () => {
  const j = await (await fetch(base + '/api/sessions', { headers: H })).json();
  assert.equal(j.running[0].name, 'cc-a');
  assert.equal(j.past[0].id, 'abc');
});

test('새 세션: 정상/잘못된 cwd', async () => {
  const ok = await post('/api/sessions', { cwd: '/tmp' });
  assert.equal(ok.status, 200);
  const { name } = await ok.json();
  assert.match(name, /^cc-[a-z0-9]+$/);
  assert.deepEqual(started.at(-1), [name, '/tmp', ['claude', name]]);
  for (const cwd of ['../x', 'rel', '/does/not/exist', '/tmp; rm -rf /', 5]) {
    assert.equal((await post('/api/sessions', { cwd })).status, 400, String(cwd));
  }
});

test('resume: 정상/이상한 id', async () => {
  assert.equal((await post('/api/sessions/resume', { id: 'abc' })).status, 200);
  assert.equal((await post('/api/sessions/resume', { id: 'a;b' })).status, 400);
});

test('close: kill 호출, 이상한 이름 400', async () => {
  assert.equal((await post('/api/sessions/close', { name: 'cc-a' })).status, 200);
  assert.deepEqual(killed, ['cc-a']);
  assert.equal((await post('/api/sessions/close', { name: 'x;y' })).status, 400);
});

test('GET / 는 토큰 없이 200', async () => {
  assert.equal((await fetch(base + '/')).status, 200);
});

test('목록에 needsTrust 표시', async () => {
  const j = await (await fetch(base + '/api/sessions', { headers: H })).json();
  assert.equal(j.running[0].needsTrust, true);
});

test('trust: 질문이 떠 있을 때만 Down+Enter', async () => {
  assert.equal((await post('/api/sessions/trust', { name: 'cc-a' })).status, 200);
  assert.deepEqual(keys.at(-1), ['cc-a', ['Down', 'Enter']]);
  const n = keys.length;
  assert.equal((await post('/api/sessions/trust', { name: 'cc-b' })).status, 400);
  assert.equal(keys.length, n);
  assert.equal((await post('/api/sessions/trust', { name: 'x;y' })).status, 400);
});

test('인증 실패 10회 넘으면 같은 IP는 429 (올바른 토큰도 잠시 막힘)', async () => {
  const h = { 'cf-connecting-ip': '9.9.9.9', Authorization: 'Bearer bad' };
  for (let i = 0; i < 10; i++) assert.equal((await fetch(base + '/api/sessions', { headers: h })).status, 401);
  assert.equal((await fetch(base + '/api/sessions', { headers: h })).status, 429);
  assert.equal((await fetch(base + '/api/sessions', { headers: { ...H, 'cf-connecting-ip': '9.9.9.9' } })).status, 429);
  assert.equal((await fetch(base + '/api/sessions', { headers: { ...H, 'cf-connecting-ip': '8.8.8.8' } })).status, 200);
});

const dirs = async (q) => (await fetch(base + '/api/dirs?path=' + encodeURIComponent(q), { headers: H })).json();

test('dirs: ~/ 는 홈의 폴더만(파일·숨김 제외), ~ 로 표시', async () => {
  const j = await dirs('~/');
  assert.deepEqual(j.entries.map((e) => e.name), ['a', 'ab', 'b']);
  assert.equal(j.entries[0].path, '~/a');
  assert.equal(j.exists, true);
});

test('dirs: 끝에 / 없으면 접두사로 거름 (자동완성)', async () => {
  assert.deepEqual((await dirs('~/a')).entries.map((e) => e.name), ['a', 'ab']);
  assert.deepEqual((await dirs('~/a/')).entries.map((e) => e.name), ['sub']);
  assert.deepEqual((await dirs('~/zzz/')).entries, []);
  assert.equal((await dirs('~/zzz/')).exists, false);
});

test('dirs: 위로 가기 parent, 홈 밖 경로는 절대경로', async () => {
  assert.equal((await dirs('~/a/')).parent, '~');
  const j = await dirs(HOME + '/../');
  assert.ok(j.entries.every((e) => e.path.startsWith('/') || e.path === '~'));   // 홈 자신은 ~ 로 보인다
});

test('dirs: 인증 필요', async () => {
  assert.equal((await fetch(base + '/api/dirs?path=~/')).status, 401);
});

test('새 세션: ~ 단축, 없는 폴더는 400 + 이유', async () => {
  const ok = await post('/api/sessions', { cwd: '~/a' });
  assert.equal(ok.status, 200);
  assert.equal(started.at(-1)[1], join(HOME, 'a'));
  assert.equal((await post('/api/sessions', { cwd: '~' })).status, 200);
  assert.equal(started.at(-1)[1], HOME);
  const bad = await post('/api/sessions', { cwd: '~/nope' });
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).error, /존재하지 않는/);
  assert.equal((await post('/api/sessions', { cwd: '~/file.txt' })).status, 400);
  assert.equal((await post('/api/sessions', { cwd: '~/../..' })).status, 400);
});

test('목록의 폴더는 홈 안이면 ~ 로 표시, 밖이면 그대로', async () => {
  const j = await (await fetch(base + '/api/sessions', { headers: H })).json();
  assert.deepEqual(j.running.map((r) => r.cwd), ['/tmp', '~/a']);
  assert.deepEqual(j.past.map((r) => r.cwd), ['/tmp', '~']);
});

test('같은 세션 이어하기 중복 방지: 동시 요청도, 이미 떠 있어도 409', async () => {
  const live = [];
  const t = {
    list: async () => live.map((name) => ({ name, cwd: HOME, created: 1 })),
    start: async (name) => { await new Promise((r) => setTimeout(r, 30)); live.push(name); },
    kill: async (name) => { live.splice(live.indexOf(name), 1); },
    capture: async () => '', sendKeys: async () => {},
  };
  const s2 = createServer({ token: 't0k', tmux: t, home: HOME,
    listPast: async () => [{ id: 'abc', cwd: HOME, title: 't', mtime: 1 }],
    claudeNew: (n) => ['c', n], claudeResume: (id, n) => ['c', id, n] });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const b2 = `http://127.0.0.1:${s2.address().port}`;
  const go = () => fetch(b2 + '/api/sessions/resume', { method: 'POST', headers: H, body: JSON.stringify({ id: 'abc' }) }).then((r) => r.status);
  try {
    assert.deepEqual((await Promise.all([go(), go(), go()])).sort(), [200, 409, 409]);
    assert.equal(await go(), 409); // 이미 실행 중
    await t.kill(live[0]);
    assert.equal(await go(), 200); // 닫은 뒤엔 다시 가능
  } finally { s2.close(); }
});

import crypto from 'node:crypto';
test('포털 서명 링크 → 쿠키 → 토큰 없이 API', async () => {
  const key = 'k'.repeat(64);
  const s2 = createServer({ token: 't0k', linkKey: key, tmux, home: HOME, listPast: async () => [], claudeNew: () => [], claudeResume: () => [] });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${s2.address().port}`;
  const sign = (kind, e) => crypto.createHmac('sha256', key).update(`${kind}.${e}`).digest('hex');
  const exp = Math.floor(Date.now() / 1000) + 300;
  try {
    const bad = await fetch(`${b}/?t=${exp}.${'0'.repeat(64)}`, { redirect: 'manual' });
    assert.equal(bad.status, 403);
    const old = Math.floor(Date.now() / 1000) - 5;
    assert.equal((await fetch(`${b}/?t=${old}.${sign('link', old)}`, { redirect: 'manual' })).status, 403);
    const far = Math.floor(Date.now() / 1000) + 86400;
    assert.equal((await fetch(`${b}/?t=${far}.${sign('link', far)}`, { redirect: 'manual' })).status, 403);
    const ok = await fetch(`${b}/?t=${exp}.${sign('link', exp)}`, { redirect: 'manual' });
    assert.equal(ok.status, 302);
    const ck = ok.headers.get('set-cookie');
    assert.match(ck, /HttpOnly; Secure; SameSite=Strict/);
    const cookie = ck.split(';')[0];
    assert.equal((await fetch(b + '/api/sessions', { headers: { cookie } })).status, 401); // X-Panel 헤더 없음
    assert.equal((await fetch(b + '/api/sessions', { headers: { cookie, 'x-panel': '1' } })).status, 200);
    assert.equal((await fetch(b + '/api/sessions', { headers: { cookie: 'panel_s=1.' + '0'.repeat(64), 'x-panel': '1' } })).status, 401);
    // 링크용 서명을 쿠키로 못 쓴다
    assert.equal((await fetch(b + '/api/sessions', { headers: { cookie: `panel_s=${exp}.${sign('link', exp)}`, 'x-panel': '1' } })).status, 401);
  } finally { s2.close(); }
});

test('resume: 다른 곳(패널 밖 /rc 등)에서 쓰는 세션은 409', async () => {
  const s2 = createServer({ token: 't0k', tmux, home: HOME,
    listPast: async () => [{ id: 'fresh', cwd: HOME, title: 't', mtime: Date.now() - 5_000 }, { id: 'old', cwd: HOME, title: 't', mtime: Date.now() - 600_000 }, { id: 'argv', cwd: HOME, title: 't', mtime: 1 }],
    claudeNew: (n) => ['c', n], claudeResume: (id, n) => ['c', id, n], runningElsewhere: (id) => id === 'argv' });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const b2 = `http://127.0.0.1:${s2.address().port}`;
  const go = (id) => fetch(b2 + '/api/sessions/resume', { method: 'POST', headers: H, body: JSON.stringify({ id }) }).then((r) => r.status);
  try {
    assert.equal(await go('fresh'), 409);  // 최근 45초 안에 기록이 갱신됨 = 어딘가에서 쓰는 중
    assert.equal(await go('argv'), 409);   // 실행 중인 claude 인자에 같은 id
    assert.equal(await go('old'), 200);    // 한동안 조용하면 이어하기 가능
  } finally { s2.close(); }
});

test('GET /api/sessions: 실행 중엔 세션 제목, 이전 세션에선 실행 중인 것 제외', async () => {
  const t = { list: async () => [{ name: 'cc-r1', cwd: HOME, created: 1 }, { name: 'cc-r2', cwd: HOME, created: 2 }], capture: async () => '', start: async () => {}, kill: async () => {}, sendKeys: async () => {} };
  const s2 = createServer({ token: 't0k', tmux: t, home: HOME,
    listPast: async () => [{ id: 'S1', cwd: HOME, title: '첫 세션 제목', mtime: 3 }, { id: 'S2', cwd: HOME, title: '다른 세션', mtime: 2 }, { id: 'S3', cwd: HOME, title: '쉬는 세션', mtime: 1 }],
    claudeNew: () => [], claudeResume: () => [], sessionIdOf: (name) => ({ 'cc-r1': 'S1' })[name] || '' });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  try {
    const j = await (await fetch(`http://127.0.0.1:${s2.address().port}/api/sessions`, { headers: H })).json();
    assert.equal(j.running[0].title, '첫 세션 제목');
    assert.equal(j.running[1].title, '');             // id를 모르면 빈 제목(화면에서 이름으로 대체)
    assert.deepEqual(j.past.map((x) => x.id), ['S2', 'S3']);
  } finally { s2.close(); }
});

test('GET /api/sessions: 실행 중 세션의 링크는 claude가 지금 쓰는 주소(bridge)가 대화 기록 것보다 우선', async () => {
  const t = { list: async () => [{ name: 'cc-r1', cwd: HOME, created: 1 }, { name: 'cc-r2', cwd: HOME, created: 2 }], capture: async () => '', start: async () => {}, kill: async () => {}, sendKeys: async () => {} };
  const s2 = createServer({ token: 't0k', tmux: t, home: HOME,
    listPast: async () => [{ id: 'S1', cwd: HOME, title: 'a', mtime: 3, claudeUrl: 'https://claude.ai/code/session_OLD' }, { id: 'S2', cwd: HOME, title: 'b', mtime: 2, claudeUrl: 'https://claude.ai/code/session_B' }],
    claudeNew: () => [], claudeResume: () => [], sessionIdOf: (n) => ({ 'cc-r1': 'S1', 'cc-r2': 'S2' })[n] || '',
    bridgeUrls: () => new Map([['cc-r1', 'https://claude.ai/code/session_NEW']]) });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  try {
    const j = await (await fetch(`http://127.0.0.1:${s2.address().port}/api/sessions`, { headers: H })).json();
    assert.equal(j.running[0].claudeUrl, 'https://claude.ai/code/session_NEW');
    assert.equal(j.running[1].claudeUrl, 'https://claude.ai/code/session_B');
  } finally { s2.close(); }
});

test('POST /api/sessions/resume: 이어하기 때 제목(내가 바꾼 이름 우선)을 claudeResume에 넘긴다', async () => {
  let got;
  const t = { list: async () => [], capture: async () => '', start: async (n, d, argv) => { got = argv; }, kill: async () => {}, sendKeys: async () => {} };
  const s2 = createServer({ token: 't0k', tmux: t, home: HOME,
    listPast: async () => [{ id: 'aaaaaaaa-0000-4000-8000-000000000001', cwd: HOME, title: 'AI 제목', mtime: 1 }],
    claudeNew: () => [], claudeResume: (id, n, title) => ['c', id, title] });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${s2.address().port}/api/sessions/resume`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ id: 'aaaaaaaa-0000-4000-8000-000000000001' }) });
    assert.equal(res.status, 200);
    assert.deepEqual(got.slice(2), ['AI 제목']);
  } finally { s2.close(); }
});

test('세션 설정: 이름·고정·숨기기, 숨김은 기본 목록에서 빠지고 hidden=1이면 보임', async () => {
  assert.equal((await post('/api/sessions/meta', { id: 'abc', name: '  내   이름 ', pinned: true })).status, 200);
  assert.equal((await post('/api/sessions/meta', { id: 'h1', hidden: true })).status, 200);
  let j = await (await fetch(base + '/api/sessions', { headers: H })).json();
  assert.deepEqual(j.past.map((p) => [p.id, p.title, p.pinned]), [['abc', '내 이름', true]]);
  assert.equal(j.hiddenCount, 1);
  j = await (await fetch(base + '/api/sessions?hidden=1', { headers: H })).json();
  assert.equal(j.past.find((p) => p.id === 'h1').hidden, true);
  assert.equal((await post('/api/sessions/meta', { id: 'bad id!', pinned: true })).status, 400);
  await post('/api/sessions/meta', { id: 'abc', name: '', pinned: false });
  await post('/api/sessions/meta', { id: 'h1', hidden: false });
});

test('계정: 상태 조회·로그인·코드·취소·로그아웃', async () => {
  assert.equal((await (await fetch(base + '/api/auth', { headers: H })).json()).email, 'a@b.c');
  assert.equal((await fetch(base + '/api/auth')).status, 401);
  assert.equal((await post('/api/auth/login', {})).status, 200);
  assert.equal((await post('/api/auth/code', { code: 'abc#d' })).status, 200);
  assert.equal((await post('/api/auth/code', { code: 'bad' })).status, 400);
  assert.equal((await post('/api/auth/code', { code: 'none' })).status, 409);
  assert.equal((await post('/api/auth/cancel', {})).status, 200);
  assert.equal((await post('/api/auth/logout', {})).status, 200);
  assert.deepEqual(authCalls, ['login', 'code:abc#d', 'cancel', 'logout']);
});

test('account: 계정 선택창이 없으면 400, 키를 보내지 않는다', async () => {
  const n = keys.length;
  assert.equal((await post('/api/sessions/account', { name: 'cc-b' })).status, 400);
  assert.equal((await post('/api/sessions/account', { name: 'x;y' })).status, 400);
  assert.equal(keys.length, n);
});

test('GET /api/sessions: 빈 세션 제외, limit·q로 끊어 읽기', async () => {
  const items = Array.from({ length: 35 }, (_, i) => ({ id: 'p' + i, cwd: HOME, title: '제목' + i, mtime: 100 - i }));
  items.push({ id: 'blank', cwd: HOME, title: '(제목 없음)', mtime: 200, empty: true });
  const s2 = createServer({ token: 't0k', tmux, home: HOME, listPast: async () => items.map((x) => ({ ...x })), claudeNew: () => [], claudeResume: () => [] });
  await new Promise((r) => s2.listen(0, '127.0.0.1', r));
  const get = async (qs) => (await fetch(`http://127.0.0.1:${s2.address().port}/api/sessions${qs}`, { headers: H })).json();
  try {
    let j = await get('');
    assert.equal(j.past.length, 30); assert.equal(j.pastTotal, 35); assert.equal(j.past[0].id, 'p0');
    j = await get('?limit=60');
    assert.equal(j.past.length, 35);
    j = await get('?q=' + encodeURIComponent('제목34'));   // 아직 안 불러온 것도 검색된다
    assert.deepEqual(j.past.map((x) => x.id), ['p34']); assert.equal(j.pastTotal, 1);
    items.push({ id: 'far', cwd: '/tmp', title: '다른 폴더', mtime: 0 });   // 최신 30개 밖의 폴더도 폴더별 보기엔 나온다
    j = await get('?view=dir');
    assert.equal(j.past.length, 31); assert.equal(j.past.at(-1).id, 'far');
    assert.deepEqual(j.folderTotals, { '~': 35, '/tmp': 1 });
  } finally { s2.close(); }
});
