#!/bin/sh
set -e

PORT="${PORT:-17080}"
export PORT

orch_enabled() {
  case "${ENABLE_ORCHESTRATOR:-}" in
    1|true|TRUE|yes|YES) return 0 ;;
    *) return 1 ;;
  esac
}

wait_worker_healthy() {
  i=0
  while [ "$i" -lt 150 ]; do
    if node -e "fetch('http://127.0.0.1:'+(process.env.PORT||'17080')+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
      return 0
    fi
    i=$((i + 1))
    sleep 0.1
  done
  return 1
}

default_workers_json() {
  NODE_PORT="$PORT" node -e "
const p = process.env.NODE_PORT || '17080';
const t = process.env.WORKER_INGEST_TOKEN || '';
process.stdout.write(JSON.stringify([{ id: 'local', name: '本容器', baseUrl: 'http://127.0.0.1:' + p, token: t }]));
"
}

start_orchestrator() {
  ORCHESTRATOR_PORT="${ORCHESTRATOR_PORT:-17180}"
  export ORCHESTRATOR_PORT
  export CATALOG_BASE_URL="${CATALOG_BASE_URL:-http://127.0.0.1:${PORT}}"
  export PUBLIC_DIR="${PUBLIC_DIR:-/app/public}"
  if [ -z "${WORKERS_JSON:-}" ]; then
    export WORKERS_JSON="$(default_workers_json)"
  fi
  cd /app/orchestrator
  node src/index.js &
  echo "wellsipp: orchestrator listening on ${ORCHESTRATOR_PORT} (catalog=${CATALOG_BASE_URL})" >&2
}

if orch_enabled; then
  cd /app/server
  node src/index.js &
  SERVER_PID=$!
  if ! wait_worker_healthy; then
    echo "wellsipp: worker did not become healthy on port ${PORT}" >&2
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" || true
    exit 1
  fi
  start_orchestrator
  ORCH_PID=$!
  trap 'kill "$ORCH_PID" 2>/dev/null; kill "$SERVER_PID" 2>/dev/null; wait "$ORCH_PID" 2>/dev/null; wait "$SERVER_PID" 2>/dev/null' EXIT INT TERM
  wait "$SERVER_PID"
  EXIT_CODE=$?
  kill "$ORCH_PID" 2>/dev/null || true
  wait "$ORCH_PID" 2>/dev/null || true
  exit "$EXIT_CODE"
fi

cd /app/server
exec node src/index.js
