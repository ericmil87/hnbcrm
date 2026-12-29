# Backend — núcleo da arquitetura

> Parágrafos movidos **verbatim** do `CLAUDE.md` da raiz em 22/10/2026 (commit 1f51a2f).

Multi-tenant CRM with human-AI team collaboration. Convex backend, React + TailwindCSS frontend.

### Multi-tenancy

**Multi-tenancy:** Every table has `organizationId`. All queries must be scoped to the user's org.

### Side effects in mutations

**Side effects in mutations:** Most mutations insert into `activities` + `auditLogs` and trigger webhooks via `scheduleWebhookEvent(ctx, {organizationId, event, payload})` (`lib/webhookDispatch.ts`) — gate na mutation: só agenda `internal.nodeActions.triggerWebhooks` quando a org tem webhook ativo inscrito no evento (ou `"*"`), então org sem webhook não gera job nem action; a action refiltra com o mesmo `webhookMatches`. Agendar a action direto quebra o build (`webhookDispatchPort.test.ts`); teste que afirma o agendamento precisa semear um webhook ativo na org.

### Convex Rules (resumo que estava na raiz)

Rules from `.cursor/rules/convex_rules.mdc` and `.claude/convex-agent-plugins/rules/`:

- **Always** use new function syntax: `query({ args: {}, returns: v.null(), handler: async (ctx, args) => {} })`
- **Always** include `args` and `returns` validators on every function
- **Never** use `.filter()` on queries — use `.withIndex()` instead
- **Never** use `Date.now()` inside queries — breaks reactivity
- **Never** schedule `api.*` functions — only schedule `internal.*` functions
- Use `internalQuery`/`internalMutation`/`internalAction` for non-public functions
- Actions using Node.js APIs must include `"use node";` directive and be in a separate file
- Use `ctx.db.patch` for partial updates, `ctx.db.replace` for full replacement
- Index naming: `by_<field>` or `by_<field1>_and_<field2>`
- Use `"skip"` pattern: pass `"skip"` to `useQuery` when args aren't ready
- Keep query/mutation handlers thin — extract business logic into plain TypeScript functions
- Use cursor-based pagination (`paginationOptsValidator`) for large datasets

## Notas vindas de convex/CLAUDE.md (22/10/2026)

Trechos movidos literalmente do `convex/CLAUDE.md` ao enxugá-lo (identificadores que não existiam em nenhum outro lugar).

- Índices principais de `auditLogs` (convex/CLAUDE.md): `auditLogs`: `by_organization_and_created`, `by_entity`, `by_organization_and_entity_type_and_created`, `by_organization_and_action_and_created`, `by_organization_and_severity_and_created`, `by_organization_and_actor_and_created`

## Desvios do PRD original (PRD v2.0, 2025-02-11)

> Tabela preservada de `docs/PROJECT-STATUS.md` (retrato da v0.33, removido em 22/10/2026 por duplicar o `CHANGELOG.md`). Estado em fev/2026; vários itens "não implementados" já existem hoje (file storage via Convex, export/import, notificações, Anonymous removido na v0.68.1) — ver o CHANGELOG.

| PRD Planned | Actual Implementation | Reason |
|------------|----------------------|--------|
| TanStack Router (file-based routes) | react-router v7 (SPA/library mode) | More mature, wider ecosystem, sufficient for SPA |
| 6 roles (super_admin, owner, admin, member, agent, viewer) | 4 roles (admin, manager, agent, ai) | Simplified for MVP — can expand later |
| Hono HTTP router | Convex native `httpRouter` with `httpAction` | Convex built-in routing sufficient for current endpoints |
| S3 file storage | Not implemented | Deferred — no file uploads yet |
| nuqs for URL state | Not used | react-router handles URL state |
| shadcn/ui components | Custom TailwindCSS design system | Intentional — custom dark theme with brand tokens |
| `automationRules` table | Not in schema | Automation engine deferred to Phase 2 |
| Scoped API key permissions | Implemented — key-level + member-level + role defaults | Full permission resolution chain |
| Audit log `actorIp`, `apiKeyId` fields | Not tracked | HTTP action context not passed to audit writer |

### Additions Beyond PRD

| Feature | Notes |
|---------|-------|
| Calendar view (day/week/month) | `/app/calendario` with drag-to-reschedule, merged tasks, REST API, MCP tools |
| Sales landing page | Public page at `/` with hero, features, pricing |
| Developer portal | `/developers` with API docs, MCP setup, SDK examples |
| llms.txt endpoints | AI-readable project documentation |
| Onboarding system | 5-step wizard + checklist + spotlights + confetti |
| Contact enrichment (20+ fields) | Social, location, company, acquisition data |
| Saved views system | Reusable filter configurations |
| Agent Skills (AgentSkills.io) | Portable skill package with workflows, data model, multi-platform setup |

## Detalhe movido das regras (convex/CLAUDE.md)

Linhas movidas literalmente ao enxugar o arquivo de origem (identificadores que não existiam em outro lugar do corpus).

