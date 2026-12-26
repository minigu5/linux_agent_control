// tmux 화면 글자로 claude 세션이 지금 무엇을 받는 상태인지 본다.
const RULE = /^─{10,}.*─$/;

// 빈손으로 입력을 기다리는 화면인가. 대화 본문에 속지 않도록 마지막 입력창(구분선 두 줄 사이)과 그 아래 줄만 본다.
// ❯는 질문·권한 창의 선택 커서로도 쓰여, 거기에 Enter를 보내면 선택지를 대신 고른다.
// 하단의 '↓ to manage'는 백그라운드 작업(shell·monitor·agent)이 도는 중이라는 표시. background: true면 그것은 막지 않는다.
export function readyForInput(pane, { background = false } = {}) {
  const lines = pane.trimEnd().split('\n').map((l) => l.trimEnd());
  const rules = lines.flatMap((l, i) => (RULE.test(l) ? [i] : []));
  const [top, bottom] = rules.slice(-2);
  if (bottom === undefined || !lines[top + 1].startsWith('❯')) return false;
  const footer = lines.slice(bottom + 1).join('\n');
  if (!background && /↓ to manage/i.test(footer)) return false;
  return !/esc to interrupt|esc to cancel/i.test(footer);
}
