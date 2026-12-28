---
paths:
  - "convex/metrics*.ts"
  - "convex/opsMetrics.ts"
  - "convex/memberMetrics*.ts"
  - "convex/lib/memberMetrics.ts"
  - "convex/lib/teamCredit*.ts"
  - "convex/team.ts"
  - "convex/lib/teamSnapshot*.ts"
  - "convex/lib/teamPeriod*.ts"
  - "convex/lib/leadSplit.ts"
  - "convex/lib/fieldSplit.ts"
  - "convex/reports.ts"
  - "convex/taskReports.ts"
  - "convex/lib/taskReport.ts"
  - "convex/lib/metrics*.ts"
  - "convex/dashboardLayouts.ts"
  - "convex/lib/dashboardLayout.ts"
  - "convex/lib/widgetCatalog.ts"
  - "convex/conversations.ts"
  - "convex/scheduledMessages.ts"
  - "convex/handoffs.ts"
  - "convex/lib/outboundSideEffects.ts"
  - "convex/lib/leadStageMove.ts"
---

# Painel v2 (rollup `metricsDaily`)

Leia `docs/architecture/dashboard.md` antes de mexer.

- **Escrita em `metricsDaily` só em `convex/lib/metricsRollup.ts`** (`bumpMetric`, `replaceMetricsDay`; guard `metricsRollupPort.test.ts`). É a porta que checa a env `METRICS_ROLLUP`; com ela desligada nada é escrito por nenhum caminho. Chamadores usam os ganchos de `convex/lib/metricsHooks.ts`, nunca `bumpMetric` direto numa mutation de negócio.
- **Todo ponto novo que insere mensagem e faz o patch da conversa chama o gancho** dentro desse patch: `...(await metricsInboundPatch(ctx, {...}))` na entrada, `...(await metricsOutboundPatch(ctx, {...}))` na saída (passe `isInternal`; passe `metadata`, ou `messageId` quando o `metadata` não está em mãos). O gancho devolve `awaitingReplySince`/`dayStamp` para o MESMO patch: nunca faça um patch a mais na conversa por causa de métrica. Ponto que cria lead (`leadCreationStagePatch`) chama `bumpLeadCreated`.
- `awaitingReplySince` e `dayStamp` só são escritos por `metricsHooks.ts`. Exceção prevista: "dispensar" a espera grava `awaitingReplySince: undefined`.
- Uma linha por gancho nos arquivos quentes; a regra mora em `lib/metricsHooks.ts` (ctx) e `lib/metricsRules.ts` (pura). Gancho nunca lança e não lê lista: cada incremento é uma leitura por índice + uma escrita pequena. Conflito de concorrência (OCC) não é exceção: o runtime refaz a mutation; todas as mensagens 1 a 1 da conta gravam a mesma linha do dia, então não ponha gancho em caminho de rajada sem pensar em `shard`.
- Toda resposta `ai`/`human` apaga `awaitingReplySince`; só o incremento de `reply_time` depende de `at >= since`. `conv_ai`/`conv_human`/`conv_both` só contam com o cliente ativo no dia (`advanceDayStamp`).
- No ingest do aparelho o `metadata` é um objeto só (`deviceMetadata`) para o insert e para o gancho: marca nova entra nele, nunca só no insert.
- `internalBackfillMetrics` exige `beforeDay` (dia em que a env foi ligada para a conta) e nunca reescreve do corte em diante.
- O que conta e quem "falou" vem SÓ de `countsForMetrics`/`outboundDim` (`lib/metricsRules.ts`), usados também pela recontagem (`lib/metricsSource.ts`). Mudou a regra num, o outro muda junto; senão `internalVerifyMetrics` passa a acusar divergência. Marca nova de mensagem automática (como `metadata.autoReply`, `metadata.schedNotice`) entra ali.
- Métrica nova = chave em `lib/metricsCatalog.ts` (rótulo e definição em PT-BR) + gancho + família em `metricsSource.ts` se tiver origem recontável. O catálogo e `lib/metricsRead.ts` são importados pelo front: sem import de servidor.
- Linhas em horas UTC; fuso só na leitura (`regroupHoursToLocal`). Não leia o doc da conta no caminho da mensagem para descobrir o fuso.
- Consultas (`convex/metrics.ts`): `reports:view`, `null` para membro restrito pela carteira, sem `Date.now()`, tetos de dias/métricas/linhas. O retorno é montado campo a campo de `METRIC_ROW_FIELDS` (o `convex-test` não valida `returns`).
- **Por pessoa: escrita em `metricsMemberDaily` só em `convex/lib/memberMetrics.ts`** (env `METRICS_MEMBER_ROLLUP`; guard `memberMetricsPort.test.ts`). As portas não escrevem: `metricsOutboundPatch` recebe `author` (`outboundAuthor(member, args)`, `{via:"device",…}` ou `null`) e agenda no máximo UMA tarefa por mensagem; só `lib/metricsHooks.ts` agenda. Não leia fuso, donos do número nem membros na transação da mensagem. Um ato que grava várias mensagens credita uma (`creditMember: index === 0`); laço que fecha vários leads passa `memberClosures` a `moveLeadToStageCore` e chama `scheduleMemberClosures` uma vez no fim.
- `metricsMemberDaily.day` é o dia LOCAL da conta; `metricsDaily.day` é UTC. Nunca some as duas fontes no mesmo número.
- "De quem é o lead/número" vem só de `lib/teamCredit.ts` (`creditedMember`, `effectiveChannelOwner`); a pessoa do fechamento, só de `resolveClosingMember`.
- Foto da equipe: número de cartão e lista saem da MESMA classificação (`classifyTeam`, `lib/teamSnapshot.ts`); balde novo entra ali, nunca num filtro à parte na consulta ou na tela.
- **Números de período**: balde, contagem e lista saem de `periodEntries` (`lib/teamPeriod.ts`); a tabela "Como ler" (`leads-pipeline.md`) só é aplicada em `classifyPeriod`. Porcentagem é da tela: devolva numerador e denominador. `getMyComparison` não ganha nome, posição, quantidade de pessoas nem leitura de lead. Leitura nova de lead entra no `LEADS_BUDGET` de `lib/teamPeriodDb.ts`, na mesma ordem para linha e lista. Lead importado ou arquivado: só por `countsInReports`/`isImportedClosure`/`countsForMetric`. No período anterior nada depois de `asOf` conta (menos o rollup: `wholeDays`).
- **Leitura de lista em `team.ts`, `reports.ts` e nos carregadores (`lib/teamSnapshotDb.ts`, `lib/teamPeriodDb.ts`) passa pelo orçamento de bytes** (`lib/readBudget.ts`): `takeWithinBudget(subBudget(budget, parte), consulta, teto)` em vez de `.take(teto + 1)`, `getWithinBudget` em vez de `batchGet` para leads e contatos, um orçamento por execução (`newReadBudget()`, ou `newSnapshotBudget()`/`newPeriodBudget()` na foto e no período) e a parte de cada leitura por `sharedBytes(teto, KiB suposto)`, para a conta normal ler o teto de sempre. Vale também para `taskReports.ts`. Na foto (`lib/teamSnapshotDb.ts`) as partes são `fixedShare` e a soma (`TEAM_PARTS_BYTES`, `MEMBER_PARTS_BYTES`) tem de caber no alvo: parte nova ou teto maior entra na soma, senão o número da foto deixa de bater com a lista. Corte por bytes acende o mesmo `truncated`; nunca deixe a consulta cair por tamanho de lead. Recorte novo de Relatórios entra em `runSplits` (serve `getLeadSplit` e o lote `getLeadSplits`).
- Nunca mostre custo de IA nem limite de plano a partir destas métricas.
- **Layouts (`dashboardLayouts`)**: o que entra no documento passa por `validateLayoutItems` (`lib/dashboardLayout.ts`), que recoloca o item que a pessoa não recebeu para desenhar; a tela que salva devolve TODOS os itens recebidos de `get`, inclusive `widgetId` que ela não sabe desenhar (o servidor novo o entrega, e omitir apaga). Manda também `expectedUpdatedAt` (`updatedAt` no `saveMine`, `orgUpdatedAt` no `saveOrgDefault`; 0 se não veio). O padrão da conta do Painel é por `role`.
- **Tarefas (`taskReports.ts`)**: regra só em `lib/taskReport.ts` (a tarefa é de todos os responsáveis; `overdue`/`dueToday` iguais aos filtros rápidos da tela de Tarefas). Número só vira link se `tasksListPath` (`src/lib/taskReportView.ts`) tem o filtro igual. Leitura nova entra no orçamento do cabeçalho de `taskReports.ts`, com `take(teto + 1)` e `truncated`.