| `lib/followUpOps.ts` | Follow-up core: `resolveFollowUpOutcome` (single outcome), `syncFollowUpForTask`, `armFollowUp`/`cancelArmedFollowUp`, delivery hook |
| `testReset.ts` | WhatsApp test commands `/resetme`, `/resetlist`, `/resetother <nº>`; only with env `WA_TEST_RESET_PHONES` (absent = off) |
| `activities.ts` / `auditLogs.ts` / `dashboard.ts` / `webhooks.ts` / `webhookTrigger.ts` | Timeline / audit / dashboard / webhook CRUD + firing action |
| `lib/auth.ts` / `permissions.ts` / `batchGet.ts` / `fileRefs.ts` | `requireAuth()`, `requirePermission()` / defaults / batch get / `isStorageShared`, `deleteBlobIfUnreferenced` |
| `authHelpers.ts` / `nodeActions.ts` / `forms.ts` / `formSubmissions.ts` | Auth-table ops / Node actions (API key hash, webhooks, invite) / form builder / submissions |
`const userMember = await requirePermission(ctx, args.organizationId, "leads", "edit_own");` (from `./lib/auth`; admin-only e.g. `"team", "manage"`).
`resolvePermissions(role, explicitPermissions?)` falls back to role defaults. Types and `DEFAULT_PERMISSIONS`: `lib/permissions.ts`.
Org-owned tables start their indexes with `organizationId` (`by_organization…`); child tables index by the parent (`stages.by_board`, `messages.by_conversation…`). `convex/schema.ts` is the source of truth; the ones most used:
- `auditLogs`: `by_organization_and_created`, `by_entity`, and `by_organization_and_{entity_type,action,severity,actor}_and_created`
- `activities`: `by_lead_and_created`, `by_organization_and_created`; `apiKeys`: `by_key_hash_and_active`

## Detalhe movido das regras (.claude/rules/backend-invariants.md)

Linhas movidas literalmente ao enxugar o arquivo de origem (identificadores que não existiam em outro lugar do corpus).

- Every public function starts with `requireAuth(ctx, organizationId)` or `requirePermission(ctx, organizationId, category, level)` (`convex/lib/auth.ts`); both resolve the membership through `getActiveMembership`, so removed members (`removedAt` / legacy `status:"inactive"`) never authenticate. API keys follow the same path (`apiKeys.getByKeyHash`).
| Handoff acceptance (button, Telegram, Copilot, reply) | `acceptHandoffCore` (`convex/handoffs.ts`) only; reply hooks (`sendMessage`, `forwardMessage` via `applyOutboundMessageSideEffects({humanReply:true})`, `internalReceiveDeviceMessage`) go through `maybeAcceptHandoffOnReply` (`convex/lib/handoffOnReply.ts`, env `HANDOFF_ACCEPT_ON_REPLY` read before any query); automation never passes `humanReply` | `handoffOnReply.test.ts` |
| Dashboard rollup (`metricsDaily`) | `bumpMetric`/`replaceMetricsDay` (`convex/lib/metricsRollup.ts`, env `METRICS_ROLLUP`); callers only through the hooks in `convex/lib/metricsHooks.ts` (`.claude/rules/dashboard.md`) | `metricsRollupPort.test.ts` |
| Phone normalization | `normalizeCampaignPhone(raw, defaultCountry)` + `phoneLookupCandidates` (`convex/lib/phone.ts`); org default via `resolveDefaultCountry` (`convex/lib/orgPhone.ts`) | `lib/phone.test.ts` |
| Bridge number check | `convex/lib/bridgeNumberCheck.ts` (Nova conversa, campanhas, self-heal do dispatch, boas-vindas, "Tentar novamente", ops) | — |
| Bridge send errors | `convex/lib/bridgeSendError.ts` (`classifyBridgeSendError`, retry plan); veredito único `whatsapp.internalDecideBridgeFailure` | `lib/bridgeSendError.test.ts` |
| Outbound message dispatch (any channel) | `scheduleOutboundDispatch` (`convex/lib/outboundDispatch.ts`) branches by `conversation.channel`; callers keep their own business guards (`!isInternal`) | `outboundDispatchPort.test.ts` fails on `scheduleWhatsappDispatch(` or `internal.whatsapp.internalDispatchMessage` outside the port |
| Contact lookup by phone | `findContactsByPhoneCandidates` (`convex/lib/inboundRouting.ts`); only callers holding the REAL channel JID pass `phoneIsChannelJid` | `phoneDedupe.test.ts` |
| Onboarding funnel | `applyFunnelTemplate` (`convex/onboarding.ts`) for the setup wizard; boards with stages created by the UI/wizard go through `createBoardWithStagesCore` (`convex/lib/boardOps.ts`; direct inserts in `createBoard`, `organizations.ts`, `copilot.ts`, `demoSim.ts` and legacy remain). Never delete a board with leads or touch `leadSources` there; step status is derived (`lib/onboardingStatus.ts`), `onboardingMeta.steps` only holds what is not derivable | `onboardingV2.test.ts` |
- Pure logic lives in `convex/lib/*.ts` (no `ctx`), tested directly; `convex/<module>.ts` holds thin registered functions. `Date.now()` only in actions/mutations.
- `conversation.leadId` is OPTIONAL (groups); read leads via `getLeadRef` (`convex/lib/leadRef.ts`), never raw `ctx.db.get(conversation.leadId)`.
- Untrusted text (customer messages, image descriptions, follow-up notes, form input) enters prompts only inside the envelope from `convex/lib/promptEnvelope.ts` and is sanitized before persistence (`convex/lib/followUpNote.ts`, `escape` in e-mail templates).
- Hot documents: do not grow arrays on `conversations`/`groupChats` docs; use side tables (`groupParticipants`, `groupTimeline`) and the helpers in `convex/lib/groupParticipantsStore.ts`. Denormalized list previews (`lastMessage*` on `conversations`) must be kept in sync by the writer.
## Convex pitfalls (adopted from the official `convex-expert` agent, 22/10/2026)

## Detalhe movido das regras (tests.md)

Texto literal retirado de `.claude/rules/tests.md` ao enxugar a regra (a regra mantém só o imperativo).

