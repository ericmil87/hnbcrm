# Painel v2: base de dados (rollup `metricsDaily`)

> Nasce no PR-4 (F1, dezembro/2026) e cresce a cada PR do Painel v2. Este arquivo cobre só o backend de dados; as telas entram nos PRs seguintes.

## Estado atual

O painel novo não lê `leads`, `conversations` nem `messages` para desenhar gráfico. Ele lê contadores prontos de uma tabela pequena, `metricsDaily`, incrementada nas mesmas mutations que já gravam o evento (mensagem, lead, etapa, repasse).

Tudo fica atrás da env `METRICS_ROLLUP`. Com ela desligada (o padrão), nenhuma linha é escrita, nenhuma leitura extra acontece e as conversas não ganham os campos novos: comportamento e escritas idênticos aos de antes do PR.

| Peça | Arquivo | Papel |
|---|---|---|
| Tabela | `convex/schema.ts` (bloco `// ── Painel v2 ──`) | `metricsDaily`: `organizationId`, `day` (UTC), `metric`, `dim`, `hours[24]`, `total`, `updatedAt`, `shard?`; índice `by_organization_and_metric_and_day_and_dim` |
| Porta de escrita | `convex/lib/metricsRollup.ts` | `bumpMetric`, `replaceMetricsDay`, `readMetricRows`, `metricsRollupEnabled` |
| Ganchos | `convex/lib/metricsHooks.ts` | uma função por porta; cada porta chama em UMA linha |
| Regras puras | `convex/lib/metricsRules.ts` | o que conta, quem falou, carimbo do dia, env |
| Catálogo | `convex/lib/metricsCatalog.ts` | chaves, rótulos e definições em PT-BR; o front importa direto |
| Leitura pura | `convex/lib/metricsRead.ts` | reagrupa horas UTC no fuso da conta; o front importa direto |
| Recontagem | `convex/lib/metricsSource.ts` | recalcula um (conta, dia) pela tabela de origem (só leitura) |
| Consultas | `convex/metrics.ts` | `getToday`, `getSeries` |
| Ops | `convex/opsMetrics.ts` | `internalBackfillMetrics`, `internalVerifyMetrics` |
| Guarda | `convex/metricsRollupPort.test.ts` | falha se alguém escrever em `metricsDaily` fora da porta |

### Env `METRICS_ROLLUP`

Ausente, `off` ou valor desconhecido = desligado; `on` = todas as contas, inclusive as criadas depois; `orgs:<id>,<id>` = só essas; `except:<id>,<id>` = todas menos essas (é como se desliga uma conta mantendo o padrão ligado para as demais e para as novas). `except:` falha fechado: só vale com pelo menos um id e todos com forma de id de documento (`[a-z0-9]{20,40}`); lista vazia ou com qualquer entrada malformada = desligado para todas (o id digitado errado pode ser justamente a conta que se queria desligar). A checagem mora dentro da porta (`bumpMetric` e `replaceMetricsDay`), não nos chamadores.

Desligar depois de ligada: a tabela para de crescer e a primeira mensagem de cada conversa limpa `awaitingReplySince` e `dayStamp` no patch que já existe (sem escrita a mais). Assim não sobra espera antiga para quando a env voltar.

### Métricas e onde cada uma é incrementada

| Métrica (`dim`) | Porta | Gancho |
|---|---|---|
| `leads_created` (`src:<id>`, `none`, `import`) | `leads.ts` (2 pontos), `lib/inboundRouting.ts`, `startConversation.ts`, `copilot.ts`, `lib/hnbcrmLeads.ts`, `lib/importJobOps.ts` (`insertImportedLead`, dim `import`) | `bumpLeadCreated` |
| `stage_moves` (`<de>><para>`), `stage_days` (`s:<de>`), `leads_won`, `leads_lost`, `won_value` (moeda) | `moveLeadToStageCore` | `bumpStageMove` |
| `messages_in` (canal), `media_in` (`audio`/`image`), `conv_active` | `internalReceiveMessage` | `metricsInboundPatch` |
| `group_messages_in` (canal) | `internalReceiveGroupMessage` | `metricsInboundPatch` |
| `messages_out` (`ai`/`human`/`auto`/`campaign`), `reply_time` (`<ai\|human>:<faixa>`), `conv_ai`, `conv_human`, `conv_both` | `applyOutboundMessageSideEffects`, `sendMessage`, `internalSendMessageCore`, `internalSendTemplate`, `scheduledMessages.ts` (envio da agendada), `internalReceiveDeviceMessage` | `metricsOutboundPatch` |
| `group_messages_out` | as mesmas portas de saída, quando a conversa é de grupo, mais `internalReceiveGroupDeviceMessage` | `metricsOutboundPatch` |
| `handoffs` (origem) | `createHandoffCore` | `bumpHandoffCreated` |

O plano citava só `applyOutboundMessageSideEffects` e `internalReceiveDeviceMessage` para a saída. Na prática o envio pelo app (`sendMessage`), pela REST/Telegram/Copiloto (`internalSendMessageCore`), o template e a mensagem agendada fazem o próprio patch de conversa e não passam por `applyOutboundMessageSideEffects`; sem gancho neles a resposta humana pelo app não seria contada.

Ficaram de fora (F6, decidir depois): `ai_cost`, `campaign_sent`, `group_posts`, `followups`. Avisos e lembretes da agenda (`metadata.schedNotice`) não passam por gancho e não entram em nenhuma métrica.

### O que conta (regras em `lib/metricsRules.ts`)

- Não contam: nota interna, histórico importado do aparelho (`metadata.importedFromHistory`), aviso da agenda (`metadata.schedNotice`).
- Quem falou numa saída (`outboundDim`): `auto` = resposta automática do aparelho (`metadata.autoReply === true`; ver "Dependência" abaixo), eco de outro app (`metadata.viaApp`) e boas-vindas automática (`metadata.inboundWelcome`); `campaign` = disparo de campanha; senão `ai` ou `human` pelo `senderType`. Mensagem enviada pelo celular conta como `human`.
- Só `ai` e `human` são RESPOSTA: fecham a espera do cliente, entram no tempo de resposta e em "quem respondeu". `auto` e `campaign` contam em `messages_out` na própria dimensão e mais nada.
- Mensagem agendada por uma pessoa (`scheduledMessages.ts`) é resposta humana: fecha a espera e conta em `conv_human`. Decisão: quem agendou escolheu responder; o que não é resposta é só o que nenhuma pessoa ou IA escreveu para aquele cliente (automática, campanha, aviso da agenda).
- **Dependência**: a marca `metadata.autoReply` é gravada por outro PR (auto-resposta do aparelho) no ingest, e nas mensagens antigas pela op `opsConversations:internalRestampFirstResponse` dele. Este PR só LÊ a marca. Sem aquele PR em PROD ela não existe e a saudação automática do WhatsApp Business conta como resposta humana em 0 s. Por isso `METRICS_ROLLUP` só é ligada depois dele, e o backfill de mensagens só depois da op.
- Conversa de contato marcado como "não é cliente": as mensagens contam, mas a conversa não entra em `conv_*` nem abre espera.
- Grupo conta em `group_messages_in`/`group_messages_out`; nunca em `messages_*`, `conv_*` ou `reply_time`.

