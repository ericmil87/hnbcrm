# CLAUDE.md — Convex Backend

Deployments, commands, ops: root `CLAUDE.md` + `docs/architecture/ops-dev-prod.md`. Invariants and single ports: `.claude/rules/backend-invariants.md`. Generic Convex rules: `.claude/rules/convex-official.md`. Per-module detail (the old file-by-file table, key indexes): sections "Detalhe movido das regras (convex/CLAUDE.md)" at the end of the area files below and `docs/architecture/backend-core.md`; `schema.ts` shows the indexes.

## Where things live (when the name does not say it)
- `schema.ts` is the source of truth for tables and indexes (`by_organization…` first; child tables index by parent). `auth.ts` = Password provider only (never add `Anonymous`); `convex.config.ts` registers components; `crons.ts` all scheduled jobs; `http.ts` wires routes, `router.ts` is REST `/api/v1/*`.
- Pure helpers and shared cores: `lib/*.ts` (helpers take no `ctx`, cores take `ctx` and run in the caller's transaction; tested directly; a cycle between modules breaks the build). Registered functions in `<module>.ts` stay thin. Cross-module triggers: `ctx.scheduler.runAfter(0, internal.…)`, except webhooks (`scheduleWebhookEvent`) and notification e-mail/push (`createNotification`).
- Ops: `ops*.ts` (`internal*`, `dryRun`). Build guards: `convex/**/*.test.ts` named `*Port.test.ts` / `routerPermissions.test.ts` / `agentToolSecurity.test.ts` / `webhookDispatchPort.test.ts` — read the failure message, never delete them.
- User-facing errors: `ConvexError` with PT-BR text.

| Area (modules) | Read first |
|---|---|
| `whatsapp.ts`, `bridge.ts`, `channelConfigs.ts`, `lib/bridge*.ts`, `groupChats.ts`, `messageRetry.ts` | `docs/architecture/whatsapp-bridge.md`, `groups.md`; rule `whatsapp-bridge.md` |
| `metaMessaging.ts`, `lib/meta*.ts`, `lib/channelTransport.ts`, `lib/outboundDispatch.ts` | `meta-messaging.md`; rule `meta-messaging.md` |
| `attendant*.ts`, `handoffs.ts`, `aiSettings.ts`, `vision.ts`, `copilot*.ts`, `lib/agent*.ts`, `lib/llm/` | `ai-core.md`, `ai-attendant.md`, `ai-vision-media.md`, `ai-copilot.md`; rule `ai-pipeline.md` |
| `telegram*.ts`, `opsTelegram.ts`, `lib/telegram*.ts` | `telegram.md`; rule `telegram.md` |
| `translation.ts`, `lib/translation*.ts`, `lib/languages.ts` | `translation.md` |
| `scheduling*.ts`, `lib/sched*.ts`; `calendar.ts` | `agenda.md`; rule `agenda.md`; `calendar.md` |
| `metrics*.ts`, `lib/metrics*.ts` | `dashboard.md`; rule `dashboard.md` |
| `notifications.ts`, `push*.ts`, `lib/notify.ts`, `lib/notification*.ts`, `email*.ts`, `auth*Email*.ts` | `notifications.md`, `email.md` |
| `leads.ts`, `boards.ts`, `contacts.ts`, `onboardingSessions.ts`, `lib/lead*.ts`, `lib/phone.ts` | `leads-pipeline.md`, `phones-contacts.md` |
| `tasks.ts`, `task*.ts`; `exports.ts`, `imports.ts`, `importRun.ts`, `phoneContactsImport.ts` | `tasks.md`; `data-export-import.md` |
| `onboarding*.ts`, `lib/onboarding*.ts` | `onboarding.md` |
| `platform*.ts`, `supportAdmin*.ts`, `lib/platform*.ts`, billing (`lib/entitlements*.ts`) | `platform-admin.md`, `billing.md`; rule `billing.md` |
| `router.ts`, `apiKeys.ts`, `restInbox.ts`, `restLeads.ts`, `approvals.ts` (`approval_requested`), `restIdempotencyStore.ts` (`beginCreateIdempotency`), `mcp-server/` | `api.md` |
| `lib/auth.ts`, `lib/permissions.ts`, `lib/memberScope*.ts`, `authEntry.ts`, `teamMembers.ts` | `auth-multi-org.md`, `security.md` |

## Auth pattern (every public function)
```typescript
const userMember = await requireAuth(ctx, args.organizationId);            // org in args
const entity = await ctx.db.get(args.entityId);                             // org from the entity
const m2 = await requireAuth(ctx, entity.organizationId);
const m3 = await requirePermission(ctx, args.organizationId, "leads", "edit_own"); // category, level
```
(from `./lib/auth`). `getAuthUserId` directly only without org context (e.g. `getUserOrganizations`). Categories: `leads`, `contacts`, `inbox`, `tasks`, `reports`, `team`, `settings`, `auditLogs`, `apiKeys`, `campaigns`, `agenda`, `catalog`; levels are hierarchical; `resolvePermissions(role, explicit?)` falls back to role defaults (`lib/permissions.ts`, `DEFAULT_PERMISSIONS`).

## Mutation side effects (every mutation that creates/updates/deletes)
1. `activities`: `ctx.db.insert("activities", { organizationId, leadId, type, actorId, actorType, content, metadata, createdAt })`.
2. `auditLogs`: `ctx.db.insert("auditLogs", { organizationId, entityType, entityId, action, actorId, actorType, changes: { before, after }, description: buildAuditDescription({...}), severity, createdAt })`.
3. Webhook: `await scheduleWebhookEvent(ctx, { organizationId, event: "entity.action", payload })` (`lib/webhookDispatch.ts`; never schedule the action directly).
4. Notification (bell, e-mail, push): `createNotification(...)` + `dispatchNotificationChannels` (`lib/notificationChannels.ts`); never schedule `internal.email.dispatchNotification` or push directly.

## REST route (`router.ts`)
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