### Running
- Whole suite: `npm run test` (`vitest run`, ≈979 test files, ≈17.4k tests, ≈5 min locally, ~11 min in CI). One file: `npx vitest run convex/x.test.ts`. Add `-t "name"` for one case.
- `vitest.config.mts`: environment `edge-runtime`, `convex-test` inlined, includes `convex/**/*.test.ts` and `src/**/*.test.ts`. Do not add files outside those globs.
- CI runs the same suite; it must not depend on `.env.local` or a real deployment.

### Bootstrapping a convex-test test
- Header `/// <reference types="vite/client" />`, then `import { convexTest, TestConvex } from "convex-test"`, `schema from "./schema"`, and `const modules = import.meta.glob("./**/!(*.*.*)*.*s");`.
- There is no shared helper: each file defines its own `seed(t)` inside `t.run(async ctx => ...)`. Insert `organizations`, then per member a `users` row plus a `teamMembers` row (`organizationId`, `userId`, `name`, `role`, `type`, `status:"active"`, timestamps), then boards/stages as needed. Template: `convex/leadDelete.test.ts`.
- Act as a user with `t.withIdentity({ subject: "<userId>|s1" })`. Internal functions are called with `t.mutation(internal.x.y, ...)` without identity.
- Fake timers in `beforeEach` (`vi.useFakeTimers()`), `vi.useRealTimers()` in `afterEach`; create `t = convexTest(schema, modules)` per test.
- Pure functions (`convex/lib/*.ts`, `src/lib/*.ts`) need no convex-test: plain `describe`/`it`, sibling `*.test.ts` (example `src/lib/contactName.test.ts`). Files that read source from disk start with `// @vitest-environment node`.

### Scheduled functions
- Drain with `await t.finishAllScheduledFunctions(vi.runAllTimers)` under fake timers. Never interleave `finishInProgressScheduledFunctions` with `t.run`.
- To assert scheduling without running jobs, read `_scheduled_functions` via `ctx.db.system`. If jobs would fire after the test ("Write outside of transaction"), end with `cancelPendingJobs(t)`: cancel every `pending` job in `t.run`, then `await t.finishInProgressScheduledFunctions()` (pattern in `convex/bridgeSessionEvents.test.ts`).
- Webhook-scheduling assertions need an ACTIVE webhook seeded in the org (`webhooks` row with `events:["*"]`, `isActive:true`); without it `scheduleWebhookEvent` schedules nothing (see `convex/leadStageMove.test.ts`).

### E-mail
- The Resend component is NOT registered in tests, so `sendTransactionalEmail` always returns `false`. `toBe(false)` proves nothing for an opt-out. Prove it with `vi.spyOn(console, "error")` and a valid address: the "falha ao enfileirar" log appears only when the send was attempted (`convex/alertEmails.test.ts`). Always `mockRestore()` in `finally`.

### Gotchas
- The backend project has `testTimeout: 30_000` (`vitest.config.mts`): the first `convexTest` of a file loads every module and exceeds 5 s under load, and a timed-out test keeps running and breaks the next one ("previous transaction was still open"). Never use `retry`/`skip` for that; a truly heavy test sets its own larger timeout.
- `convex-test` does not validate `returns`; the real runtime rejects extra fields in a `v.object`. For any return validator that enumerates keys (modules, permissions), add a pure test comparing validator keys to the source of truth (example `convex/modulesValidatorsParity.test.ts`).

### Do not change
- `convex/groupMediaPolicy.test.ts` "fetch do sob demanda tem timeout menor que a trava" keeps `{ retry: 2 }` and its timings; it is load-sensitive.
- Fixtures must be short and obviously fake (`sk-test-...`, `fake-hmac-secret-...`); `secretScan` fails the build on real-looking tokens. Bridge fixtures in `convex/__fixtures__/` are real or marked synthetic in the JSON; keep that marking.

### Build-guard tests (read source, fail the build when a rule is broken)
- `secretScan`: no real-looking secret in any tracked file.
- `customerNamesScan`: no real customer org/person name in tracked files (SHA-256 digests only; add a term with `scripts/customer-term-hash.mjs`).
- `anonymousLogin`: `Anonymous` provider / `signIn("anonymous"` must not return.
- `seedSecurity`: `seed.ts` exports only internal functions.
- `routerPermissions`: every REST route has a `ROUTE_PERMISSIONS` entry and a permission gate (fail-closed).
- `webhookDispatchPort`: webhooks scheduled only through `lib/webhookDispatch`.
- `leadStageMovePort`: `leads.stageId` changes only inside `lib/leadStageMove` (exceptions listed in the test with a reason).
- `leadAssignPort`: `leads.assignedTo` of an existing lead changes only inside `lib/leadAssign`; a lead born assigned calls `recordInitialAssignment` after the insert (exceptions listed in the test with a reason).
- `metricsRollupPort`: `metricsDaily` is written only inside `lib/metricsRollup.ts` (exceptions listed in the test with a reason).
- `schedulingPort`: `schedAppointments`/`schedAllocations` are written only inside `lib/schedBookingOps.ts` (exceptions listed in the test with a reason).
- `llmOutputGuardWiring`: attendant, group posts and group agent import `detectLeakedModelMarkup`.
- `agentToolSecurity`: AI tools never expose denylisted functions, secret-like result fields or injected scope params.
- `agentTextsPort`: agent `systemPrompt`/`knowledge` accessed only through the texts store.
- `storageUsage`: `files` rows are inserted only through `lib/storageUsage.ts` (keeps the quota counter right).
- `bridgeIngress` also reads `bridge.ts`/`whatsapp.ts` source to pin ingest wiring.
- `exportSecurity`: backups never carry secrets. `emailConfig`: real sending is the default, sandbox is opt-in.
- `openapiSpec`: served OpenAPI text parses as JSON. `claudeMdNoLoss`: no identifier from the baseline CLAUDE.md disappears from the docs.
- When you add a port or invariant, add a guard in the same style instead of relying on review.
History: `docs/architecture/`

