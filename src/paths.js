import { readdirSync, statSync } from 'node:fs';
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

/** 자동완성·탐색용. '끝이 /'이거나 '~'면 그 폴더 안, 아니면 마지막 조각을 접두사로 쓴다. */
export function listDirs(input, home = homedir(), limit = 200) {
  const abs = resolve(expand(input || '~/', home));
  const inside = !input || input === '~' || input.endsWith('/');
  const dir = inside ? abs : dirname(abs);
  const prefix = inside ? '' : basename(abs);
  const base = { path: tilde(dir, home), parent: dir === '/' ? null : tilde(dirname(dir), home), exists: isDir(dir), entries: [] };
  if (!base.exists) return base;
  let items;
  try { items = readdirSync(dir, { withFileTypes: true }); } catch { return { ...base, entries: [] }; }
  base.entries = items
    .filter((d) => (d.isDirectory() || (d.isSymbolicLink() && isDir(join(dir, d.name)))))
    .filter((d) => d.name.startsWith(prefix) && (!d.name.startsWith('.') || prefix.startsWith('.')))
    .map((d) => d.name).sort()
    .slice(0, limit)
    .map((name) => ({ name, path: tilde(join(dir, name), home) }));
  return base;
}
