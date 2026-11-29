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

async function describe(file, id, mtime) {
  let cwd = '', title = NO_TITLE;
  try {
    for (const line of (await readHead(file)).split('\n')) {
      let o; try { o = JSON.parse(line); } catch { continue; }
      if (o?.cwd && !cwd) cwd = o.cwd;
      if (o?.type === 'user' && title === NO_TITLE) {
        const t = textOf(o.message?.content).replace(/\s+/g, ' ').trim();
        if (t) title = t.slice(0, 60);
      }
      if (cwd && title !== NO_TITLE) break;
    }
  } catch { /* 읽기 실패는 빈 항목으로 */ }
  return { id, cwd, title, mtime };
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