## Texto original de `convex/CLAUDE.md` antes do enxugamento (18/12/2026)

Linhas que saíram ou foram encurtadas na regra carregada automaticamente; valem como detalhe e justificativa.


### CLAUDE.md — Convex Backend

Deployments, commands and ops rules: root `CLAUDE.md` + `docs/architecture/ops-dev-prod.md`. Per-area decisions and history: `docs/architecture/README.md`.

### File Layout

| `schema.ts` | All table definitions, indexes, validators |
| `auth.ts` / `auth.config.ts` | Auth providers (Password only; `Anonymous` removed in v0.68.1); `convex.config.ts` registers components (Resend) |
| `crons.ts` | Scheduled jobs (reminders, recurring tasks, digests, group posts, export cleanup, channel health, AI follow-ups watchdog, AI queue watchdog) |
| `http.ts` / `router.ts` | Route wiring / REST `/api/v1/*`, API-key auth, RBAC on every route via `ROUTE_PERMISSIONS` + `requireRoutePermission` (fail-closed) |
| `leads.ts` / `contacts.ts` | Lead CRUD, stage moves (via `lib/leadStageMove.ts`), assignment, qualification / Contact CRUD |
| `conversations.ts` | Multi-channel conversations + messages, search, archiving, labels, presence, ingest (`internalReceive*`) |
| `transcription.ts` / `vision.ts` | Voice-note transcription (Whisper local + Groq for long audio and inbound customer audio with the attendant active when `GROQ_API_KEY` is set and the org has AI+LGPD; routing `planTranscriptionRoute`, budget/alerts in `transcriptionRouting.ts`) / image description pass (once per image: `messages.imageDescription` + `metadata.vision`) |
| `quickReplies.ts` / `scheduledMessages.ts` | "/" shortcuts in the composer / scheduled sends via `ctx.scheduler.runAt` |
| `channelConfigs.ts` | Per-org WhatsApp channels (meta\|bridge), encrypted creds, health checks, provisioning, number exclusivity (`claimBridgePhone`) |
| `whatsapp.ts` | Meta ingress (`/webhooks/whatsapp`) + outbound dispatch by provider; pacing-aware retry; channel freeze on 131048 |
| `bridge.ts` | Bridge ingress (`POST /webhooks/bridge`, HMAC via `WA_BRIDGE_HMAC_SECRET`); `fromMe` → `internalReceiveDeviceMessage`; device history actions |
| `lib/bridgeParse.ts` / `bridgeSend.ts` / `bridgeMedia.ts` | Pure wuzapi adapters: parser+HMAC, send, media (`sanitizeBridgeMediaMeta`, `stripMediaKeyMaterial`) |
| `lib/bridgeSession.ts` / `bridgeHistory.ts` | QR/status/provisioning/logout, `BRIDGE_WEBHOOK_EVENTS` (single event list) / pure `data_json` history adapter |
| `handoffs.ts` | AI→human handoffs; single creation path `createHandoffCore`; accept = take over, reject = back to AI, `canceled` via `returnToAi` |
| `attendant.ts` | AI attendant: `aiReplyQueue`, eligibility, OCC lock, transactional commits, runtime, simulator, drafts, coaching, `getConversationAiState` |
| `lib/followUpSettings.ts` / `agentSchedule.ts` / `followUpNote.ts` | Pure: `resolveFollowUpSettings` / `isWithinSchedule`, `followUpWindow` / `sanitizeFollowUpNote` |
| `lib/outboundDispatch.ts` | Single outbound port `scheduleOutboundDispatch` (picks the dispatcher by `conversation.channel`); FIRST runs the translation diversion `maybeDivertOutboundForTranslation` (before the channel branch); build guards `outboundDispatchPort.test.ts` + `translationPort.test.ts` |
| `translation.ts` | Automatic translation (optional module `translation`): inbound/display/draft/outbound actions scheduled only by `lib/translationOps.ts`, `translateMessage`/`retryOutbound`/`sendUntranslated`/`setConversationLanguage`/`preview`, settings (`getSettings`/`getInboxSettings`/`updateSettings`), `pingProviders` ("Testar conexão"), ops `internalDetectProbe`; see `docs/architecture/translation.md` |
| `copilot.ts` / `copilotHttp.ts` | Copilot threads + tool executors (destructive → `pendingActions`) / SSE `POST /api/copilot/stream` with tool_calls loop |
| `telegram.ts` (F1) | `internalDeliverNotification` (fan-out de `createNotification`), callbacks/prompts via `lib/telegramActions.ts` (única porta para o domínio, `authorizeTelegramActor` antes de cada core; guard `telegramActionsPort.test.ts`), `internalFlushRelayBuffer` (relay 20 s → `new_message`), `internalRelayAiReply` (conversa em foco), `updateOrgTelegramSettings`; cartões puros em `lib/telegramNotifications.ts`, contexto em `lib/telegramContext.ts`, ganchos do pipeline só em `lib/telegramRelay.ts` |
| `telegramHttp.ts` | `POST /webhooks/telegram/platform`: `X-Telegram-Bot-Api-Secret-Token` (`safeEqual`) → 401, senão 200 (500 só se a mutation de ingestão falhar e nada for gravado); ack de `callback_query` no corpo |
| `opsTelegram.ts` | Ops do bot (`dryRun` default true): `internalTelegramGetMe`, `internalTelegramWebhookInfo`, `internalTelegramSetWebhook` (URL fixa do deployment), `internalTelegramDeleteWebhook`, `internalTelegramSetCommands`, `internalTelegramHealth` |
| `aiSettings.ts` | Org AI config: activation + LGPD ack, profile/mode, models/ZDR, `setProductRouting`, `internalSetFollowUpMode`, metrics |
| `agentEvals.ts` | Golden conversations + replay; `CURATED_GOLDENS` installed by `internalSeedCuratedGoldens` |
| `lib/agentRoutes.ts` / `agentPersonas.ts` | LLM route resolution (platform chain or BYO + `strictZdr`; `effectivePlatformOrder`) / industry personas |
| `lib/promptEnvelope.ts` / `outboundSideEffects.ts` / `llm/` | `<crm_data untrusted>` envelope / outbound side effects shared by conversations+attendant / pure LLM layer |
| `boards.ts` / `organizations.ts` / `teamMembers.ts` / `calendar.ts` | Kanban boards+stages / org CRUD + settings / human+AI members / calendar events |
| `lib/schedConstants.ts` / `schedSettingsDefaults.ts` | Agenda v2 (module `scheduling`, `sched*` tables): engine constants / `resolveSchedSettings` defaults (`docs/architecture/agenda.md`) |
| `tasks.ts` | Task CRUD (projects, labels, `assigneeIds`, subtasks, `blockedBy`); writers call `syncFollowUpForTask`; `internal*` variants serve REST/MCP |
| `taskComments.ts` / `taskProjects.ts` / `taskLabels.ts` / `lib/taskOps.ts` | Comments / projects + columns / labels / shared cores `applyTaskCompletion`, `addTaskCommentCore` |
| `email.ts` | Resend; single exit `sendTransactionalEmail` (never throws), `dispatchNotification` (gates), `handleEmailEvent` (suppression), digest |
| `authEmails.ts` / `authEmailTemplates.ts` / `passwordReset.ts` | Reset-code + welcome emails (outside `notificationPreferences`) / templates / OTP provider |
| `emailTemplates.ts` / `lib/emailAddress.ts` / `lib/appUrl.ts` | PT-BR templates (`buildTemplate` fail-closed) / `isDeliverableEmail` / `appUrl()` single link source |
| `exports.ts` / `imports.ts` / `importRun.ts` | Export jobs (CSV, `hnbcrm-backup` v1) / import wizard (`importJobBatches` rollback) / import actions |
| `onboarding.ts` / `onboardingSeed.ts` / `seed.ts` | Onboarding wizard + checklist / dev seed (`seed:seedMockData` is internal) |
| `onboardingSessions.ts` | Conversational onboarding session + Rascunho de Operação (`lib/onboardingDraft*.ts`); applied only by the user click (`applyOnboardingDraft` → `lib/onboardingApply.ts`) |
| `lib/oggOpus.ts` | Pure Ogg/Opus reader for voice notes sent through the bridge: `readOggOpus` (duration from the last granule minus pre-skip, 64-bar waveform sketch from packet sizes) and `repairOggOpusTimeline` (rewrites page granules + CRC; the converter returns an invalid first-page granule for browser recordings and WhatsApp will not play it). Called by the dispatch in `whatsapp.ts` on every voice-note ogg; test bytes come from `lib/oggOpus.testkit.ts` |
| `onboardingBudget.ts` | Onboarding v2 (P2.4) cost/abuse limits: `internalReserveOnboardingSpend` (before each LLM call: org read-only/`spendCap`, global daily cut, session and trial-org budgets, rate limit user/org/IP) and `internalRecordOnboardingSpend` (after: `agentRuns` `kind:"onboarding"` + `aiUsageMonthly` via `recordRunUsage`, session `spentUsdMicros`, `onboardingSpendDaily`); pure rules/envs in `lib/onboardingBudget.ts`, model envs in `lib/onboardingModels.ts` (`getOnboardingModel`); the simulator (`attendant.simulateAttendant`) also needs `orgAiActive` + spend gate and is metered (`kind:"simulator"`) |
| `opsMigration.ts` | Dev/prod split and post-restore ops (bridge webhooks, HMAC, disarm channels, re-arm scheduled), all `dryRun` default true |