### Dois campos novos em `conversations`

Gravados no patch de conversa que cada porta já faz, só com a env ligada.

- `awaitingReplySince`: instante da primeira mensagem do cliente ainda sem resposta. Mensagens seguidas do cliente não mexem nele. Toda resposta (`ai`/`human`) o apaga; `reply_time` conta na faixa de `hora da resposta − awaitingReplySince` só quando essa diferença não é negativa. A espera abre com a hora do servidor e a resposta do aparelho traz a hora do WhatsApp: com o conector fora do ar a resposta pode "valer" antes da espera. Nesse caso a espera fecha (a conversa não fica presa em "Esperando resposta") e o tempo não é contado. Conversa iniciada pela equipe não tem o campo, então não gera tempo de resposta. Índice `by_organization_and_awaiting_reply_since` (serve a fila "Esperando resposta" do PR-5, da mais antiga para a mais nova).
- `dayStamp: { day, flags }`: dia UTC da última atividade e quais papéis já falaram nele (`c` cliente, `a` IA, `h` pessoa). Cada papel é marcado uma vez por conversa e dia. `conv_ai`, `conv_human` e `conv_both` só contam em conversa ATIVA no dia (o cliente falou): a resposta que saiu antes do cliente fica pendente na flag e é contada quando ele fala, então a ordem das mensagens no dia não muda o resultado. Follow-up da IA sem retorno do cliente não entra em `conv_ai` (senão "só a IA respondeu" passaria do total de conversas ativas). "Só a IA respondeu" = `conv_ai − conv_both`, sempre ≤ `conv_active`.

### Consultas (`convex/metrics.ts`)

- `getToday({organizationId, days, metrics?})`: linhas dos dias UTC pedidos (até 3). É a trilha "pulso": reexecuta a cada evento da conta, por isso só lê linhas pequenas.
- `getSeries({organizationId, metrics, fromDay, toDay})`: faixa de dias (até 400), até 12 métricas, até 6000 linhas (`truncated`). `measuredSince` (opcional) = dia local desde o qual TODAS as métricas pedidas são medidas na conta; `null` = coleta desligada ou sem dado ainda. A origem é a família (o backfill refaz a família inteira) e a primeira linha de `stage_moves`/`stage_days`, que só existem ao vivo, vale para todas: métrica sem ocorrência no começo não parece "não medida". `getToday` não tem o campo.
- Permissão `reports:view`. Membro restrito pela carteira recebe `null` (a contagem da conta inteira revelaria o volume dos colegas; mesma regra da Central). Sem `Date.now()`: os dias vêm do cliente.
- As linhas saem em horas UTC. O front reagrupa com `regroupHoursToLocal(rows, fuso)` e descobre quais dias UTC pedir com `utcDaysForLocalRange`.

### Ops (`convex/opsMetrics.ts`)

- `internalBackfillMetrics({organizationId, metric, fromDay, toDay, dryRun, cursor, pageSize})`: `metric` é a FAMÍLIA (`leads_created`, `leads_closed`, `handoffs`, `messages`). Recalcula um (conta, dia) por vez pela origem e substitui as linhas das métricas da família naquele dia. `dryRun` padrão `true`. `beforeDay` é obrigatório: o dia UTC em que a env foi ligada para a conta; só dias anteriores a ele são aceitos (`toDay < beforeDay ≤ hoje`), porque do corte em diante o incremento ao vivo é a contagem exata dos eventos e o backfill a trocaria por uma aproximação da origem. `pageSize` = teto de documentos lidos por execução (padrão 4000, máximo 6000; até 31 dias por execução). Dia que sozinho passa do teto é pulado (`skipped_too_big`), nunca gravado pela metade. A execução real exige a env ligada para a conta e se reagenda pelo cursor.
- `internalVerifyMetrics({organizationId, day, metric?})`: compara o rollup do dia com a contagem direta na origem e devolve as divergências. Não escreve.

### Rollup por pessoa (`metricsMemberDaily`)

Uma linha larga por (conta, dia, `memberKey`): mensagens pelo app e pelo aparelho, contagem/soma/faixas do tempo de resposta, ganhos, perdidos e valor ganho por moeda. `memberKey` é o id do membro, `device` (celular de número sem dono efetivo), `shared` ou `none` (ganhos e perdidos sem pessoa). Porta única: `convex/lib/memberMetrics.ts` (guard `memberMetricsPort.test.ts`), atrás da env própria `METRICS_MEMBER_ROLLUP` (mesmo formato de `METRICS_ROLLUP`); desligada, não há leitura, escrita nem agendamento. A escrita é assíncrona: `metricsOutboundPatch` (pelo argumento obrigatório `author`) e `bumpStageMove` só agendam `memberMetrics:internalBumpMemberDaily`, no máximo uma vez por mensagem humana individual ou fechamento, e a tarefa lê fuso, donos do número e membros fora da transação do evento. Não agendam: IA, agente pela API, texto do Copiloto, automática, campanha, grupo, nota interna e contato fora do comercial. O `day` é o dia LOCAL da conta na hora do evento (mudar o fuso não reescreve o passado), então não se soma com `metricsDaily`, que é UTC. O tempo de resposta sai de `awaitingReplySince`, que só `METRICS_ROLLUP` grava: sem ela contam as mensagens, não os tempos. Crédito (`lib/teamCredit.ts`, puro): responsável humano do lead, mesmo removido; senão o dono efetivo do número (só donos humanos ativos; um, é ele; vários, tira admin e gerente e vale se sobrar exatamente um; senão `shared`); sem número ou sem dono, `none`. A pessoa do fechamento vem só de `resolveClosingMember`, com o responsável e o número do lead no momento em que fechou; com `LEAD_ASSIGNMENT_LEDGER` ligada, o fechamento já leva o dono resolvido (`creditOverride` = `leads.closedOwnerId`), que é `shared` quando o responsável é um admin escolhido por falta de opção que não respondeu o cliente nem fechou o lead. Ganho e perda contam o EVENTO, como em `metricsDaily`: reabrir não desconta e fechar de novo conta outra vez; a diferença é que lead arquivado não entra. Lead que NASCE em etapa de ganho ou perda (importação, REST, formulário) não passa por `bumpStageMove` e não conta ao vivo; o backfill por pessoa (`opsTeamBackfill`, abaixo) o cobre pela origem. Um ato de envio de produtos do catálogo conta UMA mensagem para a pessoa, com qualquer número de fotos: `catalogSend.ts` passa `creditMember: index === 0` a `applyOutboundMessageSideEffects` (atividade, `message.sent` e `metricsDaily` seguem por mensagem), e o backfill conta só `metadata.productSend.index === 0`. Fechamento em lote (`bulkMoveLeads`) acumula em `memberClosures` e agenda no fim uma tarefa a cada 200 fechamentos (`CLOSURES_PER_TASK`), espaçadas em 250 ms; a tarefa faz uma escrita por pessoa, para o lote não disputar a mesma linha. Derivada: fora do backup, apagada com a conta; na purga de vínculo errado (`opsMemberPurge.ts`) uma linha com o id da pessoa é rastro e impede a purga, porque é o vínculo que dá nome a ela.

