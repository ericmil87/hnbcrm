---
paths:
  - "convex/**"
---

# HNBCRM backend invariants (convex/)

Project-specific rules that change how code must be written. Official Convex rules: `convex-official.md`. Why each rule exists (measured incidents, decisions): `docs/architecture/<area>.md` — read the area file before a non-trivial change.

## Auth and tenancy
- Every public function starts with `requireAuth(ctx, organizationId)` or `requirePermission(ctx, organizationId, category, level)` (`convex/lib/auth.ts`); both resolve the membership through `getActiveMembership`, so removed members (`removedAt` / legacy `status:"inactive"`) never authenticate. API keys follow the same path (`apiKeys.getByKeyHash`).
- Detail queries return `null` for non-members instead of throwing (the frontend relies on it for cross-org deep links).
- Any assignment (lead, task, handoff, event) goes through `assertAssignableMember`; a removed member never receives a NEW assignment.
- Critical doors call `requireAccountWithEmail(ctx, userId?)`: `createOrganization`, `channelConfigs.internalRequireSettingsManage`, `apiKeys.verifyAdmin`, `teamMembers.internalPrepareInvite`, AI toggles/acks, the public wrapper `campaigns.launchCampaign` (never the shared `launchCampaignHandler`, which REST calls with `actorMemberId`).
- `createTeamMember` creates AI members only; humans only via `inviteHumanMember`. Never re-add e-mail auto-linking in `afterUserCreatedOrUpdated`.
- Multi-tenant defense in every notification/e-mail: `dispatchNotification` refuses members of another org and members without `userId`.

## Side effects, events, audit
- Mutations that change business state write `activities` + `auditLogs` (severity `high` for security-relevant acts: acks, purges, exports, autopilot) and emit webhooks ONLY via `scheduleWebhookEvent(ctx, {organizationId, event, payload})`. The gate only schedules when the org has an active webhook for the event or `"*"`; tests asserting a schedule must seed one.
- Ops functions never write activity/audit per row — one audit per job transition (import/export pattern).
- `importJobs.fileId` is optional (phone .vcf import, `source:"phone_vcf"`, has no file): code reading it handles `undefined`. In `importJobBatches.updated[].before`, `relationRestoreLeadIds` is a reserved key (leads archived by an imported relation, restored exactly on rollback), never a contact field. Import batches write `heartbeatAt`; a new import start calls `releaseStaleImports` (`lib/importJobOps.ts`); rollback sets `rolling_back` first and deletes leads only via `hardDeleteLead` + `scheduleLeadCascade`; imported leads are inserted via `insertImportedLead`.
- Audit snapshots flatten `_id` to `id` (Convex rejects underscore field names). Long texts in audit go through `convex/lib/auditText.ts` (50k cap + sha marker).

