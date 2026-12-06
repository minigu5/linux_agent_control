// claude가 직접 쓰는 ~/.claude/sessions/<pid>.json → tmux 세션 이름별 지금 대화 id.
// 폴더·최신 파일로 짐작하는 것보다 정확하다(같은 폴더에 세션 여럿, /clear로 id가 바뀐 경우도 맞음).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function readAll(dir, pick, alive = (pid) => {
  try { return /(^|\/)claude$/.test(readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')[0]); } catch { return false; }
}) {
  const out = new Map();
  let files; try { files = readdirSync(dir); } catch { return out; }
  for (const f of files) {
    if (!/^\d+\.json$/.test(f)) continue;
    let d; try { d = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
    const name = typeof d.tmux === 'string' ? d.tmux.split(':')[0] : '';
    if (!name || typeof d.sessionId !== 'string' || !d.sessionId || !alive(d.pid)) continue;
    const prev = out.get(name);
    if (!prev || (d.updatedAt || 0) > prev.updatedAt) out.set(name, { v: pick(d), updatedAt: d.updatedAt || 0 });
  }
  return new Map([...out].map(([k, o]) => [k, o.v]));
}

export const readClaudeSessions = (dir, alive) => readAll(dir, (d) => d.sessionId, alive);
// tmux 이름 → claude.ai 세션 주소. 이어하기를 하면 대화는 그대로인데 claude.ai 쪽 세션이 새로 생기므로,
// 대화 기록 파일(옛 주소가 남아 있고 새 주소는 한참 뒤에야 적힘)이 아니라 claude가 지금 쓰는 값을 본다.
export const readClaudeBridges = (dir, alive) => {
  const m = readAll(dir, (d) => (/^session_\w+$/.test(d.bridgeSessionId || '') ? `https://claude.ai/code/${d.bridgeSessionId}` : ''), alive);
  for (const [k, v] of m) if (!v) m.delete(k);
  return m;
};
