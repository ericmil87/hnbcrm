---
paths:
  - "convex/scheduling*.ts"
  - "convex/lib/sched*.ts"
  - "convex/lib/leadCascade.ts"
  - "convex/schedulingPort.test.ts"
  - "convex/schedBooking.test.ts"
  - "convex/schedFoundation.test.ts"
  - "src/components/agenda/**"
  - "src/lib/agenda*.ts"
  - "src/lib/booking*.ts"
  - "src/lib/appointment*.ts"
  - "src/components/settings/agenda/**"
---

# Agenda v2 (módulo `scheduling`)

Leia `docs/architecture/agenda.md` antes de mexer (detalhe das regras de IA, aviso, lembrete e presença: seção "Detalhe movido das regras (agenda.md)" no fim dele). Tabelas `sched*`; `calendarEvents` (compromisso interno) é outra coisa. Tabela `sched*` nova no `convex/schema.ts`: registre em `convex/opsPurge.ts` e em `convex/exports.ts` (`BACKUP_TABLES` com índice `by_organization`, ou `EXCLUDED_BACKUP_TABLES` com o motivo).

## Base

- Toda função do motor chama `assertModule(ctx, orgId, "scheduling")` (leitura que alimenta a tela com o módulo desligado devolve vazio). Permissão pela categoria `agenda` (`view_own < view_all < edit < manage`); nunca `tasks`.
- Configuração sempre por `resolveSchedSettings(doc)` (`lib/schedSettingsDefaults.ts`); constantes em `lib/schedConstants.ts`. Doc `schedSettings` ausente = padrões.
- `schedAllocations` só tem linha de agendamento ATIVO (cancelar, remarcar e faltar apagam); capacidade dura usa `coreStart/coreEnd`, folga usa `blockStart/blockEnd`. Sem índice por org nessa tabela (quente); purga e cascata vão por `by_appointment`.
- Bloco = duração (com variantes) + folgas ≤ `MAX_BLOCK_MIN`: toda escrita de serviço e toda alocação recusa mais que isso. `schedAllocations.exclusive` mantém o recurso inteiro ocupado se a capacidade subir.
- Leitura nova que decide vaga passa as linhas por `rowsForParty(rows, resource, partyKey)` (sala `sharedOnlyWithinParty`: outro grupo = capacidade inteira); prefira `computeDayAvailability({ partyKey })`. Nunca some `units` direto.
- Exceção da org inteira só por `by_organization_and_date`. Nunca consulte `by_resource_and_date`, `by_lead_and_start`, `by_contact_and_start`, `by_team_member` com valor `undefined` (lê documento de outra org).
- Tipo novo de notificação entra com as 5 pontas juntas (`notificationTypesParity.test`), no PR que o usa.
- Ligar o módulo passa por `setOrgModulesCore` (gate de plano só na transição desligado → ligado). Verbo de UI: "Marcar horário"; "Agendar" é envio programado de mensagem.
- Arquivo novo em `convex/` (inclusive `convex/lib/`) = duas linhas à mão em `convex/_generated/api.d.ts`, em ordem alfabética.
- Contato apagado: o que ainda ocuparia a agenda é cancelado PELA PORTA (`cancelAppointmentsOfDeletedContactCore`) e só depois o agendamento perde `contactId`, `contactName`, `guestName`, `notes`, `cancelReason` (`cascadeContactRefs`). Serviço arquivado: marcar novo recusa; ato sobre agendamento existente passa `existing` a `loadContext` (só classe `staff`). Import/restauração reconstrói as alocações pela porta.
- `pending_approval` com `needsAttention.code = proposal_expired` NÃO é agendamento ativo: leitura nova que conta/compara ativos ou procura duplicado o ignora (`isExpiredProposalRow` em `schedBookingOps.ts`). Vencimento = `expireProposalCore` (nunca patch no job); prazo de `proposalHoldSince(a, holdFrom)`.
- Prazo do sinal (`schedSettings.deposit`): "é da casa?" só por `isHouseClient`; marca só por `setHouseClientCore`; carimbos de `schedAppointments.deposit` só pela porta (`patchDepositCore`); "ainda espera o comprovante?" só por `isDepositOpen`.
- Horário só com nome (`guestName`, sem contato) existe: leitura nova que casa cliente por `contactId` precisa tolerar a ausência; ligar só por `linkAppointmentContactCore` (em grupo, só a pessoa principal: `partyPrincipal`), achar pelo nome só por `unambiguousContactByName`. Sinal PAGO é `depositPaid` (só `setDepositPaidCore`); `deposit` é o prazo do pedido da IA.
- Leitura nova que devolve agendamento à tela/REST passa as linhas por `hideUnseenConversations` (`lib/schedRead.ts`; teste em `memberScopeAgendaRodada.test.ts`).
- `allowResourceFallback: false` = recurso PEDIDO em `resourceIds` nunca é trocado; a tela manda `false` sempre que manda `resourceIds`. REST/MCP: padrão `false` com `resourceIds` e na remarcação. Copiloto: `previewWithWarnings(..., cited)` só deixa `RESOURCE_CLOSED`/`RESOURCE_BLOCKED` passar para recurso que o membro CITOU; profissional nunca é trocado em remarcação.
- Fileira de botões que empilha (`flex-col-reverse`) usa `sm:flex-1`, nunca `flex-1` puro (`agendaTouchGuard.test.ts`).