### Passado do rollup por pessoa (`convex/opsTeamBackfill.ts`)

`internalBackfillMemberDaily {organizationId, fromDay, beforeDay, dryRun?, cursor?, pageSize?}` refaz os dias LOCAIS de `fromDay` até antes de `beforeDay` (o dia em que `METRICS_MEMBER_ROLLUP` foi ligada para a conta) a partir de `messages` (quem enviou: `senderId`; "o que conta" é `countsAsMemberMessage`, a mesma função do gancho ao vivo; tempo de resposta refeito como em `lib/metricsSource`, com a espera herdada das últimas 20 mensagens) e dos leads fechados no dia (`closedOwnerId`, senão `resolveClosingMember` com o lead como está hoje; lead que nasceu fechado entra aqui). Grava `approx: true` e SUBSTITUI o dia pela porta (`replaceMemberDay`): rodar de novo não soma, linha igual não é regravada e linha ao vivo (sem `approx`) nunca é tocada (`liveRows` por dia, também no dry run: acima de zero, o `beforeDay` pode estar tarde demais). Dia que sozinho passa de `pageSize` (padrão 4000, máximo 6000) é pulado inteiro (`skippedDays`), e também o dia que terminou há menos de 6 h (com `beforeDay` = hoje, rodar depois das 6h locais). `internalVerifyMemberDaily {organizationId, day, pageSize?}` compara o dia com a mesma recontagem e devolve divergências por `memberKey` e campo; dia completo com `ok: true` é o critério de aceite. Num dia todo `approx` (feito pelo backfill), `ok: true` prova que a gravação bateu com a fonte, não que a regra está certa: a regra se confere num dia só ao vivo. Janela curta de dupla contagem: mensagem atrasada cujo incremento ainda está agendado quando o backfill roda entra pela fonte e de novo pelo incremento; rodar de novo corrige.

O que é aproximado: o dono do número e o "contato fora do comercial" são os de HOJE; agente pela API usando um membro humano (e rascunho da IA sem marca na mensagem) não se distingue da pessoa, e o texto do formulário gravado como saída pelo webchat legado também não; o fechamento é o estado atual do lead (reaberto ou apagado some; arquivado não entra); mensagem do aparelho gravada mais de 6 h depois do fim do dia não é achada; o tempo de resposta existe mesmo onde `METRICS_ROLLUP` estava desligada. Uma linha ao vivo criada num dia anterior ao corte (mensagem do celular que chegou atrasada, depois de a env ser ligada) fica como está, só com o que chegou ao vivo, e a conferência a acusa.

### Acesso aos relatórios (`reports.getAccess`)

Quem vê o quê é `teamReportAccess` (`convex/lib/teamCredit.ts`): admin ou gerente com `reports:view` veem a equipe e qualquer ficha (`team`); qualquer outra pessoa ativa vê só a própria (`self`), com ou sem carteira e mesmo sem `reports:view` (o nível sozinho não abre a equipe: atendente e IA o têm por padrão); membro IA não vê nada salvo `reports:full` gravado nele; removido, nada. Pedir ficha alheia passa por `assertCanSeeMember`, que lança (e não confere a conta do alvo: quem chama confere). O retrato para tela, REST e Copiloto é `resolveReportsAccess` (`convex/lib/reportsAccess.ts`), exposto em `reports.getAccess`. `enabled` vem da env `REPORTS_V2` (mesmo formato de `METRICS_ROLLUP`): desligada, `reports` é `hidden`; `access` continua sendo a regra de permissão, porque o interruptor esconde telas e não protege função. `reports` é o estado do módulo `central`: `on`; `can_enable` ou `needs_plan` (só com plano sem o módulo) para quem tem `settings:manage`; `hidden` para os demais e para conta parada cujo plano já o inclui. Consultas de Relatórios e escrita de páginas exigem o módulo ligado (`assertReportsModule`), sem reconferir o plano.
## Cartões e gráficos

As listas fechadas moram em `convex/lib/widgetCatalog.ts` (puro, como `metricsCatalog.ts`): cartões prontos (id, superfícies, tamanhos P/M/G, público, requisitos, grupo da galeria), medidas, divisões, formas de mostrar e períodos do cartão criado em 3 passos com a matriz válida (`isValidCardConfig`), os limites (30 cartões por página, 10 páginas por conta) e os modelos por ramo e papel. Ids são gravados em layouts: não renomeie. No front, `src/components/cards/` tem os textos (`cardCopy.ts`), o registro `widgetId` → componente (`registry.ts`, uma linha `lazyCard` por cartão pronto), a moldura `CardFrame` e a grade `CardGrid`, que pula o que não tem componente e o que exige acesso de equipe (`widgetNeedsTeamAccess`) e isola o erro de cada cartão. `CardDataProvider` + `useCardQuery` fazem as leituras sem assinatura da página (uma por consulta e argumentos; releitura no Atualizar e ao voltar para a aba depois de 15 min, nunca por intervalo). Título e definição falam as palavras da conta (`cardCopy(id, orgLabels(org))`). Os gráficos são os primitivos de `src/components/ui/charts/` (SVG/HTML próprio, cores por token; geometria em `src/lib/chartMath.ts`); `central/charts.tsx` reexporta os genéricos, e os do `/admin` seguem em `components/admin/charts/`.

### Foto da equipe (`convex/team.ts`)

