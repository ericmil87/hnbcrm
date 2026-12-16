# CLAUDE.md — Convex Backend

Deployments, commands and ops rules: root `CLAUDE.md` + `docs/architecture/ops-dev-prod.md`. Per-area decisions and history: `docs/architecture/README.md`.

## File Layout

| File | Purpose |
|------|---------|
| `schema.ts` | All table definitions, indexes, validators |
| `auth.ts` / `auth.config.ts` | Auth providers (Password only; `Anonymous` removed in v0.68.1); `convex.config.ts` registers components (Resend) |
| `crons.ts` | Scheduled jobs (reminders, recurring tasks, digests, group posts, export cleanup, channel health, AI follow-ups watchdog, AI queue watchdog) |
| `http.ts` / `router.ts` | Route wiring / REST `/api/v1/*`, API-key auth, RBAC on every route via `ROUTE_PERMISSIONS` + `requireRoutePermission` (fail-closed) |
| `leads.ts` / `contacts.ts` | Lead CRUD, stage moves (via `lib/leadStageMove.ts`), assignment, qualification / Contact CRUD |
| `restInbox.ts` / `restLeads.ts` / `approvals.ts` / `restIdempotencyStore.ts` | REST-only thin routes over the app cores: inbox actions + queue / internal lead-create target / human approval request (`approval_requested`) / `Idempotency-Key` claim-complete-release for creates (`beginCreateIdempotency` in `router.ts`) |
| `conversations.ts` | Multi-channel conversations + messages, search, archiving, labels, presence, ingest (`internalReceive*`) |
| `transcription.ts` / `vision.ts` | Voice-note transcription (Whisper local + Groq for long audio and inbound customer audio with the attendant active when `GROQ_API_KEY` is set and the org has AI+LGPD; routing `planTranscriptionRoute`, budget/alerts in `transcriptionRouting.ts`) / image description pass (once per image: `messages.imageDescription` + `metadata.vision`) |
| `lib/mediaEnrichment.ts` | Pure gates: `shouldTranscribeAudio`, `shouldScheduleAudioTranscription`, `visionEnabledForOrg`, `shouldDescribeImage`, `attendantActive`, `isSticker`; single scheduling port `scheduleAudioTranscription` (every audio message, inbound or team-sent) |
| `quickReplies.ts` / `scheduledMessages.ts` | "/" shortcuts in the composer / scheduled sends via `ctx.scheduler.runAt` |
| `channelConfigs.ts` | Per-org WhatsApp channels (meta\|bridge), encrypted creds, health checks, provisioning, number exclusivity (`claimBridgePhone`) |
| `whatsapp.ts` | Meta ingress (`/webhooks/whatsapp`) + outbound dispatch by provider; pacing-aware retry; channel freeze on 131048 |
| `messageRetry.ts` / `opsBridgeNumbers.ts` | "Tentar novamente" manual (`retryFailedMessage`, check do número antes de reenviar, teto 3) / ops de reparo de números `no LID found` (`dryRun` padrão, não reenvia); `lib/bridgeSendError.ts` classifica erros de envio, `lib/whatsappCheck.ts` é a porta do marcador `contacts.whatsappCheck` |
| `bridge.ts` | Bridge ingress (`POST /webhooks/bridge`, HMAC via `WA_BRIDGE_HMAC_SECRET`); `fromMe` → `internalReceiveDeviceMessage`; device history actions |
| `lib/bridgeParse.ts` / `bridgeSend.ts` / `bridgeMedia.ts` | Pure wuzapi adapters: parser+HMAC, send, media (`sanitizeBridgeMediaMeta`, `stripMediaKeyMaterial`) |
| `lib/bridgeSession.ts` / `bridgeHistory.ts` | QR/status/provisioning/logout, `BRIDGE_WEBHOOK_EVENTS` (single event list) / pure `data_json` history adapter |
| `handoffs.ts` | AI→human handoffs; single creation path `createHandoffCore`; accept = take over, reject = back to AI, `canceled` via `returnToAi` |
| `attendant.ts` | AI attendant: `aiReplyQueue`, eligibility, OCC lock, transactional commits, runtime, simulator, drafts, coaching, `getConversationAiState` |
| `attendantFollowUp.ts` | Follow-up the AI executes itself: `fire` guard chain, `internalWatchdog`, `adoptTask`/`internalAdoptTask`, `runNow`, `cancelAuto` |
| `lib/followUpOps.ts` | Follow-up core: `resolveFollowUpOutcome` (single outcome), `syncFollowUpForTask`, `armFollowUp`/`cancelArmedFollowUp`, delivery hook |
| `lib/followUpSettings.ts` / `agentSchedule.ts` / `followUpNote.ts` | Pure: `resolveFollowUpSettings` / `isWithinSchedule`, `followUpWindow` / `sanitizeFollowUpNote` |
| `lib/channelResolve.ts` / `inboundRouting.ts` / `whatsappDispatch.ts` | Channel resolution (strict per channel; `transportOf`) / inbound routing / 2-level pacing (`channelPacing`) |
| `lib/channelTransport.ts` | Pure `configTransport` (`ChannelTransport`: meta\|bridge\|instagram\|messenger; channel before provider, unknown channel throws); `configProvider` is WhatsApp-only and fail-closed |
| `lib/outboundDispatch.ts` | Single outbound port `scheduleOutboundDispatch` (picks the dispatcher by `conversation.channel`); FIRST runs the translation diversion `maybeDivertOutboundForTranslation` (before the channel branch); build guards `outboundDispatchPort.test.ts` + `translationPort.test.ts` |
| `translation.ts` | Automatic translation (optional module `translation`): inbound/display/draft/outbound actions scheduled only by `lib/translationOps.ts`, `translateMessage`/`retryOutbound`/`sendUntranslated`/`setConversationLanguage`/`preview`, settings (`getSettings`/`getInboxSettings`/`updateSettings`), `pingProviders` ("Testar conexão"), ops `internalDetectProbe`; see `docs/architecture/translation.md` |
| `lib/translation*.ts` | Pure/core: `translationCore` (`runTranslation`, only provider caller: LibreTranslate → LLM), `translationGate` (what/when to translate), `translationText` (`protectText`/`restoreText` token shapes `llm`/`libre`, `checkTranslation` guard incl. numbers), `translationLang` (sticky conversation language), `translationOps` (scheduling port, outbound diversion, insert fields) |
| `lib/languages.ts` / `languageDetect.ts` | Language catalog (16 codes, `sameLanguage`, LibreTranslate code map, DDI hint; also imported by the front) / local detection (`tinyld/light` + pt×es stopwords, < 20 letters = undefined) |
| `metaMessaging.ts` | Instagram + Messenger (official Graph API, module `metaMessaging`): `GET/POST /webhooks/meta-messaging` (signature `META_MESSAGING_APP_SECRET` before parse; route by `by_messenger_page_id`/`by_instagram_account_id`), `internalIngestEvent` (F2: downloads media first via `internalSaveInboundAttachment`, never loses the message: `metadata.mediaUnavailable`), Facebook Login OAuth in two legs (`startMetaConnect`, `GET /oauth/meta/callback` only stores the encrypted code and rotates the nonce, `finalizeMetaOAuth` finishes as the initiating member, `finalizeMetaSelection`), `disconnectMetaConnection`; F1: `internalDispatchMessage` (scheduled only via the port), `internalMarkMetaDispatched`/`internalMarkDispatchFailed`, echo D6 (our `app_id` = no-op, other app = `internalReceiveDeviceMessage` with `channel`; IG without `app_id` = `metaSentMids` + in-flight check + `internalReconcileEcho`), delivery/read by watermark; F2: outbound media (one part per file, text first), `internalApplyMetaDeleted`/`internalApplyMetaEdited`/`internalApplyMetaReaction`, `internalDispatchReaction` (IG `love` only), `internalSenderAction` (`mark_seen`/typing, best-effort); F3: `internalMarkIdentityOptOut` ("pare"/"parar"/"stop"/"sair" → identity `optedOutAt`, cancels follow-ups, attendant keeps answering) / `internalClearIdentityOptOut` |
| `metaMessaging.ts` (F4) | `internalHealthTick` (cron daily 09:30 UTC: `debug_token` per connection, paginated by cursor, network/5xx never marks invalid; purges `metaSentMids` > 7 d, expired `oauthStates`/`metaOAuthPending`), `internalApplyHealthObservation` (single door: invalid or missing messaging scope → `reauth_required`; valid → back to `ok`; `data_access_expires_at` < 14 d → one informational notice), `emitChannelDegraded` (`lib/channelHealthSignals.ts`, dedupe `authAlertedAt`, never touches config `status`), `completeMetaConnection` (re-runs `subscribed_apps`), account avatar via `files` (`fileType:"other"`, `metadata.kind:"channel_avatar"`), `opsMeta.ts` (report / health-now / purge, `dryRun` default true), `lib/metaHealth.ts` (pure verdict + Graph helpers) |
| `metaMessaging.ts` (F5) | Meta callbacks: `POST /webhooks/meta-messaging/deauthorize` and `/data-deletion` (`lib/metaSignedRequest.ts` `parseSignedRequest`, HMAC with the app secret, `issued_at` ≤ 24 h, 400 when invalid) → `internalRevokeConnectionsForMetaUser` (by `metaConnections.metaUserId`, token wiped, configs `disabled`, `emitChannelDegraded` state `revoked`, nothing of the CRM deleted); data-deletion also writes `metaDeletionRequests` (hash only) and answers `{url, confirmation_code}`; `GET /meta/deletion-status?code=`; `opsMeta.internalMetaBackfillUserId`. REST: `GET /conversations/channels` = `startConversation.internalListChannelsForRest` (WhatsApp `canStart:true` + Meta `canStart:false`); `/start` and `/send-template` refuse Meta (`META_NO_START_ERROR`); `/receive` Meta needs `contactId` + same-org `channelConfigId` |
| `lib/metaSend.ts` | Pure send helpers: `TEXT_LIMIT`, `splitMetaText` (IG 1000 bytes, Messenger 1900 chars; paragraph > sentence > word, never splits a grapheme), `buildTextPayload` (`metadata "hnb:<id>"`, `RESPONSE` only on Messenger), `classifyMetaError`, `serviceWindowState`/`metaConversationWindow` (24 h, 7 d by ad) |
| `lib/metaDispatch.ts` | `scheduleMetaMessagingDispatch` (called only by the port): strict config, server-side window (closed = `failed`, no network), `claimChannelSlot`; `findMetaConversationForUser` |
| `lib/metaInbound.ts` | Pure F2 inbound: `composeInbound` (content/contentType/metadata from attachments + download outcomes), `resolveMime`, `nextReactions`, `appendEditHistory` (5), `scrubbedDeletedMetadata`; `lib/metaSend.ts` also has `checkMetaOutboundMedia`, `buildReactionPayload`, `reactionNoteFor` |
| `lib/chatText.ts` | Pure `toPlainChatText` (F3): attendant exit for Instagram/Messenger (markdown and WhatsApp marks removed, links `t (u)`, lists `- `); chosen by `attendant.formatReplyForTransport` |
| `lib/metaMessagingParse.ts` / `metaOAuth.ts` / `metaGraph.ts` / `metaIdentity.ts` | Pure: webhook parser (never throws, sorted by timestamp) + `verifyMetaSignature` / authorize URL, `REQUIRED_SCOPES`, `pickUsablePages`, `redirectUrlFor` / `graphBase`, `sendEndpoint`, `profileEndpoint` (v26.0) / `findOrCreateContactByMetaIdentity` (PSID/IGSID in `contactChannelIdentities`, never `phone`) |
| `copilot.ts` / `copilotHttp.ts` | Copilot threads + tool executors (destructive → `pendingActions`) / SSE `POST /api/copilot/stream` with tool_calls loop |
| `telegram.ts` | Copiloto no Telegram (F0): `createLinkCode`/`getMyLink`/`unlink`/`updateMyLinkPrefs`, `internalIngestUpdate` (dedupe `update_id`) → `internalProcessUpdate` (`/start <code>`, `/ajuda`, `/sair`, membro vivo), `internalCleanupRevokedLink`, `internalRevokeForRemovedMembers` (cron); Bot API só via `lib/telegramApi.ts` (guard `telegramApiPort.test.ts`), formatação `lib/telegramFormat.ts`, revogação `lib/telegramLinks.ts` |
| `telegram.ts` (F1) | `internalDeliverNotification` (fan-out de `createNotification`), callbacks/prompts via `lib/telegramActions.ts` (única porta para o domínio, `authorizeTelegramActor` antes de cada core; guard `telegramActionsPort.test.ts`), `internalFlushRelayBuffer` (relay 20 s → `new_message`), `internalRelayAiReply` (conversa em foco), `updateOrgTelegramSettings`; cartões puros em `lib/telegramNotifications.ts`, contexto em `lib/telegramContext.ts`, ganchos do pipeline só em `lib/telegramRelay.ts` |
| `telegramCopilot.ts` (F3) | Copiloto no Telegram: `internalCopilotTurn` (texto/voz/foto → `runTelegramTurn`, rascunhos `sendMessageDraft` ≥ 1 s, HTML + split, cartões `pa:`/`pc:`, lock `internalClaimTurn`), `internalRotateCopilotThread` (`/novo`), `internalClaimSuggestion`, auto-envio `internalAutoSendDraft`, modos D22 `internalAssistantDecision`/`internalAssistantAutoTurn` (cartão-registro + Desfazer) /`internalAssistantSuggestTurn` ("💡 Sugiro"); contexto D17 `lib/telegramContext.buildConversationContextBlock`; modos/tetos puros `lib/telegramAssistant.ts`; ferramentas D18 `lib/copilotAttendantTools.ts`; produto `telegramCopilot` em `lib/agentRoutes.ts` |
| `telegramFiles.ts` (F4) | Arquivo do membro no "Responder" → cliente: `internalReceiveReplyFile` (allowlist, tamanho, `getFile`, cota `internalReserveFileQuota`, download 15 s, porta `whatsapp.internalSaveInboundAttachment`) → `lib/telegramActions.handleTelegramReplyFile` (rascunho + prévia/contagem). Cliente → Telegram em `lib/telegramMedia.ts` (`planMedia`, `mediaForMessages`) e `telegram.deliverMedia`; pacing por item em `telegram.deliverSeries`; falha de dispatch → `lib/telegramRelay.maybeNotifyTelegramSendFailed` |
| `telegramReconnect.ts` (v0.78) | Reconectar o WhatsApp (bridge) pelo Telegram: `internalStartReconnect` (código de pareamento padrão, QR alternativo, foto com `protect_content`), `internalWatchReconnect` (4 s, token anti-zumbi, janela 150 s/180 s, `editMessageMedia` só quando o QR muda), `internalDeleteQrPhoto`; toques `rc:`/`rcq:`/`rcx:` em `lib/telegramActions.ts`; core sem sessão `lib/channelReconnectCore.ts` (também usada por `channelConfigs.getBridgeQrCode`); helpers HTTP do bridge em `lib/bridgeGateway.ts`; estado em `telegramReconnects` |
| `telegramReports.ts` (F2) | Relatórios da manhã/fim do dia: `internalReportsTick` (cron de hora em hora, hora local da org, carimbo antes de agendar), `internalSendReport({linkId, kind, trigger})` (`/hoje` = `trigger:"command"`, sem carimbo), `internalBuildReportData` (uma query, índices limitados, "50+"); formatação pura em `lib/executiveReport.ts` |
| `telegramCommands.ts` (F2) | Comandos e listas do Telegram, chamados pela mutation de roteamento (`runTelegramCommand`/`runTelegramCallback`, sem funções registradas): `/hoje` (agenda `internalSendReport`), `/repasses`, `/tarefas`, `/leads`, `/foco`, `/novo`, `/pausar`, `/org`, `/teclado`, `/modo`, `/tour`; paginação `pg:<cmd>:<offset>`; autorização `resolveTelegramViewer` (`lib/telegramLinks.ts`) + RBAC por lista; puro em `lib/telegramCommands.ts` (gramática de callbacks, linhas, teclados) |
| `telegramHttp.ts` | `POST /webhooks/telegram/platform`: `X-Telegram-Bot-Api-Secret-Token` (`safeEqual`) → 401, senão 200 (500 só se a mutation de ingestão falhar e nada for gravado); ack de `callback_query` no corpo |
| `opsTelegram.ts` | Ops do bot (`dryRun` default true): `internalTelegramGetMe`, `internalTelegramWebhookInfo`, `internalTelegramSetWebhook` (URL fixa do deployment), `internalTelegramDeleteWebhook`, `internalTelegramSetCommands`, `internalTelegramHealth` |
| `telegramQuota.ts` (F4) | Cota de arquivos e pacing: `internalReserveFileQuota`/`internalReleaseFileQuota`/`internalTrimFileQuotaBytes` (por vínculo e org/dia, uma transação), `internalClaimTelegramSendSlot`; puro em `lib/telegramQuota.ts` (limites, textos, `sniffMatchesMime`) e `lib/telegramPacing.ts` (`claimTelegramSendSlot`) |
| `lib/telegram*.ts` (restante) | `telegramAssistant` (modos, tetos, `draftAutoSendable`) / `telegramOnboarding` (cartões `ob:`, dicas) / `telegramMedia` (`planMedia`) / `telegramDrafts` (`discardPromptDraft`) / `telegramApi` (porta única da Bot API) |
| `aiSettings.ts` | Org AI config: activation + LGPD ack, profile/mode, models/ZDR, `setProductRouting`, `internalSetFollowUpMode`, metrics |
| `aiDiagnostics.ts` / `agentRuns.ts` / `orgSecrets.ts` | `pingProvider` smoke test / AI run log (no PII) / BYO keys (encrypted, always masked) |
| `agentEvals.ts` | Golden conversations + replay; `CURATED_GOLDENS` installed by `internalSeedCuratedGoldens` |
| `testReset.ts` | WhatsApp test commands `/resetme`, `/resetlist`, `/resetother <nº>`; only with env `WA_TEST_RESET_PHONES` (absent = off) |
| `lib/agentSecurity.ts` / `agentTools.ts` | 4 security layers (`assertAgentCan`, `TOOL_DENYLIST`, `SECRET_FIELD_PATTERN`, `orgAiActive`) / STATIC AI tool registry |
| `lib/agentRoutes.ts` / `agentPersonas.ts` | LLM route resolution (platform chain or BYO + `strictZdr`; `effectivePlatformOrder`) / industry personas |
| `lib/promptEnvelope.ts` / `outboundSideEffects.ts` / `llm/` | `<crm_data untrusted>` envelope / outbound side effects shared by conversations+attendant / pure LLM layer |
| `boards.ts` / `organizations.ts` / `teamMembers.ts` / `calendar.ts` | Kanban boards+stages / org CRUD + settings / human+AI members / calendar events |
| `lib/schedConstants.ts` / `schedSettingsDefaults.ts` | Agenda v2 (module `scheduling`, `sched*` tables): engine constants / `resolveSchedSettings` defaults (`docs/architecture/agenda.md`) |
| `lib/schedBookingOps.ts` / `lib/schedBookingEffects.ts` / `schedulingMutations.ts` | Agenda v2 booking ports (A3b): only `schedBookingOps` writes `schedAppointments`/`schedAllocations` (`assertCapacityAndAllocate` is the sole capacity read + allocation insert); effects (audit, activity, webhook, funnel stage) in `schedBookingEffects`; thin public/internal mutations; guard `schedulingPort.test.ts` |
| `tasks.ts` | Task CRUD (projects, labels, `assigneeIds`, subtasks, `blockedBy`); writers call `syncFollowUpForTask`; `internal*` variants serve REST/MCP |
| `taskComments.ts` / `taskProjects.ts` / `taskLabels.ts` / `lib/taskOps.ts` | Comments / projects + columns / labels / shared cores `applyTaskCompletion`, `addTaskCommentCore` |
| `notifications.ts` / `lib/notify.ts` | In-app notifications (bell) / `createNotification()`, `PREFERENCE_FLAG`, `inboxRepliers`; skips AI members and self |
| `push.ts` / `pushNode.ts` / `lib/webPush.ts` / `lib/notificationChannels.ts` | Web Push (E1): `subscribe`/`unsubscribe`/`getMyDevices`/`removeDevice`/`getVapidPublicKey`, `internalDeliverPush` (mutation decides, schedules ids only) → `pushNode.internalSendPush` (only `web-push`/VAPID reader; validates VAPID first; reads targets + payload via `internalGetPushSendPlan`) → `internalRecordPushResults` (404/410 delete, 429/5xx retry ≤ 3, `pushDeliveryStats`); pure payload/headers/errors; channel ladder dispatcher (Telegram, push, e-mail safety net) |
| `activities.ts` / `auditLogs.ts` / `dashboard.ts` / `webhooks.ts` / `webhookTrigger.ts` | Timeline / audit / dashboard / webhook CRUD + firing action |
| `email.ts` | Resend; single exit `sendTransactionalEmail` (never throws), `dispatchNotification` (gates), `handleEmailEvent` (suppression), digest |
| `authEntry.ts` / `lib/signInCheck.ts` | Unified entry (P1.8, D16): public no-auth mutation `checkEmailForSignIn({email})` → only `{next:"password"\|"signup"}`, same canonicalizer as login (`authHelpers.resolvePasswordAccount`), fixed window per e-mail in `authEmailThrottle` (key `signin-check <e-mail>`, no global cap, no IP in a mutation); any check failure except `invalid_email` lets the UI pick the path by hand; never creates or changes accounts |
| `authEmails.ts` / `authEmailTemplates.ts` / `passwordReset.ts` | Reset-code + welcome emails (outside `notificationPreferences`) / templates / OTP provider |
| `emailTemplates.ts` / `lib/emailAddress.ts` / `lib/appUrl.ts` | PT-BR templates (`buildTemplate` fail-closed) / `isDeliverableEmail` / `appUrl()` single link source |
| `exports.ts` / `imports.ts` / `importRun.ts` | Export jobs (CSV, `hnbcrm-backup` v1) / import wizard (`importJobBatches` rollback) / import actions |
| `phoneContactsImport.ts` | Phone contacts (.vcf) import: triage match query, start (selected rows only → `importStagedRows`), chunked processing, undo via the import rollback (`docs/architecture/data-export-import.md`) |
| `lib/csv.ts` / `importMapping.ts` / `importKeys.ts` / `exportColumns.ts` / `exportSanitize.ts` | RFC 4180 CSV / `suggestMapping`, `coerceAndValidateRow` / `encodeHeaderKey` / columns / denylist |
| `lib/auth.ts` / `permissions.ts` / `batchGet.ts` / `fileRefs.ts` | `requireAuth()`, `requirePermission()` / defaults / batch get / `isStorageShared`, `deleteBlobIfUnreferenced` |
| `authHelpers.ts` / `nodeActions.ts` / `forms.ts` / `formSubmissions.ts` | Auth-table ops / Node actions (API key hash, webhooks, invite) / form builder / submissions |
| `notificationPreferences.ts` / `apiKeys.ts` / `leadSources.ts` / `fieldDefinitions.ts` / `llmsTxt.ts` | Prefs / API keys / sources + custom fields / `/llms.txt` |
| `onboarding.ts` / `onboardingSeed.ts` / `seed.ts` | Onboarding wizard + checklist / dev seed (`seed:seedMockData` is internal) |
| `onboardingSessions.ts` | Conversational onboarding session + Rascunho de Operação (`lib/onboardingDraft*.ts`); applied only by the user click (`applyOnboardingDraft` → `lib/onboardingApply.ts`) |
| `voiceReply.ts` / `voiceReplyNode.ts` / `lib/tts.ts` / `lib/voiceNoteConvert.ts` | Attendant voice reply (opt-in per org, bridge only): settings query, synthesis ("use node", OpenRouter `/audio/speech`, PCM → WAV → `/convert`), fixed rules and the single ogg/opus converter port; onboarding chat (P4.2b) speaks through the same request via `internalSynthesizeWebAudio` (WAV, no converter, cost on the onboarding budget); Settings voice test (`previewVoiceSample`, `simulateAttendant` `voice:true`) only via `lib/voicePreviewOps.ts` → `internalBeginVoicePreview` (auth, gates, cache, rate limit) → `internalSynthesizePreviewAudio` (WAV `voice_preview`, 30 min) |
| `lib/oggOpus.ts` | Pure Ogg/Opus reader for voice notes sent through the bridge: `readOggOpus` (duration from the last granule minus pre-skip, 64-bar waveform sketch from packet sizes) and `repairOggOpusTimeline` (rewrites page granules + CRC; the converter returns an invalid first-page granule for browser recordings and WhatsApp will not play it). Called by the dispatch in `whatsapp.ts` on every voice-note ogg; test bytes come from `lib/oggOpus.testkit.ts` |
| `onboardingChat.ts` / `onboardingHttp.ts` / `lib/onboardingTurn.ts` | Onboarding v2 (P2.3) AI pipeline: quarantined READER (third-party text only, no tools, JSON of content fields) + INTERVIEWER (validated draft + user messages, no tools, structured `{reply, chips, blocks, draftPatch, nextStage, askForMaterials, summary}`); both write only via `internalSaveDraft`. SSE `POST /api/onboarding/stream` (JWT → `ROUTE_PERMISSIONS` → IP rate limit; the only frontend door) and `internalSendTurn` (tests/ops) share `runOnboardingTurn`; user+org rate limit once per turn, budget reserved before any fetch/vision/Whisper/LLM; first material needs `ackMaterialsNotice` (click, audit medium); history `onboardingMessages` (`listMessages`, `getChatState`); server-built blocks `lib/onboardingBlocks.ts` (`OnboardingBlock`); prompts/parse/merge `lib/onboardingInterviewer.ts`; guard `onboardingPipelinePort.test.ts` |
| `onboardingBudget.ts` | Onboarding v2 (P2.4) cost/abuse limits: `internalReserveOnboardingSpend` (before each LLM call: org read-only/`spendCap`, global daily cut, session and trial-org budgets, rate limit user/org/IP) and `internalRecordOnboardingSpend` (after: `agentRuns` `kind:"onboarding"` + `aiUsageMonthly` via `recordRunUsage`, session `spentUsdMicros`, `onboardingSpendDaily`); pure rules/envs in `lib/onboardingBudget.ts`, model envs in `lib/onboardingModels.ts` (`getOnboardingModel`); the simulator (`attendant.simulateAttendant`) also needs `orgAiActive` + spend gate and is metered (`kind:"simulator"`) |
| `platformSentinel.ts` | Platform sentinel (owner alerts by e-mail, env `PLATFORM_ALERT_EMAIL`): `internalProbeTick` (cron 15 min: OpenRouter `/key` + `/credits` with `OPENROUTER_MANAGEMENT_KEY`, Whisper `/health`, LibreTranslate `/languages`, Asaas hourly: key + webhook interrupted, and daily `internalRenewalCheck`) → `internalApplyProbes`; `internalScanTick` (cron 30 min: stuck outbound/transcription, AI error burst, Asaas webhook failures, past-due grace expired, bridge channels lost); `internalRecordBridgeProbeRound` (from channel health); `internalNoteLlmFailure` (real 401/402/403 from the platform OpenRouter key, marker `tagPlatformLlmFailure` in `lib/llm/index.ts` read by `lib/platformLlmFailure.ts`); pure verdicts in `lib/platformSentinel.ts`, stateful conditions `platformCondition` in `lib/platformAlert.ts` |
| `opsMigration.ts` | Dev/prod split and post-restore ops (bridge webhooks, HMAC, disarm channels, re-arm scheduled), all `dryRun` default true |
| `metrics.ts` / `opsMetrics.ts` / `lib/metricsRollup.ts` / `lib/metricsHooks.ts` / `lib/metricsCatalog.ts` | Painel v2 rollup `metricsDaily` (env `METRICS_ROLLUP`): queries `getToday`/`getSeries` (`reports:view`, `null` for a scope-restricted member) / ops `internalBackfillMetrics` + `internalVerifyMetrics` / single write port (`bumpMetric`, `replaceMetricsDay`; guard `metricsRollupPort.test.ts`) / one-line hooks called by the message, lead, stage and handoff ports / metric catalog imported by the frontend (`docs/architecture/dashboard.md`, `.claude/rules/dashboard.md`) |