### Auth Pattern (copy this for every public function)

## Auth Pattern (copy this for every public function)
import { requireAuth } from "./lib/auth";
// In any public query/mutation with organizationId arg:
// For entity-based auth (org comes from the entity, not args):
const userMember = await requireAuth(ctx, entity.organizationId);
`getAuthUserId` is used directly only in functions without org context (e.g. `getUserOrganizations`).

### Permissions Pattern

Categories: `leads`, `contacts`, `inbox`, `tasks`, `reports`, `team`, `settings`, `auditLogs`, `apiKeys`, `campaigns`. Levels are hierarchical;

### Mutation Side Effects Checklist

## Mutation Side Effects Checklist
Every mutation that creates/updates/deletes an entity:
1. **Activity log** — `ctx.db.insert("activities", { organizationId, leadId, type, actorId, actorType, content, metadata, createdAt })`
2. **Audit log** — `ctx.db.insert("auditLogs", { organizationId, entityType, entityId, action, actorId, actorType, changes: { before, after }, description: buildAuditDescription({...}), severity, createdAt })`
3. **Webhook** — `await scheduleWebhookEvent(ctx, { organizationId, event: "entity.action", payload })` (`lib/webhookDispatch.ts`; never schedule the action directly)
4. **Email** — `ctx.scheduler.runAfter(0, internal.email.dispatchNotification, { organizationId, recipientMemberId, eventType, templateData })`

### HTTP API Pattern (router.ts)

## HTTP API Pattern (router.ts)

### Rules

