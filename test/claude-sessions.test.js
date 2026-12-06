import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readClaudeSessions, readClaudeBridges } from '../src/claude-sessions.js';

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

test('claude.ai 주소는 tmux 이름별 최신 bridgeSessionId, 없으면 빠진다', () => {
  const d = mkdtempSync(join(tmpdir(), 'cb-'));
  const w = (pid, o) => writeFileSync(join(d, `${pid}.json`), JSON.stringify({ pid, sessionId: 's', ...o }));
  w(1, { tmux: 'cc-a:@0.%0', updatedAt: 1, bridgeSessionId: 'session_OLD' });
  w(2, { tmux: 'cc-a:@0.%0', updatedAt: 5, bridgeSessionId: 'session_NEW' });
  w(3, { tmux: 'cc-b:@1.%1', updatedAt: 1 });
  const m = readClaudeBridges(d, () => true);
  assert.deepEqual([...m], [['cc-a', 'https://claude.ai/code/session_NEW']]);
});
