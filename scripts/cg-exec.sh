#!/bin/sh
# 사용: cg-exec.sh <cgroup 디렉터리> 명령 [인자...] — 자기를 그 cgroup에 넣고 명령으로 바뀐다.
# 옮기기에 실패해도 명령은 실행한다(세션이 안 열리는 것보다 상한 없는 편이 낫다).
echo $$ > "$1/cgroup.procs" 2>/dev/null || echo "cg-exec: $1 에 못 넣음(상한 없이 실행)" >&2
shift
exec "$@"
