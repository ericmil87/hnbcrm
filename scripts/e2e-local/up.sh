#!/usr/bin/env bash
# Sobe o backend Convex LOCAL (sem login, so em 127.0.0.1), empurra as funcoes do ramo e configura
# as envs falsas. Idempotente. Logs: temp/e2e-local/backend.log
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cd "$ROOT"
PIDF="$OUT/backend.pid"

if [ -f "$PIDF" ] && kill -0 "$(cat "$PIDF")" 2>/dev/null; then
  echo "up.sh: backend ja rodando (pid $(cat "$PIDF"))"
else
  # 1) Bootstrap (so na 1a vez): o CLI em modo agente cria o deployment anonimo e baixa o binario. HOME
  #    isolado (o CLI nao ve a conta do usuario). O push deste passo FALHA de proposito/ignorado: quem
  #    mantem o backend e este script (o CLI o sobe em 0.0.0.0, sem beacon desligado e sem log).
  if ! compgen -G "$STATE_ROOT/*/config.json" >/dev/null || ! compgen -G "$BIN_GLOB" >/dev/null; then
    echo "up.sh: bootstrap do deployment anonimo (baixa o binario do backend; precisa de rede)"
    rm -f .env.local   # (senao o CLI procura o deployment antigo pelo nome)
    env -u CONVEX_DEPLOY_KEY -u CONVEX_DEV_ADMIN_KEY -u CONVEX_SELF_HOSTED_URL -u CONVEX_SELF_HOSTED_ADMIN_KEY -u CONVEX_DEPLOYMENT \
      HOME="$E2E_HOME" CONVEX_AGENT_MODE=anonymous CONVEX_TMPDIR="$E2E_HOME/t" TMPDIR="$E2E_HOME/t" \
      timeout 45 npx convex dev --once --typecheck disable --codegen disable </dev/null >"$OUT/bootstrap.log" 2>&1 || true
    pkill -TERM -f "$E2E_HOME/.cache/convex/binaries" 2>/dev/null || true
    sleep 2
    compgen -G "$STATE_ROOT/*/config.json" >/dev/null || { echo "up.sh: bootstrap falhou; veja $OUT/bootstrap.log" >&2; tail -8 "$OUT/bootstrap.log" >&2; exit 1; }
  fi
  CFG="$(ls -d "$STATE_ROOT"/*/ | head -n1)"; CFG="${CFG%/}"
  NAME="$(basename "$CFG")"
  BIN="$(ls $BIN_GLOB | tail -n1)"
  SECRET="$(node -p "require('$CFG/config.json').instanceSecret")"
  ADMIN="$(node -p "require('$CFG/config.json').adminKey")"

  # 2) Arquivos de alvo. .env.local fica NA worktree (so aponta para o local); a chave admin do backend
  #    local fica em /tmp (fora do git).
  printf '# Deployment LOCAL anonimo (E2E da Agenda) - gerado por scripts/e2e-local/up.sh\nCONVEX_DEPLOYMENT=anonymous:%s\nVITE_CONVEX_URL=http://127.0.0.1:%s\n' "$NAME" "$PORT_CLOUD" > .env.local
  cp .env.local "$E2E_HOME/env.local.golden"
  ( umask 077; printf 'CONVEX_SELF_HOSTED_URL=http://127.0.0.1:%s\nCONVEX_SELF_HOSTED_ADMIN_KEY=%s\n' "$PORT_CLOUD" "$ADMIN" > "$E2E_HOME/self.env" )

  # 3) Backend: so loopback, sem beacon de telemetria.
  HOME="$E2E_HOME" TMPDIR="$E2E_HOME/t" nohup "$BIN" --interface 127.0.0.1 --port "$PORT_CLOUD" --site-proxy-port "$PORT_SITE" \
    --instance-name "$NAME" --instance-secret "$SECRET" --local-storage "$CFG/convex_local_storage" --disable-beacon \
    "$CFG/convex_local_backend.sqlite3" >"$OUT/backend.log" 2>&1 </dev/null &
  echo $! > "$PIDF"
  for _ in $(seq 1 30); do
    [ "$(curl -s "http://127.0.0.1:$PORT_CLOUD/instance_name" || true)" = "$NAME" ] && break
    sleep 1
  done
  [ "$(curl -s "http://127.0.0.1:$PORT_CLOUD/instance_name" || true)" = "$NAME" ] || { echo "up.sh: backend nao respondeu; veja $OUT/backend.log" >&2; exit 1; }
fi

# 4) Push das funcoes do ramo + envs.
scripts/e2e-local/push.sh
scripts/e2e-local/env.sh
echo "up.sh: pronto em http://127.0.0.1:$PORT_CLOUD (deployment $(sed -n 's/^CONVEX_DEPLOYMENT=//p' .env.local))"
