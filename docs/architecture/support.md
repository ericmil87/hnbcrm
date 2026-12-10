# In-app support tickets

## Current state

Members open tickets from inside the app (`/app/suporte`); the platform owner answers them from `/admin/suporte`. Backend:
- `convex/support.ts`: customer side, org-scoped.
- `convex/supportAdmin.ts`: support side, cross-org, behind `requirePlatformAdmin`.
- `convex/lib/supportOps.ts`: shared core for visibility, attachments, numbering, audit, notification and owner alert.
- `convex/lib/supportTickets.ts`: pure code (validators, PT-BR labels, limits, text and context sanitizing, transitions, rate-limit windows).

The tables live in `convex/schemaSupport.ts` and are spread into `schema.ts`: `supportTickets`, `supportTicketMessages`, `supportCannedReplies`, `supportCounters` and `supportPendingAttachments`.

There are no activities, webhooks, REST routes or MCP tools. Support is a conversation between a customer and the platform, not CRM business data.

## Decisions

**Data model.**
- A ticket document holds the denormalized list state: `lastMessageAt`, `lastMessagePreview` (120 graphemes), `lastMessageBy`, `unreadByCustomer`, `unreadBySupport` and `messageCount`. Each writer keeps these fields in sync, as with `conversations.lastMessage*`.
- Messages are a child table (never an array on the ticket) and carry an `internal` flag.
- `context` is set once at creation:
  - From the client, sanitized: `area` is a path only, with no scheme, host, query or hash, so it never carries ids or tokens; plus app version, user agent, viewport and theme.
  - From the server: a snapshot of the org name and the plan (`planKey`, `planStatus`, `planGated` from `resolveEntitlements`).
  - The plan snapshot never uses a `billing` key (`entitlementsPort.test.ts`).

**Visibility (customer side).**
- Removed members never authenticate (`getActiveMembership`).
- Detail queries return `null` instead of throwing.
- Who sees a ticket:
  - The author sees their own tickets. "Mine" follows the USER within the org (`createdByUserId`, indexes `by_organization_and_created_by_user_and_*`): a member who is removed and re-invited gets a new `teamMembers` row and still owns their history. `createdByMemberId` stays only as the original author record.
  - An org member with `settings:manage` sees every ticket of the org. With `scope:"org"` they list them all; for anyone else `scope:"org"` silently falls back to "mine".
  - Other members of the same org do not see each other's tickets, because a ticket can describe a problem with a colleague.
- Only the author's reads zero `unreadByCustomer`, and `unreadCount` counts only the author's own tickets. It uses the `by_organization_and_created_by_user_and_unread` index range `> 0` with `take(100)`, so it never scans.
- Lists take pages of 1 to 50 (`assertSupportPageSize`, same rule as `assertPageSize` in `platformAdmin.ts`).
- Internal notes:
  - Read through the `by_ticket_and_internal_and_created` index with `internal = false`. They are never fetched and filtered in JS.
  - Never touch `lastMessage*` or the counters.
  - Never notify.

**Visibility (support side).** Every public export of `supportAdmin.ts` calls `requirePlatformAdmin(ctx)` first (`platformAdminPort.test.ts`). Admin write actions also go to `platformAdminAudit` through `logPlatformAdminAction`. The summary carries the ticket number, status and priority, never message text.

**Status machine.**
- Statuses: `open` ("Aguardando suporte"), `waiting_customer` ("Aguardando você"), `resolved`, `closed`.
- Every EXPLICIT status change goes through one core, `applyTicketStatusChange` (`lib/supportOps.ts`):
  - callers: `supportAdmin.setStatus`, `supportAdmin.reply` with `setStatus` (public reply or internal note alike), and `support.closeTicket`;
  - effects: stamps, a `system` message the customer sees, one light `auditLogs` row (entity `supportTicket`, severity `low`, no text); `closed` resolves the author's pending notification; `resolved` set by support notifies the author.
  - A public reply with `setStatus: "resolved"` produces one notification ("resolvido"), not two.
- Implicit transitions stay silent (no system line), audited only:
  - a customer reply moves any non-closed ticket to `open`; a `closed` ticket refuses replies ("Abra um novo chamado");
  - a public support reply without `setStatus` moves to `waiting_customer` and stamps `firstResponseAt` once. Support can reopen a closed ticket by replying.
- `resolvedAt` and `closedAt` are stamped on entry.