Consultas sobre o AGORA: `getTeamSnapshot` (linhas da equipe, total, "Precisa de você", mediana), `getMemberSnapshot` (a ficha), `getMemberLeads` (a lista de um balde, 200 por página) e `getMemberTasks` (as tarefas atrasadas, 50 por página). A mesma função serve linha, ficha e lista: `classifyTeam` (`lib/teamSnapshot.ts`, pura) decide de quem é cada lead, espera e tarefa e em que baldes entra; a linha conta essas entradas e a lista as devolve, por isso o cartão é igual ao tamanho da lista e a soma das linhas é o total da conta. Só o carregador muda (`lib/teamSnapshotDb.ts`): equipe pelos abertos (`by_organization_and_archived_and_closed`, 2.500 leads), pessoa pelos abertos dos índices de responsável e de número (`..._and_archived_and_closed`, 1.000 leads em cada uma das duas leituras, com tetos separados porque costumam trazer os mesmos leads); 500 esperas e 50 tarefas por pessoa e status. Lead classificado como hóspede, fornecedor, agência ou outro (`contactKind`) não é aberto (`isBusinessLead`), mas a conversa dele esperando conta: alguém aguarda resposta. Leads de funil arquivado ou em exclusão não contam (como em "Requer atenção"); a conversa esperando deles conta, porque segue na tela. Contatos "não é cliente" saem do índice por tipo (300); acima disso, por id (até 1.000 contatos dos leads abertos), senão `truncated.contacts`. Mais de 200 membros ou números acende `truncated.people`. Corte aparece em `truncated` (e em `overdueTasksTruncated` por linha), e só então linha e ficha podem divergir. Crédito: `creditedMember`, com três chaves sem pessoa: `shared`, `none` e `ai` (responsável é a IA e o número não tem dono; separada para "sem responsável" não somar o que a IA atende); quem saiu da equipe mantém linha própria (`removed`). Parado = na mesma etapa há mais de 7 dias fixos (`STALLED_LEAD_DAYS`, a definição do glossário; sem `stageEnteredAt`, vale `lastActivityAt`); sem contato = a regra do funil (`classifyNoContact`) com o prazo da etapa (`attentionAfterDays`, padrão 7 dias, que só vale para isto), em que mensagem da IA é contato; esperando = `awaitingReplySince` (só gravado com `METRICS_ROLLUP` ligada; `waitingMeasured: false` = mostre "não medido", não 0) nas últimas 48 h, com as mais antigas à parte, contando CONVERSAS. "Sem primeira mensagem" = lead aberto com `pendingAssignmentId` (`hasPendingFirstReply`), que existe só enquanto falta a primeira resposta da pessoa e só é gravado com `LEAD_ASSIGNMENT_LEDGER` ligada para a conta: sem ela, vem 0. `noFirstReplyMeasured: false` (nas duas fotos) = `LEAD_ASSIGNMENT_LEDGER` desligada para a conta: mostre "não medido", não 0. A ficha traz a mesma `median` da equipe, com 3 pessoas ou mais; para `self`, só com 5 ou mais, em contagens inteiras e sem `people` (abaixo do mínimo, `median: null` e `medianTruncated: false`; o risco que fica é o mesmo da comparação do período, abaixo). Ela relê os abertos da conta com o que a ficha deixou do orçamento (`loadMedianInput`); não coube, ou a leitura cortaria: `median: null` e `medianTruncated: true`. Acesso: `teamReportAccess`; `self` só a própria ficha, com ou sem carteira, e ficha alheia é erro; gestor só pessoas da mesma conta; IA não tem ficha. Env `REPORTS_V2` desligada recusa antes de qualquer leitura; o módulo `central` não é exigido. `now` vem do cliente, minuto cheio. Não assine: leitura ao abrir e no botão Atualizar (conta de leitura no cabeçalho do arquivo). Antes de ligar a env numa conta, rode `opsTeam:internalMeasureLeadSize`: a conta supõe 2 KiB por lead, e a partir de ~5 a 6 KiB com 2.500 abertos a consulta falha em vez de cortar (baixe `TEAM_LEADS_CAP`).

Que números da foto a tela pode ligar a uma lista (o total da lista é o número; vale por linha, na ficha e, com `memberKey: "all"`, em `totals`):

| Número | Lista |
|---|---|
| `open`, `stalled`, `noContact`, `noFirstReply` | `getMemberLeads`, baldes `open`, `stalled`, `no_contact`, `no_first_reply` |
| `byStage[].count` | `getMemberLeads`, balde `stage` com `stageId` |
| `waiting.count`, `waiting.over2h`, `waiting.olderThanWindow` | `getMemberLeads`, baldes `waiting`, `waiting_over_2h`, `waiting_old` (conversas) |
| `overdueTasks` | `getMemberTasks` |
| `needsYou.unassigned` | `getMemberLeads`, balde `open` com `memberKey: "none"`; os demais de `needsYou`, o balde do número com `"all"` |
| `withAi`, `viaNumber`, `openValue`, `waiting.under5min`, `waiting.under30min`, `waiting.under2h`, `median`, `activePeople` | nenhuma: não ponha link |

O que a lista diz sobre o que não é medido (mostre "não medido", não 0):

| Lista | Campo | Quando |
|---|---|---|
| `getMemberLeads`, baldes `waiting*` | `waitingMeasured: false` | `METRICS_ROLLUP` desligada para a conta |
| `getMemberLeads`, balde `no_first_reply` | `noFirstReplyMeasured: false` | `LEAD_ASSIGNMENT_LEDGER` desligada para a conta |
| `getPeriodLeads`, menos `won` e `lost` | `measuredSince.assignments` | `null` ou depois do fim do período: nada medido; dentro dele: só dali em diante |
| `getPeriodLeads`, `won` e `lost` | nenhum | saem dos próprios leads |

`getMemberTasks` traz só tarefas já vencidas em `now` (prazo anterior a ele): a de hoje com prazo mais tarde não vem, então não serve de "tarefas de hoje".

### Números de um período (`team.getTeamPeriod` e companhia)

