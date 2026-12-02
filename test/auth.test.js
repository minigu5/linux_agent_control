import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAuth, LOGIN_NAME } from '../src/auth.js';

const mk = ({ pane = null, status = { loggedIn: true, email: 'a@b.c', subscriptionType: 'pro', authMethod: 'claude.ai' }, logoutOk = true } = {}) => {
  const calls = [];
  const tmux = {
    capture: async () => { if (pane === null) throw new Error('no session'); return pane; },
    kill: async (n) => { calls.push(['kill', n]); }, start: async (n, c, a) => { calls.push(['start', n, a]); },
    sendText: async (n, t) => { calls.push(['text', n, t]); }, sendKeys: async (n, k) => { calls.push(['keys', n, k]); },
  };
  const run = async (cmd, args) => { calls.push(['run', ...args]); return args[1] === 'logout' ? { ok: logoutOk, stdout: '' } : { ok: true, stdout: JSON.stringify(status) }; };
  return { auth: createAuth({ tmux, run, home: '/h' }), calls };
};

test('state: 로그인 창 없으면 login null, 계정 정보만', async () => {
  const s = await mk().auth.state();
  assert.deepEqual(s, { loggedIn: true, email: 'a@b.c', plan: 'pro', method: 'claude.ai', login: null });
});

test('state: 화면에서 주소와 코드 대기를 읽는다', async () => {
  const { auth } = mk({ pane: 'Opening browser\nvisit:\nhttps://claude.ai/oauth/authorize?x=1\nPaste code here if prompted > ', status: { loggedIn: false, authMethod: 'none' } });
  const s = await auth.state();
  assert.equal(s.loggedIn, false); assert.equal(s.method, '');
  assert.deepEqual(s.login, { url: 'https://claude.ai/oauth/authorize?x=1', waiting: true });
});

test('login: 이전 로그인 창을 닫고 전용 이름으로 시작', async () => {
  const { auth, calls } = mk();
  await auth.login();
  assert.deepEqual(calls, [['kill', LOGIN_NAME], ['start', LOGIN_NAME, ['claude', 'auth', 'login']]]);
});

test('code: 대기 중일 때만 입력+Enter, 이상한 코드·대기 아님은 거절', async () => {
  const w = mk({ pane: 'Paste code here if prompted > ' });
  assert.equal(await w.auth.code('abc123#xyz_-'), 'ok');
  assert.deepEqual(w.calls, [['text', LOGIN_NAME, 'abc123#xyz_-'], ['keys', LOGIN_NAME, ['Enter']]]);
  assert.equal(await w.auth.code('a b; rm -rf'), 'bad');
  assert.equal(await mk().auth.code('abcd1234'), 'none');
  assert.equal(await mk({ pane: 'Login successful' }).auth.code('abcd1234'), 'none');
});

test('logout: 실패하면 오류', async () => {
  const { auth, calls } = mk();
  await auth.logout();
  assert.deepEqual(calls.at(-1), ['run', 'auth', 'logout']);
  await assert.rejects(mk({ logoutOk: false }).auth.logout(), /로그아웃/);
});