## Single ports — extend them, never bypass
| Concern | Port | Build guard |
|---|---|---|
| Lead stage change (any actor) | `moveLeadToStageCore` (`convex/lib/leadStageMove.ts`), emits `lead.won`/`lead.lost` once | `leadStageMovePort.test.ts` fails on `patch(…{stageId})` outside the core |
| New lead insert | `leadCreationStagePatch` on every `insert("leads")` | — |
| Handoff creation (human, keyword, tool, failure, bot, budget) | `createHandoffCore` (`convex/handoffs.ts`); `handoffs.origin` values `bot_suspect`/`ai_budget` are refused by the public validator | — |
| Platform alert e-mail (provider key/credit/limit problems, not tied to an org) | `platformAlert(ctx, {kind, severity, title, detail, howToFix?, fallback?, throttleMs?})` (`convex/lib/platformAlert.ts`; from actions `internal.platformAlerts.internalRaise`; `kind` = `<provider>_<type>`): recipient only from env `PLATFORM_ALERT_EMAIL` (absent = no send, no stamp), dedupe per `kind` in `platformAlerts` (default 6 h), sends via `sendTransactionalEmail`. Periodic checks use `platformCondition` (same file: streak + `activeSince` + one "Resolvido" e-mail) from `convex/platformSentinel.ts` (crons "platform sentinel probes/scan"; billing watch kinds `asaas_webhook_interrupted`, `asaas_renewal_missed`, `asaas_past_due_grace_expired`: detection only, legacy/quiet excluded); never e-mail the owner from another path, never put keys, phones, e-mails or message text in an alert (org name + counts only) | `platformAlert.test.ts`, `platformSentinel.test.ts` |
| Outbound e-mail | `sendTransactionalEmail` (`convex/email.ts`): validates address, checks `emailSuppressions`, never throws, returns boolean | `emailConfig.test.ts` |
| Phone normalization | `normalizeCampaignPhone(raw, defaultCountry)` + `phoneLookupCandidates` (`convex/lib/phone.ts`); org default via `resolveDefaultCountry` (`convex/lib/orgPhone.ts`) | `lib/phone.test.ts` |
| Blob deletion | `convex/lib/fileRefs.ts` (delete storage only when no other `files` row shares the `storageId`) | — |
| Group sends | `assertGroupConversationSendable` + `resolveGroupMentions` (`convex/lib/groupGuard.ts`) | — |
| Lead hard delete | `hardDeleteLead` (`convex/lib/leadCascade.ts`): snapshot in audit, batched cascade job | `leadDelete.test.ts` |
| Contact type ("não é cliente" / "virar lead") | `setContactRelationCore` (`convex/lib/contactRelationOps.ts`): `contacts.relation` + mirror `conversations.contactRelation`, archive/restore leads via `setLeadArchivedCore` (`lib/leadArchive.ts`), follow-ups, handoff `canceled` + `metadata.reason:"non_customer"`, AI draft discard, audit + `contact.updated`. Human actors only (`contacts:edit`) | `contactRelation.test.ts` |
| Follow-up terminal states | `resolveFollowUpOutcome` (`convex/lib/followUpOps.ts`) | `attendantFollowUp.test.ts` |
| Bridge number check | `convex/lib/bridgeNumberCheck.ts` (Nova conversa, campanhas, self-heal do dispatch, boas-vindas, "Tentar novamente", ops) | — |
| "Sem WhatsApp" marker / manual-send ack | `convex/lib/whatsappCheck.ts` (`contacts.whatsappCheck`; gate dos automáticos no `dispatchMessage`; `assertManualSendAllowed` nos envios humanos) | `bridgeNumberSelfHeal.test.ts` |
| Bridge send errors | `convex/lib/bridgeSendError.ts` (`classifyBridgeSendError`, retry plan); veredito único `whatsapp.internalDecideBridgeFailure` | `lib/bridgeSendError.test.ts` |
| Webhook scheduling | `scheduleWebhookEvent` (`convex/lib/webhookDispatch.ts`) | `webhookDispatchPort.test.ts` |
| Outbound message dispatch (any channel) | `scheduleOutboundDispatch` (`convex/lib/outboundDispatch.ts`) branches by `conversation.channel`; callers keep their own business guards (`!isInternal`) | `outboundDispatchPort.test.ts` fails on `scheduleWhatsappDispatch(` or `internal.whatsapp.internalDispatchMessage` outside the port |
| Outbound translation | `maybeDivertOutboundForTranslation` (`convex/lib/translationOps.ts`), called FIRST in `scheduleOutboundDispatch` and in `internalApplyOutbound`; only `translationOps` schedules `internal.translation.*`; provider calls only via `runTranslation` (`lib/translationCore.ts`) | `translationPort.test.ts` fails on a scheduling outside `translationOps`, a diversion after the channel branch, or unwired receivers |
| Channel transport | `configTransport(config)` (`convex/lib/channelTransport.ts`) decides by `channel` BEFORE `provider`; `configProvider()` is WhatsApp-only and throws for other channels | `channelTransport.test.ts` |
| Contact lookup by phone | `findContactsByPhoneCandidates` (`convex/lib/inboundRouting.ts`); only callers holding the REAL channel JID pass `phoneIsChannelJid` | `phoneDedupe.test.ts` |
| Plan / entitlements | Read: `resolveEntitlements`/`loadEntitlements` (`convex/lib/entitlements.ts`; no `billing`/`legacy` = no gate). Write: `applySubscriptionChange`/`setBillingStatus`/`initialOrgBilling` (`convex/lib/entitlementsOps.ts`). Metering: `recordAttendance` (`lib/attendanceLedger.ts`) from the two attendant commits, `bumpCampaignSends` (`lib/usageMeter.ts`). Never gate invites or exports; never switch off what a paying org already has on ("avisar, não travar") | `entitlementsPort.test.ts` |
| Third-party URL fetch (agenda, flyer, onboarding) | `safeFetch` (`convex/lib/safeFetchNode.ts`, "use node"; pure core `convex/lib/safeFetch.ts`): https only, every DNS IP validated, connect on the validated IP, redirects revalidated; PDF text only via `extractPdfText` (worker + memory watchdog, fails closed) | `safeFetchPort.test.ts` |
| Attendant voice reply | `planVoiceReply`/`voiceDataKinds` (`convex/lib/tts.ts`) + single synthesis `internalSynthesizeVoiceNote` (`convex/voiceReplyNode.ts`); ogg/opus only via `convex/lib/voiceNoteConvert.ts`; any failure falls back to text; Settings voice test (sample + simulator) only via `lib/voicePreviewOps.synthesizeVoicePreview` → `internalSynthesizePreviewAudio` | `voiceNoteConvertPort.test.ts` |
| Onboarding funnel | `applyFunnelTemplate` (`convex/onboarding.ts`) for the setup wizard; boards with stages created by the UI/wizard go through `createBoardWithStagesCore` (`convex/lib/boardOps.ts`; direct inserts in `createBoard`, `organizations.ts`, `copilot.ts`, `demoSim.ts` and legacy remain). Never delete a board with leads or touch `leadSources` there; step status is derived (`lib/onboardingStatus.ts`), `onboardingMeta.steps` only holds what is not derivable | `onboardingV2.test.ts` |

