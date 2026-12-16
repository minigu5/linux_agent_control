// auto-reboot.js를 실제 시스템(파일·sudo)에 연결한다.
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createAutoReboot } from './auto-reboot.js';
import { readClaudeProcesses } from './claude-sessions.js';

const run = promisify(execFile);
// 문법 검사만으로는 '한쪽에서 이름을 바꾸고 가져다 쓰는 쪽은 아직 안 고친' 상태를 못 걸러, 실제로 import해 본다.
// 파일 목록은 env로 넘긴다(argv에 server.js가 오면 패널이 하나 더 뜬다).
const LOAD_ALL = "import { pathToFileURL } from 'node:url'; for (const f of JSON.parse(process.env.SRC_FILES)) await import(pathToFileURL(f));";
export const loadable = async (files) => {
  try {
    await run(process.execPath, ['--input-type=module', '-e', LOAD_ALL], { env: { ...process.env, SRC_FILES: JSON.stringify(files) }, timeout: 20_000 });
    return true;
  } catch { return false; }
};

const mtime = (f) => { try { return statSync(f).mtimeMs; } catch { return 0; } };

export function createSystemAutoReboot({ tmux, supervisor, projectsDir, sessionsDir, statePath, srcDir = dirname(fileURLToPath(import.meta.url)) }) {
  const sources = () => readdirSync(srcDir).filter((f) => f.endsWith('.js')).map((f) => join(srcDir, f));
  return createAutoReboot({
    tmux, supervisor,
    sessions: () => readClaudeProcesses(sessionsDir),
    transcriptMtime: (id) => {
      try {
        for (const d of readdirSync(projectsDir)) { const f = join(projectsDir, d, `${id}.jsonl`); if (existsSync(f)) return mtime(f); }
      } catch { /* 없음 */ }
      return 0;
    },
    rebootRequired: () => existsSync('/var/run/reboot-required'),
    codeMtime: () => Math.max(0, ...sources().map(mtime)),
    codeOk: () => loadable(sources()),
    lastReboot: () => { try { return JSON.parse(readFileSync(statePath, 'utf8')).at || 0; } catch { return 0; } },
    saveReboot: (at) => writeFileSync(statePath, JSON.stringify({ at }), { mode: 0o600 }),
    reboot: () => run('sudo', ['-n', '/usr/bin/systemctl', 'reboot']),
  });
}
