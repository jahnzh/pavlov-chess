#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-8000}"
HOST="${HOST:-127.0.0.1}"

if [[ "${1:-}" == "--dev" ]]; then
  echo "Starting Pavlov in DEV mode (FastAPI :${PORT} + Vite HMR :5173)..."
  (cd "$ROOT/backend" && .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "$PORT" --reload) &
  BACK_PID=$!
  (cd "$ROOT/frontend" && npm run dev -- --host 127.0.0.1) &
  FRONT_PID=$!
  trap 'kill "$BACK_PID" "$FRONT_PID" 2>/dev/null || true' EXIT INT TERM
  wait
else
  if [[ ! -d "$ROOT/frontend/dist" ]] || [[ "${1:-}" == "--build" ]]; then
    echo "Building PWA frontend..."
    (cd "$ROOT/frontend" && npm run build)
  fi
  echo "Starting Pavlov PWA on http://${HOST}:${PORT}"
  cd "$ROOT/backend"
  exec .venv/bin/uvicorn app.main:app --host "$HOST" --port "$PORT"
fi