General Convex rules (validators, no `.filter()`, no `Date.now()` in queries, only `internal.*` scheduled, `"use node"`): root `CLAUDE.md` and
`.claude/rules/convex-official.md`. Specific to `convex/`: shared cores go in `lib/` (a cycle between modules breaks the build); user-facing errors are
`ConvexError` with PT-BR text; build tests guard the invariants (`routerPermissions.test.ts`, `agentToolSecurity.test.ts`, `webhookDispatchPort.test.ts`).

## Texto original de `.claude/rules/backend-invariants.md` antes do enxugamento (18/12/2026)

Linhas que saíram ou foram encurtadas na regra carregada automaticamente; valem como detalhe e justificativa.


### HNBCRM backend invariants (convex/)

Project-specific rules that change how code must be written. Official Convex rules: `convex-official.md`. Why each rule exists (measured incidents, decisions): `docs/architecture/<area>.md` — read the area file before a non-trivial change.

### Auth and tenancy

- Detail queries return `null` for non-members instead of throwing (the frontend relies on it for cross-org deep links).
- Any assignment (lead, task, handoff, event) goes through `assertAssignableMember`; a removed member never receives a NEW assignment.
- Critical doors call `requireAccountWithEmail(ctx, userId?)`: `createOrganization`, `channelConfigs.internalRequireSettingsManage`, `apiKeys.verifyAdmin`, `teamMembers.internalPrepareInvite`, AI toggles/acks, the public wrapper `campaigns.launchCampaign` (never the shared `launchCampaignHandler`, which REST calls with `actorMemberId`).
- `createTeamMember` creates AI members only; humans only via `inviteHumanMember`. Never re-add e-mail auto-linking in `afterUserCreatedOrUpdated`.
- Multi-tenant defense in every notification/e-mail: `dispatchNotification` refuses members of another org and members without `userId`.

### Side effects, events, audit

- Mutations that change business state write `activities` + `auditLogs` (severity `high` for security-relevant acts: acks, purges, exports, autopilot) and emit webhooks ONLY via `scheduleWebhookEvent(ctx, {organizationId, event, payload})`. The gate only schedules when the org has an active webhook for the event or `"*"`; tests asserting a schedule must seed one.
- Ops functions never write activity/audit per row — one audit per job transition (import/export pattern).
- Audit snapshots flatten `_id` to `id` (Convex rejects underscore field names). Long texts in audit go through `convex/lib/auditText.ts` (50k cap + sha marker).

### Single ports — extend them, never bypass

## Single ports — extend them, never bypass
| Concern | Port | Build guard |
| Lead stage change (any actor) | `moveLeadToStageCore` (`convex/lib/leadStageMove.ts`), emits `lead.won`/`lead.lost` once | `leadStageMovePort.test.ts` fails on `patch(…{stageId})` outside the core |
| Lead assignment (any actor) | `assignLeadCore` (`convex/lib/leadAssign.ts`): audit `assign`, activity, previous owner's notices resolved, `lead.assigned` once with `via`; the caller checks permission, wallet and agent × person first | `leadAssignPort.test.ts` |
| Handoff creation (human, keyword, tool, failure, bot, budget) | `createHandoffCore` (`convex/handoffs.ts`); `handoffs.origin` values `bot_suspect`/`ai_budget` are refused by the public validator | — |
| Platform super-admin (`/admin`, cross-org) | `requirePlatformAdmin(ctx)` (`convex/lib/platformAdmin.ts`: env `PLATFORM_ADMIN_EMAILS` + `emailVerificationTime`, fail-closed) as the FIRST handler statement of every public function in `convex/platform*.ts`/`supportAdmin*.ts` (exempt: `platformAdmin.me`, `platformPresence.heartbeat`); `emailVerificationTime` written only by the 6-digit code flow, never by an op; admin writes audited by `logPlatformAdminAction` in `platformAdminAudit` (`docs/architecture/platform-admin.md`) | `platformAdminPort.test.ts` |
| Outbound e-mail | `sendTransactionalEmail` (`convex/email.ts`): validates address, checks `emailSuppressions`, never throws, returns boolean | `emailConfig.test.ts` |
| Blob deletion | `convex/lib/fileRefs.ts` (delete storage only when no other `files` row shares the `storageId`) | — |
| Group sends | `assertGroupConversationSendable` + `resolveGroupMentions` (`convex/lib/groupGuard.ts`) | — |
| Lead hard delete | `hardDeleteLead` (`convex/lib/leadCascade.ts`): snapshot in audit, batched cascade job; `redactPersonalData:true` (private contacts) = no snapshot, fixed `lead.deleted` title | `leadDelete.test.ts` |
| Private contacts (`privateContacts`, `ignoredChats`) | Writes of `ignoredChats` and `channelConfigs.ignoredCount` only in `convex/lib/ignoredChatsOps.ts` (+ `opsIgnoredChats.ts`); reads only via `convex/lib/ignoredChatsDb.ts` (both 9th-digit spellings, zero reads when `ignoredCount` is 0). Never a name or full phone in audit, activities, notifications, logs or scheduler args of the feature (last 4 via `maskPhoneLast4`). A NEW ingest path (contact/lead/conversation/message from a phone) must pass the gate before creating anything (`lib/ignoredChatsGate.ts`) and a new send path must end in the WhatsApp dispatch | `ignoredChatsWritePort.test.ts`, `ignoredChatsGatePort.test.ts` |
| Follow-up terminal states | `resolveFollowUpOutcome` (`convex/lib/followUpOps.ts`) | `attendantFollowUp.test.ts` |
| "Sem WhatsApp" marker / manual-send ack | `convex/lib/whatsappCheck.ts` (`contacts.whatsappCheck`; gate dos automáticos no `dispatchMessage`; `assertManualSendAllowed` nos envios humanos) | `bridgeNumberSelfHeal.test.ts` |
| Webhook scheduling | `scheduleWebhookEvent` (`convex/lib/webhookDispatch.ts`) | `webhookDispatchPort.test.ts` |
| Channel transport | `configTransport(config)` (`convex/lib/channelTransport.ts`) decides by `channel` BEFORE `provider`; `configProvider()` is WhatsApp-only and throws for other channels | `channelTransport.test.ts` |
| Plan / entitlements | Read: `resolveEntitlements`/`loadEntitlements` (`convex/lib/entitlements.ts`; no `billing`/`legacy` = no gate). Write: `applySubscriptionChange`/`setBillingStatus`/`initialOrgBilling` (`convex/lib/entitlementsOps.ts`). Metering: `recordAttendance` (`lib/attendanceLedger.ts`) from the two attendant commits, `bumpCampaignSends` (`lib/usageMeter.ts`). Never gate invites or exports; never switch off what a paying org already has on ("avisar, não travar") | `entitlementsPort.test.ts` |
| Third-party URL fetch (agenda, flyer, onboarding) | `safeFetch` (`convex/lib/safeFetchNode.ts`, "use node"; pure core `convex/lib/safeFetch.ts`): https only, every DNS IP validated, connect on the validated IP, redirects revalidated; PDF text only via `extractPdfText` (worker + memory watchdog, fails closed) | `safeFetchPort.test.ts` |

