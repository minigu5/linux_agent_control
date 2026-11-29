# RC 실행 명령 실측 (2026-11-29, claude 2.1.332, Ubuntu 26.04 컨테이너)

- 새 세션: `claude --remote-control <이름>` → `/remote-control is active` 즉시 표시, 폰 앱 노출.
- 이어하기: `claude --resume <id> --remote-control <이름>` → 같은 폴더에서 RC 활성 확인.
- `--remote-control` 플래그는 "RC 연결하겠습니까?" 확인창이 없다. 세션 안에서 `/rc`를 직접 치면
  "Enable Remote Control / Never mind" 선택창이 뜬다(그래서 플래그 방식 사용).
- 새 폴더 첫 실행 시 "이 폴더를 신뢰하겠습니까?" 확인창. 기본 선택은 "No, exit"(Enter만 누르면 종료).
  "Yes"는 Down+Enter. 수락하면 저장돼 다음부터 안 뜬다. 홈 폴더는 "이번 세션만"이라 매번 뜬다.
  → 패널은 화면에 이 질문이 있으면 [신뢰하고 시작] 버튼을 보여 Down+Enter를 보낸다.
- 새 설치 첫 실행에는 테마 선택·전체화면 렌더러 안내 등 1회성 화면이 있다(사람이 한 번 `claude`로 처리).
