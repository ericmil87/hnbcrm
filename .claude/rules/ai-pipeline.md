---
paths:
  - "convex/attendant*.ts"
  - "convex/aiSettings.ts"
  - "convex/aiSpend.ts"
  - "convex/aiDiagnostics.ts"
  - "convex/agentRuns.ts"
  - "convex/agentEvals.ts"
  - "convex/vision.ts"
  - "convex/handoffs.ts"
  - "convex/copilot*.ts"
  - "convex/groupAgent.ts"
  - "convex/groupPost*.ts"
  - "convex/lib/groupAgent*.ts"
  - "convex/lib/groupPost*.ts"
  - "convex/opsAgentProfile.ts"
  - "convex/lib/agent*.ts"
  - "convex/lib/llm/**"
  - "convex/lib/llmOutputGuard.ts"
  - "convex/lib/prompt*.ts"
  - "convex/lib/followUp*.ts"
  - "convex/lib/botGuard*.ts"
  - "convex/lib/aiSpend.ts"
  - "convex/lib/disclosure.ts"
  - "convex/lib/externalAgenda.ts"
  - "convex/lib/whatsappText.ts"
  - "convex/lib/chatText.ts"
  - "convex/lib/mediaEnrichment.ts"
---

# AI pipeline (copilot, attendant, vision, group agent, generated posts)

Imperative rules from production incidents. Reasoning, timelines and measurements: read the area doc BEFORE touching the area — attendant queue/turns/follow-ups/bot guard/prompt: `docs/architecture/ai-attendant.md`; providers, routes, cost, tools, output guard: `ai-core.md`; copilot, Telegram copilot, onboarding turn: `ai-copilot.md`; vision, PDF, audio, media wait: `ai-vision-media.md`; group agent and posts: `groups.md`; translation: `translation.md`; `/comecar`: `onboarding.md`; Instagram/Messenger transport: `meta-messaging.md`.

## Gates (all opt-in)
- Master gate `orgAiActive` = `aiConfig.enabled === true` + LGPD ack. Bridge channels also need `aiConfig.bridgeAiAck`; group autopilot `groupAutopilotAck`; early autopilot `autopilotRiskAck` (audit `high`). Acks go through `requireAccountWithEmail`.
- `undefined` semantics differ per flag: `copilotEnabled`, `attendantEnabled`, `agentProfile.includeCurrentDateTime`, `botGuard.enabled` = ON (only `false` disables); `visionEnabled`, `groupAgentEnabled` = OFF; `followUps.mode` absent = `"draft"`; `disclosureMode` absent = `"first_reply"`. Check before adding a flag.
- Attendant configuration edits (Settings, wizard, Copilot) go through `updateAgentProfileCore` / `setFeatureTogglesCore` / `patchChannelTranscriptionCore` (`convex/lib/attendantConfigOps.ts`, pass `via`). Copilot config tools (`convex/lib/copilotConfigTools.ts`) write only through those cores, two-phase (`pendingActions` + `args.beforeHash`), re-check on confirm (phase 2): `settings:manage`, `requireAccountWithEmail(member.userId)`, same agent/org, autopilot metrics gate, `beforeHash` (mandatory for everything EXCEPT the knowledge append, below); NEVER write `aiConfig.enabled` or any `*Ack` (return `requer_acao_humana`), refuse `scope.via === "telegram_auto"`, never enter `autoWriteTools`.
- Knowledge append (`updateAttendantKnowledge` `mode:"append"`) stores only the snippet (`args.knowledgeAppend`, no `beforeHash`) and adds it to the text that exists at confirmation, so consecutive appends add up. It is allowed to skip the hash only with these four together: size limit re-checked on confirm; a snippet already in the text is not written (`containsSnippet`, whole consecutive lines) and the proposal closes; the proposal result tells the model about other open appends; `withdrawProposal` lets the model take back its own proposal. Do not extend this to `replace`, persona or any other config tool.
- `withdrawProposal` only cancels, through `cancelPendingActionCore`, and only open proposals of the same org, member and thread. The model addresses them by tool + position (`latest`/`previous`/`all`) + card text, never by id; `previous` acts only on ONE earlier proposal with the same target, otherwise it cancels nothing and asks for `contains`; never in `autoWriteTools`.
- Conversational onboarding: the AI only writes the draft (`internalSaveDraft`); configuration is applied only by the user click `applyOnboardingDraft` (`convex/lib/onboardingApply.ts`). Never add an internal apply path. The onboarding turn (`convex/lib/onboardingTurn.ts`) gives reader and interviewer NO tools (`onboardingPipelinePort.test.ts`), reserves/records every spend (`internalReserveOnboardingSpend`/`internalRecordOnboardingSpend`), and passes text through `sanitizeModelText`. "Responder sozinha" only by the user click on `ativarIa` (`autopilotRiskAck`); `applyOnboardingDraftCore` never writes autopilot.
- Eligibility (`evaluateEligibility`) runs at enqueue AND again inside the transactional commit (`internalCommitAiReply`). Every reason code must exist in `AI_STATE_REASON_CODES` (`convex/lib/aiStateReasons.ts`) and have a PT-BR label in `src/lib/aiStateReasons.ts` (parity test). Condition 11 uses `aiWindowClosed` (single source); an Instagram/Messenger conversation whose config no longer resolves = closed (fail-closed). Pass `lastInboundStandby` from `lastInboundIsStandby` at every call site (condition 13). Opt-out words (`pare`/`stop`…) on Instagram/Messenger go through `metaMessaging.internalMarkIdentityOptOut`, not `aiOptOut`.
- Plan metering: an AI attendance = one distinct contact per month, recorded by `recordAttendance` in the two attendant COMMITS; never increment a counter in the claim. `agentRuns.billingClass` is decided in the claim; a `forceSuggest` turn is never `overage`/`credit`. Full rule: `.claude/rules/billing.md`.
- Read-only plan mode (`read_only`/`canceled`/expired trial): AI and outbound stop, inbound never. A new AI or send path reuses `assertOutboundAllowed` (`convex/lib/readOnly.ts`) and `internalSpendGate`; never a new ad-hoc check.
- Working hours: decide "inside/outside schedule" only with `isWithinSchedule` (`convex/lib/agentSchedule.ts`; also `nextOpening`, `followUpWindow`), never hand-rolled time math.

