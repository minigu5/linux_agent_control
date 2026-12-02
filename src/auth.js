// Claude 계정 로그인·로그아웃. `claude auth login`은 사람이 브라우저로 열 주소를 찍고 코드를 붙여넣게 하므로
// 전용 tmux 세션(LOGIN_NAME)에서 돌리고, 화면에서 주소를 읽어 패널에 보여준 뒤 받은 코드를 그 창에 입력해 준다.
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';

export const LOGIN_NAME = 'cc-authlogin';   // tmux.list()는 이 이름을 세션 목록에서 뺀다
const URL_RE = /https:\/\/\S+/;
const WAIT_RE = /Paste code here/i;
export const CODE_RE = /^[A-Za-z0-9_\-#.~=+/%]{4,400}$/;

const execRun = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: 20_000 }, (err, stdout, stderr) => resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr) }));
});

export function createAuth({ tmux, run = execRun, home = homedir() }) {
  const screen = () => tmux.capture(LOGIN_NAME, { join: true }).catch(() => null);   // 로그인 창이 없으면 null

  const status = async () => {
    const r = await run('claude', ['auth', 'status', '--json']);
    let j; try { j = JSON.parse(r.stdout); } catch { j = {}; }
    return {
      loggedIn: j.loggedIn === true, email: j.email || '', plan: j.subscriptionType || '',
      method: j.authMethod === 'none' ? '' : j.authMethod || '',
    };
  };

  return {
    status,
    async state() {
      const [s, pane] = await Promise.all([status(), screen()]);
      const login = pane === null ? null : { url: (pane.match(URL_RE) || [''])[0], waiting: WAIT_RE.test(pane) };
      return { ...s, login };
    },
    async login() {
      await tmux.kill(LOGIN_NAME).catch(() => {});
      await tmux.start(LOGIN_NAME, home, ['claude', 'auth', 'login']);
    },
    async code(code) {
      if (typeof code !== 'string' || !CODE_RE.test(code.trim())) return 'bad';
      const pane = await screen();
      if (pane === null || !WAIT_RE.test(pane)) return 'none';
      await tmux.sendText(LOGIN_NAME, code.trim());
      await tmux.sendKeys(LOGIN_NAME, ['Enter']);
      return 'ok';
    },
    async cancel() { await tmux.kill(LOGIN_NAME).catch(() => {}); },
    async logout() {
      await tmux.kill(LOGIN_NAME).catch(() => {});
      const r = await run('claude', ['auth', 'logout']);
      if (!r.ok) throw new Error('로그아웃에 실패했습니다');
    },
  };
}