## Porta única

- **Escrita em `schedAppointments`/`schedAllocations` só em `lib/schedBookingOps.ts`** (guard `schedulingPort.test.ts`: insert, `"schedAllocations"` e `patch/replace/delete` com a tabela citada, fora da lista com motivo). Só `assertCapacityAndAllocate` lê a faixa de capacidade e insere alocação; depende de `L = MAX_BLOCK_MIN` fixo, da leitura na MESMA mutation e do `.collect()` da faixa `[bs − L, be)`. Nunca decida disponibilidade com dado de query, argumento ou oferta.
- Marcar = `bookAppointmentCore`/`bookPartyCore`; remarcar/cancelar/status/desfazer/trocar sala = os cores irmãos. Nunca crie `schedAppointments` nem libere alocação por outro caminho. `force` só para a classe `staff` e só para `warn`; capacidade ninguém força (exceto `conflictToQueue`, origem `human_message`). IA e link: `pending_approval` por padrão, sem nome de recurso/terceiro na mensagem.
- Um relógio por ato: a mutation lê `Date.now()` uma vez e passa `now` ao core. Todo ato escreve `auditLogs` (com `metadata.statusChange` quando muda status; é o que o desfazer lê), `activities` só com lead, webhook só por `scheduleWebhookEvent`; etapa do funil só por `moveLeadToStageCore` e sem derrubar o ato.
- Fechar recurso (`lib/schedExceptionOps.ts`) escreve só em `schedExceptions`/`schedConflicts`. A porta lê exceções/alocações/compromissos pelos leitores de `lib/schedRead.ts` (fail-closed; `loadWindow`); a tabela de ocupação só nele e nas portas.

## Testes

- O `convex-test` NÃO valida `returns`: todo validator de retorno de `scheduling*` precisa de teste que o compare com as chaves devolvidas (`assertMatchesReturns(valor, funçãoRegistrada)` em `lib/assertMatchesValidator.test-helper.ts`), semeie com `seedAgenda` (`lib/schedTestSeed.test-helper.ts`); módulos novos: `modulesValidatorsParity.test.ts`. `ConvexError.data` chega como string JSON no `convex-test`.
- Sequências: recusa só invalida se estiver em `EXPECTED_REFUSALS`; ato que depende do relógio anda o relógio antes.

## IA, Copiloto e mensagens ao cliente (detalhe no doc)

