# HNBCRM API Reference

Complete mapping of MCP tools to REST API endpoints.

All REST endpoints are at `/api/v1/*` and require an `X-API-Key` header. MCP tools handle authentication automatically via environment variables.

API keys resolve permissions in this order: key-level permissions > team member permissions > role defaults. Keys can optionally have:
- **Scoped permissions**: Restrict a key to specific operations (e.g., read-only)
- **Expiration**: Keys with `expiresAt` are automatically rejected after expiration

---

## Permissions per route

**Every `/api/v1` route enforces a minimum permission** (category + level), checked right after the API key is authenticated. A key below the required level gets the same response on every route:

```json
{ "error": "Permissão insuficiente", "code": 403 }
```

A **read-only key** (`key.readOnly: true` in `GET /me`) gets `403 "Permissão insuficiente: esta chave é somente leitura"` on every route that is not a GET, with no exception (also `PUT /notifications/preferences`). A list `cursor` that is not the `nextCursor` of the same list is a `400 { code: "invalid_cursor" }` on every list (never an empty page): start over without it.

The required level mirrors the equivalent in-app function: where the app calls `requirePermission(ctx, org, category, level)` the route requires the same pair; where the app only requires organization membership, the route requires the category's lowest read level. A route with no entry in the table is rejected (fail-closed). Source of truth: `ROUTE_PERMISSIONS` in `convex/router.ts`.

The last column shows whether the **default** permissions of the `ai` and `agent` roles (identical: leads `edit_own`, contacts `edit`, inbox `reply`, tasks `edit_own`, reports `view`, team/settings/auditLogs/apiKeys `none`) are enough. When it says **não**, the key needs an explicit permission override (Settings → Team → member → permissions) or an admin-linked key — otherwise the MCP tool that calls it (`crm_delete_lead`, `crm_list_team`) fails with 403.

| Route | Required permission | `ai`/`agent` default is enough? |
|-------|---------------------|-------------------------------|
| `POST /api/v1/inbound/lead` | `leads: edit_own` | sim |
| `POST /api/v1/leads/create` | `leads: edit_own` | sim |
| `GET /api/v1/leads` | `leads: view_own` | sim |
| `GET /api/v1/leads/get` | `leads: view_own` | sim |
| `POST /api/v1/leads/update` | `leads: view_own` | sim |
| `POST /api/v1/leads/delete` | `leads: full` | **não** |
| `POST /api/v1/leads/move-stage` | `leads: view_own` | sim |
| `POST /api/v1/leads/assign` | `leads: view_own` | sim |
| `POST /api/v1/leads/handoff` | `inbox: view_own` | sim |
| `GET /api/v1/contacts` | `contacts: view` | sim |
| `POST /api/v1/contacts/create` | `contacts: edit` | sim |
| `GET /api/v1/contacts/get` | `contacts: view` | sim |
| `POST /api/v1/contacts/update` | `contacts: view` | sim |
| `POST /api/v1/contacts/enrich` | `contacts: edit` | sim |
| `GET /api/v1/contacts/gaps` | `contacts: view` | sim |
| `GET /api/v1/contacts/search` | `contacts: view` | sim |
| `GET /api/v1/contacts/lookup` | `contacts: view` | sim |
| `GET /api/v1/conversations` | `inbox: view_own` | sim |
| `GET /api/v1/conversations/messages` | `inbox: view_own` | sim |
| `POST /api/v1/conversations/send` | `inbox: view_own` | sim |
| `GET /api/v1/conversations/channels` | `inbox: view_own` | sim |
| `POST /api/v1/conversations/start` | `inbox: reply` (+ `contacts: edit` when it creates a contact, `leads: edit_own` when it creates a lead) | sim |
| `POST /api/v1/conversations/send-template` | `inbox: reply` | sim |
| `POST /api/v1/conversations/receive` | `inbox: reply` | sim |
| `POST /api/v1/conversations/read` | `inbox: view_own` | sim |
| `POST /api/v1/conversations/archive` | `inbox: reply` | sim |
| `POST /api/v1/conversations/assume` | `inbox: reply` | sim |
| `GET /api/v1/conversations/ai-state` | `inbox: view_own` | sim |
| `POST /api/v1/conversations/ai-pause` | `inbox: reply` | sim |
| `POST /api/v1/approvals/request` | `inbox: reply` | sim |
| `GET /api/v1/handoffs` | `inbox: view_own` | sim |
| `GET /api/v1/handoffs/pending` | `inbox: view_own` | sim |
| `POST /api/v1/handoffs/accept` | `inbox: reply` | sim |
| `POST /api/v1/handoffs/reject` | `inbox: reply` | sim |
| `POST /api/v1/files/upload-url` | `leads: edit_own` | sim |
| `POST /api/v1/files` | `leads: edit_own` | sim |
| `GET /api/v1/files/url` | `leads: view_own` | sim |
| `POST /api/v1/files/delete` | `leads: edit_own` | sim |
| `POST /api/v1/exports` | `settings: manage` | **não** |
| `GET /api/v1/exports` | `settings: manage` | **não** |
| `GET /api/v1/exports/get` | `settings: manage` | **não** |
| `GET /api/v1/exports/download` | `settings: manage` | **não** |
| `POST /api/v1/imports` | `settings: manage` | **não** |
| `GET /api/v1/imports` | `settings: manage` | **não** |
| `GET /api/v1/imports/get` | `settings: manage` | **não** |
| `POST /api/v1/imports/mapping` | `settings: manage` | **não** |
| `POST /api/v1/imports/preview` | `settings: manage` | **não** |
| `POST /api/v1/imports/confirm` | `settings: manage` | **não** |
| `POST /api/v1/imports/rollback` | `settings: manage` | **não** |
| `GET /api/v1/imports/failed-rows` | `settings: manage` | **não** |
| `GET /api/v1/boards` | `leads: view_own` | sim |
| `GET /api/v1/team-members` | só API key válida (espelha requireAuth do app) | sim |
| `GET /api/v1/field-definitions` | `leads: view_own` | sim |
| `GET /api/v1/lead-sources` | `leads: view_own` | sim |
| `GET /api/v1/activities` | `leads: view_own` | sim |
| `POST /api/v1/activities` | `leads: view_own` | sim |
| `GET /api/v1/dashboard` | `reports: view` | sim |
| `GET /api/v1/reports/team` | `reports: view` + acesso do membro (`teamReportAccess`) | sim |
| `GET /api/v1/audit-logs` | `auditLogs: view` | **não** |
| `GET /api/v1/tasks` | `tasks: view_own` | sim |
| `GET /api/v1/tasks/get` | `tasks: view_own` | sim |
| `GET /api/v1/tasks/my` | `tasks: view_own` | sim |
| `GET /api/v1/tasks/overdue` | `tasks: view_own` | sim |
| `GET /api/v1/tasks/search` | `tasks: view_own` | sim |
| `POST /api/v1/tasks/create` | `tasks: view_own` | sim |
| `POST /api/v1/tasks/update` | `tasks: view_own` | sim |
| `POST /api/v1/tasks/complete` | `tasks: view_own` | sim |
| `POST /api/v1/tasks/delete` | `tasks: view_own` | sim |
| `POST /api/v1/tasks/assign` | `tasks: view_own` | sim |
| `POST /api/v1/tasks/snooze` | `tasks: view_own` | sim |
| `POST /api/v1/tasks/bulk` | `tasks: view_own` | sim |
| `GET /api/v1/tasks/comments` | `tasks: view_own` | sim |
| `POST /api/v1/tasks/comments/add` | `tasks: view_own` | sim |
| `GET /api/v1/calendar/events` | `agenda: view_own` | sim |
| `GET /api/v1/calendar/events/get` | `agenda: view_own` | sim |
| `POST /api/v1/calendar/events/create` | `agenda: edit` | sim |
| `POST /api/v1/calendar/events/update` | `agenda: edit` | sim |
| `POST /api/v1/calendar/events/delete` | `agenda: edit` | sim |
| `POST /api/v1/calendar/events/reschedule` | `agenda: edit` | sim |
| `POST /api/v1/calendar/events/complete` | `agenda: edit` | sim |
| `POST /api/v1/calendar/events/cancel` | `agenda: edit` | sim |
| `GET /api/v1/scheduling/services` | `agenda: view_own` | sim |
| `GET /api/v1/scheduling/resources` | `agenda: view_own` | sim |
| `GET /api/v1/scheduling/slots` | `agenda: view_own` | sim |
| `GET /api/v1/scheduling/appointments` | `agenda: view_own` | sim |
| `GET /api/v1/scheduling/appointments/get` | `agenda: view_own` | sim |
| `GET /api/v1/scheduling/pending` | `agenda: view_own` | sim |
| `POST /api/v1/scheduling/appointments/preview` | `agenda: edit` | sim |
| `POST /api/v1/scheduling/appointments/book` | `agenda: edit` | sim |
| `POST /api/v1/scheduling/appointments/reschedule` | `agenda: edit` | sim |
| `POST /api/v1/scheduling/appointments/cancel` | `agenda: edit` | sim |
| `POST /api/v1/scheduling/appointments/status` | `agenda: edit` | sim |
| `POST /api/v1/scheduling/appointments/undo-status` | `agenda: edit` | sim |
| `POST /api/v1/scheduling/appointments/resources` | `agenda: edit` | sim |
| `POST /api/v1/scheduling/resources/day` | `agenda: edit` (`manage` without `resourceId`) | sim |
| `POST /api/v1/scheduling/resources/reopen` | `agenda: edit` (`manage` without `resourceId`) | sim |
| `GET /api/v1/scheduling/closures/get` | `agenda: view_all` | sim |
| `POST /api/v1/scheduling/conflicts/resolve` | `agenda: edit` | sim |
| `GET /api/v1/notifications/preferences` | só API key válida (self-scoped) | sim |
| `PUT /api/v1/notifications/preferences` | só API key válida (self-scoped) | sim |
| `GET /api/v1/groups` | `inbox: view_own` | sim |
| `GET /api/v1/groups/get` | `inbox: view_own` | sim |
| `GET /api/v1/groups/messages` | `inbox: view_own` | sim |
| `POST /api/v1/groups/send` | `inbox: view_own` | sim |
| `POST /api/v1/groups/monitor` | `settings: manage` | **não** |
| `POST /api/v1/groups/sync` | `settings: manage` | **não** |
| `GET /api/v1/group-posts` | `campaigns: view` | sim |
| `GET /api/v1/group-posts/get` | `campaigns: view` | sim |
| `POST /api/v1/group-posts/create` | `campaigns: manage` | **não** |
| `POST /api/v1/group-posts/update` | `campaigns: manage` | **não** |
| `POST /api/v1/group-posts/activate` | `campaigns: full` | **não** |
| `POST /api/v1/group-posts/pause` | `campaigns: manage` | **não** |
| `POST /api/v1/group-posts/approve` | `campaigns: manage` | **não** |
| `POST /api/v1/group-posts/reject` | `campaigns: manage` | **não** |
| `GET /api/v1/events` | só API key válida; cada evento exige a permissão da ÁREA dele (filtrado no servidor; tipo pedido sem permissão = 403; carteira restrita = 403) | sim (só as áreas que o papel lê) |
| `GET /api/v1/events/types` | só API key válida (catálogo de nomes) | sim |

