# E2E local da Agenda v2 (backend Convex de verdade, sem DEV nem PROD)

Ferramenta de teste do ramo `agenda-m/e2e-local`. **Nao entra na `main`.** Sobe um backend Convex LOCAL
(binario oficial `convex-local-backend`, so em `127.0.0.1`, sem telemetria), empurra `convex/` do ramo e roda
cenarios por `convex run`. Motivo: o `convex-test` nao valida `returns`, nao aplica "uma paginacao por funcao"
e nao simula rollback de subtransacao; o runtime real faz as tres coisas.

## Subir, rodar, derrubar

```bash
scripts/e2e-local/up.sh                 # sobe o backend, empurra as funcoes, configura envs (idempotente)
node scripts/e2e-local/run.mjs          # todos os cenarios (exit 1 se algum FAIL)
node scripts/e2e-local/run.mjs --only E,F   # so alguns;  --list lista;  --include-skipped roda os pulados
scripts/e2e-local/push.sh               # depois de editar convex/ (ou o seed): empurra de novo
scripts/e2e-local/down.sh               # derruba o backend (dados ficam em /tmp/hnb-e2e-agenda)
rm -rf /tmp/hnb-e2e-agenda temp/e2e-local .env.local   # zera tudo
```

Pre-requisitos: `node_modules` (symlink do checkout da integracao serve), rede so na 1a vez (baixa o binario do
backend do GitHub; a API do GitHub limita 60 req/h por IP, e IP compartilhado estoura: se o `up.sh` falhar com
"GitHub API returned 403", espere a janela resetar, `curl -si https://api.github.com/rate_limit`, e rode de novo).

## Como funciona (e por que cada escolha)

* **Convex CLI 1.31.2** (o do projeto). `CONVEX_AGENT_MODE=anonymous` existe nele, mas o `convex dev` so cria o
  deployment anonimo se NAO houver login: com a conta do usuario no `~/.convex/config.json` ele pergunta
  "What would you like to configure?" e aborta. Por isso todo comando roda com **`HOME=/tmp/hnb-e2e-agenda`**
  (o CLI nunca enxerga a conta). Nada de `convex login`.
* **O backend e iniciado pelo `up.sh`, nao pelo CLI.** O CLI o sobe em `0.0.0.0` (visivel na rede), com beacon e
  sem log (`stdio: ignore`). O `up.sh` usa o mesmo binario com `--interface 127.0.0.1 --disable-beacon`, log em
  `temp/e2e-local/backend.log`. O CLI so empurra e roda funcoes, em modo self-hosted com a chave admin DO PROPRIO
  backend local (`/tmp/hnb-e2e-agenda/self.env`, `chmod 600`, fora do git).
* **Estado em `/tmp/hnb-e2e-agenda` (caminho curto, de proposito):** o executor Node do backend abre um socket unix
  em `$TMPDIR/.tmpXXXX/.executor.sock` (limite ~108 caracteres; numa worktree profunda o push falha com
  "Node executor server failed to start and become healthy" / HTTP 500) e o push faz `rename` entre `$TMPDIR` e o
  estado (EXDEV se forem filesystems diferentes). Os dois ficam em `/tmp/hnb-e2e-agenda`.
* **`.env.local` da worktree** aponta para o local (`CONVEX_DEPLOYMENT=anonymous:anonymous-agent-1`,
  `VITE_CONVEX_URL=http://127.0.0.1:3210`). `convex dev` em modo self-hosted apaga a linha `CONVEX_DEPLOYMENT`;
  o `cx.sh` a restaura (copia em `/tmp/hnb-e2e-agenda/env.local.golden`).
* **`cx.sh` e a unica porta para `npx convex`.** Recusa rodar se `.env.local` nao for `anonymous:`/`local:` com URL
  `http://127.0.0.1:...`, se `self.env` apontar para outra URL, ou se o argumento for `--prod`, `deploy`,
  `--deployment-name`, `--preview-name`, `--env-file`, `login`. Remove `CONVEX_DEPLOY_KEY`,
  `CONVEX_DEV_ADMIN_KEY` e variaveis self-hosted herdadas do ambiente. Nunca use `npx convex` direto aqui.

## Envs do deployment local (todas falsas/seguras)

| Env | Valor | Por que |
|---|---|---|
| `RESEND_TEST_MODE` | `true` | e-mail em sandbox (nada sai) |