`getTeamPeriod` (equipe), `getMemberPeriod` (ficha, com recebidos por semana e motivos de perda), `getMyComparison` (só a mediana, para o atendente) e `getPeriodLeads` (a lista de um balde, 200 por página) recebem `fromDay`/`toDay` em dias LOCAIS da conta, até 92. Fontes: recebidos, tempo para atender um lead novo e coorte saem de `leadAssignments`, pela tabela "Como ler" de `leads-pipeline.md`; mensagens, tempo de resposta (mediana só como FAIXA), ganhos, perdidos e valor por moeda saem de `metricsMemberDaily`. `classifyPeriod`/`periodEntries` (`lib/teamPeriod.ts`, puro) montam os baldes uma vez: a linha usa o tamanho e a lista devolve os itens, então número = lista. "Recebidos" conta ATRIBUIÇÕES; a coorte conta os LEADS distintos delas pelo estado de hoje (ganho + perdido + em andamento = `cohort.total`, nunca acima de 100%), quem quer que tenha fechado, e por isso um lead que passou por duas pessoas está na coorte das duas (em `totals`, uma vez). `won` do rollup conta eventos e `wonListed` conta os leads que seguem ganhos: divergem com lead reaberto, excluído ou fechado antes da coleta, e a tela explica. Lead arquivado sem fechamento, ou que nasceu arquivado (contato que não é cliente), fica fora da coorte e da espera (`countsInReports`), mas segue em "recebidos"; fechado e arquivado depois conta. Lead classificado como hóspede, fornecedor ou agência (`contactKind`) conta em todos os números do período, ao contrário de Relatórios e dos abertos da foto: o recebido que segue aberto não é lido (não dá para saber a marca sem um `get` por lead) e o rollup contou o fechamento antes dela, então tirar só de uma parte quebraria linha = ficha = lista. Fechado sem resposta (`endReason: "lead_closed"`) é `closedNoReply`, fora de `noReplyLeft` (trocou de mãos). Linha `via: "backfill"` conta em "recebidos" e na coorte e acende `approx.assignments`, mas não entra em tempo até responder, espera, `noReplyLeft` nem `closedNoReply`: num período do passado esses números cobrem só as linhas ao vivo. O estado sai de faixas de `by_organization_and_closed` e `by_organization_and_archived` do início do período até hoje (recebido que não está ali está aberto), não de um `get` por lead; na ficha de quem recebeu até 200 leads é o contrário, por id, e a coorte e a espera não sofrem corte de lead. `compare: true` traz o período anterior de mesmo tamanho "no mesmo ponto" (`asOf`): só vale quem entrou, foi respondido, saiu, fechou ou foi arquivado até tantos dias depois do início quantos já passaram do atual; `stillWaiting` nele é `null`. O rollup só tem dia inteiro: com `previous.wholeDays: true`, mensagens, tempo de resposta, `won`, `lost` e `wonValue` do anterior vão além de `asOf`; a tela avisa ou compara por `wonListed`/`lostListed`. Tetos (conta no cabeçalho de `lib/teamPeriodDb.ts`): 3.000 atribuições e 3.000 linhas do rollup por período, 1.500 leads por execução; corte aparece em `truncated` por bloco. Com `truncated.cohort` a tela NÃO mostra conversão: fechados e arquivados não lidos contam como em andamento. Linha e lista gastam a mesma cota na mesma ordem, então batem também com corte; a lista de uma pessoa aberta pela tela da equipe passa `from: "team"` (o padrão segue a ficha, que lê diferente). `measuredSince` é o primeiro dia com dado na conta, por fonte. Mediana da equipe: pessoas ativas com dado, 3 ou mais para a gestão e 5 ou mais para `self` (`MIN_PEOPLE_FOR_SELF_MEDIAN`; decisão reversível do dono); nos tempos, só quem tem 5 casos, e de novo o mesmo mínimo. `getMyComparison` nunca devolve nome, posição nem quantas pessoas são, e não lê lead; com 3 pessoas o valor do meio é o de alguém fácil de adivinhar, daí o mínimo de 5, e ela exige 7 dias ou mais (abaixo disso `enough: false`) e arredonda: tempo em minuto inteiro até 1 h e de 5 em 5 depois, contagem inteira. Risco que fica: com 5 (ou qualquer número ímpar) a mediana ainda é o valor de uma pessoa, sem dizer de quem, e `now` e o período são escolhidos pelo cliente, então dá para pedir várias janelas e comparar. Lead que quem lê não pode ver (hoje de um colega, ou excluído) conta em `total` e em `hidden`, sem item nem data, e o cursor do restrito é só a posição. Motivo de perda em texto livre só sai por extenso para a gestão; para a própria pessoa soma em `others`. Plano: equipe, listas e comparação são livres; a ficha é livre em 7 ou 30 dias terminando hoje e, fora disso, exige o módulo Relatórios ligado. O que o módulo protege é a ficha em outras janelas, com `weeks` e `loss`; "hoje" sai do `now` do cliente, aceito como vem (forjá-lo abre a janela livre em outra data, nunca dado que o papel não veja).

`reports.getLeadSplit` (cartão criado, por origem, pessoa e campo; contas em `lib/leadSplit.ts`) e `reports.getLeadOutcome` ("de cada lead que entrou, o que aconteceu") exigem módulo ligado e `reports:view`, recusam a IA (que tem esse nível por padrão) e devolvem `null` ao restrito pela carteira. A divisão valida a combinação em `isValidCardConfig`, lê até 3.000 leads criados ou fechados (o desfecho, 2.000, ou 1.500 por período com `compare`, e o anterior só até o mesmo ponto), e a soma dos grupos é sempre o total: valor fora das opções vai para `other` e vazio para `empty` (os textos são da tela). Campo: só `select` de lead; seleção múltipla quebraria a soma. Lead importado (`leads.importedAt`, gravado por `insertImportedLead`) não é contato novo nem base de conversão ou desfecho, e o importado direto numa etapa final não é venda nem perda (nem `wonListed`/`lostListed` na equipe); os de antes do campo só saem da conta depois de `opsImportedLeads:internalBackfillImportedLeads` (dry run por padrão), que os acha pelos ids em `importJobBatches`. As medidas de leads CRIADOS (contatos novos, conversão, desfecho) nem leem os importados (índice `by_organization_and_imported_and_created`), então uma importação grande não gasta o teto; enquanto o backfill não rodar, os antigos seguem lidos e contados. Nas de leads FECHADOS (vendas, valor, perdidos, e os fechados do período na equipe) o importado direto em etapa final é descartado depois da leitura: uma importação grande de fechados no período pode acender `truncated`. Arquivado sem fechamento também fica fora. Só entra contato comercial (`isBusinessLead`, a mesma função da Central): hóspede, fornecedor, agência e outro (`leads.contactKind`) e lead de contato "não é cliente" (`contacts.relation`, pelo índice por tipo, até 1.000; acima, `truncated`) ficam fora de todas as medidas de lead e do desfecho, pela marca de hoje. Com `asOf`, a divisão conta no mesmo ponto: criados até ali (contatos novos e base da conversão), ganhos da conversão, vendas, valor e perdidos fechados até ali. Nas medidas de coleta `asOf` não corta nada: `wholeDays: true` avisa que o número tem dias inteiros e vai além dele. Nelas vem também `measuredSince`, como em `getSeries`. Mais de 200 origens acende `truncated`. Por pessoa vale `closedOwnerId` ou, sem ele, a pessoa de agora, e a conversão ali é dos leads CRIADOS, diferente da coorte da Equipe (RECEBIDOS). Tempo de resposta, mensagens e pedidos de ajuda da IA (repasses que não são de pessoa nem sem origem) saem de `metricsDaily` e não aceitam filtro de funil, origem ou pessoa.