## Ops functions (`convex/ops*.ts`, `internal*` everywhere)
- `internalMutation`/`internalAction`/`internalQuery`, args include `dryRun` (default **true**) and `cursor`/`pageSize`; dry run returns the plan, real run re-schedules itself by cursor (~150–200 writes per execution). Prod ops are run with `npx convex run --prod` after a dry run.
- Never log full phone numbers, e-mails or secrets from ops; mask digit runs (`maskDigitRuns`).
- Backfills are idempotent and additive; schema changes stay additive (DEV and PROD must accept the same documents). Legacy fields stay in the schema as `v.optional` until a migration removes the data.

## Module structure
- Pure logic lives in `convex/lib/*.ts` (no `ctx`), tested directly; `convex/<module>.ts` holds thin registered functions. `Date.now()` only in actions/mutations.
- Avoid import cycles between `attendant.ts`, `handoffs.ts`, `groupPosts.ts`/`groupPostWorker.ts`: shared code goes to `convex/lib/*Ops.ts`; cross-module triggers go through `ctx.scheduler.runAfter(0, internal.…)`.
- `conversation.leadId` is OPTIONAL (groups); read leads via `getLeadRef` (`convex/lib/leadRef.ts`), never raw `ctx.db.get(conversation.leadId)`.
- Non-customer contacts (`isOffBusiness`, `convex/lib/contactRelation.ts`: personal/team/supplier/partner/automated; absent = unclassified = customer) are gated: no AI reply (enqueue before the handoff keyword + eligibility 0b), no LLM/transcription/vision/PDF/translation, no follow-up/campaign/relay/welcome. A new AI, media, notification or outreach path checks `isOffBusiness` (contact when loaded, else `conversations.contactRelation` via `effectiveRelation`); human-asked AI actions check BEFORE writing (`assertAiAllowedForLead`, `lib/contactRelationGuard.ts` → `ConvexError({code:"needs_relation"})`). Automatic lead creation uses `autoLeadArchivePatch`; new 1:1 conversations carry `contactRelationMirrorFor`.
- Untrusted text (customer messages, image descriptions, follow-up notes, form input) enters prompts only inside the envelope from `convex/lib/promptEnvelope.ts` and is sanitized before persistence (`convex/lib/followUpNote.ts`, `escape` in e-mail templates).
- Hot documents: do not grow arrays on `conversations`/`groupChats` docs; use side tables (`groupParticipants`, `groupTimeline`) and the helpers in `convex/lib/groupParticipantsStore.ts`. Denormalized list previews (`lastMessage*` on `conversations`) must be kept in sync by the writer.
- `v.union` string literals used in several tables (`actorType`, `origin`, notification types, `AI_STATE_REASON_CODES`) have paired lists in `convex/lib/*` and the frontend; a parity test fails when one side is missing — add to both.