**Numbering.** `number` is a single platform-wide sequence kept in a dedicated counter document (`supportCounters`, `name: "ticketNumber"`), read and patched inside the creating mutation. Only concurrent creations contend for it (OCC retries one). Reading the newest ticket instead, as the first version did, made any patch to that ticket conflict with a creation. Without a counter document (first ticket, or a deployment with tickets from before the counter), the first creation initializes it once from the `by_number` index max.

**`supportCounters` has no `organizationId`.** It is platform data (one doc per counter name), same exception as `supportCannedReplies`.

**Notifications.**
- New type `support_reply`, wired through every parity point (schema, `PREFERENCE_FLAG` → `supportReply`, `notificationCopy`, push template, Telegram ignored, group `sistema`, target `/app/suporte?ticket=<id>`, front `TYPE_ICON`).
- It goes only to the ticket author's CURRENT active membership in the org (`getActiveMembership` by `createdByUserId`; none = no notification), only for public replies or `resolved`.
- Grouping key: `coalesce` `support_reply:<ticketId>` ("(n mensagens)").
- Safety-net e-mail: class `attendance` (10 min, `onlyIfUnread`), template `supportReply`. The e-mail never contains the reply text, only the ticket number, the subject and the link.
- Reading the ticket, or closing it, resolves the notification through `resolveEntityNotifications({coalesceKey})`. That is a new target of the single port, and it needs `memberId`.
- Telegram is ignored on purpose: the generic Telegram card has no `data` and would link to the Painel.

**Owner alert.**
- The platform owner is alerted only through `platformAlert`, with two GLOBAL kinds and a 15-minute window:
  - `support_new_ticket`: at most one e-mail per window, however many tickets or accounts there are;
  - `support_customer_reply`: likewise for customer replies.
- The first event of a window names the org, ticket number and category, with a deep link to `appUrl()/admin/suporte/<id>` (field `link`) and the inbox URL `appUrl()/admin/suporte`. Events inside the window only bump the port's suppressed count, and the next e-mail says "Mais N chamado(s) novo(s) / resposta(s) de clientes desde o último aviso" (field `repeatLabel`).
- Why global: per-ticket kinds let N throwaway accounts × 20 tickets/day send 20N e-mails into the same inbox as critical provider alerts, and added one `platformAlerts` row per ticket. The live inbox badge (`inboxCounts`) is the real-time signal; e-mail is only a nudge.
- Severity is `critical` for a new ticket marked "impedindo o trabalho", otherwise `warning`.
- It never carries the subject, message text, names, e-mails or phones.

**`supportCannedReplies` has no `organizationId`.** Canned replies belong to the platform support team, not to a tenant, the same reasoning as `platformAlerts` and `platformAdminAudit`. They are read and written only behind `requirePlatformAdmin`, listed by the `by_title` index with a cap of 200, and are outside org backup and purge.

**Attachments.**
- Attachments reuse `files` with `fileType: "support_attachment"`, inserted through `insertFileRow` (`storageUsage.test.ts`).
- They do NOT count toward the customer's org storage quota: support stays available with a full quota ("avisar, não travar"), and a member cannot fill the quota and block colleagues' uploads elsewhere. The `storageUsage` port has one criterion, `countsTowardOrgQuota(file)`, used by `insertFileRow`, `deleteFileRow` and `computeStorageUsageFromFiles` (lazy init and `internalRebuildStorageUsage`), so the counter stays consistent.
- Upload does not need `leads:edit_own`, only membership plus an account with e-mail.
- `saveAttachment` checks:
  - the support MIME allowlist (images, PDF, plain text) and a 10 MB cap;
  - that the size comes from `_storage` metadata, never from the client;
  - that a `storageId` already present in `files` is refused, so nobody can adopt another file's blob.
- When a message references files, each one must be in the same org, of type `support_attachment`, and owned by the sender:
  - a customer can only attach files whose `uploadedBy` is their own member;
  - support can only attach files it uploaded (`uploadedBy` absent + `metadata.bySupport`).
