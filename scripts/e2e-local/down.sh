#!/usr/bin/env bash
# Derruba o backend local. Os dados ficam em $E2E_HOME (/tmp/hnb-e2e-agenda); `rm -rf` zera tudo.
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
PIDF="$OUT/backend.pid"
if [ -f "$PIDF" ]; then
  kill -TERM "$(cat "$PIDF")" 2>/dev/null || true
  rm -f "$PIDF"
fi
# Sobras: so binarios que vivem no cache DESTE E2E_HOME.
pkill -TERM -f "$E2E_HOME/.cache/convex/binaries" 2>/dev/null || true
sleep 1
if curl -s -m 2 "http://127.0.0.1:$PORT_CLOUD/instance_name" >/dev/null 2>&1; then echo "down.sh: AINDA responde na porta $PORT_CLOUD" >&2; exit 1; fi
echo "down.sh: backend derrubado"
