// 세션마다 cgroup 메모리 상한 — 한 세션이 메모리를 다 먹어도 그 세션 안의 큰 프로그램만 죽고
// 다른 세션·패널은 산다(2026-12-05: 테스트 무한 루프가 14GB를 채워 패널 전체가 재시작된 사고).
// 유닛에 Delegate=yes가 있어야 쓸 수 있다(deploy/systemd). 없으면 조용히 끄고 한 줄만 남긴다.
import { readFileSync, writeFileSync, mkdirSync, readdirSync, rmdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const WRAP = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'cg-exec.sh');

// "8G", "512M", "max", "0"(끔) → memory.max에 쓸 값 또는 null
export function parseMax(v) {
  const s = String(v ?? '').trim();
  if (!s || s === '0') return null;
  if (s === 'max') return 'max';
  const m = s.match(/^(\d+)([KMG]?)$/i);
  if (!m) return null;
  return String(Number(m[1]) * { '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[m[2].toUpperCase()]);
}

export function createCgroup({ fsRoot = '/sys/fs/cgroup', selfCgroup = '/proc/self/cgroup', pid = process.pid, max = '8G', log = console.log } = {}) {
  const limit = parseMax(max);
  let base = null;

  const sweep = () => {
    for (const d of readdirSync(base)) {
      if (!d.startsWith('sess-')) continue;
      try { rmdirSync(join(base, d)); } catch { /* 프로세스가 남아 있으면 비어 있지 않음 */ }
    }
  };

  return {
    get enabled() { return base !== null; },
    // 시작할 때 한 번: 자기를 panel 잎으로 옮긴 뒤(내부 프로세스 금지 규칙) 하위에 memory를 켠다.
    setup() {
      if (!limit) { log('[cgroup] 세션 메모리 상한 꺼짐(PANEL_SESSION_MEM_MAX=0)'); return false; }
      try {
        const line = readFileSync(selfCgroup, 'utf8').split('\n').find((l) => l.startsWith('0::'));
        let rel = line.slice(3).trim();
        if (rel.endsWith('/panel')) rel = rel.slice(0, -'/panel'.length);
        const b = join(fsRoot, rel);
        mkdirSync(join(b, 'panel'), { recursive: true });
        writeFileSync(join(b, 'panel', 'cgroup.procs'), String(pid));
        writeFileSync(join(b, 'cgroup.subtree_control'), '+memory');
        base = b;
        sweep();
        log(`[cgroup] 세션마다 메모리 상한 ${max}`);
        return true;
      } catch (e) {
        log(`[cgroup] 세션 메모리 상한을 못 켬(유닛에 Delegate=yes 필요, 다음 재시작부터): ${e.code || e.message}`);
        return false;
      }
    },
    // tmux new-session 앞에 붙일 argv. 실패하면 상한 없이 그냥 실행([]).
    async wrap(name) {
      if (!base) return [];
      try {
        try { sweep(); } catch { /* 무시 */ }
        const dir = join(base, `sess-${name}`);
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'memory.max'), limit);
        return [WRAP, dir];
      } catch (e) {
        log(`[cgroup] ${name} 상한 못 검: ${e.code || e.message}`);
        return [];
      }
    },
  };
}