## REST / MCP (`convex/router.ts`, `mcp-server/`)
- New route = entry in `ROUTE_PERMISSIONS` ("METHOD /path" → category+level mirroring the app function) + `requireRoutePermission` right after `authenticateApiKey`; flat paths only (`/campaigns/get?campaignId=`; no `:id`). `routerPermissions.test.ts` enforces completeness.
- REST handlers call `internal*` wrappers that take `actorMemberId` (no `ctx.auth`); user errors are `ConvexError` → 400, opt-out → 409 `{optOut:true}`.
- Rate limit per key 300 req/min (`apiKeys.updateLastUsed`). OpenAPI served at `/api/v1/openapi.json` must stay valid JSON (`openapiSpec.test.ts`).

## E-mail and notifications
- In-app notification type + preference flag are paired; e-mail only for types with a template (`buildTemplate` is fail-closed). Broadcast handoff e-mails are throttled per org (15 min).
- Bell text (`title`/`body`) only from `notificationCopy` (`convex/lib/notificationCopy.ts`: org timezone, grapheme cuts, no phone/e-mail); a new notification type needs schema + `PREFERENCE_FLAG` + `notificationCopy` + front `TYPE_ICON` + Telegram decision (`notificationTypesParity.test.ts`). Grouping is `createNotification({coalesce})`; a patch only goes to Telegram/push with `telegramOnPatch` (one send per caller window); `group_mention` additionally sets `pushOnlyAfterRenotifyWindow` (every mention reaches Telegram, but the patch push only leaves after the 5 min renotify window) and `pushRenotifyAt` advances only when a push is really scheduled. Preference writes go through `patchMemberPrefs` (app, `resume`, REST/MCP); `getMemberPreferences` needs `team:manage`. Replying to the customer resolves the sender's own `new_message`/`conversation_transferred` (`resolveRepliedNotifications`).
- Channel ladder (E1): every external channel of a notification goes through `dispatchNotificationChannels` (`convex/lib/notificationChannels.ts`, called by `createNotification`): Telegram now, push only if the member has a linked device (`internal.push.internalDeliverPush`, re-reads `readAt`), e-mail of `SAFETY_NET_EMAIL_CLASS` types as a delayed safety net (`createNotification({email})` → `dispatchNotification` with `onlyIfUnread`). Never schedule those e-mails directly. Web Push only through `lib/webPush.ts` (pure) + `pushNode.ts` (only file that imports `web-push`, reads the VAPID private key/subject, calls the endpoint); every notification type is in `PUSH_TEMPLATES` or `IGNORED_FOR_PUSH` (`pushPort.test.ts`, `lib/webPush.test.ts`).
- Every "resolved elsewhere" of a notification goes through `resolveEntityNotifications` (`convex/lib/notificationResolve.ts`); never patch `notifications.readAt` by hand (`notificationResolveCallSites.test.ts`). All external delivery of a notification is `createNotification` + the `notificationChannels` dispatcher; only `webPush.ts`/`pushNode.ts` touch VAPID or a push endpoint.
- Only ONE `.paginate()` per Convex function (the server rejects a second; convex-test does not catch it): loop with `take`/cursor instead.
- Public functions stay compatible with the previous client (PWA tabs and installed apps keep old bundles): new args are optional; never remove or rename a public function in the same deploy where the front stops using it.
- Billing e-mail classes (`PREFERENCE_FLAG`): `planAlert` (usage), `billingNotices` (opt-out: receipt, `plan_charge_upcoming`, plan-change confirmations) and `billingCritical` in `MANDATORY_FLAGS` (overdue, read-only, cancel, refund: bell and e-mail always on, ignores preset/pause/quiet hours, never opted out via `emailSuppressions`). `List-Unsubscribe` (+ `-Post`) goes only on `billingNotices`, built per recipient in `dispatchNotification` (`billingUnsubEmailExtras`); no valid `NOTIFICATION_UNSUB_SECRET` or `CONVEX_SITE_URL` = that e-mail is held, never sent without opt-out (`internalBillingReport.unsubSecretMissing`). Only `notifyBillingAdmins` sends them.
- `emailSuppressions` is deployment-wide on purpose. `RESEND_TEST_MODE="true"` is the only value that enables sandbox; default is real sending.