Public routes (no API key, no permission): `GET /api/v1/forms/public`, `POST /api/v1/forms/public/submit`, `POST /api/v1/forms/public/partial`, `POST /api/v1/forms/experiment/view`, `GET /api/v1/embed.js`, `GET /api/v1/openapi.json`, `POST /api/v1/webhooks/resend`.

---

## Lead Management

### crm_create_lead

Create a lead for internal work. **Never sends anything to the customer** (no welcome, no conversation, no outbound). Search first with `crm_find_contact`.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | yes | Lead title |
| contactId | string | no | Existing contact (do not combine with `contact`) |
| contact | object | no | `{ firstName, lastName, email, phone, company }` — an existing contact with the same phone (any format) or e-mail is reused |
| boardId / stageId | string | no | Pipeline and stage (default: tag routing or the default pipeline, first stage; no auto-assignment to the AI attendant) |
| assignedTo | string | no | Team member to assign |
| value, currency, priority, temperature, tags, customFields, sourceId | various | no | Lead fields |
| note | string | no | Internal note on the lead timeline (never a message) |
| idempotencyKey | string | no | Sent as `Idempotency-Key`; generated per call when omitted |

**REST:** `POST /api/v1/leads/create` (`leads: edit_own`). Optional `Idempotency-Key` header: the same key + same body within 24 h returns the first answer with `replayed: true` (header `Idempotent-Replayed: true`); same key + other body = 409 `idempotency_key_reused`; still running = 409 `idempotency_in_progress`.

**Response (201):** `{ success: true, leadId, contactId?, contactCreated?, boardId, stageId?, noteActivityId? }`

**Site capture (REST only, no MCP tool):** `POST /api/v1/inbound/lead` keeps its behaviour: it may create a conversation with the form message (an internal note on WhatsApp, an outbound-looking message on other channels) and, when the organization turned on the automatic welcome and the contact has a phone and the consent tag, **queues a WhatsApp welcome message**. Accepts `Idempotency-Key`. Attribution params (optional, first touch → `leads.attribution`): `utm_source`, `utm_medium`, `utm_campaign`, `utm_term`, `utm_content`, `gclid`, `fbclid`, `fbc`, `trackingCode` (≤ 200 chars), `landingUrl`, `referrer` (≤ 2048), or an `attribution` object with the same keys in camelCase. Response adds `attributionSaved` (+ `attributionTruncated`).

---

### crm_list_leads

List leads with optional filters.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| boardId | string | no | Filter by board |
| stageId | string | no | Filter by stage |
| assignedTo | string | no | Filter by assigned team member |
| contactId | string | no | Only the leads of this contact |

**REST:** `GET /api/v1/leads?boardId=X&stageId=Y&assignedTo=Z&contactId=C&limit=200&cursor=CURSOR` (an invalid `limit` is a 400)

**Response:** `{ leads: [...], nextCursor, hasMore }`

---

### crm_get_lead

Get full details of a specific lead.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | string | yes | The lead ID |

**REST:** `GET /api/v1/leads/get?id=LEAD_ID`

**Response:** `{ lead: { ... } }`

---

### crm_update_lead

Update lead properties.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | string | yes | The lead ID |
| title | string | no | New title |
| value | number | no | New value |
| priority | string | no | New priority |
| temperature | string | no | New temperature |
| tags | string[] | no | New tags |
| customFields | object | no | Custom field values |
| sourceId | string | no | New source ID |
| qualification | object | no | BANT scoring: `{ budget, authority, need, timeline: boolean, score: number }` |

**REST:** `POST /api/v1/leads/update` — Same body as MCP params

**Response:** `{ success: true }`

---

### crm_delete_lead

Permanently delete a lead.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | string | yes | The lead ID |

**REST:** `POST /api/v1/leads/delete` — Body: `{ leadId }`

**Response:** `{ success: true }`

---

### crm_move_lead

