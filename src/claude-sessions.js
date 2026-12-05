// claude가 직접 쓰는 ~/.claude/sessions/<pid>.json → tmux 세션 이름별 지금 대화 id.
// 폴더·최신 파일로 짐작하는 것보다 정확하다(같은 폴더에 세션 여럿, /clear로 id가 바뀐 경우도 맞음).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readClaudeSessions(dir, alive = (pid) => {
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
    if (!prev || (d.updatedAt || 0) > prev.updatedAt) out.set(name, { id: d.sessionId, updatedAt: d.updatedAt || 0 });
  }
  return new Map([...out].map(([k, v]) => [k, v.id]));
}
