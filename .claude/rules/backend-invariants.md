---
paths:
  - "convex/**"
---

# HNBCRM backend invariants (convex/)

Rules that change how code must be written. Generic Convex: `convex-official.md`. Why / incidents / edge cases: `docs/architecture/<area>.md` (read the area file before a non-trivial change); trimmed bullets with identifiers found nowhere else were moved verbatim to "Detalhe movido das regras (backend-invariants.md)" at the end of the matching area file.

## Auth and tenancy
- Every public function starts with `requireAuth(ctx, organizationId)` or `requirePermission(ctx, organizationId, category, level)` (`convex/lib/auth.ts`, via `getActiveMembership`: removed members `removedAt` never authenticate; API keys same path). Detail queries return `null` for non-members, not throw. Exceptions: `platform*`/`supportAdmin*` (`requirePlatformAdmin`), no-org reads (`getUserOrganizations`), and the pre-auth `authEntry.checkEmailForSignIn`: it returns ONLY `{next:"password"|"signup"}`, throttles per e-mail (`authEmailThrottle`), never creates/changes an account or reveals anything else.
- Assignments (lead, task, handoff, event) go through `assertAssignableMember`.
- Critical doors call `requireAccountWithEmail(ctx, userId?)`: `createOrganization`, `channelConfigs.internalRequireSettingsManage`, `apiKeys.verifyKeyManager`, `teamMembers.internalPrepareInvite`, AI toggles/acks, `campaigns.launchCampaign` (never the shared `launchCampaignHandler`).
- `createTeamMember` = AI members only; humans via `inviteHumanMember`. Never re-add e-mail auto-linking in `afterUserCreatedOrUpdated`.
- "By id" mutations check the DOCUMENT's `organizationId` and, when writing a FK (`boardId`, `projectId`, `stageId`), the PARENT's: both must equal the membership's.
- `dispatchNotification` refuses members of another org and members without `userId`.
- Member-scoped data (`memberScope`, carteira): any registered function reading/acting on conversations, messages, groups, handoffs, follow-ups, scheduled messages, AI queue, leads, contacts, tasks for a member goes through `convex/lib/memberScopeDb.ts` (`loadMemberScope` + `canAccess*`/`assert*`/`filterVisible*`/`listScoped*`; groups `authorizeGroupsScoped`/`authorizeGroupPost`); new function = call it or add to `EXEMPT` with a reason (`memberScopePort.test.ts`). Load scope BEFORE extra reads, fail-closed when `!scope.all`; restricted lists come from an index (`listScopedConversations`), never a filter after `take`. Internals serving REST/MCP/Telegram/Copilot take `actorMemberId` and use `restActorScope` (`lib/memberScopeRest.ts`); no actor = system call. Lead wallet = `leads.channelConfigId`, written ONLY by `lib/leadChannel.ts` (`leadChannelPort.test.ts`); never use `leads.assignedTo` as wallet; pick a contact's lead with `resolveLeadForChannel` (`peekLeadForChannel` in queries). Notices only via `createNotification` carrying the record id. Writes that change who owns a wallet (`conversations.assignedTo`, `channelConfigs.ownerMemberIds`, `leads.assignedTo`) also go through the port: a restricted member cannot assign what they cannot see. Never omit `actorMemberId` on a read made on behalf of a member (no actor = whole org). Hidden record: queries return `null`/empty, mutations throw the SAME "not found" as another org's record. `filterVisibleConversations` only over complete sets. Direct e-mail/Telegram to a member outside `createNotification` needs the scope cut in the caller. (`docs/architecture/security.md`)

## Side effects, events, audit
- Business-state mutations write `activities` + `auditLogs` (severity `high` for acks, purges, exports, autopilot) and emit webhooks ONLY via `scheduleWebhookEvent` (`convex/lib/webhookDispatch.ts`); it schedules only if the org has an active webhook for the event or `"*"` (tests must seed one).
- Ops write one audit per job transition, never per row. Audit snapshots flatten `_id` to `id`; long texts via `convex/lib/auditText.ts`.
- Import: `importJobs.fileId` is optional (`phone_vcf`); `relationRestoreLeadIds` in `importJobBatches.updated[].before` is reserved; start calls `releaseStaleImports`; rollback sets `rolling_back` first, deletes leads only via `hardDeleteLead` + `scheduleLeadCascade`; insert via `insertImportedLead`.

