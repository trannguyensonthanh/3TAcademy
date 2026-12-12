#!/usr/bin/env bash
# Tắt toàn bộ tiến trình do scripts/dev-up.sh khởi động (ai-service, api, web).
# Mặc định GIỮ NGUYÊN Postgres/Redis (dữ liệu dev); thêm --infra để tắt luôn cả hai.
set -euo pipefail
cd "$(dirname "$0")/.."

RUN_DIR="scripts/.run"

stop_one() {
  local name="$1"
  local pidfile="$RUN_DIR/$name.pid"
  if [[ -f "$pidfile" ]]; then
    local pid
    pid="$(cat "$pidfile")"
    if kill -0 "$pid" 2>/dev/null; then
      echo "[$name] dừng PID $pid"
      kill "$pid" 2>/dev/null || true
      sleep 0.5
      kill -9 "$pid" 2>/dev/null || true
    fi
    rm -f "$pidfile"
  fi
}

stop_one web
stop_one api
stop_one ai-service

if [[ "${1:-}" == "--infra" ]]; then
  echo "[infra] tắt Postgres + Redis (npm run dev:down)"
  npm run dev:down || true
fi

echo "Đã dừng xong."
