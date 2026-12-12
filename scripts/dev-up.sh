#!/usr/bin/env bash
# Khởi động toàn bộ môi trường dev local bằng MỘT lệnh duy nhất:
#   postgres + redis (docker) -> ai-service (uvicorn, venv) -> api (tsx watch) -> web (vite)
# Dùng: ./scripts/dev-up.sh        (chạy nền, log ra scripts/.run/*.log)
#       ./scripts/dev-down.sh      (tắt tất cả)
set -euo pipefail
cd "$(dirname "$0")/.."

RUN_DIR="scripts/.run"
mkdir -p "$RUN_DIR"

is_running() {
  local pidfile="$RUN_DIR/$1.pid"
  [[ -f "$pidfile" ]] && kill -0 "$(cat "$pidfile")" 2>/dev/null
}

start_bg() {
  local name="$1"; shift
  if is_running "$name"; then
    echo "[$name] đã chạy (PID $(cat "$RUN_DIR/$name.pid")), bỏ qua."
    return
  fi
  echo "[$name] đang khởi động... (log: $RUN_DIR/$name.log)"
  nohup "$@" >"$RUN_DIR/$name.log" 2>&1 &
  echo $! >"$RUN_DIR/$name.pid"
}

# 1) Hạ tầng: Postgres + Redis
echo "== 1/4: Postgres + Redis =="
npm run dev:infra >"$RUN_DIR/infra.log" 2>&1
echo "Đợi Postgres/Redis healthy..."
for i in $(seq 1 30); do
  pg_ok=$(docker inspect -f '{{.State.Health.Status}}' edutech-postgres-dev 2>/dev/null || echo "starting")
  redis_ok=$(docker inspect -f '{{.State.Health.Status}}' edutech-redis-dev 2>/dev/null || echo "starting")
  [[ "$pg_ok" == "healthy" && "$redis_ok" == "healthy" ]] && break
  sleep 1
done

# 2) AI Service (FastAPI/uvicorn, venv Python)
echo "== 2/4: AI Service (port 8000) =="
start_bg ai-service bash -c 'cd apps/ai-service && source .venv/bin/activate && uvicorn src.main:app --host 127.0.0.1 --port 8000 --reload'

# 3) API Backend (Express, tsx watch)
echo "== 3/4: API Backend (port 4000) =="
start_bg api npm --prefix apps/api run dev

# 4) Web Frontend (Vite)
echo "== 4/4: Web Frontend (port 3000) =="
start_bg web npm run dev:web

echo ""
echo "Đã khởi động xong. Theo dõi log: tail -f $RUN_DIR/<ai-service|api|web>.log"
echo "  - Web:        http://localhost:3000"
echo "  - API:        http://localhost:4000"
echo "  - AI Service: http://127.0.0.1:8000"
echo "Tắt toàn bộ:  ./scripts/dev-down.sh"
