# HNBCRM MCP Server

[![npm version](https://img.shields.io/npm/v/hnbcrm-mcp.svg)](https://www.npmjs.com/package/hnbcrm-mcp)

MCP (Model Context Protocol) server for [HNBCRM](https://github.com/ericmil87/hnbcrm) — the CRM where humans and AI agents work together. Provides **127 tools across 16 categories** to manage leads, contacts, the inbox queue, pipeline, tasks, calendar, scheduling (appointments, free slots, closing resources), files, WhatsApp campaigns, WhatsApp groups, events, human approvals, notification preferences and the product/service catalog via AI agents.

## Before you connect an agent

An agent that uses this server is one more member of an HNBCRM organization, not a super-user. Create the AI member in the app first, on the Team page, where you can also generate its API key (there is no REST route to create members). Then set `HNBCRM_API_URL` to your deployment's **`.convex.site`** URL; the `.convex.cloud` URL returns 404.

Start with `crm_whoami`: it tells the agent which member and key it is (`actsAs: agent | person`), what it may do, and whether it is read-only. When the server refuses something with a `code` (for example `human_ack_required`), the tool error carries that `code` and, for the common ones, a `nextStep` to follow instead of retrying. Details: [Guardrails](#guardrails).

## Prerequisites

- Node.js 18 or later to run the server (developing this repository uses Node.js 24, see `.nvmrc` at the root)
- A HNBCRM instance with a valid API key (in the app: Settings → API keys; in Portuguese, Configurações → Chaves de integração; in Spanish, Configuración → Claves de integración)

## Installation

Run directly with npx:

```bash
npx hnbcrm-mcp
```

Or install globally:

```bash
npm install -g hnbcrm-mcp
```

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `HNBCRM_API_URL` | Yes | Your Convex deployment's **`.convex.site`** URL, not `.convex.cloud` (production example: `https://careful-anaconda-127.convex.site`) |
| `HNBCRM_API_KEY` | Yes | API key generated from HNBCRM Settings |
| `HNBCRM_TIMEOUT_MS` | No | Per-request timeout in milliseconds (default `30000`) |
| `HNBCRM_MAX_WRITES_PER_MINUTE` | No | Local cap on writes (POST/PUT) in any 60 s window (default `60`; `0` = no local cap) |
| `HNBCRM_READ_ONLY` | No | `true` makes every write fail locally, before reaching the API (default `false`) |
| `HNBCRM_MAX_UPLOAD_BYTES` | No | Size limit of `crm_upload_file` in bytes (default 16 MB, max 50 MB) |
| `HNBCRM_UPLOAD_DIR` | No | Enables `crm_upload_file` with a local `path`: only regular, non-hidden files inside this directory are read (symlinks resolved). Unset (default) = local paths are refused and only `base64` is accepted |

### Guardrails

- **Timeout:** a request that does not answer within `HNBCRM_TIMEOUT_MS` is aborted. For a write the error says it may or may not have been applied: read the current state before retrying.
- **Rate limits (429) and unavailability (503):** reads, and writes that carry an idempotency key (`requestId` / `Idempotency-Key`, e.g. `crm_book_appointment`), are retried up to 3 attempts with exponential backoff and jitter, honouring `Retry-After` when it is short. Other writes are never repeated automatically. The final error tells the agent it hit the limit and how many seconds to wait. The API allows 300 requests per minute per key and answers `Retry-After: 60` when the key is over.
- **Local write limit:** more than `HNBCRM_MAX_WRITES_PER_MINUTE` writes in a minute fail locally with an explanatory error, which stops an agent stuck in a loop before it reaches the API.
- **Read-only mode:** with `HNBCRM_READ_ONLY=true` all tools stay listed, but any call that would write (including POST previews such as `crm_preview_appointment`) fails locally with a clear message.
- **Destructive actions need `confirm`:** tools that delete data or discard content (`crm_delete_campaign`, `crm_reject_group_post`, `crm_set_group_monitored` with `monitored=false`) require `confirm: true`, and the descriptions tell the agent to pass it only after a human said yes.
- **Opt-out:** `crm_start_conversation` and `crm_send_template_message` refuse a number that asked not to be contacted (HTTP 409 with `optOut: true`). `optOutAck: true` is accepted only after a human confirmed, is audited as high severity and is refused for agent keys (every AI member key, and human keys created as agent): 403 `human_ack_required`.
- **Idempotency on creates:** `crm_create_lead`, `crm_create_contact`, `crm_create_task`, `crm_create_activity`, `crm_create_campaign`, `crm_catalog_create_item`, `crm_catalog_upsert_items` and `calendar_create_event` send an `Idempotency-Key` on every call (generated, or the `idempotencyKey` you pass): a retry with the same key returns the first result (`replayed: true`) instead of creating twice, and these writes can be retried on 429/503.
- **Idempotency:** `crm_send_template_message` requires an `idempotencyKey` (reuse it to retry the same send; the same key with other data is a 409). `crm_book_appointment` requires one too. `crm_send_message` and `crm_send_group_message` generate one per call when the agent does not pass it (and return it), so a 429/503 is retried safely and the agent can repeat the same send after a timeout by passing that key back. Writes without a key are never retried automatically.
- **One customer, one person:** with an agent key, the server also refuses (`409 human_owns_conversation`, `heldVia: "contact"`) writing to a customer a person is serving through another lead or a contact with the same number, changing that customer's number, and deleting or closing (won/lost) the lead being served. This is not a complete barrier (the search reads the contact's 50 most recent leads and up to 5 contacts with the same number; with the per-owner wallet on, another number is out of scope). See the API docs.
- **Server guards for agents:** with an agent key (every AI member key, and human keys created as agent) the API refuses acts of a person (launch/resume a campaign, retry a completed campaign or one paused by the plan quota, remove an opt-out, activate a group post, approve a group post text, really change an ACTIVE group post, accept or reject a handoff not addressed to that AI member, `notOnWhatsappAck`: 403 `human_ack_required`) and, on `crm_send_message`, writing to an opted-out number that has not written since (409 `opt_out`; replying to someone who wrote after opting out is allowed), to a contact marked as not a customer (`non_customer`), over a human who took over or while a handoff waits for a person (`human_owns_conversation`, the latter with `handoffPending: true`) or over the built-in AI attendant (`native_ai_active`); the official WhatsApp 24h window closed is 409 `window_closed` for any key; the agent send cap (per conversation, and per agent member across all its keys) is 429 `send_cap`. The agent guards and the cap also apply to `crm_send_template_message` and to the first message of `crm_start_conversation`. The tool error carries a `nextStep`.
- **Local files are closed by default (prompt injection):** an agent reads untrusted text (customer messages, documents, web pages) that may tell it to "upload" `~/.ssh/id_rsa` or a `.env` and send it to someone. `crm_upload_file` therefore refuses a local `path` unless `HNBCRM_UPLOAD_DIR` is set, and then only reads regular, non-hidden files inside that directory, with an accepted extension, checked before any byte leaves the machine. Point it at a folder that holds only files meant to be sent.
- **Errors:** a tool error carries the HTTP status and the response body (for example `optOut`, `violations`, `alternatives`), never a stack trace or the API key. An invalid or missing API key is a 401.
- Error messages never include the API key.

> **URL base:** use the production backend URL (e.g. `https://careful-anaconda-127.convex.site`). Integrations created before 02/10/2026 against another URL must be updated.

## MCP Registry

`server.json` is the manifest for the official [MCP Registry](https://registry.modelcontextprotocol.io) (`io.github.ericmil87/hnbcrm`). The registry only stores metadata and checks that the npm package carries the same name in `mcpName` (`package.json`), so publish to npm first, then the manifest:

```bash
npm publish                     # the version in package.json and server.json must match
mcp-publisher login github      # as the GitHub user ericmil87
mcp-publisher publish           # run from mcp-server/
```

`convex/mcpRegistryManifest.test.ts` keeps `server.json`, `package.json` and the tool counts in the READMEs in sync.

## Release 0.11.0 (127 tools)

Not published yet. Needs the backend with `GET /api/v1/reports/team`. One new tool, `crm_get_team_report` (team numbers as on the Team screens; no phone, e-mail or message content, except hand-written loss reasons, up to 120 characters, shown to managers with lead read access).

Existing tools keep their parameters; their descriptions now state what the API refuses to an agent key (every AI member key, and human keys created as agent):

- `crm_request_handoff`: while the handoff waits for a person, the agent cannot write to the customer (409 `human_owns_conversation` with `handoffPending: true`), so tell the customer before calling it. `crm_assume_conversation`, the `agent_policy` next step, the server instructions and the triage prompt say the same.
- `crm_accept_handoff` and `crm_reject_handoff`: an act of a person (403 `human_ack_required`), except when another member addressed the handoff to that AI member; accepting is still refused while the lead belongs to a person other than the requester.
- `crm_assign_lead`: an agent cannot change or clear the owner of a lead that belongs to another person (409 `human_owns_conversation`).
- `crm_archive_conversation`: an agent cannot archive or unarchive a conversation a person took over, nor unarchive one while a handoff waits for a person (409 `human_owns_conversation`).
- `crm_send_message` and `crm_start_conversation`: the refusal also covers the other 1:1 conversations of the same lead, and a handoff waiting for a person. Without `content`, an agent key cannot use `crm_start_conversation` to switch the number of, or unarchive, a conversation in either case.

## Release 0.10.3 (126 tools)

Needs the backend v0.103.0 (live on hnbcrm.com since 2026-12-29). Text only, no new tools and no change in arguments: the descriptions of the contact, conversation and lead tools now cover the per-customer guard. When a person on the team is attending a customer, an agent connected by API key cannot write to that customer through another lead or another contact with the same number (`409 human_owns_conversation` with `heldVia: "contact"`), cannot change that customer's phone number, and cannot delete or close the lead the person is attending. Creating leads and internal notes keep working.

## Release 0.10.2 (126 tools)

Needs the backend v0.102.0 (live on hnbcrm.com since 2026-12-28). Text only, no new tools and no change in arguments: `crm_get_conversation_ai_state` and `crm_set_conversation_ai_pause` now describe the optional wait after a person on the team replies. With the option on in the account, `pauseSource: "human_reply"` means the AI and agents connected by API key wait on that conversation; sending is `409 human_owns_conversation` with `humanReplied`, `heldUntil` and `retryAfterSeconds`, and an agent key cannot lift that wait. The option is off by default.

## Release 0.10.1 (126 tools)

Needs the backend v0.101.0 (live on hnbcrm.com since 2026-12-27). Text only, no new tools and no change in arguments: the refusal hints and the tool descriptions now cover the guards for agents connected by API key. An agent cannot write to the customer, take the lead or archive the conversation when a person has taken it over, cannot write while a handoff is waiting for a person (`409 human_owns_conversation`, with `handoffPending`), and cannot accept or reject a handoff nobody addressed to it (`403 human_ack_required`). Tell the customer before requesting the handoff; internal notes keep working.

## Release 0.10.0 (126 tools)

Published on 2026-12-24. Needs the backend with the `/api/v1/catalog/*` routes (live on hnbcrm.com since 2026-12-23). Nine new tools for the optional Catalog module (see "Catalog" below): search, get, list business fields, create, update, set availability, bulk upsert (up to 100, `dryRun` required), archive and flag. No change to existing tools.

## Release 0.9.0 (117 tools)

Needs the backend with the lead contact stamps (live on hnbcrm.com since 2026-12-20). `crm_list_leads` gains `noTeamContactForDays` (1-365): leads with no message from the team for at least N days (requires boardId or stageId; one capped page). No new tools.

## Release 0.8.0 (117 tools)

Published on 2026-12-18. 30 new tools over 0.7.0 (87 → 117). The notes below, from "Inbox and SDR" down to "v0.8", are all part of 0.8.0 (they were written as the round went on, so each one states the tool count at that moment). Breaking changes for existing integrations are listed in the repository `CHANGELOG.md` (`[Unreleased]` › "Mudanças incompatíveis").

## Inbox and SDR note (MCP server 0.8.0)

10 new tools (116 in total), over new REST routes: `crm_find_contact` (exact phone/e-mail lookup: **search before you create**), `crm_mark_conversation_read`, `crm_archive_conversation`, `crm_assume_conversation`, `crm_get_conversation_ai_state`, `crm_pause_conversation_ai`, `crm_upload_file`, `crm_get_file_url`, `crm_request_human_approval` and `crm_list_field_definitions`. Three prompts: `triage_inbox_queue`, `qualify_and_advance_lead`, `book_appointment`. New resource `hnbcrm://lead-sources`.

What changed: `crm_create_lead` now calls `POST /api/v1/leads/create` and **never sends anything to the customer** (no welcome, no conversation; `note` is an internal note); the site capture `POST /api/v1/inbound/lead` is unchanged and has no tool. `crm_create_contact` refuses a duplicate phone/e-mail with 409 `duplicate` + `contactId` (`allowDuplicate: true` forces). `crm_list_conversations` works as a queue (`unread`, `assignedTo=me|unassigned|<id>`, `archived`, newest message first) and returns a compact view by default (`view: "full"` for the old rows). `crm_list_leads` takes `contactId`. `crm_send_message` takes `attachments` (file ids from `crm_upload_file`). `crm_update_lead` accepts `qualification: null` to clear it. `crm_update_campaign` refuses unknown fields and requires the complete `pacing` object. `crm_get_group_messages` returns `monitored` (and a `warning` when the room is not followed). `crm_list_scheduling_pending` takes `limit`. The opt-out error of `crm_start_conversation` now carries `status`. An invalid `limit` or a body that is not JSON is a 400 on every route.

## End-to-end fixes note (MCP server 0.8.0)

New tool `crm_delete_file` (117 in total): the old `DELETE /api/v1/files/:id` never matched in the Convex router, so a file uploaded by mistake could not be removed. **Breaking:** an invalid `cursor` on any list (`crm_list_leads`, `crm_list_contacts`, `crm_list_conversations`, `crm_list_tasks`, `crm_list_handoffs`, `crm_get_activities`, …) is now a 400 `invalid_cursor` instead of an empty page with `hasMore: false`: start over without the cursor. A read-only key gets 403 on every write, `PUT /notifications/preferences` included. With an agent key, a `contactId`/`leadId` that is not the conversation's is a 409 `agent_policy` (`outro_contato`/`outro_lead`), and rescheduling/cancelling with the AI change tools off is a 409 `agent_policy` (`mudancas_desligadas`, was 403). The agent send cap (429 `send_cap`) is reported as such, with how long to wait.

## Events and incremental sync note (MCP server 0.8.0)

Two new tools (106 in total, with `crm_whoami`): `crm_poll_events` pulls the same events webhooks deliver (the organization turns the feed on in Settings → Event feed; off by default) and `crm_list_event_types` lists the event catalog. `crm_list_leads`, `crm_list_contacts`, `crm_list_conversations` and `crm_list_tasks` accept `updatedSince` (epoch ms or ISO 8601) for incremental sync: only what changed from that instant, oldest first, raw records, not combinable with the other filters. `crm_list_handoffs` accepts `conversationId`, `leadId` and `since` (created or resolved from that instant). Deploy the backend before upgrading the package.

## Permissions and agent keys note (MCP server 0.8.0)

New tool `crm_whoami` and resource `hnbcrm://me` (`GET /api/v1/me`): organization, member, key (`actsAs: agent | person`, `readOnly`), effective permissions (key ∩ member) and rate limits. The server now sends `instructions` on initialize: start with `crm_whoami`; never give person-only acknowledgements; when refused for being an agent, leave the work ready and ask a human. Writes need a write level (`leads: edit_own`, `inbox: reply` to send or hand off, `tasks: edit_own`); read-only keys get 403. Agenda tools work with agent keys under the organization's AI booking policy (`off` = 403, `propose` = `pending_approval`, `auto` = booked) and need the customer's `conversationId`; `force`, status changes, closures, conflicts and party bookings stay person-only.

## v0.8 note (MCP server 0.8.0)

16 new tools (103 in total) over REST routes that already existed, plus client guardrails (see above). New tools: `crm_list_lead_sources`; `crm_assign_task`, `crm_list_overdue_tasks`; `crm_send_template_message`; `crm_update_campaign`, `crm_delete_campaign`, `crm_preview_campaign_audience`, `crm_retry_failed_campaign_recipients`, `crm_get_campaign_safe_defaults`, `crm_sync_whatsapp_templates`, `crm_get_whatsapp_tier`; `crm_get_group_messages`, `crm_set_group_monitored`, `crm_sync_groups`, `crm_update_group_post`, `crm_reject_group_post`.

What changed in existing tools and routes: `crm_get_messages` returns the **most recent** messages first, paginated with `limit` (default 50, max 200) and `cursor` (an unknown conversation is a 404). The list tools (`crm_list_leads`, `crm_list_conversations`, `crm_list_handoffs`, `crm_get_activities`, `crm_get_messages`) take `limit` and `cursor`. Task dates (`dueDate`, `dueBefore`, `dueAfter`, recurrence end) accept milliseconds or ISO 8601; an ISO date without offset is read in the **organization's timezone**, and a date only means 23:59 there. `crm_update_task` now applies `assignedTo` (`null` unassigns) and `checklist`; `crm_update_lead` accepts `qualification`; `crm_search_tasks` searches by text again; `crm_list_overdue_tasks` paginates correctly (a cursor from an older version is a 400). Campaigns: `crm_retry_failed_campaign_recipients` is refused on a canceled campaign, and on a paused one re-queues the failures **without resuming** (`resumeRequired: true`). Group posts: on an ACTIVE post, changing groups, schedule or content (and `onMissedApproval: "send"`) needs `campaigns:full`; edit a paused post with `manage` and a human reactivates it in the app. Scheduling: `crm_get_appointment` returns `customerNotices[]`/`reminders[]` with `delivery` (`sent`, `failed`, `pending`) and, for a group, `party` (`size`, `siblings`); only `sent` means the customer was told. Appointments carry `expired: true` when a proposal went unanswered past its deadline, and `crm_preview_appointment`/`crm_book_appointment` accept `fromAppointmentId` to book again from an existing appointment (inherits the conversation, human keys only). `crm_update_notification_preferences` now edits all 30 notification flags (11 were missing). Deploy the backend before upgrading the package: the new tools read fields only the new backend returns.

## Release 0.7.0 (scheduling safety, 87 tools)

Published on 11/12/2026. No new tools (still 87); only the scheduling tools changed. `notifyCustomer` on book, reschedule, cancel, status change and conflict resolution: through the API/MCP the customer is told **only with an explicit `true`** (omitted or `false` = no message; `cancelledBy: "client"` only records it). `allowResourceFallback` (default `false`): the requested room or professional is never swapped silently; a closed or blocked resource is a 409 with severity `warn`. `force` accepts the pair form `CODE:resourceId`, accepting a warning only for that resource. `crm_book_appointment` takes `companions` (group booking, 1 to 3 companions, all or nothing, idempotent per group). `reject` only applies to a pending proposal; on any other status it is a 400 and nothing changes (use `crm_cancel_appointment`).

## Scheduling note (Agenda v2, MCP server 0.6.0)

19 new tools (87 in total): 17 `crm_*` scheduling tools plus `calendar_complete_event` and `calendar_cancel_event` (internal calendar events). They call `/api/v1/scheduling/*`, which applies the **same rules as the app screens**. The organization needs the optional **Scheduling** module on; reads need `agenda: view_own` (a `view_own` key only sees appointments where its member is the professional or the creator), writes need `agenda: edit`, closing the whole agenda needs `agenda: manage`. Dates are local (`YYYY-MM-DDTHH:mm` in the organization timezone); answers also carry ISO with offset and `timezone`.

Rules for agents: **never invent a time** (offer and book only times returned by `crm_find_slots`); **always preview** (`crm_preview_appointment`) before `crm_book_appointment`; **`idempotencyKey` is required** to book (reuse the same key only to retry the identical request); on a **409** the tool result carries `violations` and `alternatives` (up to 3 times in the `Slot` format): offer one of them instead of retrying. `force` accepts only warning codes a human decided to accept, never capacity. `crm_close_resource` and `crm_reopen_resource` are preview-first (`mode: "preview"` by default; commit needs `acceptAffected` and `expectedAffected`). Agent keys (every AI member key, and human keys created as agent) book, reschedule and cancel under the built-in AI booking policy; status, resources and conflicts stay person-only (see the permissions note above).

## Contact type note ("not a customer / back to lead", MCP server 0.5.0)

No new tools (still 68). Contacts carry `relation`: `customer` (confirmed lead), `personal`, `team`, `supplier`, `partner`, `automated` (not a customer) or absent (not classified, treated as a customer). For a non-customer the built-in AI attendant never replies or processes messages (no LLM, transcription, image reading or translation), follow-ups and campaigns skip it and its open leads are archived. `crm_update_contact` accepts `relation` (`null` clears; `customer` restores the most recent lead or creates one); changing it needs `contacts: edit` and a key of a **human** member (AI member keys get 403). `POST /contacts/update` now requires `contacts: edit` (it was `contacts: view`). `crm_list_contacts` accepts `relation` (a type, `none` or `non_customer`) plus `limit`/`cursor`; with a filter a page may come back short with `hasMore: true`. `crm_list_conversations` shows `contactRelation` (mirror of the contact type).

## v0.80 note (automatic translation, MCP server 0.4.0)

No new tools (still 68). When the organization turns on the optional translation module, `crm_get_messages` returns `translatedText` (the message in the team's language) and `metadata.translation` on each message; `content` is always the text that travelled the channel. `crm_send_message` gains an optional `language`: `"auto"` (translate to the conversation's language), `"off"` (send as written) or a language code such as `es`. Omitted, the conversation's own behaviour applies, so existing integrations are unchanged. `crm_create_contact` and `crm_update_contact` accept `preferredLanguage` (a language code such as `es`, `en`, `pt-BR`; `""` clears it on update; an invalid code is a 400). Each message's `metadata.translation` is `{ status, role, sourceLang, targetLang, engine, reason?, edited? }`; an outgoing message held by the translation step has `deliveryStatus: "failed"` and nothing is sent. An invalid `language` on send is a 400.

## v0.67 note (start a conversation, international phones)

Two new tools: `crm_list_whatsapp_channels` and `crm_start_conversation` (MCP server 0.3.0, 68 tools). List the channels, then start with `channelConfigId` + `phone` (or `contactId`). On a **bridge** number the phone is verified with the gateway and the canonical WhatsApp spelling is adopted (`phoneChanged`); a number without WhatsApp is refused. `content` (first message) works only on bridge — on an official (Meta) number the new conversation is outside the 24h window, so open it and send a template. An opted-out number returns 409 `optOut: true`: set `optOutAck: true` **only after a human confirmed** contacting that person. Needs `inbox: reply` (plus `contacts: edit` / `leads: edit_own` when a contact/lead is created). Phones without a country code get the **organization's default country** (Settings → Organization profile; Brazil +55 when unset); send `+` and the country code for contacts outside it.

## v0.65 note (anti-bot guardrail)

`crm_list_handoffs` now accepts `status=canceled` and every handoff carries `origin` (`human`, `ai_keyword`, `ai_tool`, `ai_failure`, `bot_suspect`). `bot_suspect` is raised by the built-in WhatsApp attendant when the other side looks like a bot (auto-reply, ticket confirmation, newsletter, another AI assistant): the AI stops replying, the lead gets a tag (default `bot-suspeito`) and `crm_list_conversations` shows `botSuspicion` on that conversation. Rejecting such a handoff (`crm_reject_handoff`) means "it is a real person" and hands the conversation back to the AI — only do it after a human checked.

## v0.63 note (Central de atendimento)

The read tools (e.g. `crm_get_lead`, `crm_list_conversations`) return the raw documents from the REST API, so the v0.63 fields (`unitId`, `departmentId`, `assignedTo`, `contactKind`, `firstInboundAt`, `firstResponseAt`, `firstResponderType`, `attribution`) show up automatically when the organization uses the optional Central modules. No new tools were added: transfers, outcomes and ad spend have no MCP/REST write routes yet.

## Configuration

### Claude Desktop

Add to `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "hnbcrm": {
      "command": "npx",
      "args": ["-y", "hnbcrm-mcp"],
      "env": {
        "HNBCRM_API_URL": "https://SEU-DEPLOYMENT.convex.site",
        "HNBCRM_API_KEY": "your-api-key"
      }
    }
  }
}
```

### Claude Code

Add to your project's `.mcp.json`:

```json
{
  "mcpServers": {
    "hnbcrm": {
      "command": "npx",
      "args": ["-y", "hnbcrm-mcp"],
      "env": {
        "HNBCRM_API_URL": "https://SEU-DEPLOYMENT.convex.site",
        "HNBCRM_API_KEY": "your-api-key"
      }
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` in your project root:

```json
{
  "mcpServers": {
    "hnbcrm": {
      "command": "npx",
      "args": ["-y", "hnbcrm-mcp"],
      "env": {
        "HNBCRM_API_URL": "https://SEU-DEPLOYMENT.convex.site",
        "HNBCRM_API_KEY": "your-api-key"
      }
    }
  }
}
```

### VS Code

Add to your VS Code settings or workspace `.vscode/mcp.json`:

```json
{
  "mcpServers": {
    "hnbcrm": {
      "command": "npx",
      "args": ["-y", "hnbcrm-mcp"],
      "env": {
        "HNBCRM_API_URL": "https://SEU-DEPLOYMENT.convex.site",
        "HNBCRM_API_KEY": "your-api-key"
      }
    }
  }
}
```

### Hermes Agent

Add to `~/.hermes/config.yaml`:

```yaml
mcp_servers:
  hnbcrm:
    command: npx
    args: ["-y", "hnbcrm-mcp"]
    env:
      HNBCRM_API_URL: "https://SEU-DEPLOYMENT.convex.site"
      HNBCRM_API_KEY: "your-api-key"
```

To also install the agent skill (agentskills.io standard, native to Hermes):

```bash
cp -r .claude/skills/hnbcrm/ ~/.hermes/skills/hnbcrm/
```

### OpenClaw

Add to your OpenClaw MCP configuration:

```json
{
  "mcpServers": {
    "hnbcrm": {
      "command": "npx",
      "args": ["-y", "hnbcrm-mcp"],
      "env": {
        "HNBCRM_API_URL": "https://SEU-DEPLOYMENT.convex.site",
        "HNBCRM_API_KEY": "your-api-key"
      }
    }
  }
}
```

To also install the agent skill:

```bash
cp -r .claude/skills/hnbcrm/ ~/.openclaw/workspace/skills/hnbcrm/
```

## Tools Reference

### Leads (8 tools)

| Tool | Description |
|------|-------------|
| `crm_create_lead` | Create a lead for internal work (never sends anything to the customer); reuses the contact by phone/e-mail; `note` = internal note |
| `crm_list_leads` | List leads, filtered by board, stage, assignee or contact; `updatedSince` for incremental sync |
| `crm_get_lead` | Get full details of a specific lead |
| `crm_update_lead` | Update lead properties (title, value, priority, tags, etc.) |
| `crm_delete_lead` | Permanently delete a lead |
| `crm_move_lead` | Move a lead to a different pipeline stage |
| `crm_assign_lead` | Assign a lead to a team member or unassign |
| `crm_list_lead_sources` | List the lead sources configured for the organization |

### Contacts (8 tools)

| Tool | Description |
|------|-------------|
| `crm_list_contacts` | List all contacts in the organization; `updatedSince` for incremental sync |
| `crm_get_contact` | Get full contact details including enrichment data |
| `crm_create_contact` | Create a new contact |
| `crm_update_contact` | Update contact information |
| `crm_enrich_contact` | Write enrichment data (fields + source + confidence) to a contact |
| `crm_get_contact_gaps` | Get which fields are missing on a contact |
| `crm_search_contacts` | Search contacts by name, email, or company |
| `crm_find_contact` | Exact lookup by phone (any format) and/or e-mail — search before you create |

### Conversations and inbox (11 tools)

| Tool | Description |
|------|-------------|
| `crm_list_conversations` | The inbox queue: `unread`, `assignedTo` (me/unassigned/id), `archived`, by last message; compact view by default; `updatedSince` for incremental sync |
| `crm_get_messages` | Get a conversation's messages, most recent first, paginated with `limit`/`cursor` (with `translatedText` / `metadata.translation` when the translation module is on) |
| `crm_send_message` | Send a message or internal note in a conversation; optional `language` (`auto`, `off` or a code) for translation |
| `crm_list_whatsapp_channels` | List the organization's active WhatsApp numbers that can start conversations |
| `crm_start_conversation` | Start a 1:1 WhatsApp conversation (verifies the number on bridge, reuses or creates the lead) |
| `crm_send_template_message` | Send an approved Meta template into a conversation (re-engage outside the 24h window); `idempotencyKey` required; 409 `optOut` unless a human confirmed |
| `crm_mark_conversation_read` | Mark a conversation as read (leaves the unread queue) |
| `crm_archive_conversation` | Archive or unarchive a conversation |
| `crm_assume_conversation` | Take a conversation (human: AI paused + lead; AI agent: conversation assignee) |
| `crm_get_conversation_ai_state` | Is the built-in AI acting here? mode, pause, holders, last run |
| `crm_pause_conversation_ai` | Pause or resume the built-in AI on one conversation |

### Handoffs (4 tools)

| Tool | Description |
|------|-------------|
| `crm_request_handoff` | Request AI-to-human handoff for a lead |
| `crm_list_handoffs` | List handoff requests by status (pending, accepted, rejected, canceled), `conversationId`, `leadId` or `since`; items carry `origin` |
| `crm_accept_handoff` | Accept a pending handoff (a person; an AI member only one addressed to it) |
| `crm_reject_handoff` | Reject a pending handoff with optional feedback (same rule as accept) |

### Pipeline & Analytics (6 tools)

| Tool | Description |
|------|-------------|
| `crm_whoami` | Who am I: organization, member, key (`actsAs`, `readOnly`), effective permissions, agenda policy, rate limits. Call it first |
| `crm_list_boards` | List pipeline boards and their stages |
| `crm_list_team` | List team members (humans and AI agents) |
| `crm_get_dashboard` | Get pipeline analytics (stages, sources, team, handoffs) |
| `crm_get_team_report` | Team numbers, now or for a period, with the access rules of the Team screens |
| `crm_list_field_definitions` | List the organization's custom fields (keys, types, options) |

### Activities (2 tools)

| Tool | Description |
|------|-------------|
| `crm_get_activities` | Get activity timeline for a lead |
| `crm_create_activity` | Log a note, call, or email on a lead |

### Tasks (14 tools)

| Tool | Description |
|------|-------------|
| `crm_create_task` | Create a task with optional checklist and recurrence |
| `crm_list_tasks` | List tasks with filtering and pagination; `updatedSince` for incremental sync |
| `crm_get_task` | Get full task details |
| `crm_update_task` | Update task properties |
| `crm_complete_task` | Mark a task as complete |
| `crm_delete_task` | Delete a task |
| `crm_list_my_tasks` | Get the agent's task queue sorted by urgency |
| `crm_snooze_task` | Reschedule a task reminder |
| `crm_add_task_comment` | Add a comment to a task |
| `crm_list_task_comments` | Get comments on a task |
| `crm_search_tasks` | Search tasks by text |
| `crm_bulk_complete_tasks` | Batch complete multiple tasks |
| `crm_assign_task` | Assign a task to a team member, or unassign by omitting `assignedTo` |
| `crm_list_overdue_tasks` | Open tasks past their due date, paginated with `cursor` |

### Calendar (8 tools)

| Tool | Description |
|------|-------------|
| `calendar_list_events` | List events in a date range with filters |
| `calendar_create_event` | Create an event with attendees, recurrence, and meeting URL |
| `calendar_get_event` | Get event details |
| `calendar_update_event` | Update event properties |
| `calendar_delete_event` | Delete an event |
| `calendar_reschedule_event` | Quickly reschedule an event |
| `calendar_complete_event` | Mark an event as completed (recurring events generate the next one) |
| `calendar_cancel_event` | Mark an event as cancelled |

### Scheduling (17 tools)

| Tool | Description |
|------|-------------|
| `crm_list_scheduling_services` | List the active bookable services |
| `crm_list_scheduling_resources` | List the active people, rooms and equipment |
| `crm_find_slots` | Free times for a service (window up to 7 days); the only valid source of times |
| `crm_list_agenda` | Appointments of a day or range, with a stable cursor (`conversationId` is omitted when the key's member cannot open that conversation) |
| `crm_get_appointment` | One appointment with conflicts and status history |
| `crm_list_scheduling_pending` | Proposals to approve, open conflicts, no-outcome appointments, suggestions |
| `crm_preview_appointment` | Dry run of a booking (or reschedule); writes nothing |
| `crm_book_appointment` | Book (idempotency key required; 409 with alternatives) |
| `crm_reschedule_appointment` | Move an appointment atomically |
| `crm_cancel_appointment` | Cancel an appointment |
| `crm_set_appointment_status` | approve, reject, confirm, check_in, complete, no_show |
| `crm_undo_appointment_status` | Undo the last status change |
| `crm_change_appointment_resources` | Change room, professional or equipment |
| `crm_close_resource` | Close a resource/day (or special hours, block) with a preview |
| `crm_reopen_resource` | Reopen with a preview |
| `crm_get_closure_run` | Progress of a batched closure |
| `crm_resolve_conflict` | Resolve an open conflict (resource, reschedule, cancel, manual) |

### Notifications (2 tools)

| Tool | Description |
|------|-------------|
| `crm_get_notification_preferences` | Get email notification preferences for the current agent |
| `crm_update_notification_preferences` | Update email notification preferences (e.g., disable dailyDigest) |

Opt-out model: a flag that was never set counts as enabled. The 30 flags are
`invite`, `leadAssigned`, `newMessage`, `dailyDigest`, `handoffRequested`, `handoffResolved`,
`taskAssigned`, `taskOverdue`, `taskDueSoon`, `taskCommentMention`, `aiDraftPending`,
`campaignCompleted`, `campaignPaused`, and the WhatsApp-group ones `groupJoined`, `groupMention`,
`groupPostPending`, `groupPostFailed`, `groupOpportunity`, `groupDigest`, plus (editable since 0.8.0) `aiFollowupNeedsHuman`, `conversationTransferred`, `channelSessionLost`, `aiSpendAlert`, `planAlert`, `billingNotices` and the agenda ones `agendaConflict`, `agendaActivity`, `agendaApproval`, `agendaAiBooked`, `agendaChanged`. Only the flags you send
are changed.

### Campaigns (19 tools)

WhatsApp bulk-messaging campaigns (official Cloud API or unofficial bridge). Launching always requires the human operator's explicit acknowledgements (LGPD consent; bridge ban risk) — never set those flags on your own.

| Tool | Description |
|------|-------------|
| `crm_list_campaigns` | List campaigns with status and counters |
| `crm_get_campaign` | Get a campaign (content, audience, limits, stats, timeline) |
| `crm_campaign_report` | Delivery/read/reply/opt-out rates, error breakdown, cost, progress |
| `crm_create_campaign` | Create a DRAFT campaign (text variants or Meta template + audience) |
| `crm_add_campaign_recipients` | Add recipients: phone entries (≤500) or CSV text with mapping (dry-run first) |
| `crm_launch_campaign` | Launch a draft — requires `consentAck` (+ `bridgeRiskAck` on bridge; + `newNumberRiskAck` if the bridge number is < 3 days old); refused (403) for an agent key (every AI member key, and human keys created as agent) |
| `crm_pause_campaign` | Pause sending |
| `crm_resume_campaign` | Resume a paused campaign; refused (403) for an agent key |
| `crm_cancel_campaign` | Cancel (pending recipients are skipped) |
| `crm_list_opt_outs` | Suppression list (numbers that never receive campaigns) |
| `crm_add_opt_out` | Add a phone/contact to the suppression list |
| `crm_list_whatsapp_templates` | Meta message templates cached for a channel |
| `crm_update_campaign` | Edit a draft (any field) or a paused/scheduled campaign (only description, schedule, pacing, safety); never launches |
| `crm_delete_campaign` | Permanently delete a campaign and its recipients (`confirm: true`, needs `campaigns:full`) |
| `crm_preview_campaign_audience` | Dry run of an audience: how many recipients, with a sample; sends nothing |
| `crm_retry_failed_campaign_recipients` | Re-queue failed recipients (refused if canceled; on a paused campaign it does not resume; on a completed one it sends again) |
| `crm_get_campaign_safe_defaults` | Safe pacing, daily caps and warm-up for a channel |
| `crm_sync_whatsapp_templates` | Refresh a Meta channel's cached templates from Meta |
| `crm_get_whatsapp_tier` | Read a Meta channel's messaging-limit tier |

### WhatsApp Groups (13 tools)

WhatsApp groups work on **bridge channels only**, after the risk acknowledgement on that number. Following a room is **opt-in per group**: the CRM lists every group the number belongs to but only ingests the followed ones. Group members do not become contacts or leads automatically. Joining, leaving, creating a group and changing participants are deliberately NOT exposed here — they are irreversible and reach people outside the company, so they stay in the app. **Media download policy (v0.62):** each media type (image/audio/video/document) downloads `all`, only `mentions` (default — messages directed at us) or `off`, per number with an optional per-group override (`mediaPolicy`/`effectiveMedia` on both tools below). Media the policy skips is not a failure — the message gets `metadata.mediaDeferred` (visible via `crm_get_messages`, not here) and stays downloadable on demand for 14 days in the app; there is no tool to change the policy or trigger that download.

| Tool | Description |
|------|-------------|
| `crm_list_groups` | List the groups of the org's bridge channels (subject, members, followed or not, media policy) |
| `crm_get_group` | One group with its full participant list, the room's AI policy and its media policy |
| `crm_send_group_message` | Send a message in a followed group, with `mentions` (JIDs) to notify members |
| `crm_list_group_posts` | Scheduled group posts ("every day at noon the assistant posts in group X") |
| `crm_get_group_post` | Targets, schedule, content and any text waiting for approval |
| `crm_create_group_post` | Create a DRAFT scheduled post — it never publishes; activating is a human decision in the app |
| `crm_pause_group_post` | Pause an active scheduled post |
| `crm_approve_group_post` | Approve (optionally editing) the AI text waiting for review |
| `crm_get_group_messages` | Read the latest messages of a followed group (`limit` up to 200) |
| `crm_set_group_monitored` | Follow or stop following a group; stopping deletes the stored participant list (`confirm: true`, `settings:manage`) |
| `crm_sync_groups` | Refresh the group list of a bridge number from the phone (does not follow anything) |
| `crm_update_group_post` | Edit a scheduled post (never changes its status; an active post needs `campaigns:full`) |
| `crm_reject_group_post` | Discard the AI text waiting for review (`confirm: true`) |

### Events (2 tools)

The same events webhooks deliver, pulled instead of pushed, with no public URL. The feed is **off by default**: an admin turns it on in the app (Settings → Event feed). Events are kept 7 days and show up about 5 s after they happen; phone/e-mail fields come masked; a key only receives the areas it can read, and a key restricted to its own portfolio (memberScope) gets a 403 — use the list tools with `updatedSince` instead.

| Tool | Description |
|------|-------------|
| `crm_poll_events` | Pull events after a cursor (`after`: `nextCursor` or `now`, `types`, `limit` up to 200). Keep `nextCursor`, poll every 15–30 s, call again at once while `hasMore`. `event_feed_disabled` = feed off: stop and tell the user |
| `crm_list_event_types` | Every event name with area, description, `piiFields`, `feed` and whether this key can read it |

### Files (3 tools)

| Tool | Description |
|------|-------------|
| `crm_upload_file` | Upload base64 bytes (or a local file inside `HNBCRM_UPLOAD_DIR`) and get a `fileId`; type from the extension, 16 MB default limit, content never logged |
| `crm_get_file_url` | Download URL of a message attachment, lead document or contact photo (valid while the file exists: treat it as a secret) |
| `crm_delete_file` | Delete a file uploaded through the API (`POST /api/v1/files/delete`): an attachment not used in a message yet, a lead document or a contact photo. Already in a message = 409 `file_in_message`; deleting again = 404 |

### Approvals (1 tool)

| Tool | Description |
|------|-------------|
| `crm_request_human_approval` | When the server refuses an act only a person may do: notifies the members who can decide and see the item, with a link (1 per item and 10 in total per hour; the note stays in the app) |

### Catalog (9 tools)

Optional **Catalog** module (products, services, properties, vehicles...): with it off, every tool answers 403. Prices are integer **cents**; `currentPriceCents` is the price in force now. Call `crm_catalog_list_fields` before filtering by or writing business fields. Single-item tools identify the item by exactly one of `id`, `code` or `externalCode`; an item the key cannot see answers like one that does not exist. Reading and flagging need `catalog: view`, writing needs `catalog: edit_own`; AI members never write items. Nothing is deleted through the API.

| Tool | Description |
|------|-------------|
| `crm_catalog_search` | Search (`q`) or list items with filters (category, brand, tag, availability, price range, business fields); follow `nextCursor` |
| `crm_catalog_get_item` | Full record: photos, variants, scheduled prices, business fields, attachments, open flags |
| `crm_catalog_list_fields` | Business fields, item labels and what this key may do |
| `crm_catalog_create_item` | Create one item (sends an `Idempotency-Key`); new photo URLs are downloaded |
| `crm_catalog_update_item` | Change only the fields sent; `null` clears |
| `crm_catalog_set_availability` | Availability, stock quantity or note |
| `crm_catalog_upsert_items` | Create or update up to 100 items by `externalCode`/`code`; preview with `dryRun: true` first |
| `crm_catalog_archive_item` | Hide an item from the built-in AI and sending, or restore it |
| `crm_catalog_flag_item` | Tell the owner or managers something is wrong, without changing the item |

## Prompts

| Prompt | Description |
|--------|-------------|
| `triage_inbox_queue` | Work the unread queue without answering on top of the built-in AI or a colleague |
| `qualify_and_advance_lead` | Find the person, qualify with BANT, record it and move the lead |
| `book_appointment` | Find a free slot, preview and book it for a customer |

## Resources

| URI | Description |
|-----|-------------|
| `hnbcrm://me` | Who this API key is (same data as `crm_whoami`) (JSON) |
| `hnbcrm://boards` | Pipeline boards and stages (JSON) |
| `hnbcrm://team` | Team members in the organization (JSON) |
| `hnbcrm://fields` | Custom field definitions (JSON) |
| `hnbcrm://lead-sources` | Lead sources configured in the organization (JSON) |

## Agent Skills

HNBCRM also ships an open Agent Skill (following the [AgentSkills.io](https://agentskills.io) standard) with detailed workflows, data model reference, and multi-platform setup guides. Find it at `.claude/skills/hnbcrm/` in the main repository.

## Publishing

The package is published from a tag, not by hand. Bump `version` in `mcp-server/package.json` (and the lockfile), merge to `main`, then push a tag named `mcp-vX.Y.Z` with the same version. The workflow `.github/workflows/publish-mcp.yml` checks that the tag matches the version, that the commit is on `main` and that the version is not published yet, then builds, runs the smoke test and publishes with provenance through npm trusted publishing (no token). Deploy the backend first when the release depends on new REST fields.

## Development

```bash
# Install dependencies
npm install

# Build
npm run build

# Watch mode
npm run dev
```

## License

[MIT](LICENSE)
