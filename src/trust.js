// 새 폴더 신뢰 확인창("이 폴더를 신뢰하나요?")이 떠 있는 세션에 자동으로 [신뢰함]을 보낸다(Down+Enter).
// 폴더는 인증된 사용자가 패널에서 직접 고른 것이라 따로 묻지 않는다. 끄려면 PANEL_AUTOTRUST=0.
export const TRUST_RE = /trust this folder|one you trust/;
// 다른 계정으로 시작한 세션을 이어할 때 뜨는 선택창. 대화 내역이 다른 계정과 공유되므로 자동으로 고르지 않고 버튼으로만 처리한다.
export const ACCOUNT_RE = /This session belongs to another account/;
const COOLDOWN_MS = 5000;   // 같은 세션에 키를 연달아 보내지 않는다(창이 닫히는 데 걸리는 시간)

export function createAutoTrust({ tmux, now = () => Date.now() }) {
  const last = new Map();
  return {
    async tick() {
      const sessions = await tmux.list();
      const names = new Set(sessions.map((s) => s.name));
      for (const n of last.keys()) if (!names.has(n)) last.delete(n);
      let sent = 0;
      for (const { name } of sessions) {
        if (now() - (last.get(name) ?? -Infinity) < COOLDOWN_MS) continue;
        if (!TRUST_RE.test(await tmux.capture(name).catch(() => ''))) continue;
        last.set(name, now());
        await tmux.sendKeys(name, ['Down', 'Enter']).catch(() => {});
        sent++;
      }
      return sent;
    },
  };
}