Corte intencional nesta versão: o desenho do cartão em 3 passos também previa dividir por dia e hora, número, motivo de perda, faixa de tempo e IA × equipe (com a vista de mapa). Ficaram fora das listas fechadas. Acrescentar depois é seguro: a mudança só aceita mais combinações e não quebra layout salvo.

### Telas de equipe (`src/components/teamReport/`)

Três rotas em `/app/equipe`, todas atrás de `TeamReportRoute` (`hooks/useReportsAccess.ts`, a única leitura de `reports.getAccess` no front: `undefined` carregando, `null` falhou e vale como desligado; com `REPORTS_V2` desligada voltam ao Painel sem ler nada): `agora` (duas abas: "Agora", só o cartão `team_now` = `components/cards/TeamNowCard.tsx`, e "No período", `?visao=periodo`, a tabela de `getTeamPeriod` em `TeamPeriodView.tsx`, que não é cartão do catálogo), `:memberId` (a ficha, `getMemberSnapshot`) e `:memberKey/lista?balde=&etapa=` (`getMemberLeads`/`getMemberTasks`; `memberKey` é uma pessoa ou `none`, `shared`, `ai`, `all`; com `de=&ate=` a lista é do período, `getPeriodLeads`, que aceita `device` e não `ai`, e `origem=equipe` manda `from: "team"`). A regra: **número abre a lista com o mesmo `now`**. O instante da foto viaja em `?em=` (minuto cheio, aceito por até 12 h), toda página do cursor o repete, e o total do título é o do servidor; por isso nenhum número aponta para o Funil filtrado, que conta outra coisa. O `now` igual fixa os cortes de tempo, não o banco: lead que muda entre as duas leituras muda a lista. Com a foto da equipe cortada (`truncated`), o número da linha de uma PESSOA perde o link naquela fonte (`rowMatchesList`): a lista dela é lida por outro caminho e teria outro tamanho. Todo endereço de ficha ou lista sai de `src/lib/teamLinks.ts` (`memberSheetPath`, `memberListPath`); não monte esses caminhos à mão. Ordem das linhas e comparação com a mediana ficam em `src/lib/teamSnapshotView.ts`, e as regras do período em `src/lib/teamPeriodView.ts`; os números nunca são recalculados na tela. A mediana da ficha é a de `getMemberSnapshot` (`null` com `medianTruncated: false` = menos de 3 pessoas, sem comparação; com `true`, "não foi possível comparar").

O período da ficha (`MemberPeriodSection.tsx`) e da tabela mora em `?periodo=7|30|mes|datas` (mais `de=&ate=` em `datas`; padrão 30 dias) e a comparação em `?comparar=1|0` (já ligada só na própria ficha do atendente). Sem o módulo Relatórios, a ficha só oferece 7 e 30 dias, as janelas livres do servidor. Regras dos números: percentual só com base de 20 ou mais, abaixo disso "2 de 18"; `truncated.cohort` tira a conversão e avisa; um aviso por tipo de corte; `measuredSince` dentro do período troca a comparação por "medido desde"; `previous.wholeDays` avisa; `approx` vira "aproximado"; mediana ausente é "poucos casos"; moedas nunca se somam. Vendas e perdidos abrem a lista no próprio número só quando ele é igual ao `wonListed`/`lostListed`; senão a ficha põe a lista num link à parte. A planilha (`src/lib/csv.ts`) sai do que a tela já leu, pelas mesmas funções de regra (`periodComparison`, `shownMedianMs`, `shownMeanMs`), no fuso da conta e com os avisos de corte no fim, e a impressão usa `data-print-page` em `index.css`.

## Decisões, pegadinhas medidas e histórico

### Por que horas em UTC

O fuso é aplicado na leitura. O caminho da mensagem não precisa do doc da conta, a linha sobrevive a uma troca de fuso e o mapa de calor sai de graça. É exato para fusos de hora cheia (todos os do Brasil); em fuso de meia hora a casa UTC cai na hora local em que ela começa.

### `dayStamp` usa o dia UTC, não o dia local

Conferido porta a porta: nenhuma porta de mensagem (`internalReceiveMessage`, `internalReceiveDeviceMessage`, `applyOutboundMessageSideEffects`, `sendMessage`, `internalSendMessageCore`, ingest de grupo) tem o doc da organização em mãos no ponto do patch (algumas o leem por dentro de helpers, e só em certos ramos). Ler o doc só para o fuso custaria uma leitura por mensagem, então o carimbo usa o dia UTC e a conversão fica para a leitura.

Limitação conhecida: uma conversa ativa de manhã e de novo entre 21h e 24h (horário de Brasília) cai em dois dias UTC e conta duas vezes em `conv_*` no mesmo dia local; a que só fala à noite e volta na manhã seguinte conta uma vez, no dia local da noite. Mensagens (`messages_*`, `media_in`, `reply_time`) não têm essa distorção: são por hora.

### Uma linha por métrica e dimensão

O tráfego de mensagens não invalida os cartões de leads. Cada incremento é uma leitura por índice e uma escrita de ~300 B, na mesma mutation do evento.

### Concorrência

Todas as mensagens 1 a 1 recebidas por uma conta num dia gravam a MESMA linha (`messages_in` do canal); as enviadas, a linha da dimensão; as de grupo, outra linha. Duas mutations simultâneas na mesma linha entram em conflito de concorrência (OCC). Isso não é exceção: o runtime do Convex refaz a mutation inteira, e "o gancho nunca lança" não cobre esse caso (nem precisa). O custo é a reexecução. Com ~350 mensagens por dia na maior conta é irrelevante; numa rajada (muitas mensagens no mesmo segundo) aparece como retentativa. Por isso: ligar por conta com `orgs:<id>` e observar antes de `on`. O campo `shard` está reservado no schema para fragmentar a linha sem migração (como `pushDeliveryStats`); hoje ninguém o grava.

