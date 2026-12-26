import http from 'node:http';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { resolveCwd, listDirs, findDirs, makeDir, isDir, expand, tilde } from './paths.js';
import { createMeta } from './meta.js';
import { TRUST_RE, ACCOUNT_RE } from './trust.js';
import { createAuth } from './auth.js';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const ID_RE = /^[A-Za-z0-9-]+$/;
const FAVICON = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'favicon.svg');
const INDEX = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'index.html');

const safeEqual = (a, b) => {
  const x = crypto.createHash('sha256').update(a).digest();
  const y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
};
const NAME_RE = /^cc-[A-Za-z0-9-]+$/;
const newName = () => 'cc-' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');

const fails = new Map(); // ip -> [timestamps]
const WINDOW = 60_000, MAX_FAILS = 10;
const recent = (ip) => { const t = (fails.get(ip) || []).filter((x) => Date.now() - x < WINDOW); fails.set(ip, t); return t; };

// 같은 세션을 두 곳(예: 따로 띄운 `claude /rc`)에서 쓰면 RC가 서로 뺏어(4090) 둘 다 끊긴다. 그래서 살아 있는 claude가 쓰는 세션은 다시 열지 않는다.
// 판단은 claude가 적는 ~/.claude/sessions/<pid>.json(processes)으로 한다. 이걸 못 읽을 때만 '기록이 방금 바뀜'으로 짐작한다
// — claude는 꺼질 때도 기록을 한 번 쓰므로, 짐작을 늘 쓰면 닫은 직후 이어하기가 45초 동안 막힌다.
const ACTIVE_MS = 45_000;
// known = 세션 파일로 이미 확인한 pid. 실행 인자의 id는 /clear 뒤엔 옛것이라, 세션 파일이 없는 프로세스에만 본다.
function runningElsewhereDefault(id, known = new Set()) {
  try {
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid) || known.has(Number(pid))) continue;
      let argv; try { argv = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); } catch { continue; }
      if (/(^|\/)claude$/.test(argv[0]) && argv.includes(id)) return true;
    }
  } catch { /* /proc 없음 */ }
  return false;
}

// tmux 이름 → claude 세션 id: 그 tmux 창의 프로세스 자손 중 `claude ... --resume|--session-id <id>`를 찾는다.
// (--remote-control에 이름을 넘기면 claude.ai에 cc-… 이름이 그대로 보여서, 이름 없이 띄우고 프로세스 계통으로 찾는다.)
function sessionIdOfDefault(name) {
  try {
    const panePid = execFileSync('tmux', ['list-panes', '-t', name, '-F', '#{pane_pid}'], { encoding: 'utf8' }).split('\n')[0].trim();
    if (!panePid) return '';
    const ppid = (pid) => { try { return readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) \S+ /, '').split(' ')[0]; } catch { return ''; } };
    for (const pid of readdirSync('/proc')) {
      if (!/^\d+$/.test(pid)) continue;
      let a; try { a = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0'); } catch { continue; }
      if (!/(^|\/)claude$/.test(a[0])) continue;
      let q = pid, ok = false;
      for (let n = 0; n < 8 && q && q !== '0' && q !== '1'; n++) { if (q === panePid) { ok = true; break; } q = ppid(q); }
      if (!ok) continue;
      const i = a.findIndex((x) => x === '--resume' || x === '--session-id');
      if (i >= 0) return a[i + 1] || '';
    }
  } catch { /* tmux·/proc 없음 */ }
  return '';
}

const resumed = new Map(); // 세션 id -> tmux 이름 (이어하기 중복 방지)

class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

const hmac = (key, msg) => crypto.createHmac('sha256', key).update(msg).digest('hex');
const COOKIE = 'panel_s', COOKIE_TTL = 12 * 3600, LINK_MAX = 600;
const cookieOf = (req, name) => (String(req.headers.cookie || '').split(/;\s*/).map((c) => c.split('=')).find((c) => c[0] === name) || [])[1] || '';

const PAGE = 30;   // 이전 세션을 한 번에 보내는 개수(화면의 '더보기' 단위)

