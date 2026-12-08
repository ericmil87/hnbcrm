#!/usr/bin/env bash
# Empurra o codigo atual de convex/ para o backend LOCAL (use apos editar funcoes/seed).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
exec scripts/e2e-local/cx.sh dev --once --typecheck disable --codegen disable