So isso foi necessario: o push e as funcoes da agenda nao exigem `JWT_PRIVATE_KEY`/`JWKS` (nao ha login; a
identidade vem de `convex run --identity`), nem `OPENROUTER_API_KEY`, bridge, Asaas ou VAPID (ficam ausentes =
integracao desligada). `CONVEX_SITE_URL` vem do proprio backend. Se um cenario futuro precisar de login real
(`signIn`), gere um par RSA so para o local e ponha `JWT_PRIVATE_KEY`/`JWKS`/`SITE_URL` em `env.sh`.

## Dados: `convex/e2eLocalSeed.ts` (so existe neste ramo)

* `seedOrg({name})`: org (fuso `America/Sao_Paulo`, modulo `scheduling` ligado) + 5 membros (admin, `edit`,
  `view_all`, `view_own`, `none`) + funil, contato, lead, conversa + Sala A, Sala B, Profissional + 1 servico
  de 30 min (R$ 150). Devolve todos os ids. Cada cenario cria a SUA org (isolamento).
* `seedPastAppointments`: insere agendamentos no passado direto na tabela (a porta recusa passado), para o job.
* `inspectOrg`, `schedulerStats` (fila do scheduler por funcao/estado: `failed` > 0 = alguma funcao lancou),
  `clearAppointments`, e dois controles negativos (`negDoublePaginate`, `negExtraReturnField`).
* Como o seed escreve em `schedAppointments`, `schedulingPort.test.ts` (guard da porta) **falha neste ramo**. Esperado.

### 2a leva (aviso ao cliente, lembrete, IA remarca/cancela): `e2eLocalWorld.ts` e `e2eLocalChat.ts`

* `t.world({provider?: "bridge"|"meta", ai?, aiSettingsJson?})` (`seedWorld`): org `demoMode` (o despachante entrega
  local, nada vai a rede) com carteira (`memberScope`): admin, `edit` (gerente), `carteira` (agent restrito), `viewOwn`,
  canal simulado (conector QR `bridge`; `meta` = API oficial), clientes `ana` (carteira) e `bia` (outra carteira),
  salas A/B, profissional, servicos "Corte" e "Consulta"; com `ai: true` os leads ficam com a IA (autopiloto).
* `t.tweak` (muda canal/conversa/contato), `seedAppointment` (insere direto, sem alocacao), `inspectComms`
  (`t.comms(w)`: avisos, lembretes e mensagens marcadas), `t.enableNotices(w)` (liga o aviso ao cliente com o aceite).
* `e2eLocalChat:clientSays/aiShows`: as duas pontas do commit do atendente (cliente escreve; resposta da IA SAIU).
  Nao ha modelo: o cenario chama as tools `schedulingAi:internal*` com os ids que o claim passaria.
* `t.parallel([{fn,args,as}])`: chamadas simultaneas de verdade (processos paralelos) para o cenario S.
* Cenarios: M aviso, N aviso x canal, O aviso x proposta, P lembrete, Q IA remarca/cancela, R varredura de `returns`
  (admin/gerente/restrito/view_own/estranho), S concorrencia.
* Limites desta leva: relogio simulado so para o FUTURO nas passadas de lembrete (recusam tick > 30 min velho);
  `hoursBefore` so 2..12; o aviso usa o `Date.now()` real (atraso de 10 s); sem o loop do atendente (prompt, guard,
  juiz de afirmacao: exigem modelo e as URLs de LLM sao fixas). Se, apos `push.sh`, `Could not find function`
  aparecer para `e2eLocalWorld`/`e2eLocalChat`, rode `push.sh` de novo (o primeiro push as vezes nao as publica).

### Rodada de acertos (T1 a T9): front REAL em viewport de celular

* `scripts/e2e-local/ui.mjs`: sobe o `vite` direto (`npx vite --port 5179`, apontado para `http://127.0.0.1:3210`; nunca
  `npm run dev`, que tambem roda `convex dev`) e abre o Chrome headless (playwright-core, de uma instalacao ja existente na
  maquina) em 360x740 com toque. **Sem login real:** `seedAuthSession` cria sessao + refresh token do Convex Auth no banco
  local e `mintToken` assina o JWT com o par RSA do local (`$E2E_HOME/keys/priv`, o mesmo cujo JWKS ja esta no backend; o
  front faz um refresh forcado ao abrir e por isso precisa do refresh token). `openAs(pessoa, {width, height, touch, storage})`,
  `shot(page, nome)` (prints em `$E2E_SHOTS`), `detailUrl(id, startTime)`, `seeText`.
