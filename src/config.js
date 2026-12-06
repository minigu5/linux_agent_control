// RC를 켠 claude 실행 argv. 컨테이너 실측 전 잠정값 — docs/rc-command-notes.md 참고.
export const CLAUDE_NEW = (name, id) => ['claude', '--remote-control', ...(id ? ['--session-id', id] : [])];
// title을 -n으로 넘기지 않으면 claude가 폴더 이름+무작위 문자(yeah-66)를 이름으로 붙여 claude.ai에 그대로 보인다.
export const CLAUDE_RESUME = (id, _name, title = '') => ['claude', '--resume', id, '--remote-control', ...(title ? ['-n', title] : [])];
