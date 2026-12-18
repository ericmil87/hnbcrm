---
paths:
  - "convex/telegram*.ts"
  - "convex/opsTelegram.ts"
  - "convex/lib/telegram*.ts"
---

# Copilot on Telegram (team bot)

Gotchas that change how code must be written. Reasoning, history and flows (assistant modes, F2 commands, reports, limits, files): read `docs/architecture/telegram.md` BEFORE touching this area.

- `convex/lib/telegramApi.ts` is the ONLY code that talks to `api.telegram.org` or reads `TELEGRAM_BOT_TOKEN` (guard `telegramApiPort.test.ts`). Never log the token, the request URL, a chat id next to a name, message text, or the Bot API `description`.
- Button and prompt actions go ONLY through `convex/lib/telegramActions.ts`: `authorizeTelegramActor` before every port; ids from `callback_data` via `normalizeId`. No other telegram file references domain `internal.*` or cores (guard `telegramActionsPort.test.ts`). A port that throws becomes `ConvexError({kind:"telegramFailure"})` so the mutation rolls back.
- Notifications reach Telegram only through `createNotification`; every notification type needs a template or an `IGNORED_FOR_TELEGRAM` entry (parity test). Conversation content goes only to members who still have `inbox:view_own`.
- Pipeline hooks live only in `lib/telegramRelay.ts`; they never throw into the caller and never relay a group. The AI-reply relay carries ONLY the committed reply with `metadata.aiReply`, once, to the requesting member.
- Draft-first (D23): an instruct/regenerate requested from the bot ALWAYS becomes a draft (`forceSuggest`), even in autopilot; countdown auto-send only for `draftAutoSendable`. `sendCustomerReply` is always two-phase; the prompt must never promise a text confirmation.
- Handoffs and stuck follow-ups are never resolved by the assistant (card + read-only suggestion); the automatic turn uses `autoAllowed` tools only (never `acceptHandoff`). Undo, veto and auto-send live in `lib/telegramActions.ts`; task reopen only via `reopenTaskCore`.
- Revocation has one door: `revokeTelegramLink`; member removal calls `revokeTelegramLinksForMember`. "Member alive" = `isLinkMemberAlive`, re-checked on every update.
- Webhook: wrong/missing secret → 401; 200 after a valid secret except when ingest failed and stored nothing (500, ingest idempotent by `update_id`). Never add a webhook URL override (`${CONVEX_SITE_URL}/webhooks/telegram/platform`).
- Decide in a mutation, send in an action: mutations return `replies`/`edits`; only actions call the port. Private chats only: a group must never receive CRM data.
- `parse_mode: "HTML"`: every dynamic value through `escapeHtml`; LLM/customer Markdown through `markdownToTelegramHtml`; long text through `splitMessage`.
- Commands (`telegramCommands.ts`) read only through bounded indexes, authorize with `resolveTelegramViewer` + RBAC, never write domain tables; every id in `cmd:`/`pg:`/`fc:`/`mu:`/`org:`/`ob:` callbacks is re-validated. Reports: data only through `internalBuildReportData` (bounded, no `.collect()`).
- Files: every file the MEMBER sends reserves quota FIRST (`internalReserveFileQuota`) and passes `isAllowedDocument` + `sniffMatchesMime`; every bot send claims a pacing slot ONCE (`claimTelegramSendSlot`). Never relay a Telegram `file_id` or `MediaKey` material; Telegram → customer only through `whatsapp.internalSaveInboundAttachment` and `internalSendMessageCore`.
- DEV ≠ PROD bots, each with its own token. Ops in `opsTelegram.ts` are `internalAction`, `dryRun` default true, and never print the token or the secret.
- Reconnect WhatsApp only through `lib/channelReconnectCore.runBridgeReconnectStep` (taps `rc:`/`rcq:`/`rcx:` in `lib/telegramActions.ts`, `requireAccountWithEmail`); the QR and pairing code are never persisted, logged or audited.
- Schema is additive (`v.optional` for later phases); new telegram tables go to `retention.ts` and `EXCLUDED_BACKUP_TABLES`. Tests always stub `fetch` (`vi.stubGlobal`) with fake tokens (`123456:FAKE-TOKEN-…`).