### Custo por mensagem (env ligada)

| Caminho | Leituras a mais | Escritas a mais |
|---|---|---|
| Mensagem recebida 1 a 1 | 1 (`messages_in`); +1 se áudio/imagem; +1 na primeira do cliente no dia | as mesmas, em `metricsDaily`; nenhuma na conversa |
| Mensagem enviada pelo app, REST, template ou agendada | 1 (`messages_out`); +1 quando fecha uma espera (`reply_time`); +1 na primeira fala do papel no dia; +1 raro (`conv_both`) | as mesmas |
| Mensagem enviada por `applyOutboundMessageSideEffects` | o de cima, mais 1 leitura por id da mensagem recém-inserida | o de cima |
| Mensagem enviada pelo aparelho | igual à do app (o `metadata` do insert vai direto ao gancho) | o de cima |
| Qualquer um, env desligada | 0 | 0 |

A leitura por id existe porque `applyOutboundMessageSideEffects` não recebe o `metadata` da mensagem, e é nele que está a marca de campanha e de boas-vindas. Sem ela, campanha contaria como resposta humana. No ingest do aparelho o objeto de `metadata` é montado uma vez (`deviceMetadata`) e vai ao insert e ao gancho: qualquer marca nova (como `autoReply`) tem de entrar nesse objeto.

### O rollup conta EVENTOS; a origem guarda o ESTADO

Lead apagado, importação desfeita ou lead reaberto depois de ganho continuam contados no rollup (o evento aconteceu), mas somem da recontagem. `internalVerifyMetrics` acusa isso como divergência; é esperado e não é bug. Outras fontes esperadas de divergência:

- o dia em que a env foi ligada (parte do dia não foi contada ao vivo) e a primeira resposta de cada conversa depois disso (a espera anterior não existia);
- mensagem do aparelho gravada mais de 6 h depois de enviada (a recontagem procura até 6 h depois do fim do dia);
- mensagem do aparelho com data anterior ao carimbo do dia da conversa (o incremento ao vivo não conta papel em dia passado);
- contato que mudou de tipo ("não é cliente") depois das mensagens: a recontagem usa o tipo de hoje;
- lead criado já em etapa de ganho/perda (importação, API, formulário): a origem tem `closedAt`, mas o incremento ao vivo só conta MUDANÇA de etapa, então `leads_won`/`leads_lost`/`won_value` não sobem ao vivo para esse lead;
- dados de exemplo do onboarding (`onboardingSeed.ts`), `seed.ts` e as mensagens/leads que o `demoSim` insere direto: não passam por gancho e não contam ao vivo, mas a origem os conta;
- resposta do aparelho com hora de envio anterior à da espera: a recontagem processa as mensagens na ordem de chegada, como o incremento ao vivo, mas a espera herdada do dia anterior só olha 20 mensagens;
- importação antiga: o lead anterior a `importedAt` não guarda que veio de importação (a recontagem não usa o campo), então o backfill o conta na origem do lead (ou `none`), não em `import`. Por isso a conferência de `leads_created` compara a soma de todas as dimensões (dim `*`).

### O que o backfill não reconstrói

`stage_moves` e `stage_days` não têm origem barata (seria varrer `activities`): começam no dia em que a env é ligada. O tempo de resposta e "quem respondeu" do passado são uma aproximação: a espera herdada do dia anterior é procurada nas últimas 20 mensagens da conversa, e a marca de resposta automática do aparelho só existe nas mensagens em que o PR de auto-resposta a gravou (no ingest ou pela op de recarimbo). Por isso o backfill de mensagens roda depois daquela op.

### Tabela derivada

`metricsDaily` está em `EXCLUDED_BACKUP_TABLES` (`convex/lib/exportSanitize.ts`): não entra no backup nem na restauração, porque é reconstruível. Está em `ORG_TABLES` de `convex/opsPurge.ts` (apagada com a conta). Não tem cascata por lead ou contato: as linhas não guardam nome, telefone, e-mail nem texto, só contagens por dia e ids de origem/etapa na dimensão.

Nota: o parsing de `METRICS_ROLLUP` e o histórico do passo "1º atendimento da IA" do `/admin` (`opsPlatformAdmin:internalBackfillFirstAiAttendance`, dry run primeiro: `npx convex run opsPlatformAdmin:internalBackfillFirstAiAttendance '{}'`, depois `npx convex run --prod opsPlatformAdmin:internalBackfillFirstAiAttendance '{"dryRun":false}'`) estão em `platform-admin.md`.

## Layouts e páginas (`dashboardLayouts`)

Um documento por (conta, superfície, escopo, página): `scope: "org"` é o padrão da conta, `"member"` o da pessoa; `pageKey` ausente é a página padrão (em Relatórios, "Visão geral"); página própria é o documento com `title` (`visibility` "org" ou "member"; cotas separadas: 10 da conta e 5 por pessoa). No Painel o padrão da conta é um por papel (`role`; ausente = gestor); em Relatórios, um por página. Layout pessoal ou padrão da conta com itens mas nenhum visível para a pessoa (gestor que virou atendente) cede ao próximo, sem apagar o documento. O padrão dos gestores só é salvo ou apagado por quem vê a equipe (`canSaveOrgDefaultByRole`). Em Relatórios o padrão serve aos dois papéis: o primeiro salvo por quem não vê a equipe preserva os cartões de equipe do modelo do gestor. Resolução: pessoa, conta, modelo do ramo e papel (`LAYOUT_TEMPLATES`; ramo desconhecido cai em `servicos`). Regra pura em `lib/dashboardLayout.ts`, funções em `dashboardLayouts.ts`. `get` é a única consulta desta frente feita para ser assinada: lê só layouts, conta e membro, e entrega já filtrado pelo acesso (cartão de equipe ou por pessoa só para quem vê a equipe; cartão criado só com o módulo Relatórios). O que foi filtrado ou já salvo e desconhecido do servidor é preservado ao salvar; desconhecido novo é recusado. Os 30 contam só os visíveis; o documento vai até 60. `expectedUpdatedAt` (o `updatedAt`/`orgUpdatedAt` lido; 0 = sem documento) recusa a escrita de uma aba atrasada; renomear não mexe em `updatedAt`. O título do cartão criado sai da config antes de `isValidCardConfig`. Sem o módulo, mostrar, ocultar, reordenar e mudar tamanho no Painel continuam livres; páginas próprias, cartão criado e qualquer escrita em Relatórios pedem o módulo, e desligá-lo esconde sem apagar. Quem administra a conta sem ver a equipe não salva nem restaura o padrão dos gestores nem o da página Equipe, e não restaura padrão com cartão que não vê (de equipe, ou criado com o módulo desligado). Tudo recusa com `REPORTS_V2` desligado para a conta. O filtro por `requires` do catálogo (módulo, IA, dado) é da tela. A tabela entra no backup e na purga da conta; a purga de membro apaga os layouts pessoais, e um padrão ou página da conta salvo por ele conta como rastro.

