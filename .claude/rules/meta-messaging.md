---
paths:
  - "convex/metaMessaging*.ts"
  - "convex/lib/meta*.ts"
  - "convex/lib/channelTransport.ts"
  - "convex/lib/outboundDispatch.ts"
  - "convex/lib/channelResolve.ts"
  - "convex/__fixtures__/meta/**"
  - "src/lib/channelAccounts.ts"
  - "src/components/inbox/ChannelOriginBadge.tsx"
---

# Meta Messaging: Instagram + Facebook Messenger (official Graph API)

Gotchas that change how code must be written. Reasoning and flows (OAuth, delete/reconnect, callbacks, REST): read `docs/architecture/meta-messaging.md` BEFORE touching this area.

## Transport and sends
- `configTransport(config)` (`convex/lib/channelTransport.ts`) decides by `channel` BEFORE `provider`. `configProvider()` is WhatsApp-only and throws otherwise: never call it without `config.channel === "whatsapp"`.
- `resolveConversationChannelConfig` is strict for non-WhatsApp: only `conversation.channelConfigId` (same org); an Instagram conversation must never resolve to a WhatsApp number.
- Every send goes through `scheduleOutboundDispatch` (`convex/lib/outboundDispatch.ts`) → `scheduleMetaMessagingDispatch` → `metaMessaging.internalDispatchMessage`. The service window (24 h, 7 days with `conversations.windowOpenedByAdAt`) is checked server-side in BOTH the port and the dispatcher; closed = `failed`, no network. Destination = the contact's `contactChannelIdentities` row for that `channelConfigId`.
- Outbound carries `message.metadata = "hnb:<messageId>"`; echoes with our `app_id` are no-ops. Error 190 sets the CONNECTION to `reauth_required`, never the config `status`.

## Credentials and identity
- Page token lives ONLY in `metaConnections.tokenEncrypted` (`encryptSecret`); the OAuth user token is never persisted. `META_MESSAGING_APP_SECRET`/`APP_ID`/`LOGIN_CONFIG_ID`/`WEBHOOK_VERIFY_TOKEN` are platform envs, never per-tenant.
- PSID/IGSID are NOT phones: they go to `contactChannelIdentities` keyed `(channelConfigId, externalId)` via `findOrCreateContactByMetaIdentity`; such contacts have no `phone`/`whatsappNumber`.
- Webhook: verify `X-Hub-Signature-256` BEFORE parsing; the org comes from the config (`by_messenger_page_id`/`by_instagram_account_id`), never from the payload; unknown account, inactive config or module off → 200 and drop. Exclusivity is deployment-wide (`conta_em_uso`, never name the org).
- OAuth callback `GET /oauth/meta/callback` never finalizes: it stores the `code` encrypted and rotates `nonceHash`; only `finalizeMetaOAuth` (`settings:manage` + `requireAccountWithEmail`, same `state.memberId`) consumes it. The code never goes into a URL or a log.
- Never log/audit/emit full PSID, IGSID, `mid`, token or message text together (4 last digits at most). Fixtures in `convex/__fixtures__/meta/` use obviously fake ids.

## Module, callbacks, REST
- Module `metaMessaging` is off by default: `assertModule(ctx, org, "metaMessaging")` guards connect/finalize/reconnect, never disconnect/delete; it is NOT part of `assertAnyModule`. Turning it off sets configs `disabled` + `disabledByModuleAt`.
- `deleteChannelConfig` refuses a Meta config that has conversations. REST `/receive` on Meta drops `metadata.referral`/`metadata.standby`. `/inbound/lead` refuses `instagram`/`messenger`. REST: `/start` and `/send-template` refuse Meta (`META_NO_START_ERROR`); `/receive` needs `contactId` + a `channelConfigId` of the SAME org. `internalHealthTick`: network/5xx never marks a connection invalid. `internalRelinkMetaOrphans` only when the org has a single config of that channel.
- `deauthorize`/`data-deletion` verify the `signed_request` first (`lib/metaSignedRequest.ts`; invalid = 400), revoke the connection and NEVER delete conversations/contacts/leads.
- Account label is never denormalized into conversations: the UI joins via `getInboxChannelAccounts` (`ChannelOriginBadge`).
- Parser `convex/lib/metaMessagingParse.ts` is pure and never throws; `entry[].standby[]` → `standby:true` (the AI must not answer).
