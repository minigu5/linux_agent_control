import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAutoTrust } from '../src/trust.js';

test('신뢰 확인창이 뜬 세션에만 Down+Enter를 보내고, 5초 안엔 다시 보내지 않는다', async () => {
  const keys = []; let t = 0;
  const screens = { a: 'Quick safety check: Is this a project you created or one you trust?', b: 'ready' };
  const tmux = { list: async () => [{ name: 'a' }, { name: 'b' }], capture: async (n) => screens[n], sendKeys: async (n, k) => { keys.push([n, k]); } };
  const at = createAutoTrust({ tmux, now: () => t });
  assert.equal(await at.tick(), 1);
  assert.deepEqual(keys, [['a', ['Down', 'Enter']]]);
  t = 2000; assert.equal(await at.tick(), 0);
  t = 6000; assert.equal(await at.tick(), 1);
});