## Single ports — extend, never bypass
| Concern | Port | Guard |
|---|---|---|
| Lead stage move (any actor) | `moveLeadToStageCore` (`lib/leadStageMove.ts`; emits `lead.won`/`lead.lost`) | `leadStageMovePort.test.ts` |
| Lead assignment (any actor) | `assignLeadCore` (`lib/leadAssign.ts`; the only writer of `leads.assignedTo` on an existing lead; emits `lead.assigned` with `via`). Caller checks permission, wallet and agent × person first. Lead born assigned: `recordInitialAssignment` right after the insert | `leadAssignPort.test.ts` |
| Assignment ledger (`leadAssignments`; `leads.assignedAt`/`pendingAssignmentId`/`closedOwnerId`) | written ONLY by `lib/leadAssign.ts`, behind env `LEAD_ASSIGNMENT_LEDGER`; a new send path spreads `...(await firstReplyPatch(ctx, {…}))` into the lead patch it already does | `leadAssignmentsPort.test.ts` |
| New lead insert | `leadCreationStagePatch` on every `insert("leads")` | — |
| Handoff create | `createHandoffCore` (`handoffs.ts`); `origin` `bot_suspect`/`ai_budget` refused by public validator | — |
| Handoff accept | `acceptHandoffCore`; reply hooks via `maybeAcceptHandoffOnReply` (`lib/handoffOnReply.ts`); automation never passes `humanReply` | `handoffOnReply.test.ts` |
| Human reply holds the AI | `noteHumanReply` (`lib/humanHold.ts`), beside every `maybeAcceptHandoffOnReply`; agent side `assertNoHumanReplyHold` (`lib/restSendGuard.ts`) | `humanHoldPort.test.ts` |
| Outbound dispatch (any channel) | `scheduleOutboundDispatch` (`lib/outboundDispatch.ts`); never `scheduleWhatsappDispatch(` / `internal.whatsapp.internalDispatchMessage` outside it. It does NOT filter internal notes: every caller checks `!isInternal` (and its own business guards) before calling it | `outboundDispatchPort.test.ts` |
| Outbound translation | `maybeDivertOutboundForTranslation` (`lib/translationOps.ts`) FIRST in `scheduleOutboundDispatch` and `internalApplyOutbound`; only `translationOps` schedules `internal.translation.*`; providers only via `runTranslation` | `translationPort.test.ts` |
| Channel transport | `configTransport(config)` (`lib/channelTransport.ts`) decides by `channel` BEFORE `provider`; `configProvider()` is WhatsApp-only | `channelTransport.test.ts` |
| Colleague data in app queries | `colleagueCard`/`colleagueCards` (person embedded in another record) and `teamMemberRow` (team list) in `lib/memberView.ts`; never return a `teamMembers` doc of someone else from a public query; REST has its own contract | `teamMemberFields.test.ts` |
| Webhooks | `scheduleWebhookEvent` (`lib/webhookDispatch.ts`); delivery only through the queue (`webhookTrigger.internalEnqueueEvent` → `webhookDeliveries`, worker `webhookDeliveryNode.internalDrain` via `safeFetch`); webhook secrets never leave in a list (`secretLast4` only); the port schedules the MUTATION `internalEnqueueEvent` (never `nodeActions.triggerWebhooks`, kept only as a shim); `webhookDeliveryState` (read by enqueue) is written only when the schedule changes, per-batch counters go to `webhookDeliveryHealth`, nothing per delivery on the `webhooks` doc (OCC) | `webhookDispatchPort.test.ts`, `webhookDelivery.test.ts` |
| Outbound e-mail | `sendTransactionalEmail` (`email.ts`; never throws, checks `emailSuppressions`) | `emailConfig.test.ts` |
| Phones | `normalizeCampaignPhone(raw, defaultCountry)` + `phoneLookupCandidates` (`lib/phone.ts`); `resolveDefaultCountry` (`lib/orgPhone.ts`); lookup `findContactsByPhoneCandidates` (`lib/inboundRouting.ts`) | `lib/phone.test.ts`, `phoneDedupe.test.ts` |
| Blob delete | `lib/fileRefs.ts` (only if no other `files` row shares `storageId`) | — |
| Group sends | `assertGroupConversationSendable` + `resolveGroupMentions` (`lib/groupGuard.ts`) | — |
| Lead hard delete | `hardDeleteLead` (`lib/leadCascade.ts`); snapshot by default; `redactPersonalData:true` (no snapshot) ONLY for private contacts (`ignoredChats`) | `leadDelete.test.ts` |
| Contact type ("não é cliente") | `setContactRelationCore` (`lib/contactRelationOps.ts`, human actors, `contacts:edit`); leads via `setLeadArchivedCore` | `contactRelation.test.ts` |
| Follow-up outcomes | `resolveFollowUpOutcome` (`lib/followUpOps.ts`) | `attendantFollowUp.test.ts` |
| "A person is serving this customer" (assumed or handoff pending) | `lib/personHold.ts` (routing `lib/leadChannel.ts`; agent guards `lib/restSendGuard.ts`, `lib/restAgentOwnership.ts`) | `agentContactHold.test.ts`, `leadChannelSticky.test.ts` |
| Private contacts (`ignoredChats`) | writes only `lib/ignoredChatsOps.ts`; reads only `lib/ignoredChatsDb.ts`; new ingest path passes `lib/ignoredChatsGate.ts` first; never name/full phone (`maskPhoneLast4`) | `ignoredChatsWritePort.test.ts`, `ignoredChatsGatePort.test.ts` |
| Bridge number check / "Sem WhatsApp" | `lib/bridgeNumberCheck.ts`; `lib/whatsappCheck.ts` (`assertManualSendAllowed` on human sends) | `bridgeNumberSelfHeal.test.ts` |
| Bridge send errors | `classifyBridgeSendError` (`lib/bridgeSendError.ts`); verdict `whatsapp.internalDecideBridgeFailure` | `lib/bridgeSendError.test.ts` |
| Plan / entitlements | read `resolveEntitlements`/`loadEntitlements`; write `applySubscriptionChange`/`setBillingStatus`/`initialOrgBilling`; meter `recordAttendance`, `bumpCampaignSends`. Never gate invites/exports; never switch off what a paying org has ("avisar, não travar") | `entitlementsPort.test.ts` |
| Platform alert e-mail | `platformAlert(ctx, {kind, severity, title, detail, …})` (`lib/platformAlert.ts`); recipient only env `PLATFORM_ALERT_EMAIL`; no keys/phones/e-mails/message text in it | `platformAlert.test.ts`, `platformSentinel.test.ts` |
| Platform super-admin | Admin = e-mail in env `PLATFORM_ADMIN_EMAILS` AND `emailVerificationTime`, fail-closed; only the 6-digit code flow writes `emailVerificationTime` (never an op, seed or backfill). `requirePlatformAdmin(ctx)` FIRST statement of every public fn in `platform*.ts`/`supportAdmin*.ts` (exempt `platformAdmin.me`, `platformPresence.heartbeat`); writes audited by `logPlatformAdminAction` | `platformAdminPort.test.ts` |
| Platform rollups | `bumpPlatformStat` (`lib/platformStats.ts`) on state TRANSITIONS only; `signups` never bumped | `platformStats.test.ts` |
| Dashboard rollup | `bumpMetric`/`replaceMetricsDay` only via `lib/metricsHooks.ts` (rule `dashboard.md`) | `metricsRollupPort.test.ts` |
| Third-party URL fetch (agenda, flyer, onboarding, outbound webhooks) | `safeFetch` (`lib/safeFetchNode.ts`); PDF text via `extractPdfText` | `safeFetchPort.test.ts` |
| Voice reply | `planVoiceReply` + `internalSynthesizeVoiceNote`; ogg/opus only `lib/voiceNoteConvert.ts`; failure falls back to text | `voiceNoteConvertPort.test.ts` |
| Lead contact stamps (`lastCustomerMessageAt`, `lastHumanMessageAt`, `lastAiMessageAt`, `lastTeamContactAt`, `lastAutomatedMessageAt`) | only `lib/leadContact.ts` (`leadContactPatch`/`stampLeadContact`, Math.max); `applyOutboundMessageSideEffects` requires `contact`; every `insert("messages"` carries a `// leadContact: <customer|actor|automated|device|via-applyOutbound|none (reason)>` comment right above it and stamps accordingly | `leadContactPort.test.ts` |
| "Sem contato nosso há X dias" (reading the stamps per stage) | `listNoTeamContactLeadsForStage` / `classifyNoContact` (`lib/noContactLeads.ts`); never a new range on `lastTeamContactAt` elsewhere; config `stages.attentionAfterDays` only via `boards.updateStage` | `attentionNoContact.test.ts` |
| Onboarding funnel | `applyFunnelTemplate` (`onboarding.ts`; never deletes a board that has leads, never touches `leadSources`); UI/wizard boards via `createBoardWithStagesCore` (`lib/boardOps.ts`) | `onboardingV2.test.ts` |

