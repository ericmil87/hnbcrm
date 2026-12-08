#!/usr/bin/env bash
# Variaveis comuns (source). Estado do backend local FORA da worktree, em /tmp com caminho CURTO:
#  - o executor Node do backend abre um socket unix em $TMPDIR/.tmpXXXX/.executor.sock (limite ~108 chars;
#    dentro de uma worktree profunda o backend nao sobe: "Node executor server failed to start");
#  - o push move arquivos de $TMPDIR para o estado (rename): os dois precisam estar no mesmo filesystem.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
E2E_HOME="${E2E_HOME:-/tmp/hnb-e2e-agenda}"
case "$E2E_HOME" in /tmp/*) ;; *) echo "lib.sh: E2E_HOME deve ficar em /tmp (recebi $E2E_HOME)" >&2; exit 2 ;; esac
OUT="$ROOT/temp/e2e-local"                       # logs/pid (gitignored)
STATE_ROOT="$E2E_HOME/.convex/anonymous-convex-backend-state"
BIN_GLOB="$E2E_HOME/.cache/convex/binaries/*/convex-local-backend"
PORT_CLOUD=3210
PORT_SITE=3211
mkdir -p "$OUT" "$E2E_HOME/t"
