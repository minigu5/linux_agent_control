// 재시작·재부팅·비정상 종료로 죽은 claude 세션을 대화 이력 그대로 다시 띄운다.
// 작업 중(esc to interrupt 표시)이던 세션은 이어하라는 말도 한 번 보낸다.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const BUSY_RE = /esc to interrupt/;
const READY_RE = /❯/;
const DEFAULT_PROMPT = '서버 재시작이나 오류로 작업이 중간에 끊겼어. 직전 작업이 어디까지 됐는지 먼저 확인하고, 끝나지 않은 부분을 이어서 계속해 줘.';
const MAX_TRIES = 3, TRY_WINDOW = 10 * 60_000;
// 프로세스 수·메모리 한도에 걸린 직후 2분 안에 사라진 세션은, 쉬는 중이었어도 사용자가 끝낸 게 아니라 눌려 죽은 것이다
// (2026-12-13: pids 한도 사고로 쉬던 세션 둘이 말없이 목록에서 빠짐)
const PRESSURE_WINDOW = 2 * 60_000, RETRY_GAP = 20_000;

export function createSupervisor({
  tmux, listPast, claudeResume, newName, statePath, home, idsByTmux = () => new Map(), pressure = () => 0, titleOf = async () => '',
  now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = console.log, prompt = DEFAULT_PROMPT, enabled = true, readyWaitMs = 90_000, staggerMs = 3000,
}) {
  let state = { sessions: {} };
  let stopping = false;
  let tickCount = 0;
  let lastPressure = null, pressureAt = 0;

  const load = () => {
    try { const s = JSON.parse(readFileSync(statePath, 'utf8')); if (s && typeof s.sessions === 'object') state = s; } catch { /* 없으면 빈 상태 */ }
  };
  const save = () => {
    try {
      mkdirSync(dirname(statePath), { recursive: true });
      writeFileSync(`${statePath}.tmp`, JSON.stringify(state, null, 1), { mode: 0o600 });
      renameSync(`${statePath}.tmp`, statePath);
    } catch (e) { log(`[supervisor] 상태 저장 실패: ${e.message}`); }
  };

  const track = (name, { id = '', cwd }) => {
    if (!enabled) return;
    state.sessions[name] = { id, cwd, busy: false, tries: [], ...(state.sessions[name] || {}), id, cwd };
    save();
  };
  const forget = (name) => { if (state.sessions[name]) { delete state.sessions[name]; save(); } };

  // 같은 폴더에서 도는 세션이 하나뿐이면 그 폴더의 가장 최근 대화 파일이 이 세션의 것이다.
  const refreshIds = async (running, only = null) => {
    const byCwd = new Map();
    for (const s of running) { const e = state.sessions[s.name]; if (e) byCwd.set(e.cwd, [...(byCwd.get(e.cwd) || []), s.name]); }
    const past = await listPast(undefined, 80).catch(() => []);
    for (const [cwd, names] of byCwd) {
      if (names.length !== 1 || (only && !only.has(names[0]))) continue;
      const newest = past.filter((p) => p.cwd === cwd).sort((a, b) => b.mtime - a.mtime)[0];
      const e = state.sessions[names[0]];
      if (newest && newest.id !== e.id) { e.id = newest.id; }
    }
  };

  const waitReady = async (name) => {
    const until = now() + readyWaitMs;
    while (now() < until) {
      const pane = await tmux.capture(name).catch(() => '');
      if (READY_RE.test(pane) && !/Do you trust|trust this folder/.test(pane)) return true;
      await sleep(1500);
    }
    return false;
  };

  const recover = async (oldName, entry) => {
    const tries = (entry.tries || []).filter((t) => now() - t < TRY_WINDOW);
    if (tries.length && now() - tries[tries.length - 1] < RETRY_GAP) return;   // 한도가 아직 안 풀렸을 수 있어 잠깐 쉰다(기록은 남김)
    if (!entry.id) { log(`[supervisor] ${oldName}: 세션 id를 몰라 건너뜀`); delete state.sessions[oldName]; return; }
    if (tries.length >= MAX_TRIES) { log(`[supervisor] ${oldName}: 10분 안에 ${MAX_TRIES}번 실패해 포기`); delete state.sessions[oldName]; return; }
    const name = newName();
    delete state.sessions[oldName];
    state.sessions[name] = { id: entry.id, cwd: entry.cwd, busy: false, tries: [...tries, now()] };
    save();
    try {
      const title = await Promise.resolve(titleOf(entry.id)).catch(() => '');
      await tmux.start(name, entry.cwd, claudeResume(entry.id, name, title));
    } catch (e) {
      log(`[supervisor] ${oldName} 다시 띄우기 실패: ${e.message}`);
      state.sessions[name].busy = true;   // 다음 점검에서 다시 시도(10분 3번까지)
      save();
      return;
    }
    log(`[supervisor] ${oldName} → ${name} 이어서 실행${entry.busy ? ' (작업 중이었음)' : ''}`);
    if (entry.busy) {
      if (await waitReady(name)) {
        await tmux.sendText(name, prompt);
        await sleep(300);
        await tmux.sendKeys(name, ['Enter']);
      } else log(`[supervisor] ${name}: 입력 준비가 안 돼 이어하라는 말은 못 보냄`);
    }
  };

  // 패널이 시작될 때: 마지막 기록에 있던 세션 중 지금 없는 것을 모두 되살린다(재부팅·서비스 재시작).
  const recoverAll = async () => {
    if (!enabled) return;
    load();
    let running;
    try { running = await tmux.list(); } catch (e) { log(`[supervisor] tmux 확인 실패: ${e.message}`); return; }
    const alive = new Set(running.map((s) => s.name));
    for (const [name, entry] of Object.entries({ ...state.sessions })) {
      if (alive.has(name)) continue;
      await recover(name, entry);
      await sleep(staggerMs);
    }
    save();
  };

  // 주기 점검: 작업 중 표시를 기록하고, 작업 중에 사라진 세션은 바로 되살린다.
  const tick = async () => {
    if (!enabled || stopping) return;
    let running;
    try { running = await tmux.list(); } catch { return; }
    if (stopping) return;
    const alive = new Set(running.map((s) => s.name));
    let p = lastPressure; try { p = pressure(); } catch { /* 못 읽으면 변화 없음 */ }
    if (lastPressure !== null && p > lastPressure) { pressureAt = now(); log('[supervisor] 프로세스·메모리 한도에 걸림 — 사라진 세션을 되살림 대상으로 본다'); }
    lastPressure = p;
    for (const s of running) {
      if (!state.sessions[s.name]) state.sessions[s.name] = { id: '', cwd: s.cwd, busy: false, tries: [] };
      const pane = await tmux.capture(s.name).catch(() => null);
      if (pane !== null) state.sessions[s.name].busy = BUSY_RE.test(pane);
    }
    let known = new Map();
    try { known = idsByTmux(); } catch { /* 없으면 짐작으로 */ }
    for (const s of running) { const id = known.get(s.name); if (id) state.sessions[s.name].id = id; }
    const unknown = running.filter((s) => !known.has(s.name));
    if (unknown.length && (tickCount % 12 === 0 || unknown.some((s) => !state.sessions[s.name].id))) await refreshIds(running, new Set(unknown.map((s) => s.name)));
    tickCount++;
    for (const [name, entry] of Object.entries({ ...state.sessions })) {
      if (alive.has(name) || stopping) continue;
      if (entry.busy || now() - pressureAt < PRESSURE_WINDOW) await recover(name, entry);   // 작업 중이거나 한도에 눌려 사라짐 → 끊긴 것
      else delete state.sessions[name];                      // 쉬는 중에 사라짐 → 사용자가 끝낸 것
    }
    save();
  };

  const stop = () => { stopping = true; };
  const resume = () => { stopping = false; };
  const snapshot = () => JSON.parse(JSON.stringify(state));
  return { track, forget, tick, recoverAll, stop, resume, snapshot, load };
}