## Gates and untrusted input
- Non-customer contacts (`isOffBusiness`, `lib/contactRelation.ts`; absent = customer): no AI reply, LLM, transcription, vision, PDF, translation, follow-up, campaign, relay, welcome. A new AI/media/notification/outreach path checks `isOffBusiness`; human-asked AI actions call `assertAiAllowedForLead` first (`needs_relation`). Auto lead creation uses `autoLeadArchivePatch`; new 1:1 conversations carry `contactRelationMirrorFor`.
- Untrusted text (customer messages, image descriptions, follow-up notes, forms) enters prompts only inside `lib/promptEnvelope.ts` and is sanitized before persistence (`lib/followUpNote.ts`, `escape` in e-mail templates).
- Translation: `messages.content` is ALWAYS the wire text; team version in `translatedText`; insert fields from `translationInsertFieldsFor`. Outbound with translation `pending`/`failed` is held, never sent in pt-BR alone. LibreTranslate uses `protectText(…,"libre")`, never `⟦`/raw emoji. Text never goes to logs/errors/`agentRuns` (`translation.md`). Outbound actions (`retryOutbound`, `sendUntranslated`, `setConversationLanguage`) require `inbox:reply`. The LLM engine is only a fallback and runs only when `orgAiActive`. Hold-on-pending applies to 1:1 customer messages only (notes, groups, campaigns bypass). `LIBRETRANSLATE_URL` must be `https://` (http only for localhost).
- Decisão de envio que depende de "o cliente escreveu" (opt-out, janela de 24 h, teto do agente) lê `verifiedInboundAt` (`lib/verifiedInbound.ts`), nunca `lastInboundAt` direto: a REST `/conversations/receive` (`viaApiReceive: true`) grava `lastInboundAt` sem prova. Ingestão real de canal nova chama `internalReceiveMessage` SEM `viaApiReceive`.
- Toda escrita de `conversations.aiPausedUntil` usa `aiPauseFields(...)` (`lib/conversationAiMode.ts`), que limpa `aiPausedByAgentId` fora da pausa de agente pela REST.