## Scheduling and crons
- Scheduled jobs carry an anti-zombie token (`tickToken`, `schedulerFnId`) and are canceled through one function before the pointer is cleared (`cancelArmedFollowUp` pattern). Watchdog crons rescue lost jobs; never rely on a single `runAt`.
- After a Convex backup restore, re-arm: `internalRearmScheduledMessages`, `internalRearmGroupPosts`, `internalRedispatchStuckOutbound`.

## Convex pitfalls (adopted from the official `convex-expert` agent, 22/10/2026)
- Numeric args that become deltas need bounds and must reject `NaN`/`Infinity`/negatives; fixed sets are `v.union(v.literal(…))`. Every client-supplied index range or `limit`/`from`/`to` has a floor AND a ceiling; REST params via `Number(...)` get `Math.min` + integer check (`convex/router.ts`).
- Mutations reachable over HTTP with real effects are idempotent by `requestId`/`idempotencyKey` (campaign send, start conversation, MCP writes) — never "toggle by presence".
- `v.id(...)` built from a REST path/query: catch `ArgumentValidationError` and answer 400/404, not 500.
- Never `ctx.runQuery`/`ctx.runMutation` inside a `query`; extract a helper. `.take(n)` followed by a JS filter silently drops valid rows — filter through the index.
- Exports named with JS reserved words (`delete`, `new`) and Node builtins outside `"use node"` break the bundle (use Web Crypto, as `convex/lib/auditText.ts` does).
- Required-field deadlock: a new REQUIRED field on a populated table fails the push and blocks ALL deploys, including the backfill mutation — widen (optional) → migrate → narrow.
- "By id" mutations verify ownership of the DOCUMENT and, when writing a FK (`boardId`, `projectId`, `stageId`), of the PARENT: both `organizationId`s must equal the membership's.
- When rewriting a file, preserve every export (diff the export list before/after).
- Convex Auth envs (`JWT_PRIVATE_KEY`, `JWKS`, `SITE_URL`) are per deployment; multiline PEM via `"$(cat key.pem)"` — pasted by hand it loses newlines silently.
- Limits per transaction: 16k document reads, 8k writes, 1 MiB per document, 8 MiB payload, ~1 s query CPU, 10 min action. "Too many reads/writes" means a missing index or a `collect()` on a growing table.

