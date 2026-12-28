# Operação: comandos, CI e deployments dev × prod

> Texto movido **verbatim** do `CLAUDE.md` da raiz em 22/10/2026 (commit 1f51a2f). A versão condensada em inglês vive na raiz; este é o registro completo. Runbook: `docs/OPS-SEPARAR-DEV-PROD.md`.

## Comandos e testes

```bash
npm run dev              # Start frontend (Vite) + backend (Convex) in parallel
npm run dev:frontend     # Start only Vite dev server
npm run dev:backend      # Start only Convex dev server
npm run build            # Build frontend (vite build)
npm run convert-images   # Convert PNG images to WebP format
npm run lint             # Full check: tsc (convex + app) → convex dev --once (DEV) → vite build
npx convex dev --once    # Push schema/functions para o deployment DEV, sem watch
npm run deploy:prod      # Publica backend no PROD (lê a chave de convex-prod-key.env.local) — só com testes verdes
                         # o arquivo pode ser a chave CRUA (`prod:…|…`) ou `CONVEX_DEPLOY_KEY=…`; chave que não começa com `prod:` é recusada (v0.72.1)
```

Tests: `npm run test` (vitest + convex-test; `*.test.ts` em `convex/`). Seed data is available via `convex/seed.ts`.

**CI (GitHub Actions, `.github/workflows/ci.yml`, v0.69):** roda em push/PR para `main` e em push de `ci/**`: `npm ci` → 3× `tsc` (convex, app, node) → `npm run test` (inclui `secretScan.test.ts`) → `npx vite build`, ~1,5 min, Node do `.nvmrc` (22). Atualização 11/2026 (P2.2): o `.nvmrc` passou de 22 para 24 e hoje vale 24, igual ao runtime das actions Node fixado em `convex.json` (ver "Versão do Node" abaixo); o 22 desta frase é o valor histórico da v0.69. **Sem** `convex dev --once` de propósito — não há deployment nem chave no CI, por isso `npm run lint` NÃO serve de CI. A suíte não depende de `.env.local` (o build lê `VITE_CONVEX_URL` com fallback vazio). Único teste sensível a carga com `{ retry: 2 }` pontual: `groupMediaPolicy.test.ts` ("fetch do sob demanda tem timeout menor que a trava") — não mudar o tempo. O `visualizer` do `vite.config.ts` só abre o `stats.html` fora do CI (`open: !process.env.CI`).

## Deployments: dev × prod (separados desde 02/10/2026)

| | **Prod** | **Dev** |
|---|---|---|
| Deployment | `careful-anaconda-127` (`https://careful-anaconda-127.convex.cloud` / `.convex.site`) | `tacit-chicken-195` |
| Quem usa | **hnbcrm.com** (Vercel) e os clientes reais | desenvolvimento, testes e demos (org e conta de demo: ver `CLAUDE.local.md`, fora do git) |
| Como publicar | `npm run deploy:prod` daqui, ou automaticamente pelo Vercel a cada push na `main`. Build Command do Vercel (condicional, verificado em 02/10/2026): `if [ -n "$CONVEX_DEPLOY_KEY" ]; then npx convex deploy --cmd 'npm run build' --cmd-url-env-var-name VITE_CONVEX_URL; else npm run build; fi` — com a chave (só em Production) publica backend+front; sem ela (Preview) só faz o build do front apontando para o `VITE_CONVEX_URL` do ambiente (Preview = dev). Preview de branch = `hnbcrm-repo-git-<branch>-elevatepro.vercel.app`. O `installCommand` do `vercel.json` instala também as dependências de `mcp-server/`: o `convex deploy` checa os tipos de `convex/**` e os testes `convex/mcp*.test.ts` importam `mcp-server/src` (sem isso o deploy de Production falha no typecheck, como em 18/12/2026) | `npx convex dev` / `npx convex dev --once` (o `.env.local` tem `CONVEX_DEPLOYMENT=dev:tacit-chicken-195`) |
| Chave | `convex-prod-key.env.local` (gitignored, nunca commitar) | admin key local em `CONVEX_DEV_ADMIN_KEY` no `.env.local` (usada pelo simulador da demo). **Nunca** a chame de `CONVEX_DEPLOY_KEY`: com esse nome presente, `npx convex deploy` cairia no dev |
| Estado | dados reais, envs reais, webhooks (bridge/Resend) apontam para cá | **neutralizado**: `RESEND_TEST_MODE=true`, canais desarmados sem credenciais, cópia congelada dos dados reais de 02/10 (purga pendente) |