* Seeds novos em `e2eLocalWorld.ts`: `seedMember` (agenda e inbox explicitos), `failAgendaMessages` (o canal recusou depois do
  insert), `convSnapshot`, `seedManyPending`, `seedPresencePrompt`, `seedRoom`, `linkProfessional`, `seedAuthSession`.
* `t.setEnv("AGENDA_CUSTOMER_MESSAGES_DISABLED", "true" | null)` liga/desliga o interruptor global no backend local.
* Cenarios: T1 aviso nao entregue, T2 pedido vencido, T3 interruptor global, T4 lembrete fora do inbox, T5/T5B grupo,
  T6 barra do detalhe 360/320 + Cancelar no menu, T7 fila de pendencias e notificacao reaberta, T8 abrir conversa x carteira x
  sem inbox + marcar de novo, T9 densidade.
* `e2eLocalSeed:schedulerStats` aceita `since` (ms): contar por diferenca sem `since` da errado, porque a janela das 2000
  funcoes agendadas mais novas desliza (o cenario E falhava assim).

## Chamar como um membro

`convex run --identity '{"subject":"<userId>|s1","issuer":"https://e2e.local"}' modulo:funcao '{...}'` funciona no
local (`getAuthUserId` le o `subject` antes do `|`). O runner faz isso com `t.call(fn, args, {as: s.edit})`.

## Acrescentar um cenario

1. Crie `scripts/e2e-local/scenarios/<ID>-nome.mjs` (ordem alfabetica = ordem de execucao):

```js
import { localAt, localDateOf } from "../lib.mjs";
export default {
  id: "H",
  title: "o que prova",
  // skip: "motivo",                       // opcional: pulado, a nao ser com --only H / --include-skipped
  async run(t) {
    const s = t.seed();                    // org nova: s.organizationId, s.edit/admin/viewAll/viewOwn/none (.userId/.memberId), s.roomA/B, s.pro, s.serviceId, ...
    const r = t.call("schedulingMutations:bookAppointment", { organizationId: s.organizationId, serviceId: s.serviceId, startTime: localAt(2, 10), resourceIds: [s.roomA] }, { as: s.edit });
    t.eq(r.created, true, "criou");
    t.refused("schedulingMutations:bookAppointment", { /* mesmo horario */ }, { as: s.edit }, /CAPACITY_EXCEEDED/);
    t.waitFor(() => /* condicao */ true, { what: "..." });   // polling de job agendado
    t.note("texto que sai no relatorio");
  },
};
```

2. API do `t` (`lib.mjs`): `seed`, `call` (lanca se falhar), `try` (`{ok,value,error}`), `refused` (espera recusa),
   `expect`, `eq`, `waitFor`, `sleep`, `note`. Todo erro com `ReturnsValidationError`, `ArgumentValidationError`,
   "multiple paginated queries", limites etc. e coletado em `t.runtimeErrors` e impresso como
   "ERRO DE RUNTIME" (e o runner tambem mostra linhas suspeitas do `backend.log`).
3. Datas: `localAt(dias, hora, min)` e `localDateOf(ms)` assumem `America/Sao_Paulo` (UTC-3 fixo).
4. Funcao nova de seed: edite `convex/e2eLocalSeed.ts` (args + `returns`), `scripts/e2e-local/push.sh`, rode.
5. Para testar OUTRO ramo/PR, faca merge/checkout no codigo, `push.sh` e rode (o estado local persiste; use outra
   org por cenario ou zere o estado).

## Limites (o que este E2E NAO cobre)

Mensagens reais (WhatsApp/bridge, e-mail, push), IA real (OpenRouter, o Atendente e o Copiloto), pagamentos
(Asaas), login real (`signIn`/JWT), webhooks externos, a UI (React) e o cron (os jobs sao chamados na mao com
`now` simulado; o agendador de crons do backend local nao e exercitado nos horarios reais). Relogio: `Date.now()`
das mutations e o real da maquina; o que e "no passado" vem do seed. Plano/billing: orgs sem `billing` (sem gate).
