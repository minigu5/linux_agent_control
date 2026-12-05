import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readClaudeSessions } from '../src/claude-sessions.js';

test('살아 있는 claude 세션 파일만, tmux 이름별 최신 id', () => {
  const d = mkdtempSync(join(tmpdir(), 'cs-'));
  const w = (pid, o) => writeFileSync(join(d, `${pid}.json`), JSON.stringify({ pid, ...o }));
  w(1, { sessionId: 'old', tmux: 'cc-a:@0.%0', updatedAt: 1 });
  w(2, { sessionId: 'new', tmux: 'cc-a:@0.%0', updatedAt: 5 });
  w(3, { sessionId: 'dead', tmux: 'cc-b:@1.%1', updatedAt: 9 });
  w(4, { sessionId: 'notmux' });
  writeFileSync(join(d, '5.abc.key'), 'x');
  writeFileSync(join(d, '6.json'), '{bad');
  const m = readClaudeSessions(d, (pid) => pid !== 3);
  assert.deepEqual([...m], [['cc-a', 'new']]);
});

test('폴더가 없으면 빈 Map', () => {
  assert.equal(readClaudeSessions('/nonexistent-x').size, 0);
});