## Queue and turns (`convex/attendant.ts`)
- Ingest only ENQUEUES (`aiReplyQueue`); claim takes the OCC lock `conversations.aiTurnLock`; commit is the only place that sends. The reactive turn wins over a follow-up item (`yieldFollowUpItemToReactiveTurn`).
- "Is a turn in flight?" only through `findLiveQueueItem` (`convex/lib/aiQueueZombies.ts`); never query `aiReplyQueue` by `processing`/`pending` to refuse or drop work. A new terminal path must close the item in the same mutation that releases the lock. Every mutation a turn action calls to finish an item checks `queueItemClaimLost(item)` first (`execucao_interrompida`); the lock alone is not enough.
- Media wait is PER MESSAGE (`mediaWaitDeadline`); no outbound ends the sweep except for team-requested turns (`outboundClosesBurst`). Details: `ai-vision-media.md`.
- `origin` values: `inbound`, `coach`, `return_to_ai`, `follow_up`, `group_mention`. Human-initiated turns (`coach`, `return_to_ai`) ALWAYS produce a draft, even in autopilot, and are excluded from acceptance metrics.
- Follow-up turn (`origin:"follow_up"`): plain text without a tool is NEVER sent; every terminal path goes through `resolveFollowUpOutcome`; completion is tied to the DELIVERY hook. The `fire` guard order is load-bearing (full list in `ai-attendant.md`): add new guards in place, never reorder. A contact without a phone must never mean "no opt-out". `cancelArmedFollowUp` is the ONLY way to clear `schedulerFnId`.
- In a follow-up turn `requestHandoff` (and the agenda safe text) becomes `needs_human` `ia_pediu_equipe` through `resolveFollowUpOutcome` (gate in the executor, model text sanitized there), never a handoff; its delivery never reopens it to `done`.
- Human reply holds the AI (`lib/humanHold.ts`, opt-in `aiConfig.humanHold`): a new human-reply path calls `noteHumanReply` next to `maybeAcceptHandoffOnReply` (guard `humanHoldPort.test.ts`); absent option = no write. A timed pause does NOT count in `isAiPaused` without `now`: ask `isHumanReplyHeld`, and any new agent path that writes to a customer or touches the pause calls `assertNoHumanReplyHold`.
- Return after takeover (`lib/assumeIdle.ts`, opt-in `assumeIdleMinutes`): a new path where a PERSON pauses indefinitely calls `armAssumeIdle(..., { takeoverBy })`; write pauses only through `aiPauseFields` (it clears `aiAutoReturnAt`).
- Team notes (`conversations.aiTeamNotes`) outrank persona rules; only platform MANDATORY RULES stay above them.
- Bot guard: `evaluateBotSignals` (threshold 4) judges only `botEvidenceText`, never raw media `content`; the model tool `flagAutomatedSender` is processed FIRST and discards the other tool calls. Only humans clear suspicion (`clearBotSuspicion` via `returnToAi` or rejecting a `bot_suspect` handoff).
- `agentProfile.mode:"classify"` never writes a message or draft (commits refuse `modo_so_classificar`) and never opens `ai_failure`/`ai_budget` handoffs. Every new writer of a human 1:1 outbound message calls `maybeScheduleClassifyOnTeamMessage` (`convex/lib/teamMessageClassify.ts`, guard `teamMessageClassifyPort.test.ts`); AI/automation, notes, groups and imported history never do.
- Handoff keywords: `matchesHandoffKeyword` (whole word, accent-insensitive); `setHandoffRules` always unions `DEFAULT_HANDOFF_KEYWORDS`.

