#!/usr/bin/env bash
# Envs do deployment LOCAL (todas falsas/seguras; nenhuma chave real). Idempotente.
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CX="$ROOT/scripts/e2e-local/cx.sh"
set_env() { "$CX" env set "$1" "$2" >/dev/null && echo "env: $1 ok"; }
# Nenhuma saida real: Resend em modo sandbox; sem OpenRouter/bridge/Asaas/VAPID.
set_env RESEND_TEST_MODE true