### Ops functions (`convex/ops*.ts`, `internal*` everywhere)

## Ops functions (`convex/ops*.ts`, `internal*` everywhere)
- `internalMutation`/`internalAction`/`internalQuery`, args include `dryRun` (default **true**) and `cursor`/`pageSize`; dry run returns the plan, real run re-schedules itself by cursor (~150–200 writes per execution). Prod ops are run with `npx convex run --prod` after a dry run.
- Never log full phone numbers, e-mails or secrets from ops; mask digit runs (`maskDigitRuns`).
- Backfills are idempotent and additive; schema changes stay additive (DEV and PROD must accept the same documents). Legacy fields stay in the schema as `v.optional` until a migration removes the data.

### Module structure

- `v.union` string literals used in several tables (`actorType`, `origin`, notification types, `AI_STATE_REASON_CODES`) have paired lists in `convex/lib/*` and the frontend; a parity test fails when one side is missing — add to both.

### REST / MCP (`convex/router.ts`, `mcp-server/`)

## REST / MCP (`convex/router.ts`, `mcp-server/`)
- New route = entry in `ROUTE_PERMISSIONS` ("METHOD /path" → category+level mirroring the app function) + `requireRoutePermission` right after `authenticateApiKey`; flat paths only (`/campaigns/get?campaignId=`; no `:id`). `routerPermissions.test.ts` enforces completeness.
- REST handlers call `internal*` wrappers that take `actorMemberId` (no `ctx.auth`); user errors are `ConvexError` → 400, opt-out → 409 `{optOut:true}`.
- Rate limit per key 300 req/min (`apiKeys.updateLastUsed`). OpenAPI served at `/api/v1/openapi.json` must stay valid JSON (`openapiSpec.test.ts`).

### E-mail and notifications

## E-mail and notifications
- In-app notification type + preference flag are paired; e-mail only for types with a template (`buildTemplate` is fail-closed). Broadcast handoff e-mails are throttled per org (15 min).
- Bell text (`title`/`body`) only from `notificationCopy` (`convex/lib/notificationCopy.ts`: org timezone, grapheme cuts, no phone/e-mail); a new notification type needs schema + `PREFERENCE_FLAG` + `notificationCopy` + front `TYPE_ICON` + Telegram decision (`notificationTypesParity.test.ts`). Grouping is `createNotification({coalesce})`; a patch only goes to Telegram/push with `telegramOnPatch` (one send per caller window); `group_mention` additionally sets `pushOnlyAfterRenotifyWindow` (every mention reaches Telegram, but the patch push only leaves after the 5 min renotify window) and `pushRenotifyAt` advances only when a push is really scheduled. Preference writes go through `patchMemberPrefs` (app, `resume`, REST/MCP); `getMemberPreferences` needs `team:manage`. Replying to the customer resolves the sender's own `new_message`/`conversation_transferred` (`resolveRepliedNotifications`).
- Only ONE `.paginate()` per Convex function (the server rejects a second; convex-test does not catch it): loop with `take`/cursor instead.
- Public functions stay compatible with the previous client (PWA tabs and installed apps keep old bundles): new args are optional; never remove or rename a public function in the same deploy where the front stops using it.
- `emailSuppressions` is deployment-wide on purpose. `RESEND_TEST_MODE="true"` is the only value that enables sandbox; default is real sending.

### Scheduling and crons

- Scheduled jobs carry an anti-zombie token (`tickToken`, `schedulerFnId`) and are canceled through one function before the pointer is cleared (`cancelArmedFollowUp` pattern). Watchdog crons rescue lost jobs; never rely on a single `runAt`.
- After a Convex backup restore, re-arm: `internalRearmScheduledMessages`, `internalRearmGroupPosts`, `internalRedispatchStuckOutbound`, `copilot:internalExpireStalePendingActions` (closes only proposals already past `expiresAt`: run it again 30 minutes later).

### Convex pitfalls (adopted from the official `convex-expert` agent, 22/10/2026)