- **Atendente (`lib/schedAttendantTools.ts`, `lib/schedAiOps.ts`, `schedulingAi.ts`, `lib/schedClaimGuard.ts`).** Tool de agenda nunca recebe id nem data/hora livre na escrita: a reserva só aceita CÓDIGO DE OFERTA (`resolveOffer`, 30 min) e passa por `bookAppointmentCore` (ator `ai` + conversa); o executor reconfere módulo, IA, política `schedSettings.ai`, serviço/recurso ativos e contato (filtrar o registry não basta). Escritas do D1 só em `lib/schedAiState.ts`; `schedAiOps.ts` só LÊ agendamento. Texto ao modelo sem nome de recurso/cliente/motivo (única exceção: o profissional que o CLIENTE pediu e o servidor resolveu para UM recurso, `matchResource`). Grupo = `bookPartyCore`, tudo ou nada, sempre `pending_approval`. Tool nova entra em `SCHED_TOOL_NAMES`, `INJECTED_PARAM_NAMES` e no filtro de `attendantToolsFor`.
- **Afirmação ao cliente ("marcado/confirmado") passa por `schedClaimGuard` (léxico) e `lib/schedClaimJudge.ts` (juiz LLM, fecha por regra em `judgeViolation`; falha do juiz = vale o léxico, nunca trava).** Mudou regra/prompt do guard ou do juiz = medir com `schedClaimGuard.corpus.test.ts` e os corpora do juiz antes e depois. Regra que depende de AUSÊNCIA no estado só liga com `ClaimState.noBookingOnFile`; frase nova do guard vem com quase-iguais negativas; sinal de grupo é UM detector (`mentionsGroup`, `lib/schedIntent.ts`). Eco da hora do cliente só por molde fechado (`MOLD_*`), fail-closed. Campo novo no envelope da IA = `whatToSay` + prompt + guard + teste de cenário juntos (`schedulingAiDecisao.test.ts`).
- **Remarca/cancela pela IA (`lib/schedAiChangeOps.ts`)** só atrás de `ai.changeToolsEnabled`; quem pode o quê vem SÓ de `changeAbilityOf`; cancelar em duas fases, pergunta do SERVIDOR (`cancelPromptText`) e `confirmCancel` só com resposta INTEIRA da lista branca (`cancelConfirmAnswer(text, kind)`; nunca regex de "contém sim"). Lastro de "remarquei/cancelei" = SÓ o carimbo `aiChange` da porta.
- **Copiloto (`lib/schedCopilotTools.ts` puro + `lib/schedCopilotOps.ts`)** age COMO o membro (permissão `agenda` a cada chamada). Escrita SEMPRE em duas fases: prévia pela porta em `mode:"preview"` + `pendingActions`; nenhuma tool de agenda em `autoWriteTools`; execução só em `executeSchedPendingAction`. O modelo nunca manda id nem data calculada. Tool nova entra em `SCHED_COPILOT_*_NAMES`.
- **Interpretação da confirmação do humano (`lib/schedInterpretOps.ts`):** gancho único `maybeScheduleConfirmationInterpretation`, nunca lança; padrão `humanConfirm.mode = "suggest"`; `schedInterpretations` nunca guarda texto de mensagem; arquivo que escreve não cita `"schedAppointments"` (use `AppointmentDoc`/`AppointmentId` da porta). Desfazer = `undoHumanConfirmBookingCore`.
- **Mensagem da agenda ao CLIENTE: duas portas, e só elas escrevem `metadata.schedNotice`** (guard em `schedReminder.test.ts`). LEMBRETE só por `sendReminderCore` (`lib/schedReminderOps.ts`; idempotência `schedReminders.dedupeKey` na MESMA transação; só conector QR, 08:00–21:00 locais; interruptor `AGENDA_REMINDERS_DISABLED`; motivo novo = `REMINDER_SKIP_REASONS` + rótulo + teste). AVISO de mudança só por `enqueueAgendaCustomerMessage` (`lib/schedCustomerNoticeQueue.ts`) e envio por `deliverCustomerNoticeCore`; motivo de não envio = `CUSTOMER_NOTICE_SKIP_REASONS`; suprimir = `suppressCustomerNoticesOfAct`. Customer messages (reminders, change notices) only for orgs with their own explicit ack (`remindersAck`, `customerNotices.ack`, set only from Settings, `via:"settings"`); never retroactive, one per slot; REST/MCP notify only with `notifyCustomer:true`. Toda saída nova ao cliente passa por `customerMessagesDisabledByEnv()` NA PORTA de envio. Mensagem com `schedNotice`/`schedCancelPrompt` nunca é traduzida (`OUTBOUND_EXCLUDED_METADATA`); leitor novo que trata `senderType: "human"` como fala da equipe ignora `metadata.schedNotice`. Mudou a regra de sequências: rode `schedCustomerNoticeSequences.test.ts`.
- **Presença por resposta ao lembrete (`reminders.confirmByReply`):** só a resposta INTEIRA da lista branca `presenceConfirmAnswer`; escrita só por `setAppointmentStatusCore(to: "confirmed")` (ator `system`/`reminder_reply`); a IA só pergunta pela tool `askPresenceConfirmation` (`lib/schedAiPresenceOps.ts`, `presenceAskText`); nunca reconheça a pergunta por texto livre sem a marca `schedPresenceAsk`.