export function createServer({ token, linkKey = '', authUrl = '', authLabel = '', tmux, listPast, claudeNew, claudeResume, supervisor = null, meta = createMeta(), listIds = async () => null, runningElsewhere = runningElsewhereDefault, sessionIdOf = sessionIdOfDefault, bridgeUrls = () => new Map(), processes = () => null, startWaitMs = 0, exitWaitMs = 6000, home = homedir(), auth = createAuth({ tmux, home }) }) {
  const readBody = (req) => new Promise((resolve, reject) => {
    let s = '';
    req.on('data', (d) => { s += d; if (s.length > 10000) reject(new HttpError(400, '요청이 너무 큽니다')); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch { reject(new HttpError(400, '잘못된 JSON')); } });
  });

  // 패널은 켜질 때 코드를 읽어 두므로, 그 뒤 src/가 바뀌면 재시작 전까지 새 기능이 돌지 않는다 — 화면에 알린다
  const bootAt = Date.now(), srcDir = dirname(fileURLToPath(import.meta.url));
  const stale = () => { try { return readdirSync(srcDir).some((f) => f.endsWith('.js') && statSync(join(srcDir, f)).mtimeMs > bootAt); } catch { return false; } };

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const procs = () => { try { return processes(); } catch { return null; } };
  const alive = (id, ps = procs()) => !!id && ((ps || []).some((p) => p.sessionId === id) || runningElsewhere(id, new Set((ps || []).map((p) => p.pid))));
  // tmux 이름 → 그 창에서 지금 쓰는 세션(claude가 적은 값 우선, 아직 없으면 실행 인자)
  const procOf = (name, ps) => (ps || []).filter((p) => p.tmux === name && p.sessionId).pop();
  const idOf = (name, ps = procs()) => procOf(name, ps)?.sessionId || sessionIdOf(name);

  const closing = new Map();   // 세션 id → 그 claude가 완전히 끝나길 기다리는 약속
  const waitExit = (id) => {
    const p = (async () => { const until = Date.now() + exitWaitMs; while (alive(id) && Date.now() < until) await sleep(100); })().finally(() => closing.delete(id));
    closing.set(id, p);
    return p;
  };

  // 띄운 직후 바로 죽는 경우(폴더·계정·설정 문제)를 성공으로 알리지 않는다. 입력창이나 확인창이 보이면 바로 끝낸다.
  const waitStarted = async (name) => {
    const until = Date.now() + startWaitMs;
    let last = '';
    while (Date.now() < until) {
      const pane = await tmux.capture(name).catch(() => null);
      if (pane === null || !(await tmux.list()).some((s) => s.name === name)) {
        supervisor?.forget(name);
        throw new HttpError(502, 'Claude가 켜지자마자 꺼졌습니다' + (last ? `: ${last}` : ''));
      }
      last = pane.split('\n').map((l) => l.trim()).filter(Boolean).slice(-3).join(' ').slice(0, 200) || last;
      if (/❯/.test(pane) || TRUST_RE.test(pane) || ACCOUNT_RE.test(pane)) return;
      await sleep(150);
    }
  };

  // 최근에 쓴 폴더(지금 있는 것만). 홈 밖의 임시 폴더는 다시 쓸 일이 없어 뺀다.
  const recentDirs = (all, max = 6) => {
    const out = [], seen = new Set();
    for (const { cwd, empty } of all) {
      if (!cwd || empty || seen.has(cwd)) continue;
      seen.add(cwd);
      const t = tilde(cwd, home);
      if ((t === cwd && cwd.startsWith(tmpdir() + '/')) || !isDir(cwd)) continue;
      if (out.push(t) >= max) break;
    }
    return out;
  };

  const routes = {
    'GET /api/sessions': async (req) => {
      const running = await tmux.list();
      for (const s of running) {
        const pane = await tmux.capture(s.name).catch(() => '');
        s.needsTrust = TRUST_RE.test(pane); s.needsAccount = ACCOUNT_RE.test(pane);
      }
      const all = await listPast(undefined, 1000);
      const ids = await listIds();
      if (ids) meta.prune(ids);   // Claude가 오래된 대화 기록을 지우면 우리 쪽 설정도 같이 지운다
      const byId = new Map(all.map((p) => [p.id, p]));
      const live = new Set();
      let bridges = new Map(); try { bridges = bridgeUrls(); } catch { /* 없으면 대화 기록 것으로 */ }
      const ps = procs(), liveIds = new Set((ps || []).map((p) => p.sessionId));
      for (const s of running) {
        s.id = idOf(s.name, ps); s.status = procOf(s.name, ps)?.status || ''; s.title = meta.get(s.id).name || byId.get(s.id)?.title || ''; s.claudeUrl = bridges.get(s.name) || byId.get(s.id)?.claudeUrl || '';
        if (s.id) live.add(s.id);
      }
      const params = new URL(req.url, 'http://x').searchParams;
      const showHidden = params.get('hidden') === '1';
      const limit = Math.min(Math.max(parseInt(params.get('limit'), 10) || PAGE, 1), 1000);
      const needle = (params.get('q') || '').trim().toLowerCase();
      const past = all.filter((p) => !live.has(p.id)).map((p) => {   // 실행 중인 세션은 이전 목록에서 뺀다
        const m = meta.get(p.id);
        return { ...p, title: m.name || p.title, renamed: !!m.name, pinned: !!m.pinned, hidden: !!m.hidden };
      }).filter((p) => (showHidden || !p.hidden) && (!p.empty || p.renamed || p.pinned));
      past.sort((a, b) => Number(b.pinned) - Number(a.pinned));   // 고정은 항상 앞(안정 정렬이라 그 안에선 최신순 유지)
      for (const x of [...running, ...past]) x.cwd = tilde(x.cwd, home);
      const found = needle ? past.filter((p) => (p.title + ' ' + p.cwd).toLowerCase().includes(needle)) : past;
      // 폴더별 보기는 폴더마다 limit개씩 끊는다(전체에서 끊으면 폴더가 통째로 안 보이고 개수가 틀린다)
      const folderTotals = {};
      const page = params.get('view') === 'dir'
        ? found.filter((p) => { const k = p.pinned ? '📌 고정' : p.cwd || '(폴더 모름)'; return (folderTotals[k] = (folderTotals[k] || 0) + 1) <= limit; })
        : found.slice(0, limit);
      for (const p of page) { p.elsewhere = liveIds.has(p.id); p.gone = !!p.cwd && !isDir(expand(p.cwd, home)); }
      return { running, recentDirs: recentDirs(all), past: page, pastTotal: found.length, folderTotals, hiddenCount: meta.hiddenCount(), stale: stale() };
    },
    'GET /api/dirs': async (req) => listDirs(new URL(req.url, 'http://x').searchParams.get('path') || '~/', home),
    'GET /api/dirs/find': async (req) => ({ entries: findDirs(new URL(req.url, 'http://x').searchParams.get('q'), home) }),
    'POST /api/dirs': async (req) => {
      const { parent, name } = await readBody(req);
      const r = makeDir(parent, name, home);
      if (r.error === 'exists') throw new HttpError(409, '같은 이름이 이미 있습니다');
      if (r.error) throw new HttpError(400, r.error === 'parent' ? '존재하지 않는 폴더입니다' : '폴더 이름으로 쓸 수 없습니다');
      return r;
    },
    'POST /api/sessions': async (req) => {
      const { cwd } = await readBody(req);
      const dir = resolveCwd(cwd, home);
      if (!dir) throw new HttpError(400, '존재하지 않는 폴더입니다');
      const name = newName(), id = crypto.randomUUID();
      await tmux.start(name, dir, claudeNew(name, id));
      supervisor?.track(name, { id, cwd: dir });
      await waitStarted(name);
      return { name };
    },
    'POST /api/sessions/resume': async (req) => {
      const { id } = await readBody(req);
      if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, '세션 id가 올바르지 않습니다');
      const past = (await listPast(undefined, 1000)).find((p) => p.id === id);
      if (!past) throw new HttpError(400, '이어할 대화 기록이 없습니다');
      const dir = resolveCwd(past.cwd, home);
      if (!dir) throw new HttpError(400, `작업 폴더가 없어져 이어할 수 없습니다: ${tilde(past.cwd || '(폴더 모름)', home)}`);
      await closing.get(id);   // 방금 닫은 세션이면 완전히 끝난 뒤에 연다
      const prev = resumed.get(id), ps = procs();
      if (prev === 'pending' || (prev && [id, ''].includes(idOf(prev, ps)) && (await tmux.list()).some((x) => x.name === prev))) {
        throw new HttpError(409, '이미 이어서 실행 중인 세션입니다');
      }
      if (alive(id, ps) || (!ps && Date.now() - past.mtime < ACTIVE_MS)) {
        throw new HttpError(409, '다른 곳에서 쓰고 있는 세션입니다. 같은 세션을 두 곳에서 열면 원격 제어(RC)가 서로 끊깁니다');
      }
      if (resumed.get(id) === 'pending') throw new HttpError(409, '이미 이어서 실행 중인 세션입니다');   // 위에서 기다리는 사이 다른 요청이 먼저 시작함
      const name = newName();
      resumed.set(id, 'pending');
      try {
        await tmux.start(name, dir, claudeResume(id, name, meta.get(id).name || past.title));
        supervisor?.track(name, { id, cwd: dir });
        await waitStarted(name);
      } catch (e) { resumed.delete(id); throw e; }
      resumed.set(id, name);
      return { name };
    },
    'POST /api/sessions/meta': async (req) => {
      const { id, name, pinned, hidden } = await readBody(req);
      if (typeof id !== 'string' || !ID_RE.test(id)) throw new HttpError(400, '세션 id가 올바르지 않습니다');
      const patch = {};
      if (name !== undefined) { if (typeof name !== 'string') throw new HttpError(400, '이름이 올바르지 않습니다'); patch.name = name.replace(/\s+/g, ' ').trim().slice(0, 60); }
      if (pinned !== undefined) patch.pinned = pinned === true;
      if (hidden !== undefined) patch.hidden = hidden === true;
      meta.set(id, patch);
      return { ok: true };
    },
    'POST /api/sessions/trust': async (req) => {
      const { name } = await readBody(req);
      if (typeof name !== 'string' || !NAME_RE.test(name)) throw new HttpError(400, '세션 이름이 올바르지 않습니다');
      if (!TRUST_RE.test(await tmux.capture(name).catch(() => ''))) throw new HttpError(400, '신뢰 확인창이 떠 있지 않습니다');
      await tmux.sendKeys(name, ['Down', 'Enter']);
      return { ok: true };
    },
    'POST /api/sessions/account': async (req) => {   // 다른 계정 세션 → 현재 계정으로 복사해 계속(3번째 선택지 → 확인창에서 Continue)
      const { name } = await readBody(req);
      if (typeof name !== 'string' || !NAME_RE.test(name)) throw new HttpError(400, '세션 이름이 올바르지 않습니다');
      if (!ACCOUNT_RE.test(await tmux.capture(name).catch(() => ''))) throw new HttpError(400, '계정 선택창이 떠 있지 않습니다');
      await tmux.sendKeys(name, ['Down', 'Down', 'Enter']);
      await new Promise((r) => setTimeout(r, 600));
      await tmux.sendKeys(name, ['Up', 'Enter']);
      await new Promise((r) => setTimeout(r, 4000));
      await tmux.sendText(name, '/remote-control'); await tmux.sendKeys(name, ['Enter']);   // 새 계정으로 원격 제어 다시 연결
      return { ok: true };
    },
    'GET /api/auth': async () => auth.state(),
    'POST /api/auth/login': async () => { await auth.login(); return { ok: true }; },
    'POST /api/auth/code': async (req) => {
      const r = await auth.code((await readBody(req)).code);
      if (r === 'bad') throw new HttpError(400, '코드 모양이 올바르지 않습니다');
      if (r === 'none') throw new HttpError(409, '코드를 기다리는 로그인이 없습니다. 로그인을 다시 시작하세요');
      return { ok: true };
    },
    'POST /api/auth/cancel': async () => { await auth.cancel(); return { ok: true }; },
    'POST /api/auth/logout': async () => { await auth.logout(); return { ok: true }; },
    'POST /api/sessions/close': async (req) => {
      const { name } = await readBody(req);
      if (typeof name !== 'string' || !NAME_RE.test(name)) throw new HttpError(400, '세션 이름이 올바르지 않습니다');
      const id = idOf(name);
      supervisor?.forget(name);
      const exited = id && waitExit(id);
      try { await tmux.kill(name); } catch (e) { if ((await tmux.list()).some((s) => s.name === name)) throw e; }   // 이미 사라졌으면 닫힌 것
      await exited;
      const past = id && (await listPast(undefined, 1000)).find((p) => p.id === id);
      return { ok: true, id, resumable: !!past && !past.empty };
    },
  };

  // 포털이 서명해 준 링크(?t=만료.서명, 5분)로 들어오면 12시간짜리 쿠키를 준다. linkKey는 서버마다 다른 파생 키.
  const goodSig = (kind, exp, sig) => {
    const e = Number(exp);
    return Number.isFinite(e) && /^[0-9a-f]{64}$/.test(sig || '') && safeEqual(sig, hmac(linkKey, `${kind}.${exp}`));
  };
  const cookieOk = (req) => {
    if (!linkKey || req.headers['x-panel'] !== '1') return false; // 커스텀 헤더 필수 — 다른 사이트의 몰래 요청 차단
    const [exp, sig] = cookieOf(req, COOKIE).split('.');
    return goodSig('cookie', exp, sig) && Number(exp) > Date.now() / 1000;
  };

  return http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    try {
      const path = req.url.split('?')[0];
      const link = new URL(req.url, 'http://x').searchParams.get('t');
      if (req.method === 'GET' && path === '/' && link && linkKey) {
        const [exp, sig] = link.split('.');
        const now = Date.now() / 1000;
        if (!goodSig('link', exp, sig) || Number(exp) < now || Number(exp) > now + LINK_MAX) return send(403, '링크가 만료됐어요. 인증 링크를 다시 받아 주세요.', 'text/plain; charset=utf-8');
        const c = String(Math.floor(now) + COOKIE_TTL);
        res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store',
          'Set-Cookie': `${COOKIE}=${c}.${hmac(linkKey, `cookie.${c}`)}; Max-Age=${COOKIE_TTL}; Path=/; HttpOnly; Secure; SameSite=Strict` });
        return res.end();
      }
      if (req.method === 'GET' && (path === '/' || path === '/index.html')) {
        return send(200, readFileSync(INDEX, 'utf8').replace('__AUTH_URL__', encodeURI(authUrl)).replace('__AUTH_LABEL__', (authLabel || '링크로 인증하기').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)), 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && path === '/favicon.svg') return send(200, readFileSync(FAVICON, 'utf8'), 'image/svg+xml');
      const handler = routes[`${req.method} ${path}`];
      if (!handler) return send(404, { error: '없는 주소' });
      const ip = String(req.headers['cf-connecting-ip'] || req.socket.remoteAddress);
      if (recent(ip).length >= MAX_FAILS) return send(429, { error: '시도가 너무 많습니다. 잠시 후 다시' });
      const auth = req.headers.authorization || '';
      if (!cookieOk(req) && (!auth.startsWith('Bearer ') || !safeEqual(auth.slice(7), token))) { recent(ip).push(Date.now()); return send(401, { error: '인증 실패' }); }
      send(200, await handler(req));
    } catch (e) {
      if (e instanceof HttpError) return send(e.code, { error: e.message });
      send(500, { error: String(e.message || e) });
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { homedir } = await import('node:os');
  const { createTmux } = await import('./tmux.js');
  const { listPast, listIds } = await import('./history.js');
  const { CLAUDE_NEW, CLAUDE_RESUME } = await import('./config.js');
  const { createSupervisor } = await import('./supervisor.js');
  const { readClaudeSessions, readClaudeBridges, readClaudeProcesses } = await import('./claude-sessions.js');
  const sessionsDir = process.env.CLAUDE_SESSIONS_DIR || join(homedir(), '.claude', 'sessions');
  const { createAutoTrust } = await import('./trust.js');
  const token = process.env.PANEL_TOKEN;
  if (!token) { console.error('PANEL_TOKEN 환경변수가 필요합니다'); process.exit(1); }
  const projects = process.env.CLAUDE_PROJECTS_DIR || join(homedir(), '.claude', 'projects');
  const host = process.env.PANEL_HOST || '127.0.0.1';
  const port = Number(process.env.PANEL_PORT || 8787);
  const { createCgroup, readPressure } = await import('./cgroup.js');
  const cgroup = createCgroup({ max: process.env.PANEL_SESSION_MEM_MAX ?? '8G', pidsMax: process.env.PANEL_SESSION_PIDS_MAX ?? '2000' });
  cgroup.setup();
  const tmux = createTmux(undefined, (name) => cgroup.wrap(name));
  const newName_ = () => 'cc-' + Date.now().toString(36) + crypto.randomBytes(2).toString('hex');
  const meta = createMeta(process.env.PANEL_META || join(homedir(), '.panel-meta.json'));
  const supervisor = createSupervisor({
    titleOf: async (id) => meta.get(id).name || (await listPast(projects, 1000)).find((p) => p.id === id)?.title || '',
    tmux, listPast: (_d, limit = 30) => listPast(projects, limit), claudeResume: CLAUDE_RESUME, newName: newName_,
    idsByTmux: () => readClaudeSessions(sessionsDir), pressure: () => readPressure(),
    statePath: process.env.PANEL_STATE || join(homedir(), '.panel-state.json'), enabled: process.env.PANEL_AUTORESUME !== '0',
  });
  const tickLoop = () => setInterval(() => supervisor.tick().catch((e) => console.error('supervisor', e.message)), 5000).unref();
  if (process.env.PANEL_AUTOTRUST !== '0') {
    const autoTrust = createAutoTrust({ tmux });
    setInterval(() => autoTrust.tick().catch((e) => console.error('autotrust', e.message)), 2000).unref();
  }
  if (process.env.PANEL_AUTOCONTINUE !== '0') {
    const { createLimitResumer } = await import('./limits.js');
    const resumer = createLimitResumer({ tmux, projectsDir: projects,
      idsByTmux: () => readClaudeSessions(sessionsDir) });
    setInterval(() => resumer.tick().catch((e) => console.error('limits', e.message)), 30_000).unref();
  }
  if (process.env.PANEL_IDLECOMPACT !== '0') {
    const { createIdleCompactor } = await import('./idle-compact.js');
    const idleCompactor = createIdleCompactor({ tmux, projectsDir: projects,
      idsByTmux: () => readClaudeSessions(sessionsDir) });
    setInterval(() => idleCompactor.tick().catch((e) => console.error('idle-compact', e.message)), 60_000).unref();
  }

  if (process.env.PANEL_AUTOREBOOT !== '0') {
    const autoReboot = (await import('./auto-reboot-system.js')).createSystemAutoReboot({
      tmux, supervisor, projectsDir: projects, sessionsDir,
      statePath: process.env.PANEL_REBOOT_STATE || join(homedir(), '.panel-autoreboot.json'),
    });
    setInterval(() => autoReboot.tick().catch((e) => console.error('auto-reboot', e.message)), 60_000).unref();
  }

  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { supervisor.stop(); process.exit(0); });
  createServer({
    processes: () => readClaudeProcesses(sessionsDir), startWaitMs: 8000,
    supervisor, bridgeUrls: () => readClaudeBridges(sessionsDir), meta, listIds: () => listIds(projects), token, linkKey: process.env.PANEL_LINK_KEY || '', authUrl: process.env.PANEL_AUTH_URL || '', authLabel: process.env.PANEL_AUTH_LABEL || '', tmux,
    listPast: (_d, limit = 30) => listPast(projects, limit),
    claudeNew: CLAUDE_NEW, claudeResume: CLAUDE_RESUME,
  }).listen(port, host, () => {
    console.log(`panel on http://${host}:${port}`);
    // 패널이 먼저 응답한 뒤, 죽었던 세션을 되살리고 그 다음부터 주기 점검
    supervisor.recoverAll().catch((e) => console.error('recoverAll', e.message)).finally(tickLoop);
  });
}