- Numeric args that become deltas need bounds and must reject `NaN`/`Infinity`/negatives; fixed sets are `v.union(v.literal(…))`. Every client-supplied index range or `limit`/`from`/`to` has a floor AND a ceiling; REST params via `Number(...)` get `Math.min` + integer check (`convex/router.ts`).
- Mutations reachable over HTTP with real effects are idempotent by `requestId`/`idempotencyKey` (campaign send, start conversation, MCP writes) — never "toggle by presence".
- `v.id(...)` built from a REST path/query: catch `ArgumentValidationError` and answer 400/404, not 500.
- Never `ctx.runQuery`/`ctx.runMutation` inside a `query`; extract a helper. `.take(n)` followed by a JS filter silently drops valid rows — filter through the index.
- Exports named with JS reserved words (`delete`, `new`) and Node builtins outside `"use node"` break the bundle (use Web Crypto, as `convex/lib/auditText.ts` does).
- Required-field deadlock: a new REQUIRED field on a populated table fails the push and blocks ALL deploys, including the backfill mutation — widen (optional) → migrate → narrow.
- "By id" mutations verify ownership of the DOCUMENT and, when writing a FK (`boardId`, `projectId`, `stageId`), of the PARENT: both `organizationId`s must equal the membership's.
- When rewriting a file, preserve every export (diff the export list before/after).
- Convex Auth envs (`JWT_PRIVATE_KEY`, `JWKS`, `SITE_URL`) are per deployment; multiline PEM via `"$(cat key.pem)"` — pasted by hand it loses newlines silently.
- Limits per transaction: 32,000 documents scanned, 16 MiB read, 4,096 index ranges (each `db.get`/`db.query`), 16,000 documents written, 1 MiB per document, 8 MiB payload, ~1 s query CPU, 10 min action. "Too many reads/writes" means a missing index or a `collect()` on a growing table.

### Tradução automática (v0.80, `docs/architecture/translation.md`)

## Tradução automática (v0.80, `docs/architecture/translation.md`)
- Só `lib/translationOps.ts` agenda `internal.translation.*`; saída traduzida só pelo desvio `maybeDivertOutboundForTranslation`, chamado no início de `scheduleOutboundDispatch`/`internalApplyOutbound` (antes do ramo por canal). Saída com tradução `pending`/`failed` (inclusive `long_text`) fica retida: nunca sai em pt-BR sozinha. Nota interna, grupos e campanhas não passam por ele.
- `messages.content` é SEMPRE o texto de fio; a versão da equipe vive em `translatedText` e o rastro (sem texto) em `metadata.translation`. Campos do insert saem de `translationInsertFieldsFor` (módulo desligado, grupo ou nota interna ignoram `language`/`translation` sem escrever nem lançar erro).
- Inbound numa conversa sem idioma estrangeiro (nem `candidateLang`) que a detecção local dá como a língua da equipe não agenda job nem grava nada; não reintroduza `skipped` por mensagem nesse caso (I/O e reexecução do thread).
- Placeholders por provedor (`lib/translationText.ts`): LibreTranslate usa `protectText(…, "libre")`/`restoreText(…, "libre")` (`{n}`, `XEMOnX`, emoji de borda sai e volta colado); o LLM fica em `⟦U1⟧`. Nunca mande `⟦` nem emoji cru ao LibreTranslate (o modelo pt→en corta o texto) e não "conserte" os formatos: cada um vem de medição.
- Na tradução, a IA roda com o raciocínio desligado (`withoutReasoning`) e com a folga `TRANSLATION_TOKEN_HEADROOM` no teto; resposta cortada repete no teto máximo. No `libre`, só a hora 13–23 com `h` é reescrita como `HH:MM`: não tokenize horário (o modelo perde o sentido da frase).
- Ações de saída (`retryOutbound`, `sendUntranslated`, `setConversationLanguage`) exigem `inbox:reply`; `LIBRETRANSLATE_URL` é só `https://` (`http://` apenas localhost); o texto nunca vai para log, erro nem `agentRuns`.

### Carteira por responsável (módulo `memberScope`, `docs/architecture/security.md`)

## Carteira por responsável (módulo `memberScope`, `docs/architecture/security.md`)
- Toda função registrada que lê ou age em `conversations`, `messages`, `conversationRuntime`, salas de grupo, publicações em grupo ou em tabelas derivadas da conversa (repasses, follow-ups, agendadas, fila da IA) em nome de um membro passa pela porta `convex/lib/memberScopeDb.ts` (`loadMemberScope` + `canAccess*`/`assert*`/`filterVisible*`/`listScoped*`; grupos: `authorizeGroupsScoped`/`authorizeGroupPost` em `lib/groupAuth.ts`). Guard: `convex/memberScopePort.test.ts` (função nova = chamar a porta ou entrar em `EXEMPT` com o motivo).
- Fail-closed para o restrito; zero mudança para quem vê tudo: carregue o escopo ANTES de ler algo a mais e só leia o extra quando `!scope.all`. Queries devolvem `null`/lista vazia; mutations lançam o mesmo "não encontrada" do registro de outra org.
- Lista do restrito sai de índice (`listScopedConversations`), nunca de filtro depois de `take(n)`. `filterVisibleConversations` só sobre conjuntos completos (todas as conversas de um lead).
- Escritas que mudam quem está numa carteira (`conversations.assignedTo`, `channelConfigs.ownerMemberIds`, `leads.assignedTo`) também passam pela porta: o restrito não se atribui o que não vê.
- Interna servida pela REST/MCP, Telegram ou Copiloto recebe o ator (`actorMemberId`) e resolve a carteira com `restActorScope` (`convex/lib/memberScopeRest.ts`); rota nova em `router.ts` passa o `teamMemberId` da chave. Sem ator = chamada de sistema (vê a org): nunca omita o ator numa leitura feita em nome de um membro.
- Aviso só nasce por `createNotification`, e com o id do registro de que fala (conversa, repasse, tarefa, sala, número, `data.leadId`): é por ele que o aviso é cortado para o membro restrito. E-mail ou Telegram direto para membro, fora desse funil, precisa do corte no chamador.
