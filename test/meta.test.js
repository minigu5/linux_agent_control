import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMeta } from '../src/meta.js';
import { listIds } from '../src/history.js';

test('설정 저장·재로드, 빈 값은 항목 삭제', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'meta-')), 'm.json');
  const m = createMeta(f);
  m.set('a', { name: '이름', pinned: true });
  m.set('b', { hidden: true });
  assert.deepEqual(createMeta(f).get('a'), { name: '이름', pinned: true });
  assert.equal(createMeta(f).hiddenCount(), 1);
  m.set('a', { name: '', pinned: false });
  assert.deepEqual(createMeta(f).get('a'), {});
});

test('prune: 디스크에 없는 세션의 설정만 지운다', () => {
  const m = createMeta();
  m.set('keep', { pinned: true }); m.set('gone', { hidden: true });
  assert.equal(m.prune(new Set(['keep'])), 1);
  assert.deepEqual(m.get('keep'), { pinned: true });
  assert.deepEqual(m.get('gone'), {});
});

test('listIds: 모든 폴더의 jsonl id, 없는 폴더는 null', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ids-'));
  mkdirSync(join(root, 'p1')); mkdirSync(join(root, 'p2'));
  writeFileSync(join(root, 'p1', 'x.jsonl'), ''); writeFileSync(join(root, 'p2', 'y.jsonl'), ''); writeFileSync(join(root, 'p2', 'z.txt'), '');
  assert.deepEqual([...(await listIds(root))].sort(), ['x', 'y']);
  assert.equal(await listIds('/nonexistent/zzz'), null);
});
