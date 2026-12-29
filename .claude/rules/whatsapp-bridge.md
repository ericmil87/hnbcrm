---
paths:
  - "convex/whatsapp.ts"
  - "convex/bridge.ts"
  - "convex/channelConfigs.ts"
  - "convex/channelHealth.ts"
  - "convex/startConversation.ts"
  - "convex/groupChats.ts"
  - "convex/testReset.ts"
  - "convex/lib/group*.ts"
  - "convex/groupMedia*.ts"
  - "convex/lib/bridge*.ts"
  - "convex/lib/whatsappCheck.ts"
  - "convex/lib/deviceAutoReply.ts"
  - "convex/lib/messageRetry.ts"
  - "convex/messageRetry.ts"
  - "convex/opsBridgeNumbers.ts"
  - "convex/inboundLeadWelcome.ts"
  - "convex/lib/groupMedia*.ts"
  - "convex/lib/groupAvatar*.ts"
  - "convex/lib/whatsappDispatch.ts"
  - "convex/lib/channelResolve.ts"
  - "convex/lib/channelHealthSignals.ts"
  - "convex/lib/channelReconnectCore.ts"
  - "convex/lib/campaignPacing.ts"
  - "convex/__fixtures__/bridge*.json"
---

# WhatsApp channel: Meta Cloud API + bridge (wuzapi/whatsmeow)

Measured gotchas of the gateways. Reasoning, history and the full wuzapi/number-check/avatar flows: read `docs/architecture/whatsapp-bridge.md` BEFORE touching the bridge; groups: `groups.md`; Nova conversa: `inbox.md`; campaign pacing: `campaigns.md`.

## Transports
- `channelConfigs.provider` is `"meta"` (24 h window, templates, no groups) or `"bridge"` (wuzapi, QR pairing, no window, ban risk, per-org acks `aiConfig.bridgeAiAck`, `bridgeGroupsAck`, campaign `bridgeRiskAck`). Dispatch branches by provider in `convex/whatsapp.ts`; config via `convex/lib/channelResolve.ts`.
- Ingress: Meta `/webhooks/whatsapp`; bridge `POST /webhooks/bridge` verified by HMAC-SHA256 (`WA_BRIDGE_HMAC_SECRET`). The bridge webhook drops events of channels with `status !== "active"`, so session-loss handling must NOT change `channelConfigs.status`: write `bridgeSessionState` (`isSessionLostState` gates sends).
- Both transports save attachments through `internalSaveInboundAttachment` (MIME allowlist + quota; refusal returns `{ok:false, reason}`, never throws).

## wuzapi facts (measured; do not "fix" them)
- `…@lid` is NOT a phone: only `isPhoneJid` (`@s.whatsapp.net`/`@c.us`) may become `whatsappNumber`. `GET /user/lid/{phone}` is the only endpoint returning a phone JID; `/user/check` does not discriminate spellings; `/session/status` returns `jid: ""` even when logged in (phone via `phoneFromAdminUsers`).
- History: real time is `data_json.Info.Timestamp` (row `timestamp` is write time); only `fromMe` is imported (inbound re-injection would wake the AI). Groups: count `Participants.length` from `/group/info`.
- `Connect()` rewrites the event subscription: every connect and provisioning MUST send the shared `BRIDGE_WEBHOOK_EVENTS` (`convex/lib/bridgeSession.ts`). Logout = `POST /session/logout`; `deleteChannelConfig` and `claimBridgePhone` schedule it.
- Global presence (`bridgePhoneNotifications`, `lib/bridgePresence.ts`): every bridge send closes with `unavailable` in a `finally`; `available` only on the typing path. Applied by `channelHealth.internalBridgeApplyPresence` and re-asserted by the health tick.
- `Disconnected`/`Connected` events are ignored on purpose; the 15-min `internalChannelHealthTick` alerts only after ≥ 10 min down.