## Tela de Relatórios (`src/components/reports/`)

`ReportsEntry` é o único ponto de decisão da rota `/app/central`: `reports.getAccess` com `enabled` falso, carregando ou com erro mostra a Central de antes, sem leitura nova; `enabled` com `reports: "on"` mostra a tela nova; `can_enable`, `needs_plan` e `hidden` mostram o convite, o plano que o servidor informou (`upgradeTo`) ou o aviso de desligado (`useNavModules` tira o item do menu). `ReportsPage` lê, `ReportsView` só desenha. As páginas e os cartões aparecem na ordem de `dashboardLayouts.get`; cartão sem componente em `registry.ts` ou que não se aplica à conta é pulado. Período, página, comparação e filtros moram na URL (`pagina`, `periodo`, `de`, `ate`, `comparar=0`, `funil`, `origem`, `pessoa`, `unidade`; os `?aba=` da Central continuam valendo). A planilha é gerada no navegador com as linhas que cada cartão publica em `reportsContext.ts`; a impressão usa `data-print-page` (A4). O nome da pessoa nos cartões por pessoa abre a ficha (`memberSheetPath`, com os dias da página e o instante da leitura), só para quem vê a equipe; quem saiu, agente de IA, número compartilhado e "sem responsável" ficam sem link. O aviso de que a conversão mudou de conta só aparece com `cohortNote === true` em `reports.getAccess` (conta que usava a Central) e é dispensado por pessoa em `localStorage` (`hnbcrm:reports-conversion-note:<memberId>`): é um aviso de uma vez, por aparelho, e não justifica campo no servidor.

Fora desta tela, de propósito: Personalizar, galeria, criar página e criar cartão (sem ponto de entrada até existirem) e o filtro por número (nenhuma consulta aceita). Com o filtro de unidade, os números de lead saem do payload da Central; o que não tem essa conta diz "ainda não disponível com este filtro".

| Bloco da Central | Cartão | Diferença |
|---|---|---|
| Conversas | `conversations` | nenhuma |
| Leads | `new_leads` | por leads criados: sem importados e sem arquivado que não fechou (a Central conta os dois) |
| Reservas | `sales` | por leads fechados: sem o importado direto em etapa final e sem o que nasceu arquivado (a Central conta os dois) |
| Conversão | `lead_outcome` | por coorte: das pessoas que entraram, quantas fecharam (nunca passa de 100%) |
| Receita | `sales_value` | as de Reservas; com mais de uma moeda, não soma |
| Ticket médio | `avg_sale_value` | as de Reservas, no valor e na quantidade |
| 1ª resposta | `response_time` | a faixa da mediana, com a média da Central embaixo |
| Resolvido pela IA | `ai_only` | conversas em que só a IA respondeu, contadas por dia |
| Pedidos de ajuda | `ai_help_requests` | só os da IA; com filtro de unidade, o total da Central |
| Abertas agora | `open_conversations` | nenhuma |
| Leads × reservas por dia | `daily_movement` | dois gráficos, um por medida, cada um com as diferenças de Leads e de Reservas |
| Receita por dia | `daily_sales_value` | as de Receita |
| Funil por etapa | `funnel_now` | modo "Entraram no período"; o modo inicial é "Agora" |
| Tipo de contato | `contact_kinds` | nenhuma |
| Ranking dos hotéis | `unit_sales` | quantidade ou valor; sem a conversão |
| Desempenho por hotel | `unit_performance` | sem a conversão, que podia passar de 100% |
| Investimento; Gasto × receita | `ad_spend` | os dois num cartão |
| ROAS | `ad_return` | nome: "Retorno por real gasto" |
| CAC | `cost_per_sale` | nome: "Custo por reserva" (ou o nome da venda na conta) |
| Por origem e campanha; melhor e pior retorno | `source_performance` | os dois num cartão |
| Motivos de perda | `loss_reasons` | nenhuma |
| IA × humano; Por responsável | `service_by_member` | os dois num cartão |
| Por departamento; transferências | `by_department` | os dois num cartão |

Nas seis linhas de lead (Leads, Reservas, Receita, Ticket médio e as duas por dia) vale ainda:

- quem conta é o mesmo contato: as duas usam `isBusinessLead` (`lib/contactRelation.ts`), que tira hóspede, fornecedor, agência e contato "não é cliente". Acima de 1.000 contatos "não é cliente" a tela nova avisa corte; a Central, acima de 2.000;
- corte: a tela nova lê os 3.000 leads mais recentes do período e a Central, os 2.000 mais antigos. Com `truncated`, os números das duas não são comparáveis;
- período: até 92 dias na tela nova e 366 na Central;
- importado antes de `leads.importedAt` existir só sai da conta depois do backfill (`opsImportedLeads`);
- com filtro de unidade a tela nova mostra o número da Central, sem nenhuma destas diferenças.

O modelo de hotelaria só vem de `get` quando a conta tem `onboardingMeta.industry === "hotelaria"`; conta de hotel sem esse campo recebe o modelo geral, a menos que a migração grave o de hotelaria como padrão da "Visão geral" dela.

A Central de antes divide com esta tela `SortableTable`, `BarList` e `TimeSeriesChart`: o que é só da tela nova entra por propriedade opcional (`fit`, `href`, `keepLabelsInside`, `maxBarWidth`), e sem ela o desenho na tela não muda.

## Detalhe movido das regras (convex/CLAUDE.md)

Linhas movidas literalmente ao enxugar o arquivo de origem (identificadores que não existiam em outro lugar do corpus).

| `metrics.ts` / `opsMetrics.ts` / `lib/metricsRollup.ts` / `lib/metricsHooks.ts` / `lib/metricsCatalog.ts` | Painel v2 rollup `metricsDaily` (env `METRICS_ROLLUP`): queries `getToday`/`getSeries` (`reports:view`, `null` for a scope-restricted member) / ops `internalBackfillMetrics` + `internalVerifyMetrics` / single write port (`bumpMetric`, `replaceMetricsDay`; guard `metricsRollupPort.test.ts`) / one-line hooks called by the message, lead, stage and handoff ports / metric catalog imported by the frontend (`docs/architecture/dashboard.md`, `.claude/rules/dashboard.md`) |