Move a lead to a different pipeline stage.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | string | yes | The lead ID |
| stageId | string | yes | Target stage ID (must belong to the lead's board) |
| closedReason | string | no | Short reason when closing (recommended for lost; sanitized, max 200 chars) |
| lossReasonKey | string | no | Loss reason key, stored only on lost stages: price, no_response, chose_competitor, timing, not_qualified, financing_denied, no_matching_option, insurance_not_accepted, no_available_slot, no_vacancy, plans_changed, shipping, out_of_stock, payment_method, schedule_mismatch, missing_feature, out_of_area, other |
| finalValue | number | no | Final deal value when closing (overwrites the lead value) |

**REST:** `POST /api/v1/leads/move-stage` — Body: `{ leadId, stageId, closedReason?, lossReasonKey?, finalValue? }`

Moving into a won/lost stage closes the lead (`closedAt`/`closedType`) and fires the `lead.won`/`lead.lost` webhook once; moving back to an open stage reopens it.

**Response:** `{ success: true }`

---

### crm_assign_lead

Assign a lead to a team member or unassign. An agent key (every AI member key, and human keys created as agent) cannot change or clear the owner of a lead that belongs to another person: HTTP 409 code human_owns_conversation with ownerMemberId and nextStep. Leads without an owner, owned by an AI member or by the key's own member can be assigned.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | string | yes | The lead ID |
| assignedTo | string | no | Team member ID (omit to unassign) |

**REST:** `POST /api/v1/leads/assign` — Body: `{ leadId, assignedTo? }`

**Response:** `{ success: true }`

---

## Contact Management

### crm_list_contacts

List all contacts in the organization with cursor-based pagination.

**MCP Parameters:** None

**REST:** `GET /api/v1/contacts?limit=500&cursor=CURSOR`

**Response:** `{ contacts: [...], nextCursor, hasMore }`

---

### crm_get_contact

Get full contact details including enrichment data.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| contactId | string | yes | The contact ID |

**REST:** `GET /api/v1/contacts/get?id=CONTACT_ID`

**Response:** `{ contact: { ... } }`

---

### crm_create_contact

Create a new contact.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| preferredLanguage | string | no | Contact's language (v0.80, translation module): `es`, `en`, `pt-BR`; invalid → 400; `""` clears on update |
| firstName | string | no | First name |
| lastName | string | no | Last name |
| email | string | no | Email address |
| phone | string | no | Phone number |
| company | string | no | Company name |
| title | string | no | Job title |
| *(all other contact fields)* | various | no | See [Data Model](DATA_MODEL.md) |

**REST:** `POST /api/v1/contacts/create` — Same body as MCP params, plus `allowDuplicate` (boolean). The phone is stored normalized (digits with country code). A contact you can see with the same phone or e-mail → **409** `{ code: "duplicate", contactId, matchedBy }`; `allowDuplicate: true` creates anyway. Optional `Idempotency-Key`.

**Response:** `{ success: true, contactId }`

### crm_find_contact

Exact lookup by phone (any format, normalized like WhatsApp; Brazilian numbers with or without the 9th digit) and/or e-mail. **Search before you create.**

**REST:** `GET /api/v1/contacts/lookup?phone=...&email=...` (`contacts: view`)

**Response:** `{ found, contacts: [{ _id, name, firstName, lastName, phone, whatsappNumber, email, company, relation, matchedBy }], normalizedPhone }`

---

### crm_update_contact

Update contact information.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| contactId | string | yes | The contact ID |
| *(any contact fields)* | various | no | Fields to update |

**REST:** `POST /api/v1/contacts/update` — Same body as MCP params

**Response:** `{ success: true }`

---

### crm_enrich_contact

Write enrichment data to a contact with provenance tracking.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| contactId | string | yes | The contact ID |
| fields | object | yes | Field values to enrich (e.g. `{ company: "Acme" }`) |
| source | string | yes | Data source name (e.g. "linkedin-profile") |
| confidence | number | no | Confidence score 0.0-1.0 |

**REST:** `POST /api/v1/contacts/enrich` — Same body as MCP params

**Response:** `{ success: true }`

---

### crm_get_contact_gaps

Identify missing/enrichable fields on a contact.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| contactId | string | yes | The contact ID |

**REST:** `GET /api/v1/contacts/gaps?id=CONTACT_ID`

**Response:** `{ contact: { missingFields: [...], enrichmentMeta: { ... } } }`

---

### crm_search_contacts

Search contacts by name, email, company, or other text.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| query | string | yes | Search text |
| limit | number | no | Max results (default 20, max 100) |

**REST:** `GET /api/v1/contacts/search?q=QUERY&limit=20`

**Response:** `{ contacts: [...] }`

---

## Conversations

### crm_list_conversations

List conversations with cursor-based pagination, optionally filtered by lead. **Use it as a queue:** `unread=true`, `assignedTo=me|unassigned|<memberId>`, `archived=true`, ordered by the last message (newest first).

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | string | no | Filter by lead (not with the queue filters) |
| channelConfigId | string | no | Filter by account (WhatsApp number, Facebook Page or Instagram account; `id` from `crm_list_whatsapp_channels`) |
| unread | boolean | no | Only conversations with unread customer messages |
| assignedTo | string | no | `me`, `unassigned` or a member id (conversation assignee) |
| archived | boolean | no | Archived instead of active |
| view | string | no | `compact` (the tool's default) or `full` |

**REST:** `GET /api/v1/conversations?leadId=X&channel=instagram&channelConfigId=Y&limit=200&cursor=CURSOR`; queue mode: `GET /api/v1/conversations?unread=true&assignedTo=me&order=lastMessage&view=compact` (any of `unread`, `assignedTo`, `order`, `archived` turns it on; page up to 200, default 50). `view` defaults to `full` on the route (same rows as before).

**Response:** `{ conversations: [...], nextCursor, hasMore }`. Compact row: `_id, kind, channel, channelConfigId, status, archived, leadId, leadTitle, contactId, contactName, contactRelation, assignedTo, leadAssignedTo, unreadCount, lastMessageAt, lastInboundAt, lastMessageDirection, lastMessagePreview, aiPaused, botSuspected, serviceWindowExpiresAt`.

### Inbox actions

| MCP tool | REST | Permission | Response |
|----------|------|------------|----------|
| `crm_mark_conversation_read` | `POST /api/v1/conversations/read` `{ conversationId }` | `inbox: view_own` | `{ success, cleared }` |
| `crm_archive_conversation` | `POST /api/v1/conversations/archive` `{ conversationId, archived? }` | `inbox: reply` | `{ success, archived, changed }`; agent key on a conversation a person took over (or unarchiving while a handoff waits for a person) = 409 `human_owns_conversation` |
| `crm_assume_conversation` | `POST /api/v1/conversations/assume` `{ conversationId }` | `inbox: reply` | `{ success, mode: "assumed" \| "assigned", changed }` — human key: AI paused + lead to them; AI key: conversation assignee (departments module), AI not paused |
| `crm_get_conversation_ai_state` | `GET /api/v1/conversations/ai-state?conversationId=` | `inbox: view_own` | `{ mode, paused, aiPausedUntil, leadAssignedTo, leadAssignedToType, conversationAssignedTo, handoffStatus, lastRun }` |
| `crm_pause_conversation_ai` | `POST /api/v1/conversations/ai-pause` `{ conversationId, paused? }` | `inbox: reply` | `{ success, paused, changed }` |

Another organization's or an invisible conversation is a 404 on all of them. The writes are audited (`metadata.via: "api"`).

### Files

| MCP tool | REST | Permission |
|----------|------|------------|
| `crm_upload_file` | `POST /api/v1/files/upload-url` → POST the bytes to the returned URL → `POST /api/v1/files` `{ storageId, name, mimeType, size, fileType }` | `leads: edit_own` |
| `crm_get_file_url` | `GET /api/v1/files/url?fileId=` → `{ fileId, url }` | `leads: view_own` |
| `crm_delete_file` | `POST /api/v1/files/delete` `{ fileId }` → `{ success, fileId, deleted }`; attachment already in a message = 409 `file_in_message`; other type/org or deleted already = 404 | `leads: edit_own` (+ own × everyone's on a lead document) |

`crm_upload_file` takes `base64` + `name`, or an absolute `path` ONLY when `HNBCRM_UPLOAD_DIR` is set (regular, non-hidden file inside it; closed by default because an agent can be steered by text it reads into uploading a secret). The type comes from the extension and is checked before sending; the server re-checks the real size and type (`POST /api/v1/files` returns them; over the limit = 400 and the blob is deleted). Limit `HNBCRM_MAX_UPLOAD_BYTES` (16 MB default); content is never logged. `GET /api/v1/files/url` only serves attachments, lead documents and contact photos; the URL lasts as long as the file: treat it as a secret. Send it with `crm_send_message` `attachments: [fileId]`. Every route is flat (the Convex router has no path parameters): the old `/files/:id` forms never matched and were removed.

### Catalog (optional module)

With the module off every route answers 403. Prices are integer cents. Single-item calls take exactly one of `id`, `code`, `externalCode`; an invisible item is the same 404 as a missing one.

| MCP tool | REST | Permission |
|----------|------|------------|
| `crm_catalog_search` | `GET /api/v1/catalog/items` | `catalog: view` |
| `crm_catalog_get_item` | `GET /api/v1/catalog/items/get` | `catalog: view` |
| `crm_catalog_list_fields` | `GET /api/v1/catalog/fields` | `catalog: view` |
| `crm_catalog_create_item` | `POST /api/v1/catalog/items/create` | `catalog: edit_own` |
| `crm_catalog_update_item` | `POST /api/v1/catalog/items/update` | `catalog: edit_own` |
| `crm_catalog_set_availability` | `POST /api/v1/catalog/items/availability` | `catalog: edit_own` |
| `crm_catalog_upsert_items` | `POST /api/v1/catalog/items/upsert` (≤ 100; `dryRun: true` first) | `catalog: edit_own` |
| `crm_catalog_archive_item` | `POST /api/v1/catalog/items/archive` (reversible) | `catalog: edit_own` |
| `crm_catalog_flag_item` | `POST /api/v1/catalog/items/flag` | `catalog: view` |

AI members never write items (403); they read and flag.

### crm_request_human_approval

When the server refuses an act only a person may do. `POST /api/v1/approvals/request` `{ kind: "campaign_launch" | "group_post_activate" | "opt_out_remove" | "custom", entityId?, note }` (`inbox: reply`). Notifies the active human members with the level of the act (campaign kinds: `campaigns: full`; custom: `inbox: reply`) who can also see the item, with a link to it in the app, and writes an audit entry. The `note` (URLs removed) shows only in the app's bell; push and Telegram carry a fixed title. No decision flow: the human decides in the app. One request per actor + kind + item per hour (custom without item: 3 per hour) and 10 per actor per hour in total → **429** `approval_throttled` with `retryAfterSeconds`. Response (201): `{ success, kind, entityType, entityId, path, notified, warning? }`.

---

### crm_get_messages

Get the messages of a conversation thread, most recent first: each page holds the latest messages not returned yet, in chronological order inside the page; `nextCursor` reads older ones. An unknown conversation (or one outside your scope) is a 404. Also works for a WhatsApp group room's conversation (its id is `group.conversationId`, from `crm_get_group`) — unlike `GET /api/v1/groups/messages`, this returns the full message document, including `metadata`.

With the optional translation module on (v0.80), each message may include `translatedText` (team-language version) and `metadata.translation` (`status`, `role`, `sourceLang`, `targetLang`, `engine`, and when present `reason` such as `long_text`, `same_language`, `short`, and `edited`). `content` is always the text that travelled the channel.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| conversationId | string | yes | The conversation ID |
| limit | number | no | Messages per page (tool default 50, max 200; REST default and max 500) |
| cursor | string | no | `nextCursor` from the previous page (invalid = 400) |

**REST:** `GET /api/v1/conversations/messages?conversationId=X&limit=50&cursor=…`

**Response:** `{ messages: [...], nextCursor, hasMore }`

On a group conversation, `metadata.mediaDeferred` on a message means its attachment was **not** downloaded by the group media policy (v0.62) — `content`/`contentType` will not describe it, there is nothing to read yet, and it is not a failure. The built-in AI attendant renders this internally as `[imagem não baixada]` (or `[áudio não baixado]`, etc.) in its own prompt history; you will not see that literal string via the API, only the `metadata.mediaDeferred` object (`{ kind, mimeType?, filename?, fileLength?, expiresAt, reason: "policy", expired?, tooBig?, rejected? }`). There is no MCP tool or REST route to download it on demand — that only exists in the app. `metadata.mediaPurged` (`{ at, kind }`) means an older attachment was later removed by the storage cleanup job; treat it the same way (nothing to read).

---

### crm_send_message

Send a message or internal note in a conversation. On Instagram and Messenger conversations the Meta service window applies: 24 hours after the contact's last message (7 days when the conversation came from an ad); outside it the message is stored as `failed` and nothing is sent. Those channels carry plain text only and have no templates.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| conversationId | string | yes | The conversation ID |
| content | string | yes | Message content |
| contentType | string | no | `text`, `image`, `file`, `audio` (default: text) |
| isInternal | boolean | no | Mark as internal note (default: false) |
| mentionedUserIds | string[] | no | Team member IDs to mention |
| language | string | no | Translation of the outgoing text (v0.80, optional module): `auto`, `off` or a language code (`es`, `en`, `pt-BR`). Default: the conversation's behaviour. Ignored for internal notes; any other value → 400 (REST) |

**REST:** `POST /api/v1/conversations/send` — Same body as MCP params

**Response:** `{ success: true, messageId }`

---

### crm_send_template_message

Send an approved Meta (Cloud API) WhatsApp template into an existing conversation, to re-engage a customer outside the 24h window. Sends a real message and may be billed by Meta: only when a human wants it. Meta channels only (bridge, Instagram and Messenger are refused with 400).

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| conversationId | string | yes | A WhatsApp conversation on a Meta channel |
| templateName | string | yes | Approved template (see `crm_list_whatsapp_templates`) |
| languageCode | string | yes | e.g. `pt_BR` |
| components | array | no | Template components with the variables |
| idempotencyKey | string | yes (tool) | 1-128 chars of `A-Za-z0-9._:-`; optional on REST |
| optOutAck | boolean | no | Only after a human confirmed messaging a number that opted out |

**REST:** `POST /api/v1/conversations/send-template` (permission `inbox: reply`); idempotency by the `Idempotency-Key` header or the `idempotencyKey` field, valid for 24 h.

**Response:** 201 `{ success, messageId, created: true }`; a repeat with the same key and data is 200 with `created: false` and nothing is resent; the same key with different data is 409 `code: "idempotency_key_reused"`. A number in opt-out is 409 `optOut: true` until `optOutAck: true` (audited as high severity; refused for agent keys). Invalid input is 400.

---

### crm_list_whatsapp_channels

List the organization's active channel accounts: WhatsApp numbers (`canStart: true`) and, when the Meta Messaging module is on, Instagram and Messenger accounts (`canStart: false`: the person must write first, so `crm_start_conversation` and templates do not apply). Never exposes tokens, gateway URLs or Page/Instagram ids.

**MCP Parameters:** none

**REST:** `GET /api/v1/conversations/channels` (permission `inbox: view_own`)

**Response:** `{ channels: [{ id, channel: "whatsapp"|"instagram"|"messenger", transport: "meta"|"bridge"|"instagram"|"messenger", accountLabel, handle, canStart, displayName, connected, provider?, phoneDisplay?, sessionState? }] }` (`provider`/`phoneDisplay` only on WhatsApp)

**Instagram & Messenger rules:** starting a conversation or sending a template on these channels returns 400 "Instagram e Messenger não permitem iniciar conversa nem templates; a pessoa precisa escrever primeiro."; `POST /conversations/receive` with `channel: "instagram"|"messenger"` needs `contactId` plus a `channelConfigId` of the same organization and channel (no `contactPhone`); messages typed outside the CRM arrive as outbound with `metadata.via: "device"` and `metadata.viaApp`; webhooks `message.received`/`message.sent` carry `channel`, and `channel.session_lost` uses `provider: "instagram"|"messenger"` with state `reauth_required` or `revoked`.

---

### crm_start_conversation

Start a 1:1 WhatsApp conversation from the team side (v0.66/v0.67).

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| channelConfigId | string | yes | Number to use (`id` from `crm_list_whatsapp_channels`) |
| phone | string | one of phone/contactId | Normalized with the organization's default country unless typed with `+`/`00` |
| contactId | string | one of phone/contactId | Existing contact |
| firstName / lastName | string | no | Used when a contact is created |
| boardId / stageId | string | no | Used when a lead is created (default: default board, first stage) |
| content | string | no | First message — **bridge only** |
| optOutAck | boolean | no | Set only after a human confirmed contacting an opted-out number |

**REST:** `POST /api/v1/conversations/start` — Same body as MCP params. Permission `inbox: reply`, plus `contacts: edit` when a contact is created and `leads: edit_own` when a lead is created.

**Behavior:**
- Phone normalized with the organization's default country (`settings.defaultCountryCode`, Brazil +55 when unset) unless typed with `+`/`00`; the typed country's rules then apply.
- On **bridge** channels the number is verified with the gateway first (`/user/check` + `/user/lid`). Not on WhatsApp → 400 "Este número não tem WhatsApp — confira os dígitos". The canonical spelling WhatsApp uses is adopted (e.g. Brazilian numbers registered without the 9th digit): `phoneChanged: true` when it differs from what was sent; `verified: false` when the gateway could not be reached (the conversation is still created).
- Every 1:1 conversation hangs off a lead: the contact's most recent lead (and its WhatsApp conversation, unarchived) is reused; otherwise a lead is created, assigned to the API key's team member (never the AI attendant), source "Conversa iniciada pela equipe". An existing conversation is switched to the chosen number (`channelSwitched`).
- `content` is accepted only on bridge. On Meta a new conversation is outside the 24h window: it opens empty and the first message must be a template via `POST /api/v1/conversations/send-template`.
- Opted-out number → **409** `{ error, code: 409, optOut: true }` until resent with `optOutAck: true` (explicit human acknowledgement; audited, high severity).
- Agent key: with `content`, a person who took over any other non-archived 1:1 conversation of the same lead, or a handoff waiting for a person, → **409** `human_owns_conversation`. Without `content`, an agent cannot switch the number of, or unarchive, a conversation a person took over or whose lead has a handoff waiting for a person (same 409). A person serving the same customer in another lead or in a contact with the same number is refused too (`heldVia: "contact"`), and an agent key cannot add a different number to that customer, nor delete or close (won/lost) the lead being served. For every caller, the lead a person is serving wins over newer leads of the contact (won, lost or archived leads do not count). Limits: the 50 most recent leads of each contact, up to 5 contacts with the same number. `/inbound/lead` and `/leads/create` answer `phoneNotSaved: true` when the phone sent was not stored on the contact (kept in a note on the lead).

**Response (201):** `{ success: true, conversationId, leadId, contactId, createdContact, createdLead, createdConversation, unarchived, channelSwitched, messageId?, verified, canonicalPhone, phoneChanged, verifyReason? }`

**Errors:** 400 validation (PT-BR message), 403 permission, 409 opt-out.

---

## Tasks (added tools)

### crm_assign_task

`POST /api/v1/tasks/assign` with `{ taskId, assignedTo? }`; omit `assignedTo` to unassign. A task outside the caller's scope is "Task not found". The API does not tell your tasks from other people's: reassign someone else's only when a human asked.

### crm_list_overdue_tasks

`GET /api/v1/tasks/overdue?limit&cursor`: open tasks past their due date, latest due date first. Tool `limit` default 200, max 500. Response `{ tasks, hasMore, nextCursor }`. A key restricted to its own portfolio sees only its own tasks. A cursor from an older version is a 400.

### Task dates and updates

`dueDate`, `recurrence.endDate` and the filters `dueBefore`/`dueAfter` accept epoch ms or ISO 8601 (invalid = 400). ISO with `Z` or an offset is that instant; ISO without offset is local time in the organization's timezone; a date alone is 23:59 there. `POST /api/v1/tasks/update` applies `assignedTo` (`null` unassigns) and `checklist`; `GET /api/v1/tasks/my` accepts `limit`.

---

## Handoffs

### crm_request_handoff

Request an AI-to-human (or human-to-human) handoff for a lead. Tell the customer BEFORE requesting the handoff: while it waits for a person, your messages to the customer are refused (internal notes still work). The refusal is 409 `human_owns_conversation` with `handoffPending: true`, for agent keys only.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | string | yes | The lead ID |
| reason | string | yes | Why the handoff is needed |
| toMemberId | string | no | Target team member (null = any human) |
| summary | string | no | Conversation summary |
| suggestedActions | string[] | no | Recommended next steps |

**REST:** `POST /api/v1/leads/handoff` — Same body as MCP params

**Response:** `{ success: true, handoffId }`

---

### crm_list_handoffs

List handoff requests by status with cursor-based pagination.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| status | string | no | `pending`, `accepted`, `rejected`, `canceled` |
| conversationId | string | no | Only handoffs of this conversation |
| leadId | string | no | Only handoffs of this lead |
| since | number or string | no | Created OR resolved from this instant (epoch ms or ISO 8601), ascending by the change |

**REST:** `GET /api/v1/handoffs?status=pending&limit=200&cursor=CURSOR` (also `conversationId`, `leadId`, `since`)

**Response:** `{ handoffs: [...], nextCursor, hasMore }` — each item carries `origin` (`human`, `ai_keyword`, `ai_tool`, `ai_failure`, `bot_suspect`). `bot_suspect` (v0.65) = the built-in AI attendant stopped replying because the other side looks like a bot and wants a human to verify.

---

### crm_accept_handoff

Accept a pending handoff. An act of a person: an agent key (every AI member key, and human keys created as agent) gets HTTP 403 code human_ack_required. The one exception is an AI member resolving a handoff that ANOTHER member addressed to it (toMemberId = the AI member).

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| handoffId | string | yes | The handoff ID |
| notes | string | no | Optional acceptance notes |

**REST:** `POST /api/v1/handoffs/accept` — Body: `{ handoffId, notes? }`

**Response:** `{ success: true }`

---

### crm_reject_handoff

Reject a pending handoff with optional feedback. On a `bot_suspect` handoff, rejecting means "the other side is a real person": the bot suspicion is cleared, the bot tag removed and the conversation returns to the AI attendant. Same rule for agent keys as `crm_accept_handoff`.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| handoffId | string | yes | The handoff ID |
| notes | string | no | Reason for rejection |

**REST:** `POST /api/v1/handoffs/reject` — Body: `{ handoffId, notes? }`

**Response:** `{ success: true }`

---

## Pipeline & Reference

### crm_list_boards

List all pipeline boards with their stages.

**MCP Parameters:** None

**REST:** `GET /api/v1/boards`

**Response:** `{ boards: [{ ...board, stages: [...] }] }`

Each stage has `isClosedWon` and `isClosedLost` booleans indicating terminal stages.

---

### crm_list_team

List all team members in the organization.

**MCP Parameters:** None

**REST:** `GET /api/v1/team-members`

**Response:** `{ members: [...] }`

**People inside other records** (`assignee` on leads, conversations and tasks, `creator` on a task, `author` on a task comment, `sender` on a message, `fromMember`, `toMember` and `acceptedBy` on a handoff) come as a short card: `_id`, `name`, `type`, `role`, `status`, `removed` (true when the person left the team) and, for AI members that have one, `agentProfile: { kind }`. Keys with `team: view` also get `email`, when the member has one. Keys of the `agent` and `ai` roles do not have `team: view` by default, so they do not get the embedded `email`: to match people by e-mail, use or create a key with `team: view` (the member behind the key needs it too). For anything else about a member, call `GET /api/v1/team-members` with a key that has `team: view` and match by `_id`.

Members have `type: "human" | "ai"`, `role: "admin" | "manager" | "agent" | "ai"`, and optional `permissions` object with 9 granular RBAC categories. When `permissions` is null, role-based defaults apply.

> **Note:** Team management operations (invite, update, remove, reactivate) are Convex-only mutations and are not available via the REST API. Use the Convex client for these operations.

---

### crm_get_dashboard

Get pipeline analytics and summary statistics.

**MCP Parameters:** None

**REST:** `GET /api/v1/dashboard`

**Response:** `{ totalLeads, leadsByStage, leadsBySource, recentActivity, teamPerformance, ... }`

---

### crm_get_team_report

Os números das telas de Equipe, sem telefone, e-mail nem conteúdo de mensagem (exceção: motivo de perda escrito à mão, até 120 caracteres, para a gestão com leitura de leads). Gestão vê a equipe; os demais só a própria ficha (`memberId`); chave que age como agente (membro de IA, ou de pessoa com `actsAs: agent`) só vê a equipe ou outra pessoa com `reports: full` na chave. `notMeasured` lista os campos sem medição: diga "não medido", nunca 0; antes de `measuredSince` (ou com ele `null`) vale o mesmo.

**MCP Parameters:** `view` (`now` padrão | `period` | `tasks` | `tasks_period`), `from`/`to` (AAAA-MM-DD, obrigatórios em `period` e `tasks_period`, até 92 dias), `memberId` (opcional; não vale nas visões de tarefas)

**Tarefas:** `view=tasks` traz abertas, atrasadas e com prazo hoje por pessoa e por agente de IA, mais as sem responsável (quem só vê o próprio recebe as suas); `view=tasks_period` traz criadas e concluídas por dia, no prazo e com atraso e o tempo mediano até concluir. As duas também exigem `tasks: view_own` na chave. Para a lista das atrasadas, `crm_list_overdue_tasks`.

**REST:** `GET /api/v1/reports/team`

---

### Field Definitions

MCP tool: `crm_list_field_definitions` (also the resource `hnbcrm://fields`).

**REST:** `GET /api/v1/field-definitions`

**Response:** `{ fields: [...] }`

---

### crm_list_lead_sources

**REST:** `GET /api/v1/lead-sources`

**Response:** `{ sources: [...] }`

---

## Activities

### crm_get_activities

Get the activity timeline for a lead with cursor-based pagination.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | string | yes | The lead ID |
| limit | number | no | Max results (default 50, max 200) |

**REST:** `GET /api/v1/activities?leadId=X&limit=50&cursor=CURSOR`

**Response:** `{ activities: [...], nextCursor, hasMore }`

---

### crm_create_activity

Log an activity on a lead.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | string | yes | The lead ID |
| type | string | yes | `note`, `call`, `email_sent` |
| content | string | no | Activity description |
| metadata | object | no | Additional structured data |

**REST:** `POST /api/v1/activities` — Same body as MCP params

**Response:** `{ success: true, activityId }`

---

## Audit Logs

### Audit Logs (REST only)

**REST:** `GET /api/v1/audit-logs`

**Query params:** `entityType`, `action`, `severity`, `actorId`, `startDate`, `endDate`, `cursor`, `limit` (all optional)

**Response:** `{ logs: [...], nextCursor, hasMore }`

---

## Calendar

### calendar_list_events

List calendar events in a date range with optional filters.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| startDate | number | yes | Start of date range (timestamp ms) |
| endDate | number | yes | End of date range (timestamp ms) |
| assignedTo | string | no | Filter by assigned team member |
| eventType | string | no | Filter by event type |
| status | string | no | Filter by status |
| leadId | string | no | Filter by associated lead |
| contactId | string | no | Filter by associated contact |
| includeTasks | boolean | no | Include tasks with dueDate in range (default: true) |

**REST:** `GET /api/v1/calendar/events?startDate=X&endDate=Y&assignedTo=Z&eventType=T&status=S&leadId=L&contactId=C&includeTasks=true`

**Response:** `{ events: [...] }`

---

### calendar_create_event

Create a new calendar event.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | yes | Event title |
| eventType | string | yes | `call`, `meeting`, `follow_up`, `demo`, `task`, `reminder`, `other` |
| startTime | number | yes | Start timestamp (ms) |
| endTime | number | yes | End timestamp (ms) |
| allDay | boolean | no | All-day event (default: false) |
| description | string | no | Description |
| leadId | string | no | Associated lead |
| contactId | string | no | Associated contact |
| assignedTo | string | no | Assigned team member |
| attendees | string[] | no | Attendee team member IDs |
| location | string | no | Meeting location |
| meetingUrl | string | no | Video conference URL |
| recurrence | object | no | `{ pattern, endDate? }` |
| notes | string | no | Additional notes |

**REST:** `POST /api/v1/calendar/events/create` — Same body as MCP params

**Response:** `{ success: true, eventId }`

---

### calendar_get_event

Get full details of a calendar event.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| eventId | string | yes | The event ID |

**REST:** `GET /api/v1/calendar/events/get?id=EVENT_ID`

**Response:** `{ event: { ... } }`

---

### calendar_update_event

Update calendar event fields.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| eventId | string | yes | The event ID |
| title | string | no | New title |
| description | string | no | New description |
| eventType | string | no | New type |
| startTime | number | no | New start time |
| endTime | number | no | New end time |
| allDay | boolean | no | All-day toggle |
| location | string | no | New location |
| meetingUrl | string | no | New meeting URL |
| notes | string | no | New notes |

**REST:** `POST /api/v1/calendar/events/update` — Same body as MCP params

**Response:** `{ success: true }`

---

### calendar_delete_event

Delete a calendar event (cascades to recurring child events).

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| eventId | string | yes | The event ID |

**REST:** `POST /api/v1/calendar/events/delete` — Body: `{ eventId }`

**Response:** `{ success: true }`

---

### calendar_reschedule_event

Reschedule a calendar event to a new time.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| eventId | string | yes | The event ID |
| newStartTime | number | yes | New start timestamp (ms) |
| newEndTime | number | no | New end timestamp (auto-calculated from duration if omitted) |

**REST:** `POST /api/v1/calendar/events/reschedule` — Body: `{ eventId, newStartTime, newEndTime? }`

**Response:** `{ success: true }`

---

### Additional Calendar REST Endpoints

**POST /api/v1/calendar/events/complete** — Mark event as completed. Body: `{ eventId }`. If event has recurrence, auto-generates next instance. MCP: `calendar_complete_event`.

**POST /api/v1/calendar/events/cancel** — Mark a scheduled event as cancelled. Body: `{ eventId }`. MCP: `calendar_cancel_event`.

---

## Scheduling (Agenda v2)

Appointments for services that use resources (people, rooms, equipment), with the **same rules as the app screens**. Needs the optional Scheduling module on (otherwise `400 "Módulo não habilitado: Agenda"`). The key's member is the actor (origin `api`). An agent key (`key.actsAs = agent` in `GET /me`; always for AI members) books, reschedules and cancels under the same policy as the built-in AI (`organization.agenda.aiBookingMode`: off = 403, propose = `pending_approval`, auto = booked; reschedule/cancel need `aiChangesEnabled` (off = 409 `agent_policy` `mudancas_desligadas`), a policy refusal is `409 { code: "agent_policy", reason }`; a `contactId`/`leadId` other than the conversation's = 409 `agent_policy` `outro_contato`/`outro_lead`), sending the customer's 1:1 `conversationId`; `force`, `fromAppointmentId` and `companions` are refused. Status, undo, changing resources, closing/reopening resources and resolving conflicts are person-only (agent key = 403). The key's own permissions apply (else the member's), equal on read and write. **Limits:** lists up to 31 days per request, slots default 3 days (max 7), `pending?limit=` (default 20, max 50). **Group booking:** `companions: [{ guestName, resourceIds? }]` (1-3) on book, all-or-nothing, idempotent per group. Read = `agenda: view_own` (a `view_own` key only sees appointments where its member is the professional or the creator), write = `agenda: edit`, closing the whole agenda = `agenda: manage`. A legacy key without `agenda` inherits it from `tasks`.

**Agent rules:** never invent a time (use `crm_find_slots` / `GET /scheduling/slots`); preview before booking; on a 409 offer one of the `alternatives`; always send an idempotency key when booking.

**Dates.** Input: `startsAt` (ISO 8601 with offset), `startsAtLocal` (`YYYY-MM-DDTHH:mm`, organization timezone) or `startTime` (epoch ms). Output: epoch plus `startsAt`, `startsAtLocal`, `endsAt`, `endsAtLocal`, `timezone`. Day filters are `YYYY-MM-DD`.

| MCP tool | REST | Notes |
|----------|------|-------|
| `crm_list_scheduling_services` | `GET /scheduling/services` | active services |
| `crm_list_scheduling_resources` | `GET /scheduling/resources` | active resources |
| `crm_find_slots` | `GET /scheduling/slots?serviceId&from&to&period&resourceIds&partySize&rescheduleAppointmentId` | window up to 7 days; staff audience (names, `reasonCodes`) only with `agenda: edit`+ |
| `crm_list_agenda` | `GET /scheduling/appointments?from&to&status&limit&cursor` | stable cursor: `{ appointments, hasMore, nextCursor }`; no delivery info in lists |
| `crm_get_appointment` | `GET /scheduling/appointments/get?id` | 404 identical for missing/other-org/not-visible; also `customerNotices[]`/`reminders[]` (`delivery`: sent, failed or pending) and, for a group, `party { size, siblings[] }` + `partyNeedsResolve` |
| `crm_list_scheduling_pending` | `GET /scheduling/pending` | approvals, conflicts, no-outcome, suggestions |
| `crm_preview_appointment` | `POST /scheduling/appointments/preview` | writes nothing |
| `crm_book_appointment` | `POST /scheduling/appointments/book` | `Idempotency-Key` header or `requestId` **required** |
| `crm_reschedule_appointment` | `POST /scheduling/appointments/reschedule` | key optional |
| `crm_cancel_appointment` | `POST /scheduling/appointments/cancel` | `{ appointmentId, reason?, cancelledBy? }` |
| `crm_set_appointment_status` | `POST /scheduling/appointments/status` | `to` scheduled/confirmed/checked_in/completed/no_show, or `action` approve/reject (reject only for a pending proposal; otherwise 400, use cancel) |
| `crm_undo_appointment_status` | `POST /scheduling/appointments/undo-status` | `{ restoredTo }` |
| `crm_change_appointment_resources` | `POST /scheduling/appointments/resources` | same capacity rules as booking |
| `crm_close_resource` | `POST /scheduling/resources/day` | `mode: preview` (default) then `commit` with `expectedAffected` + `acceptAffected` |
| `crm_reopen_resource` | `POST /scheduling/resources/reopen` | same preview flow |
| `crm_get_closure_run` | `GET /scheduling/closures/get?runId` | progress of a batched closure |
| `crm_resolve_conflict` | `POST /scheduling/conflicts/resolve` | `action.type` resource/reschedule/cancel/manual |
| `calendar_complete_event` | `POST /calendar/events/complete` | internal events |
| `calendar_cancel_event` | `POST /calendar/events/cancel` | internal events |

**Agenda details (0.8.0).** Only `delivery: "sent"` lets you tell the customer they were notified; `failed`, `pending` or `skipped` do not. An appointment (list, detail, approvals, pending) carries `expired: true` when a pending proposal went unanswered past its deadline. In a group, rescheduling or cancelling one member leaves the others. `book` and `preview` accept `fromAppointmentId` ("book again"): without `conversationId` it inherits the origin's conversation, and the customer only when `contactId` is omitted or the same; an unknown, other-org or invisible origin is 404; ignored with `rescheduleAppointmentId`; human keys only.

**409 on a rule** (`code: "sched_rules"`): `{ error, code, violations: [{ code, severity: "block"|"warn", message }], alternatives: Slot[] }`. `alternatives` (up to 3, same day) uses the same `Slot` shape as the search: `{ startTime, endTime, localDate, label, resourceIds, resourceNames, score, reasons, reasonCodes, startsAt, startsAtLocal, endsAt, endsAtLocal, timezone }`. `force: ["CODE"]` accepts only `severity: "warn"` codes (e.g. `OUTSIDE_HOURS`, `BUFFER_OVERLAP`) and only by human decision; `block` codes (`CAPACITY_EXCEEDED`, `DURATION_TOO_LONG`, `WRONG_ORG_OR_INACTIVE`) never pass. The same idempotency key with different data (service, start, contact/lead/conversation, `variantKey`, or the `resourceIds` set when sent) is `409 { code: "idempotency_key_reused" }` (different `notes` is not); the same key and data returns the same appointment (`200`, `created: false`). Malformed id = 400; not found / other org = 404 (same body); no permission = 403.

**Closing a resource:** preview first (`affected`, `items`), then `mode: "commit"` with `acceptAffected: true` and `expectedAffected` = the preview's `affected` (a different count is refused). Rooms/equipment are reallocated, people become conflicts in `pending`.

**Webhooks:** `appointment.created`, `.approved`, `.confirmed`, `.rescheduled`, `.cancelled`, `.completed`, `.no_show`, `.needs_attention`, `.undone`, `.restored` (payload: `appointmentId, status, origin, serviceName, startsAt, startsAtLocal, timezone, resources[{name, role}], leadId?, contactId?, previousAppointmentId?`; no phone, e-mail or notes). Lead timeline activities: `appointment_booked`, `appointment_changed`, `appointment_completed`.

---

## Public Forms (no auth required)

### GET /api/v1/forms/public

Get a published form by slug. No authentication required.

**Query params:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| slug | string | yes | Form slug |

**Response:** `{ form: { name, description, fields, theme, settings: { submitButtonText, successMessage, redirectUrl, honeypotEnabled } } }`

---

### POST /api/v1/forms/public/submit

Submit data to a published form. Creates a lead and contact automatically.

**Body:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| slug | string | yes | Form slug |
| data | object | yes | Field values keyed by field ID |
| _honeypot | any | no | Honeypot field — if filled, submission is silently marked as spam |

**Response:** `{ success: true, leadId, contactId }`

---

## Pending Handoffs Shortcut

**REST only:** `GET /api/v1/handoffs/pending`

Shortcut for `GET /api/v1/handoffs?status=pending` (the MCP covers it with `crm_list_handoffs` and `status=pending`).

**Response:** `{ handoffs: [...] }`

---

## Events (pull feed) and incremental sync

### crm_poll_events

The same events webhooks deliver, pulled with a cursor. **Off by default**: an admin turns it on in Settings → Event feed (`settings: manage`); while off the route answers 409 `{ error, code: "event_feed_disabled" }`. Events are kept 7 days and only show up ~5 s after they happen. Personal data never comes in the feed: message text, notes, comments, sender names, e-mails and typed reasons are left out, phones keep only the last 4 digits, edits carry only the changed field NAMES (`changedFields`) and `lead.*` events carry no `title`. Fetch details through the API with the ids in `data`. A key only gets the areas its permissions read (leads/inbox/tasks/groups/agenda need `view_all`; contacts `view`; campaigns `view`; channels/forms `settings: view`; data `settings: manage`; team `team: view`). A key whose member is restricted to their own portfolio (memberScope) gets 403: use `updatedSince` on the lists instead. `message.status_updated` and `group.message.received` are webhook-only (high volume). `webhook.test` is reserved (only the "Enviar teste" button sends it). `crm_whoami` shows `eventFeed.enabled`.

**MCP Parameters:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| after | string | no | `nextCursor` of the previous call, or `now`. Omit to start at the oldest kept event |
| types | string[] | no | Event names (comma-separated in REST). Unknown name = 400 with a suggestion |
| limit | number | no | 1–200, default 50 |

**REST:** `GET /api/v1/events?after=CURSOR&types=lead.created,message.received&limit=100`

**Response:** `{ events: [{ id, type, createdAt, data }], nextCursor, hasMore }`, oldest first. Always keep `nextCursor` (it advances even when nothing matched your types). `hasMore: true` = call again at once; otherwise poll every 15–30 s. `id` equals the `X-HNBCRM-Event-Id` header of the webhook delivery of the same event.

### crm_list_event_types

**REST:** `GET /api/v1/events/types` → `{ events: [{ name, area, areaLabel, description, descriptionEn, piiFields, feed, optIn, readable }], total, retentionDays }`. `optIn: true` (`message.status_updated`) = a webhook only receives it when it lists the name; `"*"` does not include it.

### Incremental sync (`updatedSince`)

`GET /api/v1/leads`, `/contacts`, `/conversations` and `/tasks` (and the `crm_list_*` tools) accept `updatedSince` (epoch ms or ISO 8601; ISO without offset = organization timezone; a date alone = 00:00 of that day in the organization timezone). The answer lists the RAW records changed from that instant in ascending `updatedAt`, with `nextCursor`/`hasMore` and `syncedUntil` (server time minus 10 s); it cannot be combined with the other filters of the list (400). **Use `syncedUntil` as the next `updatedSince`** once `hasMore` is false. Delivery is at-least-once (a record changed during the scan comes back later): dedupe by `_id`. `GET /api/v1/handoffs` with `since` answers the same `syncedUntil`; a malformed `conversationId`/`leadId` = 400. Some internal bookkeeping (read marks, avatar refresh, translation language) does not bump `updatedAt`.

## Notifications

### Notification Tools
| MCP Tool | REST Endpoint |
|----------|--------------|
| `crm_get_notification_preferences` | GET /api/v1/notifications/preferences |
| `crm_update_notification_preferences` | PUT /api/v1/notifications/preferences |

Both are self-scoped: they read and write the preferences of the team member the API key belongs to, never someone else's.

### Preference Flags

The tool edits all 30 flags. Besides the ones below: `aiFollowupNeedsHuman`, `conversationTransferred`, `channelSessionLost`, `aiSpendAlert`, `planAlert`, `billingNotices`, `agendaConflict`, `agendaActivity`, `agendaApproval`, `agendaAiBooked`, `agendaChanged`.

Opt-out model — a flag that was never written counts as enabled. `PUT` changes only the flags present in the body; the rest keep their value.

| Flag | Notification |
|------|--------------|
| `invite` | Invitation to join the organization |
| `leadAssigned` | A lead was assigned to you |
| `newMessage` | New message in one of your conversations |
| `dailyDigest` | Daily operations digest |
| `handoffRequested` | AI asked for a human handoff |
| `handoffResolved` | Handoff accepted or rejected |
| `taskAssigned` | Task assigned to you |
| `taskOverdue` | Task passed its due date |
| `taskDueSoon` | Early reminder before a task's due date |
| `taskCommentMention` | You were mentioned in a task comment |
| `aiDraftPending` | AI attendant draft waiting for review (suggest mode) |
| `campaignCompleted` | WhatsApp campaign finished sending |
| `campaignPaused` | Campaign paused automatically (kill switch, frozen channel, cap reached) |
| `groupJoined` | The CRM number joined a WhatsApp group |
| `groupMention` | Mention of the CRM number in a group, or an alert keyword matched in the room |
| `groupPostPending` | Scheduled group post waiting for approval |
| `groupPostFailed` | Scheduled group post failed or was paused |
| `groupOpportunity` | AI opportunity radar spotted a possible lead in a group |
| `groupDigest` | Daily digest of the monitored groups |

---

## Data Export / Import (REST only)

No MCP tools — these endpoints exist only in the REST API and in the app UI (Settings → Dados).

**These are the only endpoints that enforce a permission level.** The API key must resolve to `settings: manage` (admin default; manager only has `settings: view`). Anything lower gets `403 { "error": "Permissão insuficiente" }`. Every job transition is written to `auditLogs` — a full backup is logged with severity `high`.

Both flows are asynchronous: the POST returns a `jobId` and the work happens in the background. Poll the `get` endpoint until the job reaches a terminal status.

### Export Endpoints

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/api/v1/exports` | Create an export job |
| GET | `/api/v1/exports` | List the last 20 export jobs |
| GET | `/api/v1/exports/get?id=<jobId>` | Poll a single job |
| GET | `/api/v1/exports/download?id=<jobId>` | Download the generated file |

> CSV cells starting with `=`, `+`, `@` or TAB come prefixed with `'` (formula-injection protection; negative numbers untouched). The import side strips the prefix, so export → reimport round-trips cleanly.

#### POST /api/v1/exports

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| format | string | yes | `csv` or `json` |
| scope | string | yes | `entity` (one table as CSV) or `full_backup` (whole org as JSON) |
| entity | string | when scope=entity | `contacts`, `leads` or `tasks` |
| columns | string[] | no | Subset of CSV columns (default: all) |

Valid combinations: `scope=entity` requires `format=csv`; `scope=full_backup` requires `format=json`. Only one active export job per organization — a second one returns "Já existe uma exportação em andamento nesta organização".

**Response:** `{ success: true, jobId }` (201)

#### GET /api/v1/exports/get?id=

**Response:** `{ job: { status, format, scope, entity, progress: { processed, total, currentEntity }, resultFileName, resultSize, rowCount, error, expiresAt, ... } }`

`status` goes `queued` → `running` → `completed` | `failed`. 404 when the job belongs to another organization or does not exist.

#### GET /api/v1/exports/download?id=

Streams the file through the authenticated endpoint (no public storage URL is ever persisted).

**Response:** the file body with `Content-Type: text/csv; charset=utf-8` (or `application/json`) and `Content-Disposition: attachment; filename="hnbcrm-contatos-2026-08-23.csv"`. 404 when the job is not `completed` or when the blob already expired (7 days).

CSV exports carry a UTF-8 BOM (opens cleanly in Excel/LibreOffice), ISO dates, denormalized names (`boardName`, `stageName`, `contactEmail`, …) and flattened custom fields as `cf_<key>` columns. The JSON backup is `{ format: "hnbcrm-backup", version: 1, exportedAt, organizationId, entities: { <table>: [...] } }` with all secrets stripped (no API keys, org secrets, channel credentials or webhook secrets). Restoring a backup is **not** supported.

### Import Endpoints

| Method | Endpoint | Purpose |
|--------|----------|---------|
| POST | `/api/v1/imports` | Create an import job (header detection starts automatically) |
| GET | `/api/v1/imports` | List the last 20 import jobs |
| GET | `/api/v1/imports/get?id=<jobId>` | Poll a single job |
| POST | `/api/v1/imports/mapping` | Set the column → field mapping |
| POST | `/api/v1/imports/preview` | Run the dry-run |
| POST | `/api/v1/imports/confirm` | Execute the import |
| POST | `/api/v1/imports/rollback` | Undo a finished import |
| GET | `/api/v1/imports/failed-rows?id=<jobId>` | Download the rows that failed |

Canceling a job that has not started yet (status `mapping` / `preview_ready`) is available only in the app UI — there is no REST route for it. A stuck job blocks new imports for the organization until it is canceled or fails.

#### POST /api/v1/imports

| Param | Type | Required | Description |
|-------|------|----------|-------------|
| entity | string | yes | `contacts` or `leads` |
| duplicateStrategy | string | yes | `skip`, `update` or `create` |
| fileName | string | yes | Name shown in the job history |
| csv | string | one of csv/fileId | Inline CSV content, max 5 MB |
| fileId | string | one of csv/fileId | File already saved via `POST /api/v1/files` with `fileType: "import_file"` (max 10 MB) |

Limits: 10.000 rows per job. Only one active import job per organization.

**Response:** `{ success: true, jobId, fileId }` (201)

#### POST /api/v1/imports/mapping

**Body:** `{ jobId, mapping }` — `mapping` keys are the **raw file headers**, exactly as they appear in `detectedHeaders`.

```json
{ "jobId": "...", "mapping": { "Nome": "firstName", "E-mail": "email", "Observações": "__ignore__" } }
```

Values are a field name, `cf:<key>` for a custom field of the organization, or `__ignore__` to drop the column. Contacts accept `firstName`, `lastName`, `email`, `phone`, `company`, `title`, `city`, `state`, `country`, `tags`, … Leads accept `title`, `value`, `boardName`, `stageName`, `sourceName`, `assigneeEmail`, `contactFirstName`, `contactLastName`, `contactEmail`, `contactPhone`, `contactCompany`, `priority`, `temperature`, `tags`, … Changing the mapping invalidates the previous dry-run. Only allowed before execution.

**Response:** `{ success: true }`

#### POST /api/v1/imports/preview · confirm · rollback

All three take `{ jobId }` and return `{ success: true }`; the work runs in the background.

- **preview** — queues the dry-run (`previewing`). When done the job sits at `preview_ready` with `dryRun: { totalRows, validRows, errorRows, newRows, updateRows, skipRows, sampleErrors (max 50), preview (max 10 rows) }`.
- **confirm** — only from `preview_ready` and only with `dryRun.validRows > 0`. Runs in batches of 50 rows; follow `progress: { processed, total, created, updated, skipped, failed }` until `completed` or `completed_with_errors`.
- **rollback** — only for `completed` / `completed_with_errors`. Deletes the created records and reverts the updated ones (`rolled_back`). Side effects already fired (activities, webhooks) are NOT reverted.

#### GET /api/v1/imports/failed-rows?id=

CSV with only the failed rows — original columns plus an `erro` column — ready to fix and re-import.

**Response:** `text/csv` body with `Content-Disposition: attachment` (empty body when there are no errors).

### Webhook events

`export.completed`, `export.failed`, `import.completed`, `import.failed`, `import.rolled_back` — see WORKFLOWS.md for the full polling flow.

## Campaigns (WhatsApp bulk messaging)

Tools: `crm_list_campaigns`, `crm_get_campaign`, `crm_campaign_report`, `crm_create_campaign`, `crm_add_campaign_recipients`, `crm_launch_campaign`, `crm_pause_campaign`, `crm_resume_campaign`, `crm_cancel_campaign`, `crm_list_opt_outs`, `crm_add_opt_out`, `crm_list_whatsapp_templates`, plus `crm_update_campaign`, `crm_delete_campaign` (`confirm: true`, `campaigns: full`), `crm_preview_campaign_audience`, `crm_get_campaign_safe_defaults`, `crm_retry_failed_campaign_recipients`, `crm_sync_whatsapp_templates`, `crm_get_whatsapp_tier` (route `campaigns: view`, but the handler also needs `campaigns: manage` or `settings: manage`) → REST `/api/v1/campaigns/*`, `/api/v1/opt-outs`, `/api/v1/whatsapp/templates`.

Permissions (category `campaigns`, defaults: admin `full`, manager `manage`, agent/ai `view`):

| Route | Required permission | `ai`/`agent` default is enough? |
|-------|---------------------|-------------------------------|
| `GET /api/v1/campaigns`, `/campaigns/get`, `/campaigns/report`, `/campaigns/recipients`, `/campaigns/safe-defaults`, `GET /api/v1/opt-outs`, `GET /api/v1/whatsapp/templates`, `GET /api/v1/whatsapp/tier` | `campaigns: view` | sim |
| `POST /api/v1/campaigns/create`, `/update`, `/recipients`, `/preview-audience`, `/pause`, `/resume`, `/retry-failed`, `POST /api/v1/opt-outs`, `POST /api/v1/whatsapp/templates/sync` | `campaigns: manage` | **não** |
| `POST /api/v1/campaigns/launch`, `/cancel`, `/delete`, `DELETE /api/v1/opt-outs` | `campaigns: full` | **não** |

Rules for agents: `crm_update_campaign` edits a draft freely, but a paused or scheduled campaign only takes description, schedule, pacing, safeMode and safety (loosen limits only when a human asked). `crm_retry_failed_campaign_recipients` is refused on a canceled campaign (duplicate it instead), re-queues WITHOUT resuming on a paused one (`resumeRequired: true`; response `{ requeued, resumeRequired }`) and sends again right away on a completed one; permanent Meta errors and opted-out numbers are never re-queued. A campaign is a draft until a human launches it. `crm_launch_campaign` requires `consentAck: true` (and `bridgeRiskAck: true` on bridge channels, plus `newNumberRiskAck: true` when `/campaigns/safe-defaults` returns `newNumberRisk` — bridge number connected < 3 days ago) — these represent the HUMAN operator's explicit acknowledgement; ask and quote their confirmation before setting them. Prefer 2+ text variants and `{{nome}}` placeholders; never raise limits above the safe defaults returned by `/campaigns/safe-defaults`. Numbers in the suppression list (`crm_list_opt_outs`) never receive campaigns; when a customer asks not to be contacted, call `crm_add_opt_out`. Launch acknowledgements (`consentAck`, `bridgeRiskAck`, `newNumberRiskAck`, `groupMembersDmAck`, `overrideAck`) are person-only: an agent key sending any of them as `true` gets 403.

## WhatsApp Groups

Tools: `crm_list_groups`, `crm_get_group`, `crm_send_group_message`, `crm_list_group_posts`, `crm_get_group_post`, `crm_create_group_post`, `crm_pause_group_post`, `crm_approve_group_post`, `crm_get_group_messages`, `crm_set_group_monitored`, `crm_sync_groups`, `crm_update_group_post`, `crm_reject_group_post` → REST `/api/v1/groups/*` and `/api/v1/group-posts/*`.

Groups run on **bridge channels only** (the unofficial gateway), after the organization accepted the ban-risk acknowledgement on that number.

Rules for agents:

- **Following a room is opt-in per group.** `crm_list_groups` shows every group the number belongs to, but only the ones with `monitored: true` are ingested. Turning it on is `settings: manage` (an admin decision): `crm_set_group_monitored` does it with such a key. Turning it OFF deletes the stored participant list and archives the room's conversation, so it needs `confirm: true` and a human's request. `crm_sync_groups` only refreshes the list; it follows nothing. `crm_get_group_messages` (`limit` up to 200) reads a followed group's latest messages.
- **Members are not contacts or leads.** They live in the group's `participants[]`, with `contactId` filled in only when the phone already belonged to a contact. Creating a lead from a member is done in the app.
- **`crm_send_group_message` writes to a room full of people outside the company and cannot be unsent.** Say what you are about to post and to which group before calling it. To mention someone, put `@FirstName` in the text AND pass their JID in `mentions` — the text alone highlights nothing.
- **Joining, leaving, creating a group and changing participants are not exposed** over REST or MCP, on purpose.
- **Media download policy (v0.62).** `crm_list_groups`/`crm_get_group` include `mediaPolicy` (the group's own override, `"inherit"` when it follows the number) and `effectiveMedia` (the resolved mode per type — `all` | `mentions` | `off` — for image, audio, video and document). Default is `mentions`: only media in a message "directed at us" (mention, quote of our own message, AI keyword, or a message sent from our own phone) is downloaded; everything else is skipped and shows up as `metadata.mediaDeferred` on the message (see `crm_get_messages`), downloadable on demand in the app for 14 days. There is no MCP tool or REST route to change the policy or to trigger that on-demand download — both are app-only.
- **Editing posts.** `crm_update_group_post` never changes the status. Changing groups, schedule or content of an ACTIVE post (or setting `onMissedApproval: "send"`, or AI content without approval) needs `campaigns: full`: pause it first or ask a human. A paused post edited this way must be reactivated by a human. `crm_reject_group_post` discards the AI text waiting for review (`confirm: true`).
- **A scheduled group post never publishes by itself until a human activates it.** `crm_create_group_post` always creates a draft; activation is `campaigns: full` and is done in the app. `crm_approve_group_post` decides on one AI-generated text for one slot, not on the routine as a whole.