## Ops functions (`convex/ops*.ts`)
- `internal*` only; args include `dryRun` (default **true**) and `cursor`/`pageSize`; real run reschedules by cursor (~150–200 writes). Prod via `npx convex run --prod` after a dry run.
- Never log full phones/e-mails/secrets (`maskDigitRuns`). Backfills idempotent and additive; legacy fields stay `v.optional` until data is migrated.
- Scheduled jobs carry an anti-zombie token (`tickToken`, `schedulerFnId`), canceled through one function before the pointer is cleared (`cancelArmedFollowUp`); watchdog crons rescue lost jobs. After a backup restore: `internalRearmScheduledMessages`, `internalRearmGroupPosts`, `internalRedispatchStuckOutbound`, `copilot:internalExpireStalePendingActions` (closes only proposals already past `expiresAt`: run it again 30 minutes later).

## Module structure
- `convex/lib/*.ts`: pure helpers take no `ctx`; shared cores (`*Core`, `*Ops`, ports) take `ctx` and run in the caller's transaction; `Date.now()` only in actions/mutations. No import cycles between `attendant.ts`, `handoffs.ts`, `groupPosts.ts`/`groupPostWorker.ts`: shared code in `lib/*Ops.ts`.
- `conversation.leadId` is OPTIONAL (groups): read via `getLeadRef` (`lib/leadRef.ts`).
- Hot documents: no growing arrays on `conversations`/`groupChats`; side tables (`groupParticipants`, `groupTimeline`, `lib/groupParticipantsStore.ts`). `lastMessage*` previews are kept in sync by the writer.
- `v.union` literals shared across tables/front (`actorType`, `origin`, notification types, `AI_STATE_REASON_CODES`) have paired lists in `lib/*` and `src/`; a parity test fails if one side is missing — add to both.

## REST / MCP (`router.ts`, `mcp-server/`)
- New route = `ROUTE_PERMISSIONS` entry ("METHOD /path") + `requireRoutePermission` right after `authenticateApiKey`; flat paths (`/campaigns/get?campaignId=`, no `:id`) (`routerPermissions.test.ts`). Handlers call `internal*` wrappers taking `actorMemberId`; user errors `ConvexError` → 400, opt-out → 409 `{optOut:true}`. Key rate limit 300/min. OpenAPI `/api/v1/openapi.json` stays valid JSON (`openapiSpec.test.ts`).
- Key permissions are EFFECTIVE = key ∩ member (`lib/apiKeyModel.effectiveKeyPermissions`, in `authenticateApiKey`); pass `apiKeyRecord.permissions` as `actorPermissions` to lead/task write internals (`lib/recordAccess`: own × everyone). Agent × person is decided ONLY by `lib/agentActor.isAgentActor({ member, apiKey })` (`apiKeyRecord.agentActor` in the router): person-only acks (`optOutAck`, `notOnWhatsappAck`, contact `relation`), accept/reject of a handoff not addressed to that AI member (`assertMayResolveHandoff`), taking a lead from a person (`assertAgentMayReassignLead`) and agenda person-only acts refuse agents.
- Public functions stay compatible with old clients (PWA bundles): new args optional; never remove/rename a public function in the deploy where the front stops using it.

