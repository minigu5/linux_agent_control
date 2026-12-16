import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listPast } from '../src/history.js';

const setup = () => {
  const root = mkdtempSync(join(tmpdir(), 'hist-'));
  const p = join(root, '-work-a'); mkdirSync(p);
  const put = (name, content, mtime) => { const f = join(p, name); writeFileSync(f, content); utimesSync(f, mtime, mtime); };
  put('good.jsonl', JSON.stringify({ type: 'user', cwd: '/work/a', message: { role: 'user', content: '안녕 이 세션은 제목이 되어야 한다' } }) + '\n', 300);
  put('empty.jsonl', '', 200);
  put('broken.jsonl', 'not json\n' + JSON.stringify({ type: 'user', cwd: '/work/b', message: { content: [{ type: 'text', text: '두번째 형식' }] } }) + '\n', 100);
  return root;
};

test('정상·빈 파일·깨진 줄을 최신순으로', async () => {
  const r = await listPast(setup());
  assert.deepEqual(r.map((x) => x.id), ['good', 'empty', 'broken']);
  assert.equal(r[0].title, '안녕 이 세션은 제목이 되어야 한다');
  assert.equal(r[0].cwd, '/work/a');
  assert.equal(r[1].title, '(제목 없음)');
  assert.equal(r[2].title, '두번째 형식');
  assert.equal(r[2].cwd, '/work/b');
});

test('없는 디렉터리는 []', async () => {
  assert.deepEqual(await listPast('/nonexistent/zzz'), []);
});

test('limit 적용, 제목 60자 제한', async () => {
  const root = setup();
  assert.equal((await listPast(root, 1)).length, 1);
  const p = join(root, '-work-a');
  writeFileSync(join(p, 'long.jsonl'), JSON.stringify({ type: 'user', cwd: '/x', message: { content: 'a'.repeat(100) } }) + '\n');
  const r = await listPast(root);
  assert.equal(r[0].title.length, 60);
});

test('제목: 마지막 ai-title(꼬리에 있어도) > 첫 사용자 말, 시스템 잡음은 건너뜀', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hist2-')); const p = join(root, '-w'); mkdirSync(p);
  const u = (t) => JSON.stringify({ type: 'user', cwd: '/w', message: { content: t } });
  const big = JSON.stringify({ type: 'assistant', pad: 'x'.repeat(200_000) });
  writeFileSync(join(p, 'ai.jsonl'), [u('첫 말'), JSON.stringify({ type: 'ai-title', aiTitle: '옛 제목' }), big, JSON.stringify({ type: 'ai-title', aiTitle: '새 제목' })].join('\n') + '\n');
  writeFileSync(join(p, 'noise.jsonl'), [u('<local-command-caveat>x</local-command-caveat>'), u('<system-reminder>y</system-reminder>'), u('진짜 질문')].join('\n') + '\n');
  const r = Object.fromEntries((await listPast(root)).map((x) => [x.id, x]));
  assert.equal(r.ai.title, '새 제목');
  assert.equal(r.noise.title, '진짜 질문');
});

test('대화 기록 속 claude.ai 세션 주소를 뽑는다(가장 마지막 것)', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hist-'));
  const p = join(root, '-w'); mkdirSync(p);
  writeFileSync(join(p, 'a.jsonl'), JSON.stringify({ type: 'system', cwd: '/w', content: 'active https://claude.ai/code/session_AAA111' }) + '\n' + JSON.stringify({ type: 'system', content: 'https://claude.ai/code/session_BBB222' }) + '\n');
  writeFileSync(join(p, 'b.jsonl'), JSON.stringify({ type: 'user', cwd: '/w', message: { content: 'hi' } }) + '\n');
  const r = Object.fromEntries((await listPast(root)).map((x) => [x.id, x]));
  assert.equal(r.a.claudeUrl, 'https://claude.ai/code/session_BBB222');
  assert.equal(r.b.claudeUrl, '');
});

test('empty: 제목도 모델 응답도 없는 것만 true', async () => {
  const root = mkdtempSync(join(tmpdir(), 'hist3-')); const p = join(root, '-w'); mkdirSync(p);
  const u = (content) => JSON.stringify({ type: 'user', cwd: '/w', message: { content } });
  const a = (model) => JSON.stringify({ type: 'assistant', message: { model, content: [{ type: 'text', text: 'ok' }] } });
  const put = (n, lines) => writeFileSync(join(p, n + '.jsonl'), lines.join('\n') + '\n');
  put('none', [JSON.stringify({ type: 'system', cwd: '/w' })]);
  put('clear', [u('<command-name>/clear</command-name>')]);
  put('context', [u('## Context Usage'), a('<synthetic>')]);
  put('image', [u([{ type: 'image' }]), a('claude-x')]);
  put('talk', [u('질문')]);
  put('big', [u('<x>'), JSON.stringify({ type: 'attachment', pad: 'x'.repeat(300_000) })]);
  const r = Object.fromEntries((await listPast(root)).map((x) => [x.id, x.empty]));
  assert.deepEqual(r, { none: true, clear: true, context: true, image: false, talk: false, big: false });
});
