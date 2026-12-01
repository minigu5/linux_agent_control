import { readdir, stat, open } from 'node:fs/promises';
import { join } from 'node:path';

const NO_TITLE = '(제목 없음)';
const HEAD_BYTES = 64 * 1024;

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c?.text || '')).join(' ');
  return '';
}

async function readHead(file) {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally { await fh.close(); }
}

async function readTail(file) {
  const fh = await open(file, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - HEAD_BYTES);
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await fh.read(buf, 0, buf.length, start);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally { await fh.close(); }
}

// 시스템이 끼워 넣은 글(<local-command-caveat>·<system-reminder>), 첨부 경로, 컨텍스트 표는 제목으로 쓰지 않는다.
const isNoise = (t) => t.startsWith('<') || t.startsWith('@"') || t.startsWith('## Context Usage');
const aiTitleOf = (text, last) => {
  let found = '';
  for (const line of text.split('\n')) {
    if (!line.includes('"ai-title"')) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o?.type === 'ai-title' && o.aiTitle) found = o.aiTitle;
  }
  return found || last;
};

const cache = new Map();   // 파일 → {mtime, 결과}. 안 바뀐 파일은 다시 읽지 않는다
async function describe(file, id, mtime) {
  const hit = cache.get(file);
  if (hit && hit.mtime === mtime) return hit.v;
  const v = await describeRead(file, id, mtime);
  cache.set(file, { mtime, v });
  return v;
}
async function describeRead(file, id, mtime) {
  let cwd = '', title = NO_TITLE, ai = '';
  try {
    const head = await readHead(file);
    for (const line of head.split('\n')) {
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o?.cwd && !cwd) cwd = o.cwd;
      if (o?.type === 'user' && title === NO_TITLE) {
        const t = textOf(o.message?.content).replace(/\s+/g, ' ').trim();
        if (t && !isNoise(t)) title = t.slice(0, 60);
      }
    }
    ai = aiTitleOf(head, '');
    ai = aiTitleOf(await readTail(file), ai);   // 제목은 대화가 진행되며 뒤쪽에 갱신된다
  } catch { /* 읽기 실패는 빈 항목으로 */ }
  return { id, cwd, title: (ai || title).slice(0, 60), mtime };
}

export async function listPast(projectsDir, limit = 30) {
  let dirs;
  try { dirs = await readdir(projectsDir); } catch { return []; }
  const files = [];
  for (const d of dirs) {
    let names; try { names = await readdir(join(projectsDir, d)); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue;
      const f = join(projectsDir, d, n);
      try { files.push({ f, id: n.slice(0, -6), mtime: (await stat(f)).mtimeMs }); } catch { /* skip */ }
    }
  }
  files.sort((a, b) => b.mtime - a.mtime);
  return Promise.all(files.slice(0, limit).map((x) => describe(x.f, x.id, x.mtime)));
}

// 디스크에 남아 있는 세션 id 전체. 폴더를 못 읽으면 null(호출한 쪽이 정리를 건너뛰게).
export async function listIds(projectsDir) {
  let dirs;
  try { dirs = await readdir(projectsDir); } catch { return null; }
  const ids = new Set();
  for (const d of dirs) {
    let names; try { names = await readdir(join(projectsDir, d)); } catch { continue; }
    for (const n of names) if (n.endsWith('.jsonl')) ids.add(n.slice(0, -6));
  }
  return ids;
}
