import { readFileSync, writeFileSync, renameSync } from 'node:fs';

// 세션별 사용자 표시 설정(이름 바꾸기·고정·숨기기). Claude가 보관하는 대화 기록(jsonl)과는 별개의 우리 쪽 기록이다.
// 대화 기록이 Claude에 의해 지워지면(cleanupPeriodDays) prune()으로 같이 지운다.
const KEYS = ['name', 'pinned', 'hidden'];
export function createMeta(path = '') {
  let data = {};
  try { if (path) data = JSON.parse(readFileSync(path, 'utf8')) || {}; } catch { /* 없으면 빈 상태 */ }
  const save = () => { if (!path) return; const t = path + '.tmp'; writeFileSync(t, JSON.stringify(data)); renameSync(t, path); };
  return {
    get: (id) => data[id] || {},
    set(id, patch) {
      const cur = { ...(data[id] || {}) };
      for (const k of KEYS) {
        if (!(k in patch)) continue;
        const v = patch[k];
        if (!v) delete cur[k]; else cur[k] = v;
      }
      if (Object.keys(cur).length) data[id] = cur; else delete data[id];
      save();
    },
    // ids = 지금 디스크에 남아 있는 세션 id 전체. 없는 것의 설정은 지운다. 지운 개수를 돌려준다.
    prune(ids) {
      let n = 0;
      for (const id of Object.keys(data)) if (!ids.has(id)) { delete data[id]; n++; }
      if (n) save();
      return n;
    },
    hiddenCount: () => Object.values(data).filter((m) => m.hidden).length,
  };
}
