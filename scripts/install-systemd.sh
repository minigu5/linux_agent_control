#!/usr/bin/env bash
# deploy/systemd의 유닛·드롭인을 /etc/systemd/system에 설치하고 daemon-reload.
# 패널을 재시작하지 않는다(세션이 모두 죽으므로). Delegate 등 시작 시 적용되는 값은 다음 재시작(매일 새벽 재부팅)부터.
set -euo pipefail
cd "$(dirname "$0")/.."
sudo install -m 644 deploy/systemd/claude-panel.service /etc/systemd/system/
sudo install -d /etc/systemd/system/claude-panel.service.d
sudo install -m 644 deploy/systemd/claude-panel.service.d/*.conf /etc/systemd/system/claude-panel.service.d/
sudo systemctl daemon-reload
systemctl show claude-panel -p OOMPolicy -p Delegate -p DelegateControllers
