import { mkdirSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, basename, isAbsolute, join, resolve } from 'node:path';

export const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** '~', '~/x' → 홈 기준 절대경로. 그 밖은 그대로. */
export const expand = (p, home = homedir()) =>
  p === '~' ? home : p.startsWith('~/') ? join(home, p.slice(2)) : p;

/** 홈 안의 절대경로는 '~'로 줄여 보여 준다. */
export const tilde = (abs, home = homedir()) =>
  abs === home ? '~' : abs.startsWith(home + '/') ? '~' + abs.slice(home.length) : abs;

/** 세션을 열 폴더로 쓸 수 있는 입력이면 절대경로, 아니면 null. '..' 조각은 거부. */
export function resolveCwd(input, home = homedir()) {
  if (typeof input !== 'string' || input.split('/').includes('..')) return null;
  const abs = expand(input, home);
  return isAbsolute(abs) && isDir(abs) ? resolve(abs) : null;
}

const byName = (a, b) => a.localeCompare(b, 'ko', { sensitivity: 'base', numeric: true });

/** 자동완성·탐색용. '끝이 /'이거나 '~'면 그 폴더 안, 아니면 마지막 조각을 접두사로 쓴다. */
export function listDirs(input, home = homedir(), limit = 200) {
  const abs = resolve(expand(input || '~/', home));
  const inside = !input || input === '~' || input.endsWith('/');
  const dir = inside ? abs : dirname(abs);
  const prefix = inside ? '' : basename(abs);
  const base = { path: tilde(dir, home), parent: dir === '/' ? null : tilde(dirname(dir), home), exists: isDir(dir), entries: [] };
  if (!base.exists) return base;
  let items;
  try { items = readdirSync(dir, { withFileTypes: true }); } catch { return { ...base, denied: true }; }
  base.entries = items
    .filter((d) => (d.isDirectory() || (d.isSymbolicLink() && isDir(join(dir, d.name)))))
    .filter((d) => d.name.startsWith(prefix) && (!d.name.startsWith('.') || prefix.startsWith('.')))
    .map((d) => d.name).sort(byName)
    .slice(0, limit)
    .map((name) => ({ name, path: tilde(join(dir, name), home) }));
  return base;
}

const SKIP = new Set(['node_modules', '__pycache__', 'venv', 'site-packages']);
/** 홈 아래 폴더를 이름으로 찾는다. 얕은 곳부터 depth단계까지, 숨김·의존성 폴더·심볼릭 링크는 들어가지 않는다. */
export function findDirs(q, home = homedir(), { depth = 4, limit = 30, budget = 4000 } = {}) {
  const needle = String(q || '').trim().toLowerCase();
  if (!needle) return [];
  const hits = [];
  let level = [home];
  for (let d = 1; d <= depth && level.length && budget > 0; d++) {
    const next = [];
    for (const dir of level) {
      if (budget-- <= 0) break;
      let items; try { items = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
      for (const it of items) {
        if (!it.isDirectory() || it.name.startsWith('.') || SKIP.has(it.name)) continue;
        const path = join(dir, it.name), low = it.name.toLowerCase();
        next.push(path);
        if (low.includes(needle)) hits.push({ name: it.name, path: tilde(path, home), rank: low === needle ? 0 : low.startsWith(needle) ? 1 : 2, d });
      }
    }
    level = next;
  }
  return hits.sort((a, b) => a.rank - b.rank || a.d - b.d || byName(a.path, b.path)).slice(0, limit).map(({ name, path }) => ({ name, path }));
}

/** 새 폴더. 성공하면 { path }, 아니면 { error: 'parent' | 'name' | 'exists' }. */
export function makeDir(parent, name, home = homedir()) {
  const dir = resolveCwd(parent, home);
  if (!dir) return { error: 'parent' };
  const n = typeof name === 'string' ? name.trim() : '';
  if (!n || n === '.' || n === '..' || n.length > 100 || /[/\x00-\x1f]/.test(n)) return { error: 'name' };
  try { mkdirSync(join(dir, n)); } catch (e) { if (e.code === 'EEXIST') return { error: 'exists' }; throw e; }
  return { path: tilde(join(dir, n), home) };
}
