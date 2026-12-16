// 반영할 업데이트가 있고(OS의 '재부팅 필요' 표시 또는 패널 코드 변경) 모든 Claude가 멈춘 채
// 1시간 동안 아무것도 바뀌지 않으면 컴퓨터를 재부팅한다. 세션은 패널이 켜지며 supervisor가 되살린다.
import { readyForInput } from './idle-compact.js';

const QUIET = 60 * 60_000;
// 재부팅해도 조건이 안 풀리는 경우(미래 시각의 파일 등)에 매시간 재부팅하는 것을 막는다
const MIN_REBOOT_GAP = 6 * 60 * 60_000;

export function createAutoReboot({
  tmux, sessions, transcriptMtime, rebootRequired, codeMtime, codeOk, lastReboot, saveReboot, reboot, supervisor = null,
  quiet = QUIET, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log,
}) {
  const startedAt = now();
  let quietSince = 0, signature = '', said = '';
  const say = (msg) => { if (msg !== said) log(`[auto-reboot] ${msg}`); said = msg; };   // 같은 말은 한 번만
  const reset = (why) => { quietSince = 0; signature = ''; if (why) say(why); };

  const tick = async () => {
    const code = codeMtime(), required = rebootRequired();
    if (!required && code <= startedAt) return reset();

    const names = (await tmux.list()).map((s) => s.name).sort();   // 실패하면 이번 점검은 건너뜀
    const all = sessions();
    for (const s of all) {
      // 'idle'만 멈춘 것으로 본다. 질문·권한 창(waiting)이나 모르는 상태에서는 재부팅하지 않는다.
      // 사용량 한도로 멈춘 세션은 idle이고, 재부팅 뒤에도 limits.js가 대화 기록을 보고 이어간다.
      if (s.status !== 'idle') return reset(`대기: ${s.tmux || s.sessionId}이(가) ${s.status || '알 수 없음'} 상태`);
      // 백그라운드 작업은 idle로 적혀도 화면에 드러난다
      if (names.includes(s.tmux) && !readyForInput(await tmux.capture(s.tmux))) return reset(`대기: ${s.tmux}에 백그라운드 작업이나 선택창이 있음`);
    }

    const current = JSON.stringify([names, all.map((s) => [s.sessionId, transcriptMtime(s.sessionId)]).sort(), code, required]);
    if (current !== signature) {
      signature = current; quietSince = now();
      return say('업데이트 반영 대기: 1시간 동안 변화가 없으면 재부팅');
    }
    if (now() - quietSince < quiet) return;

    if (now() - lastReboot() < MIN_REBOOT_GAP) return say(`보류: ${new Date(lastReboot()).toISOString()}에 이미 자동 재부팅함 — 원인을 확인하세요`);
    if (!(await codeOk())) return say('보류: src/에 불러오지 못하는 파일이 있어 재부팅하면 패널이 안 뜸');

    // 종료 중에 tmux가 먼저 죽으면 supervisor가 '사용자가 끝냄'으로 지우므로 먼저 멈춘다
    supervisor?.stop();
    const previous = lastReboot();
    try {
      saveReboot(now());   // 기록을 못 남기면 재부팅하지 않는다
      await sleep(5000);   // 진행 중이던 점검이 끝날 시간
      say(`${required ? 'OS 재부팅 필요' : '패널 코드 변경'} · 1시간 동안 변화 없음 — 재부팅`);
      await reboot();
      reset();
    } catch (e) {
      supervisor?.resume();
      try { saveReboot(previous); } catch { /* 남으면 6시간 보류될 뿐 */ }   // 실패한 시도는 재부팅으로 치지 않는다
      reset(`재부팅 실패: ${e.message}`);
    }
  };
  return { tick };
}
