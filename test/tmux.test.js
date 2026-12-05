import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTmux } from '../src/tmux.js';

const mk = (impl) => { const calls = []; const run = async (cmd, args) => { calls.push([cmd, ...args]); return impl(cmd, args); }; return { run, calls }; };

test('list: no server running → []', async () => {
  const { run } = mk(() => { const e = new Error('x'); e.stderr = 'no server running on /tmp/tmux-1/default'; throw e; });
  assert.deepEqual(await createTmux(run).list(), []);
});

test('list: cc- 접두사만 반환', async () => {
  const { run } = mk(() => 'cc-a|/work|1700000000\nother|/x|1\n');
  assert.deepEqual(await createTmux(run).list(), [{ name: 'cc-a', cwd: '/work', created: 1700000000 }]);
});

test('start: 셸 문자열이 아니라 argv로 호출', async () => {
  const { run, calls } = mk(() => '');
  await createTmux(run).start('cc-x', '/tmp', ['claude', '--remote-control']);
  assert.deepEqual(calls[0], ['tmux', 'new-session', '-d', '-s', 'cc-x', '-c', '/tmp', 'claude', '--remote-control']);
});

test('kill: 이상한 이름·접두사 없는 이름 거부', async () => {
  const { run } = mk(() => '');
  const t = createTmux(run);
  await assert.rejects(t.kill('x;rm'), /bad name/);
  await assert.rejects(t.kill('other'), /bad name/);
  await assert.rejects(t.start('cc-a b', '/tmp', ['claude']), /bad name/);
});

test('kill: 정상 이름은 kill-session 호출', async () => {
  const { run, calls } = mk(() => '');
  await createTmux(run).kill('cc-ok');
  assert.deepEqual(calls[0], ['tmux', 'kill-session', '-t', 'cc-ok']);
});

test('capture / sendKeys', async () => {
  const { run, calls } = mk(() => 'screen text');
  const t = createTmux(run);
  assert.equal(await t.capture('cc-a'), 'screen text');
  assert.deepEqual(calls[0], ['tmux', 'capture-pane', '-p', '-t', 'cc-a']);
  await t.sendKeys('cc-a', ['Down', 'Enter']);
  assert.deepEqual(calls[1], ['tmux', 'send-keys', '-t', 'cc-a', 'Down', 'Enter']);
  await assert.rejects(t.sendKeys('x;y', ['Enter']), /bad name/);
});

test('list: 로그인 전용 세션은 목록에서 뺀다', async () => {
  const { run } = mk(() => 'cc-a|/w|1\ncc-authlogin|/w|2\n');
  assert.deepEqual((await createTmux(run).list()).map((s) => s.name), ['cc-a']);
});

test('capture: join이면 줄바꿈된 긴 주소를 잇는 -J', async () => {
  const { run, calls } = mk(() => 'x');
  await createTmux(run).capture('cc-a', { join: true });
  assert.deepEqual(calls[0], ['tmux', 'capture-pane', '-p', '-J', '-t', 'cc-a']);
});

test('start: wrap이 준 접두사를 명령 앞에 붙인다', async () => {
  const { run, calls } = mk(() => '');
  await createTmux(run, async (n) => ['/w.sh', `/cg/sess-${n}`]).start('cc-x', '/tmp', ['claude']);
  assert.deepEqual(calls[0], ['tmux', 'new-session', '-d', '-s', 'cc-x', '-c', '/tmp', '/w.sh', '/cg/sess-cc-x', 'claude']);
});