## Auth Pattern (copy this for every public function)

```typescript
import { requireAuth } from "./lib/auth";

// In any public query/mutation with organizationId arg:
const userMember = await requireAuth(ctx, args.organizationId);

// For entity-based auth (org comes from the entity, not args):
const entity = await ctx.db.get(args.entityId);
const userMember = await requireAuth(ctx, entity.organizationId);
```

`getAuthUserId` is used directly only in functions without org context (e.g. `getUserOrganizations`).

### Permissions Pattern

`const userMember = await requirePermission(ctx, args.organizationId, "leads", "edit_own");` (from `./lib/auth`; admin-only e.g. `"team", "manage"`).

Categories: `leads`, `contacts`, `inbox`, `tasks`, `reports`, `team`, `settings`, `auditLogs`, `apiKeys`, `campaigns`. Levels are hierarchical;
`resolvePermissions(role, explicitPermissions?)` falls back to role defaults. Types and `DEFAULT_PERMISSIONS`: `lib/permissions.ts`.

## Mutation Side Effects Checklist

Every mutation that creates/updates/deletes an entity:

1. **Activity log** — `ctx.db.insert("activities", { organizationId, leadId, type, actorId, actorType, content, metadata, createdAt })`
2. **Audit log** — `ctx.db.insert("auditLogs", { organizationId, entityType, entityId, action, actorId, actorType, changes: { before, after }, description: buildAuditDescription({...}), severity, createdAt })`
3. **Webhook** — `await scheduleWebhookEvent(ctx, { organizationId, event: "entity.action", payload })` (`lib/webhookDispatch.ts`; never schedule the action directly)
4. **Email** — `ctx.scheduler.runAfter(0, internal.email.dispatchNotification, { organizationId, recipientMemberId, eventType, templateData })`