**Regras:** (1) `convex dev`/`convex run` sem flag = DEV; para o prod use `--prod` (`npx convex run --prod …`, `npx convex env … --prod`, `npx convex data … --prod`, `npx convex logs --prod`). **Pegadinha medida (CLI 1.31.2): `convex data` e `convex logs` IGNORAM `CONVEX_DEPLOY_KEY`** e leem o dev; só `--prod` muda o alvo (`env`, `deploy`, `import`, `export` e `run` honram a chave). (2) Schema só aditivo entre dev e prod — os dois precisam aceitar os mesmos documentos. (3) Op em prod sempre com `dryRun` antes. (4) Runbook da separação, ops de migração (`convex/opsMigration.ts`: re-apontar webhooks do bridge, reaplicar HMAC, desarmar canais, cancelar/re-armar agendadas, reenviar saídas travadas) e registro do que foi feito em `docs/OPS-SEPARAR-DEV-PROD.md`. (5) Restore de backup do Convex NÃO traz funções agendadas nem envs: após qualquer restore, rodar `internalRearmScheduledMessages`, `internalRearmGroupPosts` e `internalRedispatchStuckOutbound`. (6) Envs da tradução automática, por deployment: `LIBRETRANSLATE_URL` (`https://lt.hnbcrm.com`) e `LIBRETRANSLATE_API_KEY`, setadas em DEV e PROD em 06/11/2026 (`npx convex env set …`; PROD com `--prod`); ver `translation.md`.

## Notas vindas de convex/CLAUDE.md (22/10/2026)

Trechos movidos literalmente do `convex/CLAUDE.md` ao enxugá-lo (identificadores que não existiam em nenhum outro lugar).

> **Dois deployments desde 02/10/2026:** PROD `careful-anaconda-127` (hnbcrm.com, clientes reais) e DEV `tacit-chicken-195`
> (desenvolvimento/demos, neutralizado). `npx convex dev|run|data|logs` sem flag = DEV; prod = `npm run deploy:prod` /
> `--prod`. `convex data`/`convex logs` ignoram a deploy key — use `--prod`. Detalhes na seção "Deployments" do CLAUDE.md
> da raiz e em `docs/OPS-SEPARAR-DEV-PROD.md`.
- `opsMigration.ts` — Ops internas de separação dev/prod e pós-restore (re-apontar webhooks do bridge — `webhookurl`! —, reaplicar HMAC nas instâncias, desarmar canais do deployment-cópia, cancelar/re-armar agendadas, re-armar publicações de grupo, reenviar saídas travadas); todas com `dryRun` default true. Depois de um restore, rodar também `copilot:internalExpireStalePendingActions`: só baixa as propostas do Copiloto que já venceram, então rode de novo depois de 30 minutos

## Versão do Node (11/2026, P2.2)

- `convex.json` fixa `node.nodeVersion: "24"` para as actions Node (o `unpdf@2.1.0` do extrator de PDF declara `engines >=24`) e `.nvmrc` está em 24, então CI e máquina local rodam a mesma versão das actions. A suíte inteira passou em Node 24.22.2 e em 22.15.0.
- Node 25 está BLOQUEADO por enquanto: o `web-push@3.6.7` (`pushNode.ts`) depende de `jws` → `jwa` → `buffer-equal-constant-time@1.0.1`, que usa `SlowBuffer` (removido no Node 25). Subir para 25 exige trocar/atualizar o `web-push` antes.
- `convex.json` também declara `node.externalPackages: ["unpdf"]` (o worker do pdf.js importa o pacote pelo caminho absoluto; ver `security.md`). Validação no primeiro push: `npx convex dev --once` deve aceitar a versão e instalar o pacote; se o servidor recusar 24, voltar para `"22"` (o spike rodou igual em 22).

## Envs novas da entrega "landing + onboarding v2" (11/2026)

Convex (`npx convex env set NOME valor [--prod]`; PROD só com `--prod`). Nenhuma é obrigatória para o app subir: o comportamento sem a env está na última coluna. Detalhes em `onboarding.md` (custo, modelos, leads) e `ai-attendant.md` (voz).