## Tradução automática (v0.80, `docs/architecture/translation.md`)
- Só `lib/translationOps.ts` agenda `internal.translation.*`; saída traduzida só pelo desvio `maybeDivertOutboundForTranslation`, chamado no início de `scheduleOutboundDispatch`/`internalApplyOutbound` (antes do ramo por canal). Saída com tradução `pending`/`failed` (inclusive `long_text`) fica retida: nunca sai em pt-BR sozinha. Nota interna, grupos e campanhas não passam por ele.
- `messages.content` é SEMPRE o texto de fio; a versão da equipe vive em `translatedText` e o rastro (sem texto) em `metadata.translation`. Campos do insert saem de `translationInsertFieldsFor` (módulo desligado, grupo ou nota interna ignoram `language`/`translation` sem escrever nem lançar erro).
- Inbound numa conversa sem idioma estrangeiro (nem `candidateLang`) que a detecção local dá como a língua da equipe não agenda job nem grava nada; não reintroduza `skipped` por mensagem nesse caso (I/O e reexecução do thread).
- Placeholders por provedor (`lib/translationText.ts`): LibreTranslate usa `protectText(…, "libre")`/`restoreText(…, "libre")` (`{n}`, `XEMOnX`, emoji de borda sai e volta colado); o LLM fica em `⟦U1⟧`. Nunca mande `⟦` nem emoji cru ao LibreTranslate (o modelo pt→en corta o texto) e não "conserte" os formatos: cada um vem de medição.
- Na tradução, a IA roda com o raciocínio desligado (`withoutReasoning`) e com a folga `TRANSLATION_TOKEN_HEADROOM` no teto; resposta cortada repete no teto máximo. No `libre`, só a hora 13–23 com `h` é reescrita como `HH:MM`: não tokenize horário (o modelo perde o sentido da frase).
- Ações de saída (`retryOutbound`, `sendUntranslated`, `setConversationLanguage`) exigem `inbox:reply`; `LIBRETRANSLATE_URL` é só `https://` (`http://` apenas localhost); o texto nunca vai para log, erro nem `agentRuns`.

## Carteira por responsável (módulo `memberScope`, `docs/architecture/security.md`)
- Toda função registrada que lê ou age em `conversations`, `messages`, `conversationRuntime`, salas de grupo, publicações em grupo ou em tabelas derivadas da conversa (repasses, follow-ups, agendadas, fila da IA) em nome de um membro passa pela porta `convex/lib/memberScopeDb.ts` (`loadMemberScope` + `canAccess*`/`assert*`/`filterVisible*`/`listScoped*`; grupos: `authorizeGroupsScoped`/`authorizeGroupPost` em `lib/groupAuth.ts`). Guard: `convex/memberScopePort.test.ts` (função nova = chamar a porta ou entrar em `EXEMPT` com o motivo).
- Fail-closed para o restrito; zero mudança para quem vê tudo: carregue o escopo ANTES de ler algo a mais e só leia o extra quando `!scope.all`. Queries devolvem `null`/lista vazia; mutations lançam o mesmo "não encontrada" do registro de outra org.
- Lista do restrito sai de índice (`listScopedConversations`), nunca de filtro depois de `take(n)`. `filterVisibleConversations` só sobre conjuntos completos (todas as conversas de um lead).
- Escritas que mudam quem está numa carteira (`conversations.assignedTo`, `channelConfigs.ownerMemberIds`, `leads.assignedTo`) também passam pela porta: o restrito não se atribui o que não vê.
- Leads, contatos, tarefas, repasses e agenda seguem a mesma porta (`canSeeLeadDoc`/`assertLeadAccess`/`listScopedLeads`, `canSeeContactDoc`, `canSeeTaskDoc`, `contactWhollyInScope`). A carteira do lead é `leads.channelConfigId`, escrito SÓ por `convex/lib/leadChannel.ts` (guard `leadChannelPort.test.ts`); nunca use `leads.assignedTo` para carteira (é o interruptor da IA). Todo caminho que escolhe o lead de um contato para uma mensagem passa por `resolveLeadForChannel` (query: `peekLeadForChannel`).
- Interna servida pela REST/MCP, Telegram ou Copiloto recebe o ator (`actorMemberId`) e resolve a carteira com `restActorScope` (`convex/lib/memberScopeRest.ts`); rota nova em `router.ts` passa o `teamMemberId` da chave. Sem ator = chamada de sistema (vê a org): nunca omita o ator numa leitura feita em nome de um membro.
- Aviso só nasce por `createNotification`, e com o id do registro de que fala (conversa, repasse, tarefa, sala, número, `data.leadId`): é por ele que o aviso é cortado para o membro restrito. E-mail ou Telegram direto para membro, fora desse funil, precisa do corte no chamador.