## Parsing inbound (`convex/lib/bridgeParse.ts`, pure)
- `Info.IsFromMe` is both our echo and a human on the phone: route to `conversations.internalReceiveDeviceMessage` (`metadata.via:"device"`, never wakes the AI). WhatsApp Business greetings: ask `isDeviceAutoReply(message)` (`lib/deviceAutoReply.ts` is the ONLY rule); never re-derive it.
- A `fromMe` can pause the AI (`lib/humanHold.ts`): automatic or echo-like device messages must stay recognizable there (`metadata.autoReply`, `deviceAutoTexts`, CRM outbound without `externalId`).
- Drop `…@newsletter` and `…@broadcast` in message, receipt and presence. `NOISE_KEYS` → `kind:"ignored"` BEFORE persisting. Never store `inviteCode` or vCards.
- Revoke/edit: apply only when the SENDER is the author (group admin may revoke); neither touches unread/`lastMessageAt`/AI.
- Media: persist only `sanitizeBridgeMediaMeta`; `stripMediaKeyMaterial` runs over the whole metadata. `MediaKey` material never reaches `messages` (group deferred media keeps it encrypted in `deferredGroupMedia`, excluded from backups). Group media default `mentions` (`convex/lib/groupMediaPolicy.ts`): download only when `shouldTriggerGroupAgent`; do not touch the `{ retry: 2 }` of `groupMediaPolicy.test.ts`.

## Numbers, sending, failures
- One phone = one account deployment-wide (`channelConfigs.bridgePhone`, `claimBridgePhone` inside `internalRecordHealthCheck`; it displaces other channels of the same phone: audit `high`, pauses their campaigns, schedules logout; reuse it). 9th digit: `phoneLookupCandidates`; `startConversation` passes `phoneIsCanonical:true` and the server must NOT re-normalize. Dispatch reads `whatsappNumber ?? phone`.
- Sends go through `convex/lib/whatsappDispatch.ts` / `convex/lib/bridgeSend.ts` with two-level pacing (per conversation + `channelPacing`). Campaign caps only in `convex/lib/campaignPacing.ts`; bridge hard caps 200/day, 40/h, ≥15 s between sends (never raise). Delivery hooks `internalMarkDispatched`/`internalMarkDispatchFailed` fan out to campaigns, follow-ups and welcome.
- Web pairing has ONE port: `channelConfigs.startBridgePairing`/`pollBridgePairing`; never call `pairphone` elsewhere. The webhook URL is built server-side (`bridgeWebhookUrl(CONVEX_SITE_URL)`).
- Data-URI to the gateway: never hand-built; `toDataUri` keeps only the base type (codec goes in `MimeType`, `planBridgeAudioSend`). Every voice ogg passes `repairOggOpusTimeline` and `readOggOpus` (`convex/lib/oggOpus.ts`); synthetic audio fixtures come from `convex/lib/oggOpus.testkit.ts` (base64 trips `secretScan`).
- Send errors are classified ONLY by `lib/bridgeSendError.ts` (`recipient_not_found`, `transient`, `rate_limited`, `session`, `ambiguous`, `permanent`); `transient` = provably failed BEFORE sending (LID cache miss, connection refused/DNS); timeout/EOF/reset/5xx/2xx without id = `ambiguous`, which NEVER resends on its own. Manual resend: `needsDeliveredAck` is a positive list, the rest needs `maybeDeliveredAck` (audited, humans only).
- One decision point: `whatsapp.internalDecideBridgeFailure`. Number lookups only through `reserveWhatsappLookup` (budget per CONTACT); a gateway phone is valid only if `isSpellingOfSameNumber`; self-heal checks opt-out in every spelling. `checkBridgeNumber` is the only answer to "registered?".
- `contacts.whatsappCheck` via `lib/whatsappCheck.ts`; the single gate for automated sends is `dispatchMessage` (`isAutomatedSendBlocked`). Human send to a marked number needs `notOnWhatsappAck` (`NOT_ON_WHATSAPP:`, audit `high`, never an `ai` member).
- `testReset.ts` (`/resetme`, `/resetlist`, `/resetother` hard-delete) runs only when env `WA_TEST_RESET_PHONES` lists the sender; absent = off, DEV and PROD.
- `messageRetry.retryFailedMessage` caps at 3; ops `opsBridgeNumbers.internalRepairNoLidNumbers` never resends.

## Contact avatars
- Schedule the fetch ONLY via `maybeScheduleContactAvatar` (`lib/contactAvatarOps.ts`, guard `contactAvatarPort.test.ts`; groups `maybeScheduleGroupAvatar`, Meta `refreshMetaContactAvatar`); never from an event or `fromMe`. Pacing in `channelAvatarPacing`, separate from `channelPacing`.
- Never store or return the `pps.whatsapp.net` URL; `contacts.avatarUrl` is the storage URL; manual `photoFileId` wins (`manualAvatarFields`); `avatarUrl` never comes from client, backup or CSV.

## Fixtures
- `bridgeGroupMessage.json` and `bridgeGroupList.json` are REAL captures; the other `convex/__fixtures__/bridge*.json` (incl. `bridgePictureEvent.json`) are SYNTHETIC: re-validate against a live gateway before trusting field names.