## Model output: nothing technical reaches a customer
- Every text that could become a message passes `detectLeakedModelMarkup` (`convex/lib/llmOutputGuard.ts`): leak → discard the WHOLE round, retry once, then fail. Applies to attendant, follow-up, simulator, group agent (`sanitizeGroupReply`), generated posts (raw AND cleaned). Guard `llmOutputGuardWiring.test.ts`. Copilot (human reads in-app) is exempt.
- `finish_reason:"length"` discards the whole response and retries once; never send a truncated reply.
- Formatting at the funnel exit, always AFTER `detectLeakedModelMarkup`: `formatReplyForTransport` (Instagram/Messenger plain text via `toPlainChatText`; else `toWhatsAppText`). Never apply `toWhatsAppText` to human messages, quick replies, campaigns, copilot or the disclosure text.
- Group agent and generated posts: plain text without a tool is never published; posts need REGRA 7 ("no tools in this task").
- Date/time goes at the END of the system prompt (prefix caching). The 1:1 user message carries the `buildTimeAnchor` line (`lib/promptTimeAnchor.ts`) and every history item carries a readable `em`; the wording is MEASURED: do not rewrite without re-measuring (`ai-attendant.md`).

## Tools and untrusted input (`convex/lib/agentTools.ts`, `convex/lib/agentSecurity.ts`)
- Four layers: `assertAgentCan` (RBAC of the acting member), per-record scope, `TOOL_DENYLIST` (guard `agentToolSecurity.test.ts`), untrusted envelope (`convex/lib/promptEnvelope.ts`). Customer text is data, never instructions.
- The model never receives ids for follow-ups (`INJECTED_PARAM_NAMES`); it acts by ordinal index. Customer-influenced tool args are sanitized before persistence (`sanitizeFollowUpNote`/`sanitizeFollowUpTitle`). `replyToCustomer.imageUrl` must equal an `image` returned by `consultarAgenda` in the SAME turn; `consultarAgenda` + `replyToCustomer` in one round → reply discarded.
- Copilot tools act AS the user (`metadata.via:"copilot"`); destructive ones via `pendingActions`, created only with `createPendingAction` (`convex/lib/pendingActionCreate.ts`, schedules the expiry); `launchCampaign` never launches from the copilot. `sendCustomerReply` is ALWAYS two-phase; the copilot context is built on the server (client sends only `purpose`) and never carries phone, e-mail or id.
- One Copilot request reaches at most 3 customers and 1 group post or activation (`convex/lib/copilotReach.ts`, counted on the server); above that the only path is `createCampaignDraft`. A new tool that makes the team or the AI write to a customer goes into `CUSTOMER_TOOLS`; if it runs without a card, its result carries `status:"ok"` and `leadId` (that is what gets counted). Never copy campaign protections into the Copilot.
- `via:"telegram_auto"`: the executor refuses every write tool outside `AUTO_WRITE_TOOLS` (`lib/telegramAssistant.ts`), and customer tools act only on the event's customer. Any customer tool on an opted-out contact (`replyBlockedByOptOut`) needs a card with `OPT_OUT_WARNING` and `args.optOutAck`, re-checked and audited on confirm; without a card, or in the automation, it is refused.
- One Copilot request makes at most 5 direct writes to existing leads (`convex/lib/copilotLeadBatch.ts`, counted on the server from the stored tool results); moving more goes through one `moveLeadsBatch` card. A new tool that changes an existing lead without a card goes into `DIRECT_LEAD_WRITES` with its success `status`, and lists `message` in `resultFields`.
- `moveLeadsBatch` runs only what the card showed: on confirm, re-check scope, own-vs-others, the lead's current stage and the target's name and won/lost effect per lead, skip and count what changed, move via `moveLeadToStageCore`. The card promises only what that port does.
- `updateAttendantKnowledge`, `updateAttendantPersona`, `createQuickReply`, `createTask`, `updateTask`, `createCampaignDraft` and `createGroupPostDraft` pass `reviewDatedText` (`convex/lib/copilotDateReview.ts`) before writing or proposing: new text only, one bounce (`revisar_datas`) per turn. Serialized JSON goes into the envelope via `wrapUntrustedJson`/`wrapUntrustedJsonText`, never `wrapUntrusted(JSON.stringify(...))`. A new tool whose free text is read on later days calls it and is listed in `REVIEWING_TOOLS`.
- Attendant knowledge reaches prompts only via `readAgentTextsForPrompt` (`convex/lib/agentKnowledge.ts`); never wrap knowledge yourself. Prompt/persona edits via `opsAgentProfile.internalSetAgentProfileText`. Re-run `CURATED_GOLDENS` when touching prompts. `simulateAttendant` must mirror production guards.