## Notifications and e-mail
- Type + preference flag are paired; e-mail only for types with a template (`buildTemplate` fail-closed). New notification type = schema + `PREFERENCE_FLAG` + `notificationCopy` (`lib/notificationCopy.ts`; bell text only from it) + front `TYPE_ICON` + Telegram decision (`notificationTypesParity.test.ts`).
- All external delivery = `createNotification` + `dispatchNotificationChannels` (`lib/notificationChannels.ts`); never schedule those e-mails/push directly; Web Push only `lib/webPush.ts` + `pushNode.ts` (every type in `PUSH_TEMPLATES` or `IGNORED_FOR_PUSH`: `pushPort.test.ts`). "Resolved elsewhere" only via `resolveEntityNotifications` — never patch `notifications.readAt` (`notificationResolveCallSites.test.ts`). Prefs via `patchMemberPrefs`.
- Billing e-mail classes: `planAlert`, `billingNotices` (opt-out, always carry `List-Unsubscribe`; missing `NOTIFICATION_UNSUB_SECRET`/`CONVEX_SITE_URL` = hold the e-mail, never send without it), `billingCritical` in `MANDATORY_FLAGS`; only `notifyBillingAdmins` sends them. `emailSuppressions` is deployment-wide. `RESEND_TEST_MODE="true"` is the only sandbox switch.

## Convex pitfalls
- Numeric args that become deltas: bounded, reject `NaN`/`Infinity`/negatives; fixed sets `v.union(v.literal(…))`; every client `limit`/`from`/`to` has floor AND ceiling (REST `Number(...)` + `Math.min` + integer check).
- HTTP-reachable mutations with real effects are idempotent by `requestId`/`idempotencyKey` — never "toggle by presence".
- `v.id(...)` from a REST path/query: catch `ArgumentValidationError` → 400/404.
- No exports named with JS reserved words (`delete`, `new`); no Node builtins outside `"use node"` (use Web Crypto like `lib/auditText.ts`).
- New REQUIRED field on a populated table blocks ALL deploys: widen (optional) → migrate → narrow. Schema changes stay additive (DEV and PROD accept the same documents).
- Rewriting a file: preserve every export (diff the export list).
- Auth envs (`JWT_PRIVATE_KEY`, `JWKS`, `SITE_URL`) are per deployment; multiline PEM via `"$(cat key.pem)"`.
- Password auth (`auth.ts`): the provider `crypto` only accepts the action-computed hash (`PREHASHED_PREFIX`; no prefix = fail closed), so any new password path hashes in an action (`passwordCryptoNode`). `store` is a GHSA-579h wrapper over the library's `authStore`: keep the export name `store`. convex-test runs nested `ctx.runMutation` without identity (`docs/architecture/auth-multi-org.md`, v0.97.2).

## Cross-area triggers (area rules no longer auto-load on every `convex/` file)

- Plan limits: usage cap sums `orgUsageMonthly` + the frozen `aiUsageMonthly.conversations`; `bumpCampaignSends` is idempotent per recipient (`meteredMonth`); `checkRefund`: first paid invoice, ≤168 h, once per org; billing notices only to admins, respecting `billing.quiet`. Any new feature with a plan limit or a paid-only switch asks `resolveEntitlements`/`loadEntitlements` and must pass unchanged for orgs without `billing`/`legacy` (`gated:false`). Gates refuse only NEW actions ("avisar, não travar"), never invites or exports. Never charge, warn or nag `legacy`/VIP accounts about plans. New send/AI paths reuse `assertOutboundAllowed` (`lib/readOnly.ts`). Never return `organizations.billing` from a query. Editing any billing/Asaas/checkout file: read `.claude/rules/billing.md`.
- Adding a `sched*` table or index in `convex/schema.ts`, or touching contact/lead deletion cascade, `opsPurge.ts`, `exports.ts`: read `.claude/rules/agenda.md` first (register in `opsPurge.ts` and `exports.ts`; no per-org index on `schedAllocations`).
- Adding a place that inserts a `messages` row and patches the conversation: read `.claude/rules/dashboard.md` (metrics hooks `metricsInboundPatch`/`metricsOutboundPatch`; never write `metricsDaily` directly). Touching `metricsDaily` in `schema.ts`: same.