| Env | Onde | Para quê | Se ausente (ou inválida) |
|---|---|---|---|
| `HNBCRM_INTERNAL_ORG_ID` | Convex | org interna do HNBCRM: recebe o lead do cadastro, o lead de contato/consultoria e o audit do alerta global de custo | nada acontece: nenhum lead interno é criado e `POST /api/v1/public/contact` responde 503 `unavailable` (o front cai para o `mailto`); id inválido, org inexistente ou sem admin humano ativo = igual a ausente |
| `HNBCRM_INTERNAL_BOARD_ID` | Convex | funil da org interna para esses leads | usa o funil padrão da org interna |
| `ONBOARDING_SESSION_BUDGET_USD_MICROS` | Convex | teto de gasto de IA de uma sessão do onboarding (micro-US$) | 500000 (US$ 0,50); vazia, não inteira, <= 0 ou acima de US$ 1.000 cai no padrão |
| `ONBOARDING_TRIAL_ORG_BUDGET_USD_MICROS` | Convex | teto mensal de onboarding por org (trial, sem billing, legacy criada em/depois de 11/11/2026) | 2000000 (US$ 2,00), mesma regra de validação |
| `ONBOARDING_GLOBAL_DAILY_USD_MICROS` | Convex | corte global do dia UTC (soma de todas as orgs) | 20000000 (US$ 20,00), mesma regra de validação |
| `ONBOARDING_MODEL_INTERVIEWER`, `ONBOARDING_MODEL_READER`, `ONBOARDING_MODEL_VISION` | Convex | modelo do entrevistador, do leitor em quarentena e da visão do onboarding | padrões do `registry.ts` (copiloto, atendente e visão); valor com formato inválido ou fora do registry (na visão, fora da cadeia de visão) cai no padrão |
| `ONBOARDING_TTS_MODEL`, `ONBOARDING_TTS_VOICE` | Convex | modelo e voz da resposta falada do Copiloto do onboarding | `google/gemini-3.8-flash-tts` e voz `Kore`; valor fora da lista de modelos/vozes de catálogo cai no padrão |
| `ATTENDANT_TTS_MODEL`, `ATTENDANT_TTS_VOICE` | Convex | modelo e voz padrão da resposta em áudio do atendente (a voz escolhida pela org vence a env) | mesmos padrões; a voz só toca quando a org liga "Responder em áudio" |
| `EMAIL_CODE_PEPPER` | Convex | segredo opcional extra do código de e-mail de 6 dígitos; a chave do HMAC já é derivada de `JWT_PRIVATE_KEY` | opcional: sem ela vale só `JWT_PRIVATE_KEY` (que o Convex Auth exige); sem as duas o pedido de código é recusado. Trocar invalida os códigos pendentes (expiram em 10 min) |
| `VITE_COMMUNITY_URL` | Vercel (build do frontend) | link https do grupo da comunidade (landing, QR code, menu Ajuda, próximos passos do onboarding) | a comunidade não aparece em lugar nenhum; valor que não é https é ignorado |

Também: `convex.json` fixa `node.nodeVersion: "24"` e `node.externalPackages: ["unpdf"]` (extrator de PDF do onboarding; ver "Versão do Node"), e o deploy do backend deve ir ANTES do frontend nesta entrega (a entrada por e-mail e o `/comecar` chamam funções novas). A voz exige `OPENROUTER_API_KEY` e o conversor `WHISPER_SERVICE_URL`/`TOKEN`, que já existiam.

## Sentinela de plataforma: alertas críticos por e-mail (18/11/2026)

