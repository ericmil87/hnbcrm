#!/usr/bin/env bash
# Wrapper UNICO para `npx convex ...` no ambiente E2E local. Recusa rodar se o alvo nao for o
# deployment local anonimo desta worktree. Nunca use `npx convex` direto neste fluxo.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cd "$ROOT"
ENV_FILE="$ROOT/.env.local"
SELF_ENV="$E2E_HOME/self.env"

die() { echo "cx.sh: RECUSADO: $*" >&2; exit 2; }

[ -f "$ENV_FILE" ] || die ".env.local ausente na worktree ($ENV_FILE). Rode scripts/e2e-local/up.sh primeiro."
[ -f "$SELF_ENV" ] || die "$SELF_ENV ausente. Rode scripts/e2e-local/up.sh primeiro."

# `convex dev` em modo self-hosted apaga CONVEX_DEPLOYMENT do .env.local: restaura do original gravado pelo up.sh.
GOLDEN="$E2E_HOME/env.local.golden"
if [ -f "$GOLDEN" ] && ! grep -q '^CONVEX_DEPLOYMENT=' "$ENV_FILE"; then cp "$GOLDEN" "$ENV_FILE"; fi

get() { sed -n "s/^$1=//p" "$2" | head -n1 | tr -d '"'"'"' \r'; }
DEPLOYMENT="$(get CONVEX_DEPLOYMENT "$ENV_FILE")"
URL="$(get VITE_CONVEX_URL "$ENV_FILE")"
SELF_URL="$(get CONVEX_SELF_HOSTED_URL "$SELF_ENV")"

case "$DEPLOYMENT" in
  anonymous:*|local:*) ;;
  *) die "CONVEX_DEPLOYMENT='$DEPLOYMENT' nao comeca com anonymous: ou local:" ;;
esac
case "$URL" in
  http://127.0.0.1:*) ;;
  *) die "URL do deployment ('$URL') nao e http://127.0.0.1:..." ;;
esac
[ "$SELF_URL" = "$URL" ] || die "URL de self.env ($SELF_URL) difere de .env.local ($URL)"

# Nenhuma chave de deploy/admin herdada do ambiente; nenhuma flag que mire outro alvo.
unset CONVEX_DEPLOY_KEY CONVEX_DEV_ADMIN_KEY CONVEX_SELF_HOSTED_URL CONVEX_SELF_HOSTED_ADMIN_KEY CONVEX_URL CONVEX_DEPLOYMENT
for a in "$@"; do
  case "$a" in
    --prod|--preview-name|--preview-name=*|--deployment-name|--deployment-name=*|deploy|--env-file|--env-file=*)
      die "argumento proibido: $a" ;;
  esac
done
[ "${1:-}" != "login" ] || die "login proibido"

# HOME isolado: o CLI nunca enxerga o token da conta (~/.convex/config.json).
export HOME="$E2E_HOME"
export CONVEX_TMPDIR="$E2E_HOME/t" TMPDIR="$E2E_HOME/t"
# A chave admin e a do PROPRIO backend local (self.env, gerada pelo backend em /tmp), nao a de nuvem.
# O proprio wrapper injeta --env-file (no fim: vale para `env set`, `run`, `dev`, `logs`).
rc=0
npx convex "$@" --env-file "$SELF_ENV" || rc=$?
if [ -f "$GOLDEN" ] && ! grep -q '^CONVEX_DEPLOYMENT=' "$ENV_FILE"; then cp "$GOLDEN" "$ENV_FILE"; fi
exit $rc
