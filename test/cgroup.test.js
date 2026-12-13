import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCgroup, parseMax, parseCount, readPressure } from '../src/cgroup.js';

const fake = (rel = '/system.slice/claude-panel.service') => {
  const root = mkdtempSync(join(tmpdir(), 'cg-'));
  mkdirSync(join(root, rel), { recursive: true });
  const self = join(root, 'self');
  writeFileSync(self, `0::${rel}\n`);
  return { root, self, base: join(root, rel) };
};

test('parseMax', () => {
  assert.equal(parseMax('8G'), String(8 * 1024 ** 3));
  assert.equal(parseMax('512m'), String(512 * 1024 ** 2));
  assert.equal(parseMax('max'), 'max');
  assert.equal(parseMax('0'), null);
  assert.equal(parseMax('lots'), null);
});

test('parseCount', () => {
  assert.equal(parseCount('400'), '400');
  assert.equal(parseCount('max'), 'max');
  assert.equal(parseCount('0'), null);
  assert.equal(parseCount('x'), null);
});

test('setup: 자기를 panel 잎으로 옮긴 뒤 memory를 켜고, wrap은 상한 쓴 디렉터리와 래퍼를 준다', async () => {
  const { root, self, base } = fake();
  const cg = createCgroup({ fsRoot: root, selfCgroup: self, pid: 42, max: '1G', log: () => {} });
  assert.equal(cg.setup(), true);
  assert.equal(readFileSync(join(base, 'panel', 'cgroup.procs'), 'utf8'), '42');
  assert.equal(readFileSync(join(base, 'cgroup.subtree_control'), 'utf8'), '+memory +pids');
  const pre = await cg.wrap('cc-a');
  assert.match(pre[0], /scripts\/cg-exec\.sh$/);
  assert.equal(pre[1], join(base, 'sess-cc-a'));
  assert.equal(readFileSync(join(pre[1], 'memory.max'), 'utf8'), String(1024 ** 3));
  assert.equal(readFileSync(join(pre[1], 'pids.max'), 'utf8'), '400');
});

test('setup: 이미 panel 잎 안에 있으면(재실행) 위 단계를 기준으로', () => {
  const { root, self, base } = fake('/system.slice/x.service/panel');
  const cg = createCgroup({ fsRoot: root, selfCgroup: self, pid: 1, log: () => {} });
  assert.equal(cg.setup(), true);
  assert.ok(existsSync(join(root, '/system.slice/x.service/panel/cgroup.procs')));
  assert.ok(!existsSync(join(base, 'panel')));
});

test('setup: 쓸 수 없으면(Delegate 없음) 꺼지고 wrap은 빈 배열', async () => {
  const { root, self, base } = fake();
  chmodSync(base, 0o500);
  const logs = [];
  const cg = createCgroup({ fsRoot: root, selfCgroup: self, log: (m) => logs.push(m) });
  assert.equal(cg.setup(), false);
  assert.equal(cg.enabled, false);
  assert.deepEqual(await cg.wrap('cc-a'), []);
  assert.match(logs[0], /Delegate/);
  chmodSync(base, 0o700);
});

test('MEM_MAX·PIDS_MAX 둘 다 0이면 끔', async () => {
  const { root, self } = fake();
  const cg = createCgroup({ fsRoot: root, selfCgroup: self, max: '0', pidsMax: '0', log: () => {} });
  assert.equal(cg.setup(), false);
  assert.deepEqual(await cg.wrap('cc-a'), []);
});

test('빈 sess- 디렉터리는 치운다', async () => {
  const { root, self, base } = fake();
  mkdirSync(join(base, 'sess-cc-old'), { recursive: true });
  const cg = createCgroup({ fsRoot: root, selfCgroup: self, log: () => {} });
  cg.setup();
  assert.ok(!existsSync(join(base, 'sess-cc-old')));
});

test('readPressure: 유닛과 세션 cgroup의 pids max·oom_kill 합', () => {
  const { root, self, base } = fake();
  writeFileSync(join(base, 'pids.events'), 'max 409\n');
  writeFileSync(join(base, 'memory.events'), 'low 0\nhigh 0\nmax 7\noom 0\noom_kill 2\n');
  mkdirSync(join(base, 'sess-cc-a'));
  writeFileSync(join(base, 'sess-cc-a', 'pids.events'), 'max 5\n');
  assert.equal(readPressure({ fsRoot: root, selfCgroup: self }), 409 + 2 + 5);
});