- `files.scopeAllowsFile` refuses `support_attachment`, so the generic file routes (`getFileUrl`, REST) never serve these files. URLs come only from `support.getTicket`/`supportAdmin.getTicket`, after the visibility check.
- Blob deletion stays with `lib/fileRefs.ts`.
- Orphans: every `saveAttachment` also writes a `supportPendingAttachments` row; the mutation that inserts the message (`assertMessageFiles`) deletes it. The hourly cron `support orphan attachments` → `support.internalSweepOrphanAttachments` (`dryRun` default true, honours `CRONS_DISABLED`) reads at most 100 pending rows older than 24 h by the `by_created` index, deletes the blob (`deleteBlobIfUnreferenced`) and the `files` row (`deleteFileRow`), and reschedules itself while there are more.

**Rate limits.**
- Fixed windows per user, reusing the `onboardingRateLimits` table and `evaluateFixedWindow` (the `@convex-dev/rate-limiter` component is not installed).
- Keys `support:<kind>:<userId>:<window>`:
  - create: 5/h and 20/day;
  - reply: 20 per 10 min and 200/day;
  - upload: 30 per 10 min and 150/day, consumed in `saveAttachment` (customer and support side), because any blob, including one uploaded through `files.generateUploadUrl`, has to go through it. `generateUploadUrl` only checks the window (`peek`), so over the limit no new URL is issued either.
- Other support-side writes are not limited.
- Support keys live in `onboardingRateLimits`, so the existing daily `onboardingBudget.internalPruneOnboardingRateLimits` cron (windows older than 2 days) already purges them; the largest support window is one day.

**Counts for the dashboard.** `supportAdmin.inboxCounts({since?})` reads only the `by_status_and_last_message` index, at most 3 × 201 documents, with no per-org reads. It is cheap enough to subscribe to on the `/admin` dashboard. `ticketsOpened` is bumped through `bumpPlatformStat` when a ticket is created.

**Purge and backup.** `opsPurge.ts` deletes `supportPendingAttachments`, `supportTicketMessages` and `supportTickets` with the org. The files go through the existing `files` purge. Org backups are an allowlist (`BACKUP_TABLES`) and do not include support tables: the thread is between the customer and the platform.

## Known gaps

- A blob uploaded through a support URL but never registered with `saveAttachment` has no `files` row and is not swept (same as every other upload URL in the app).
- `getTicket` returns the last 200 visible messages with a `truncated` flag. There is no "load older" yet.

## Frontend (customer side)

Route `/app/suporte` (`components/support/SupportPage.tsx`, lazy under `/app`, not in `NAV_ITEMS`: the entry points are the "Ajuda" menu, the bell and the e-mail link). The open chamado is `?ticket=<id>` through `useOpenEntityParam` (push, back closes, deep link works); an id that is not shaped like a Convex id never reaches `getTicket`, and a `null` (or a query error) renders "Chamado não encontrado". Mobile shows list OR conversation full screen; `md+` shows two panes. Org admins (`myAccess`) get the "Meus / Da empresa" toggle (`scope`).
- Presentational pieces take structural props (`components/support/types.ts`), never `api.support.*`, so the admin inbox can reuse them: `SupportThread`, `SupportAttachmentList` (image thumbnail opens `ImageLightbox`, others are download chips), `SupportAttachmentPicker`, `SupportComposer`, `SupportStatusBadge`. Uploading is `hooks/useSupportUploads.ts` (injected `upload`; validates type/size/5 files before sending, progress, remove) over `lib/supportUpload.ts` (XHR POST with progress); the customer wiring is `useCustomerSupportUploads` (`generateUploadUrl` → POST → `saveAttachment`).
- Pure rules in `lib/supportUi.ts` (draft validation with the backend validators, `buildSupportContext`, `validateAttachment`, `supportEmail`, paths). The context sent at creation is `area` (path only, no query/hash), `appVersion` (`APP_BUILD`), `userAgent`, `viewport` (`WxH`) and `theme`; the form says so in one line. `NewTicketModal` is opened from "Ajuda" (`layout/HelpMenu.tsx`, which passes the current path) and from the page.
- `useMarkTicketRead` calls `markTicketRead` once per ticket and unread count, only for the author. "Marcar como resolvido" (`closeTicket`) asks for confirmation in a `ConfirmDialog`; a closed chamado is read-only with "Abrir novo chamado".
- The unread badge (Sidebar "Ajuda", mobile "Mais" sheet, "Meus chamados" in Ajuda) is `useSupportUnread`: all call sites use the same query and args, so Convex keeps one subscription.
- "Ajuda" shows "Se o app estiver fora do ar, escreva para <e-mail>" only when `VITE_SUPPORT_EMAIL` is a valid address.
