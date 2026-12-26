// 5시간·주간 사용량 한도로 멈춘 세션을, 한도가 풀리면 이어하라는 말을 보내 다시 움직인다.
// (--remote-control로 띄운 세션은 claude가 스스로 이어가지 않는다.)
// 대화 기록(.jsonl)의 마지막 대화가 한도 오류(error: rate_limit)인 세션만 대상 — 기록이 근거라 화면 문구에 덜 기댄다.
import { openSync, readSync, fstatSync, closeSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { readyForInput } from './pane.js';

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const DEFAULT_PROMPT = '사용량 한도가 풀렸어. 한도 때문에 멈췄던 작업이 어디까지 됐는지 확인하고 이어서 계속해 줘.';
const MARGIN = 2 * 60_000, MIN_GAP = 20 * 60_000, FALLBACK = 60 * 60_000;

// tz 기준 벽시계 시각(y,mo,d,h,mi)을 UTC ms로
function zoned(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo, d, h, mi);
  const off = (t) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
      .formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - t;
  };
  let t = guess - off(guess);
  t = guess - off(t);
  return t;
}

function parts(t, tz) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' })
    .formatToParts(new Date(t)).map((x) => [x.type, Number(x.value)]));
}

// "resets 3:20am (UTC)" · "resets Dec 5, 10pm (Asia/Seoul)" → 한도가 풀리는 UTC ms(메시지 시각 이후 첫 시점). 모르면 null.
export function parseReset(text, at) {
  const m = String(text).match(/resets\s+(?:([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*(?:\(([^)]+)\))?/i);
  if (!m) return null;
  const [, mon, day, hh, mm = '0', ap, tz = 'UTC'] = m;
  let h = Number(hh) % 12; if (ap.toLowerCase() === 'pm') h += 12;
  try {
    const p = parts(at, tz);
    if (mon) {
      const mo = MONTHS[mon.toLowerCase()]; if (mo === undefined) return null;
      let t = zoned(p.year, mo, Number(day), h, Number(mm), tz);
      if (t < at - 86_400_000) t = zoned(p.year + 1, mo, Number(day), h, Number(mm), tz);
      return t;
    }
    let t = zoned(p.year, p.month - 1, p.day, h, Number(mm), tz);
    if (t <= at) t = zoned(p.year, p.month - 1, p.day + 1, h, Number(mm), tz);
    return t;
  } catch { return null; }   // 모르는 시간대
}

const textOf = (c) => (typeof c === 'string' ? c : (c || []).map((x) => x?.text || '').join(''));

// 한도 뒤에 쌓여도 대화를 이은 게 아닌 기록: 백그라운드 작업 알림, 내장 명령(/model, /compact 등)과 그 출력, 압축 요약.
// 사람이 부른 스킬·명령은 origin이 있어 여기에 걸리지 않는다.
const LOCAL_RE = /^<(command-name|local-command-|artifact-content-authored-by-others)/;
const notTalk = (d) => d.isMeta || d.isCompactSummary || d.origin?.kind === 'task-notification'
  || (d.type === 'user' && !d.origin && LOCAL_RE.test(textOf(d.message?.content)));

// 기록 끝에서 마지막 대화(user/assistant)를 본다. 그게 한도 오류면 { uuid, at, text }.
export function lastLimit(file, tailBytes = 256 * 1024) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size, start = Math.max(0, size - tailBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= (start ? 1 : 0); i--) {
      let d; try { d = JSON.parse(lines[i]); } catch { continue; }
      if (d.type !== 'user' && d.type !== 'assistant') continue;
      if (notTalk(d)) continue;
      if (d.type === 'assistant' && d.error === 'rate_limit') {
        return { uuid: d.uuid, at: Date.parse(d.timestamp), text: textOf(d.message?.content) };
      }
      return null;
    }
  } catch { /* 파일 없음 */ } finally { if (fd !== undefined) closeSync(fd); }
  return null;
}

// 기록 끝에서 마지막 assistant 응답의 usage로 컨텍스트 크기(입력 토큰 합)를 구한다. 모르면 0.
export function lastContextTokens(file, tailBytes = 1024 * 1024) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const size = fstatSync(fd).size, start = Math.max(0, size - tailBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    for (let i = lines.length - 1; i >= (start ? 1 : 0); i--) {
      let d; try { d = JSON.parse(lines[i]); } catch { continue; }
      if (d.type === 'system' && d.subtype === 'compact_boundary') return d.compactMetadata?.postTokens || 0;   // 압축 뒤 첫 응답 전: 압축 전 usage를 쓰지 않는다
      const u = d.type === 'assistant' && !d.isApiErrorMessage ? d.message?.usage : null;
      if (u) return (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    }
  } catch { /* 파일 없음 */ } finally { if (fd !== undefined) closeSync(fd); }
  return 0;
}

export function createLimitResumer({
  tmux, idsByTmux, projectsDir, now = () => Date.now(), log = console.log, prompt = DEFAULT_PROMPT,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), findFile,
}) {
  const sent = new Set();          // 이미 이어하라고 보낸 한도 메시지 uuid
  const lastSent = new Map();      // 세션 이름 → 마지막으로 보낸 시각
  const waiting = new Map();       // 세션 이름 → 로그 한 번만
  const send = async (name, text) => { await tmux.sendText(name, text); await sleep(300); await tmux.sendKeys(name, ['Enter']); };
  const find = findFile || ((id) => {
    try {
      for (const d of readdirSync(projectsDir)) { const f = join(projectsDir, d, `${id}.jsonl`); if (existsSync(f)) return f; }
    } catch { /* 없음 */ }
    return null;
  });

  const tick = async () => {
    const running = await tmux.list().catch(() => []);
    const ids = idsByTmux();
    for (const s of running) {
      const id = ids.get(s.name); if (!id) continue;
      const file = find(id); if (!file) continue;
      const lim = lastLimit(file);
      if (!lim || sent.has(lim.uuid)) { waiting.delete(s.name); continue; }
      const reset = parseReset(lim.text, lim.at);
      const due = (reset ?? lim.at + FALLBACK) + MARGIN;
      if (waiting.get(s.name) !== lim.uuid) {
        waiting.set(s.name, lim.uuid);
        log(`[limits] ${s.name}: 사용량 한도로 멈춤 — ${new Date(due).toISOString()}에 이어하기`);
      }
      if (now() < due || now() - (lastSent.get(s.name) || 0) < MIN_GAP) continue;
      const pane = await tmux.capture(s.name).catch(() => '');
      if (!readyForInput(pane, { background: true })) continue;   // 일하는 중, 선택창, 또는 claude 자체의 대기 중
      sent.add(lim.uuid); lastSent.set(s.name, now());
      await tmux.sendKeys(s.name, ['C-u']);   // 쓰다 만 글에 이어 붙지 않게
      await send(s.name, prompt);
      log(`[limits] ${s.name}: 한도가 풀려 이어하라는 말을 보냄`);
    }
  };
  return { tick };
}