Antes, toda falha de infraestrutura avisava, no máximo, os admins da org afetada (sino/e-mail de canal caído) ou só aparecia nos logs: crédito da OpenRouter esgotado virava repasse `ai_failure` em silêncio, Whisper/LibreTranslate fora do ar caíam calados, o gateway do bridge inalcançável só incrementava um contador descartado. Agora `convex/platformSentinel.ts` avisa o dono por e-mail pela porta `platformAlert` (env `PLATFORM_ALERT_EMAIL`, só em PROD na prática: sai sem I/O com `CRONS_DISABLED=1`, sem a env ou com `RESEND_TEST_MODE=true`). **Condição com estado** (`platformCondition`, `lib/platformAlert.ts`): conta falhas seguidas (`failStreak`, `minStreak` anti-oscilação), marca `activeSince` ao alertar, o dedupe por kind vira o lembrete (6 h crítico, 12 h aviso, 24 h canais caídos; o texto diz "ativo há X") e, com o alerta ativo, só depois de `minOkStreak` (default 2) observações BOAS seguidas manda UM "[HNBCRM] Resolvido: …" e zera `lastSentAt` (a próxima ocorrência avisa na hora); a histerese impede o par alerta + resolvido a cada rodada quando a condição oscila no limite; observação boa sem estado não escreve nada. **Detectores:** (a) cron "platform sentinel probes" 15 min (`internalProbeTick`, action): OpenRouter `GET /api/v1/key` (chave comum; 401/403 = `openrouter_key_invalid` crítico; saldo = menor entre `limit_remaining` e `effective_budget.remaining_usd`), `GET /api/v1/credits` só com `OPENROUTER_MANAGEMENT_KEY` (a rota recusa chave comum; saldo da conta = `total_credits − total_usage`), `openrouter_low_balance` (aviso, abaixo de `OPENROUTER_LOW_BALANCE_USD`, default 5) e `openrouter_no_balance` (crítico, ≤ 0) em kinds separados; Whisper `GET /health` (`whisper_down`, crítico, 2 seguidas); LibreTranslate `GET /languages` (`libretranslate_down`, aviso, 2 seguidas); nas duas só rede/timeout/5xx contam como fora; Asaas 1×/hora via `getAccountName` (401/403 = `asaas_key_invalid`); rede/5xx/429 nunca viram alerta de chave. (b) cron "platform sentinel scan" 30 min (`internalScanTick`, mutation; lê as ~300 mensagens mais novas criadas há MAIS de 15 min, por `by_creation_time`, para um pico de volume não esconder um incidente; o "resolvido" dessas duas diz "nas últimas 6 h", porque a mensagem pode só ter saído da janela): `outbound_stuck` (saída sem `externalId`/`deliveryStatus` entre 15 min e 6 h, fora de retry/self-heal/tradução pendente, só WhatsApp/IG/Messenger e orgs não-demo; ≥ `PLATFORM_ALERT_STUCK_OUTBOUND_MIN`, default 3), `transcription_stuck` (≥ 2 notas de voz `pending` há > 20 min), `llm_error_burst` (`agentRuns` `by_status_and_started`, ≥ `PLATFORM_ALERT_LLM_ERROR_BURST`/h, default 15, sem as orgs BYO), `asaas_webhook_failing` (`billingWebhookEvents` `failed` em 24 h ou `pending` > 2 h), `bridge_channels_lost` (canal bridge `active` com `bridgeSessionAlertedAt` dos últimos 7 dias e sem sessão; nomes das orgs; canal largado há mais tempo sai do resumo). (c) `bridge_gateway_unreachable`: o cron "channel health" acumula o placar nas continuações (`roundChecked`/`roundGatewayErrors` nos args) e manda UMA vez por rodada completa (`internalRecordBridgeProbeRound`); só rede/timeout/5xx contam (401/404 de instância removida é problema do canal); ≥ 2 erros e ≥ 80% do total, 2 rodadas seguidas. (d) **Falha real** com a chave da plataforma: `chatWithFallback` e o loop de stream do copiloto prefixam o erro final com `[openrouter-plataforma HTTP 40x] ` (`tagPlatformLlmFailure`) quando uma rota `platform:true` da OpenRouter recusou com 401/402 (403 fica de fora: a OpenRouter o usa para entrada barrada pela moderação ou modelo restrito, e a chave revogada já é pega pela sonda; OpenCode Go fica de fora: 402/403 é a cota do plano dele; BYO nunca tem `platform`); `agentRuns.internalFinishRun` e `attendant.internalRecordQueueFailure` leem o marcador (`lib/platformLlmFailure.ts`) e AGENDAM `internalNoteLlmFailure` (`openrouter_no_credit` / `openrouter_auth`), para o commit da run não disputar a linha de dedupe; se a sonda já está com o mesmo incidente ativo (`openrouter_no_balance`/`openrouter_key_invalid`), o gancho não manda um 2º crítico. O marcador fica só no `agentRuns`: sai do erro mostrado no Copiloto (`stripPlatformLlmFailureTag`) e do `aiReplyQueue.error`. Visão (loop próprio) e TTS (fetch direto) não levam o marcador: ficam cobertos pela sonda de 15 min; atendente, rascunho, grupos, tradução e onboarding (via `chatWithFallback`) e copiloto levam. **Conteúdo:** só contagens e nome de org; nunca chave, telefone, e-mail ou texto de mensagem. **Teste de entrega:** `npx convex run --prod opsTranscription:internalPlatformAlertTest '{"dryRun":false}'`. **Fora de alcance de dentro do Convex** (precisa monitor externo): limites/I-O do plano Convex, morte total do scheduler, validade do certificado; também pendentes: HMAC 401 no `/webhooks/bridge` (só log), `lastInboundAt` por canal (inbound parado), Telegram `getWebhookInfo`, Meta, mensagens agendadas e campanhas presas. Testes: `platformSentinel.test.ts`, `platformAlert.test.ts`.