## Key Indexes

Org-owned tables start their indexes with `organizationId` (`by_organization…`); child tables index by the parent (`stages.by_board`, `messages.by_conversation…`). `convex/schema.ts` is the source of truth; the ones most used:
- `leads`: `by_organization_and_board_and_archived` (funnel lists/counts, archived out by index), `by_organization_and_channel_config_and_board_and_archived`, `by_organization_and_stage`, `by_organization_and_assigned`, `by_organization_and_created`, `by_organization_and_closed`, `by_organization_and_archived`
- `conversations`: `by_organization_and_archived_and_last_message` (+ `_and_has_unread_`, per department/unit/channel/assignee variants), `by_lead_and_channel`, `by_channel_config_and_external_chat`; `messages`: `by_conversation_and_created`, `by_organization_and_external_id`; `stages`: `by_board`, `by_board_and_order`
- `tasks`: `by_organization_and_status_and_due_date`, `by_organization_and_assigned_and_status`, `by_organization_and_completed_at`; `handoffs`: `by_organization_and_status`, `by_conversation_and_status`, `by_organization_and_created`
- `auditLogs`: `by_organization_and_created`, `by_entity`, and `by_organization_and_{entity_type,action,severity,actor}_and_created`
- `activities`: `by_lead_and_created`, `by_organization_and_created`; `apiKeys`: `by_key_hash_and_active`

## HTTP API Pattern (router.ts)

```typescript
http.route({ path: "/api/v1/endpoint", method: "POST", handler: httpAction(async (ctx, request) => {
  if (request.method === "OPTIONS") return handleOptions();
  try {
    const auth = await authenticateApiKey(ctx, request);
    const denied = requireRoutePermission(auth, "POST", "/api/v1/endpoint"); // NEW routes need a ROUTE_PERMISSIONS entry (fail-closed)
    if (denied) return denied;
    return jsonResponse(await ctx.runMutation(/* or runQuery */));
  } catch (e: any) { return errorResponse(e.message, 400); }
}) });
```

## Rules

General Convex rules (validators, no `.filter()`, no `Date.now()` in queries, only `internal.*` scheduled, `"use node"`): root `CLAUDE.md` and
`.claude/rules/convex-official.md`. Specific to `convex/`: shared cores go in `lib/` (a cycle between modules breaks the build); user-facing errors are
`ConvexError` with PT-BR text; build tests guard the invariants (`routerPermissions.test.ts`, `agentToolSecurity.test.ts`, `webhookDispatchPort.test.ts`).
