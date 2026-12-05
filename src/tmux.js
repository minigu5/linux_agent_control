import { execFile } from 'node:child_process';
import { LOGIN_NAME } from './auth.js';

const NAME_RE = /^cc-[A-Za-z0-9-]+$/;

const execFileRun = (cmd, args) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; reject(err); } else resolve(stdout);
    });
  });

export function createTmux(run = execFileRun, wrap = async () => []) {
  const check = (name) => { if (!NAME_RE.test(name)) throw new Error('bad name'); };
  return {
    async list() {
      let out;
      try {
        out = await run('tmux', ['list-sessions', '-F', '#{session_name}|#{session_path}|#{session_created}']);
      } catch (e) {
        const msg = `${e.stderr || ''}${e.message || ''}`;
        if (/no server running|No such file|ENOENT|error connecting/.test(msg)) return [];
        throw e;
      }
      return String(out).split('\n').filter(Boolean).map((l) => {
        const [name, cwd, created] = l.split('|');
        return { name, cwd, created: Number(created) };
      }).filter((s) => s.name.startsWith('cc-') && s.name !== LOGIN_NAME);
    },
    async start(name, cwd, argv) { check(name); await run('tmux', ['new-session', '-d', '-s', name, '-c', cwd, ...(await wrap(name)), ...argv]); },
    async capture(name, { join = false } = {}) { check(name); return String(await run('tmux', ['capture-pane', '-p', ...(join ? ['-J'] : []), '-t', name])); },
    async sendKeys(name, keys) { check(name); await run('tmux', ['send-keys', '-t', name, ...keys]); },
    async sendText(name, text) { check(name); await run('tmux', ['send-keys', '-l', '-t', name, text]); },
    async kill(name) { check(name); await run('tmux', ['kill-session', '-t', name]); },
  };
}