**Vigia da cobrança (10/12/2026, só detecção):** `asaas_webhook_interrupted` (crítico: sonda horária de `GET /webhooks`; webhook ausente, desligado ou `interrupted`), `asaas_renewal_missed` (crítico: `internalRenewalCheck` diário, agendado pelo 1º tick da sonda com hora UTC >= 12; ciclo vencido há 48 h, pagamento do Asaas sem fatura paga, atraso já quitado) e `asaas_past_due_grace_expired` (aviso, lembrete 24 h: `past_due` com `graceUntil` vencida). Nenhum corta conta nem escreve fora de `platformAlerts`; `legacy`/`quiet`/sem `billing` ficam fora. Detalhe em `billing.md` › "Vigia da cobrança". O mesmo carimbo diário agenda `billing_manual_renewal_due` (aviso: "pago até" manual a 30 dias, 7 dias, no dia e, vencido, 1x por semana; `billing.md` › "Pago até" manual).

| Env | Para quê | Se ausente |
|---|---|---|
| `PLATFORM_ALERT_EMAIL` | destino dos alertas (já existia, da Groq) | sentinela desligada |
| `OPENROUTER_MANAGEMENT_KEY` | saldo da CONTA na OpenRouter (`/credits`) | só o limite da chave (`/key`) e o 402 das chamadas reais avisam |
| `OPENROUTER_LOW_BALANCE_USD` | limiar do aviso de saldo baixo | 5 |
| `PLATFORM_ALERT_LLM_ERROR_BURST` | erros de IA por hora para o aviso | 15 |
| `PLATFORM_ALERT_STUCK_OUTBOUND_MIN` | saídas presas para o alerta | 3 |

## Descadastro dos e-mails de cobrança: envs (11/2026)

| Env | Para quê | Se ausente (ou inválida) |
|---|---|---|
| `NOTIFICATION_UNSUB_SECRET` | segredo HMAC do link "Desativar"/`List-Unsubscribe` dos e-mails `billingNotices`. Mínimo 32 caracteres depois do `trim`; DIFERENTE em DEV e PROD (um token de DEV nunca pode valer em PROD) | os e-mails `billingNotices` são retidos (falha fechada; `internalBillingReport` mostra `unsubSecretMissing`) e todo link é recusado |
| `NOTIFICATION_UNSUB_SECRET_PREV` | segredo anterior, só na VERIFICAÇÃO durante a rotação (links já enviados continuam valendo) | só o segredo atual vale; remover depois que os links antigos deixarem de importar |

Também precisa de `CONVEX_SITE_URL` (o Convex define em todo deployment). Superfície pública e rate limit: `security.md`.

## Apagar uma conta de usuário sem empresa (27/12/2026)

`opsPurge:internalPurgeOneUser({userId, confirmEmail, confirmDeployment, dryRun})` apaga UMA conta nomeada (sessões, tokens, contas de login, aparelhos e o `users`). Serve para a conta que sobra depois de `internalPurgeOneOrganization`. Recusa: e-mail digitado diferente do da conta, conta com qualquer `teamMembers` (ativo ou removido) e conta da lista de super-admin. `internalPurgeOrphanUsers` continua apagando TODOS os órfãos e é só para o deployment-cópia: no PROD um órfão pode ser alguém que se cadastrou e ainda não criou a empresa. Aceites de termos e registros de teste concedido ficam.

```bash
npx convex run --prod opsPurge:internalPurgeOneUser '{"userId":"<id>","confirmEmail":"<e-mail da conta>","confirmDeployment":"careful-anaconda-127"}'   # simulação; real com "dryRun":false
```