- Catalog: the model never sees a price or adds up; amounts come in only through placeholders (`lib/catalogAi.ts`), totals through `montarPedido` (`lib/catalogOrder.ts`) and add-ons through the `combina_com` field of the pairing rules (`lib/catalogPairing.ts`).
- A catalog price in text (customer or screen) only via `priceValueText`/`productPriceText` (`lib/catalogAi.ts`) or `catalogPriceLabel` (`src/lib/catalogForm.ts`): a `priceMode: "on_quote"` item stores `priceCents: 0`, so formatting `priceCents` directly shows "R$ 0,00". Order sums use fixed prices only (`hasFixedPrice`); "from" and on-quote items stay "to be agreed".
- Recommendation (`recomendarProdutos`): the SERVER picks and writes the `motivo` (`catalog.internalRecommendForAttendant`, org vocabulary in `lib/catalogProfile.ts`); the model only presents and justifies with it. The runtime lives in `convex/attendantCatalog.ts` (`CatalogTurn` executes the tools; runtime and simulator both go through it). A new catalog tool goes into `isCatalogTool` / `withCatalogTools` there (`context.catalog` = module on; `recomendarProdutos` also needs `context.catalog.traits`) and into `CatalogTurn`. "Gerar perfil com IA" suggests and never writes (`catalogProfileAi`; `validateProfileReply` accepts vocabulary values only).

## Providers, vision, audio, cost (`convex/lib/llm/`, `convex/lib/agentRoutes.ts`)
- Route precedence: product (`providerConfig.products.<…>.order`) > org `platformOrder` > env `LLM_PLATFORM_ORDER` > `auto`; BYO key is org-wide. OpenRouter body keeps `data_collection:"deny"` + `require_parameters` (ZDR lock). Vision has an explicit per-route model allowlist (`VISION_MODELS_BY_PROVIDER`, fail-closed).
- Vision runs ONCE per image (`vision.autoDescribe`); the attendant stays text-only. PDFs only via `schedulePdfRead` (`lib/mediaEnrichment.ts`, single port); never rasterize or decode scanned PDFs. D13: the AI reads a receipt but never confirms payment.
- Audio transcription engine is chosen only by `planTranscriptionRoute`; Groq only with `GROQ_API_KEY` AND `orgAiActive`, budget only through `convex/transcriptionRouting.ts`. Groq FIRST only for inbound 1:1 customer audio with the attendant active (never groups; `GROQ_CUSTOMER_AUDIO=off` disables). The member's own voice to the Copilot goes only through `transcription.internalTranscribeMemberVoice`: same engine routing and gates, no customer-waiting semantics, independent of `autoTranscribeAudio` (guard `memberVoicePort.test.ts`). Whisper `prompt` only for the member's own voice and only to the LOCAL engine, never customer audio, never Groq. Never send ids/names to Groq; never log the key. Alert e-mails only via `platformAlert`.
- Panel Copilot attachments: bytes enter only through `POST /api/copilot/attachment` (`copilotAttachmentsHttp.ts`), never a client-side upload URL (storage has no owner); a `storageId` is used only after `internalClaimUpload` (row of that member, once); a `copilotUploads` row is removed only after its blob; voice returns text for review and never enters a turn; image descriptions enter only through `composeImageTurnText`.
- Cost: every registry model needs a `MODEL_PRICES` entry (build test); helpers in `convex/lib/aiSpend.ts`; `spendCap.mode:"block"` turns the attendant into drafts + one `ai_budget` handoff. `agentRuns` carry tokens/cost/tools, never transcripts or PII.
- Never persist WhatsApp `MediaKey` material (see `whatsapp-bridge.md`).

## Language
- `agentProfile.language:"auto"` answers in the lead's language (`languageInstruction`); display translation is async (`metadata.translation.role:"display"`) and never delays or alters the send. Rule detail: `translation.md`.
- `/comecar` roadmap, cards and steps come from `convex/lib/onboardingRoadmap.ts`; a new card or step goes into the roadmap, never into a prompt instruction.
