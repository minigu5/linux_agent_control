// RC를 켠 claude 실행 argv. 컨테이너 실측 전 잠정값 — docs/rc-command-notes.md 참고.
export const CLAUDE_NEW = (name) => ['claude', '--remote-control', name];
export const CLAUDE_RESUME = (id, name) => ['claude', '--resume', id, '--remote-control', name];
