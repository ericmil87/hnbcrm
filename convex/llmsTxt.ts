// llms.txt and llms-full.txt content for LLM-readable documentation
// See https://llmstxt.org/
import { EVENT_FEED_RETENTION_DAYS, WEBHOOK_EVENTS, webhookEventsMarkdownTable } from "./lib/webhookEvents";

export const LLMS_TXT = `# HNBCRM

> CRM where people and AI agents work on the same team.

HNBCRM is an open-source, multi-tenant CRM built on Convex with real-time collaboration between human sales reps and AI agents. It features a kanban pipeline, multi-channel conversations, AI-to-human handoffs, and contact enrichment.

## Documentation

- [Full API Reference](/llms-full.txt): Complete REST API, MCP tools, data model, and enum reference

## Quick Links

- REST API: /api/v1/* endpoints authenticated via X-API-Key header
- MCP Server: npx hnbcrm-mcp (127 tools for AI agents)
- Scheduling (Agenda v2): /api/v1/scheduling/* — services, resources, free slots, appointments (book, reschedule, cancel, status), close a resource with a preview, resolve conflicts; same rules as the app screens; details in /llms-full.txt
- Agent Skill: .claude/skills/hnbcrm/ — portable skill that teaches AI agents how to operate as CRM team members
- Channels: whatsapp, telegram, email, webchat, internal, instagram, messenger (Instagram/Messenger: see "Instagram & Messenger" below)
- Auth: API key passed in X-API-Key header (SHA-256 hashed, stored per team member)
- Permissions: Granular RBAC with 12 categories (leads, contacts, inbox, tasks, reports, team, settings, auditLogs, apiKeys, campaigns, agenda, catalog). API keys can have scoped permissions. EVERY /api/v1 route enforces a minimum category+level (see the route→permission table in /llms-full.txt); insufficient keys get 403 \`{ error: "Permissão insuficiente", code: 403 }\`.

## Whose conversation is it?

Before you send anything to a customer, check who is handling the conversation: read the latest messages and call \`GET /api/v1/conversations/ai-state?conversationId=…\` (MCP: \`crm_get_conversation_ai_state\`). If the built-in attendant is answering on its own (\`mode: "auto"\`), do not write on top of it. If a person took over the conversation in the CRM (the AI is paused on it and the lead is assigned to that person), a send into that conversation with an agent key is refused with \`409 human_owns_conversation\`: do not look for a way around it; leave an internal note (\`isInternal: true\`) or request a handoff (MCP: \`crm_request_handoff\`). Creating a new lead or a duplicate contact does not free you: the server also checks the customer's other leads and contacts with the same number (\`heldVia: "contact"\`). That check has limits (the 50 most recent leads of each contact, up to 5 contacts with the same number, another number when the per-owner wallet is on), so do not rely on it. The refusal covers only that state, so if the messages show a person answering, stay out even when the server would accept your send. Acts that only a person can confirm return \`403 human_ack_required\`. When an MCP tool error carries a \`nextStep\`, follow it instead of retrying.

## WhatsApp Channel

WhatsApp connects per organization through one of two providers on the same "whatsapp" channel:
- meta — official WhatsApp Cloud API (Meta Graph API). Enforces the 24-hour customer service window and requires approved templates to reopen it.
- bridge — self-hosted wuzapi gateway (WhatsApp Web protocol via whatsmeow), paired by QR code. No 24-hour window and no templates. Opt-in per organization; it uses a protocol not sanctioned by Meta and carries a permanent-ban risk the organization accepts.

Outbound sends are paced by an anti-burst queue: per-conversation cursor (Meta pair rate, ~1 msg/6s per recipient) plus a per-phone-number cursor with random jitter, humanized typing simulation on bridge for AI/scheduled sends, official 4^X retry backoff on Meta throttling errors, and an automatic 30-minute channel freeze on quality-flag error 131048.

On bridge channels the connected number stays a normal phone, so a human can reply straight from the WhatsApp app. Those messages are captured too and stored as regular outbound messages with \`metadata.via: "device"\` and no \`senderId\` (nobody in the CRM sent them). They do not reopen the 24-hour window, do not count as unread, and never trigger the AI attendant. API clients reading messages should treat \`direction: "outbound"\` with an absent \`senderId\` as "sent from the phone", not as a data error.

A bridge phone number can be active in only one organization at a time. Pairing a number that is already connected elsewhere disables the other channel, pauses its running campaigns, records a high-severity audit entry in the displaced organization, and unlinks the previous device from the WhatsApp account.

## Instagram & Messenger (Meta Messaging)

Optional module (\`metaMessaging\`, off by default per organization). Instagram Direct and Facebook Messenger connect through the official Meta Graph API: an admin signs in with Facebook Login for Business in Settings → Canais and picks a Facebook Page; one Page connection serves both the \`messenger\` channel and, when the Page has a linked Instagram professional account, the \`instagram\` channel. Channels, conversations and messages use \`channel: "instagram" | "messenger"\` and a \`channelConfigId\` per account.

Rules that differ from WhatsApp:
- **Customer must write first.** There is no way to start a conversation and there are no templates: \`POST /conversations/start\` and \`POST /conversations/send-template\` answer 400 "Instagram e Messenger não permitem iniciar conversa nem templates; a pessoa precisa escrever primeiro.".
- **Service window:** free-form replies are allowed for 24 hours after the contact's last inbound message (7 days when the conversation was opened by an ad). Outside the window a send is stored as failed with an explanatory message and nothing is sent.
- **Plain text only** (no markdown, no WhatsApp formatting); the AI attendant converts its replies automatically. Long texts are split (Instagram 1000 bytes, Messenger 1900 characters).
- **Identities, not phones.** Contacts created from these channels carry a PSID (Messenger) or IGSID (Instagram) in \`contactChannelIdentities\`, never in \`phone\`/\`whatsappNumber\`. The same person on Instagram and on Messenger is two contacts until someone links them. Ids are never returned by the public API.
- **Sent from the app:** messages typed in the Instagram/Facebook app or by another tool are stored as outbound with \`metadata.via: "device"\` and \`metadata.viaApp\` (nobody in the CRM sent them).
- **Opt-out:** a contact writing "pare", "parar", "stop" or "sair" stops proactive follow-ups; the attendant keeps answering.
- **Account listing:** \`GET /api/v1/conversations/channels\` lists the accounts (\`channel\`, \`transport\`, \`accountLabel\`, \`handle\`, \`canStart: false\`). Filter conversations with \`GET /conversations?channelConfigId=\` or \`?channel=instagram\`.
- **Inbound from external tools:** \`POST /conversations/receive\` with \`channel: "instagram" | "messenger"\` needs \`contactId\` and a \`channelConfigId\` of the same organization and channel.
- **Health:** a daily check validates each connection. When the authorization is invalid, expired, or removed on Facebook the connection needs reconnecting (Settings → Canais → Reconectar): sends stop, a high-severity audit entry is written, admins (settings:manage) get an in-app and e-mail notice, and the webhook \`channel.session_lost\` fires (states \`reauth_required\`, \`revoked\`). Removing the app on Facebook (or a Meta data-deletion request) revokes the stored credential and disables the channels; conversations, contacts and leads are kept because the organization controls that data.
- **Access level:** until Meta's App Review approves the app (Advanced Access), only people with a role on the Meta app can exchange messages; new connections work normally for them.

## Automatic translation (v0.80, optional per organization)

Optional module (\`translation\`, off by default per organization; enabled in Settings → Tradução automática or via \`settings.modules.translation\`). When on, inbound customer messages in another language get a translation in the team's language, and outbound messages typed in the team's language can leave in the customer's language. The engine is a self-hosted LibreTranslate first, with the organization's LLM route as fallback. \`messages.content\` is ALWAYS the text that travelled the channel (the customer's language); the team-language version lives in \`messages.translatedText\` and the details in \`messages.metadata.translation\`. \`POST /conversations/send\` accepts an optional \`language\` (\`"auto"\` | \`"off"\` | a language code such as \`es\`). Internal notes and group rooms are never translated.

## Built-in AI (Copilot & Attendant)

HNBCRM also ships two NATIVE AI products, separate from external AI agents connected via API key/MCP. Both are opt-in per organization (disabled by default, LGPD acknowledgment required) and are NOT exposed through the public REST API — they are configured in-app (Settings → IA):
- Copilot — in-app assistant that acts AS the logged-in user (their RBAC permissions), with streaming chat, read/write tools, and two-phase human confirmation for destructive actions.
- Attendant — WhatsApp virtual attendant. Default mode is "suggest" (drafts replies for human review in the inbox); "autopilot" unlocks only after acceptance metrics (10+ reviewed suggestions, 60%+ acceptance). Serves official Meta channels always; bridge channels only after an explicit organization-level ban-risk acceptance. Supports per-attendant pipeline rules (initial board/stage for new leads, deterministic stage advance on BANT qualification, natural-language funnel rules).
- Coaching loop (app UI only) — a human can instruct a draft in plain language and regenerate it, ask the AI for a draft from scratch, or hand a conversation back to the AI with an instruction. None of it is exposed over REST or MCP.
- Anti-bot guardrail (v0.65, ON by default, per attendant) — when the other side looks like a bot (auto-reply, ticket confirmation, newsletter, another AI assistant), the attendant stops replying instead of looping forever: a deterministic heuristic over the recent conversation (plus the attendant's own judgment via a tool) opens a \`bot_suspect\` handoff for human verification, tags the lead (default \`bot-suspeito\`) and marks \`conversations.botSuspicion\`. Rejecting that handoff (REST/MCP included) means "it is a real person" and hands the conversation back to the AI; accepting keeps the tag. Configurable in Settings → IA → attendant → "Comportamento da conversa".

## Agent Skill (for AI Agents)

HNBCRM ships an open-standard Agent Skill that teaches any AI agent to operate as a CRM team member. The skill covers lead management, contact enrichment, conversation handling, and AI-to-human handoffs.

### Installation

Copy the skill directory to your agent's workspace:
\`\`\`
git clone <repo> && cp -r .claude/skills/hnbcrm/ ~/.your-agent/skills/hnbcrm/
\`\`\`

Or use the MCP server for tool access: \`npx hnbcrm-mcp\`

### Skill Contents
- SKILL.md — Main skill with role definition, bootstrap checklist, workflows, and best practices
- references/WORKFLOWS.md — Step-by-step playbooks (lead intake, qualification, enrichment, handoffs)
- references/API_REFERENCE.md — Complete MCP tool and REST endpoint mapping
- references/DATA_MODEL.md — All tables, fields, and enum values
- references/SETUP.md — Platform-specific MCP configuration (Claude, Cursor, VS Code, Gemini, Hermes Agent, OpenClaw)
`;

export const LLMS_FULL_TXT = `# HNBCRM — Full API Reference

> CRM where people and AI agents work on the same team.

HNBCRM is an open-source, multi-tenant CRM built on Convex. Every table is scoped by organizationId for multi-tenancy. AI agents authenticate via API keys and operate as members of the team, through the same permissioned door as a person.

---

## Authentication

All REST API requests require an \`X-API-Key\` header. API keys are tied to a team member and an organization. The key is SHA-256 hashed before lookup.

**Key model (12/2026).** Effective permissions = the INTERSECTION of the key's own permissions and the team member's (role defaults or explicit), category by category: a key restricts and never expands, and a downgraded member downgrades the key. A key without its own permissions has exactly the member's (every key created before this model). Keys can have:
- Own permissions (presets "read-only" and "attendance", or a custom subset of the member's; creating a key above the member's or above the creator's own permissions is refused)
- \`actsAs\`: \`agent\` (a robot using the member's access: never gives person-only acknowledgements — \`optOutAck\`, \`notOnWhatsappAck\`, contact \`relation\`, agenda force/status/closures/conflicts) or \`person\` (only the person themselves can create it, with an explicit, audited confirmation). Keys of AI members are always agents; new keys of human members are agents by default; older keys without the setting follow the member type.
- Expiration timestamps (expired keys are automatically rejected)

Start with **GET /api/v1/me** (MCP: \`crm_whoami\`, resource \`hnbcrm://me\`): organization \`{id, name, slug, timezone, defaultCountryCode, modules[], agenda {aiBookingMode, aiChangesEnabled}}\`, member \`{id, name, type, role}\`, key \`{id, name, actsAs, expiresAt, readOnly, hasOwnPermissions}\`, effective \`permissions\` per category and \`limits {requestsPerMinute, windowSeconds}\`. No e-mail, no hash. Any valid key may call it.

\`\`\`
X-API-Key: your-api-key-here
\`\`\`

A missing or invalid key answers **401** (\`{ "error": "API key required" | "Invalid API key", "code": 401 }\`) on every route. Error bodies are always \`{ error, code }\` with a readable message — never a stack trace or an internal file path; a malformed id is a 400 naming the field and the expected type, and an unknown id is a 404.

### Permission enforcement (route → permission)

**EVERY \`/api/v1\` route enforces a minimum permission**, not just the data export/import ones. The check runs right after key authentication; a key that resolves to a lower level gets \`403 { "error": "Permissão insuficiente", "code": 403 }\` — identical body on every route. A **read-only key** (no write level in any category; \`key.readOnly: true\` in \`GET /me\`) gets \`403 "Permissão insuficiente: esta chave é somente leitura"\` on EVERY route that is not a GET, including the "valid API key only" ones (\`PUT /notifications/preferences\`), with no exception. Every route path is flat (no \`/:id\` segments: the Convex router has no path parameters); ids go in the query string or the body. The required level MIRRORS the equivalent in-app function: where the app calls \`requirePermission(ctx, org, category, level)\` the route requires the same pair; where the app only requires org membership the route requires the category's lowest read level. Routes not listed below are rejected (fail-closed). The source of truth is \`ROUTE_PERMISSIONS\` in \`convex/router.ts\`.

Paths below omit the \`/api/v1\` prefix:

| Required permission | Routes |
|---------------------|--------|
| \`auditLogs: view\` | GET /audit-logs |
| \`campaigns: view\` | GET /campaigns, GET /campaigns/get, GET /campaigns/report, GET /campaigns/recipients, GET /campaigns/safe-defaults, GET /opt-outs, GET /whatsapp/templates, GET /whatsapp/tier, GET /group-posts, GET /group-posts/get |
| \`campaigns: manage\` | POST /campaigns/create, POST /campaigns/update, POST /campaigns/recipients, POST /campaigns/preview-audience, POST /campaigns/pause, POST /campaigns/resume, POST /campaigns/retry-failed, POST /opt-outs, POST /whatsapp/templates/sync, POST /group-posts/create, POST /group-posts/update, POST /group-posts/pause, POST /group-posts/approve, POST /group-posts/reject |
| \`campaigns: full\` | POST /campaigns/launch, POST /campaigns/cancel, POST /campaigns/delete, DELETE /opt-outs, POST /group-posts/activate |
| \`contacts: edit\` | POST /contacts/create, POST /contacts/update (was \`contacts: view\` before the contact type), POST /contacts/enrich |
| \`contacts: view\` | GET /contacts, GET /contacts/get, GET /contacts/gaps, GET /contacts/search, GET /contacts/lookup |
| \`inbox: reply\` | POST /conversations/start (+ \`contacts: edit\` when it creates a contact, \`leads: edit_own\` when it creates a lead), POST /conversations/send, POST /groups/send, POST /leads/handoff, POST /conversations/send-template, POST /conversations/receive, POST /conversations/archive, POST /conversations/assume, POST /conversations/ai-pause, POST /approvals/request, POST /handoffs/accept, POST /handoffs/reject |
| \`inbox: view_own\` | GET /conversations, GET /conversations/channels, GET /conversations/messages, POST /conversations/read, GET /conversations/ai-state, GET /handoffs, GET /handoffs/pending, GET /groups, GET /groups/get, GET /groups/messages |
| \`leads: edit_own\` | POST /inbound/lead, POST /leads/create, POST /leads/update, POST /leads/move-stage, POST /leads/assign, POST /activities, POST /files/upload-url, POST /files, POST /files/delete |
| \`leads: full\` | POST /leads/delete |
| \`leads: view_own\` | GET /leads, GET /leads/get, GET /files/url, GET /boards, GET /field-definitions, GET /lead-sources, GET /activities |
| \`catalog: view\` | GET /catalog/items, GET /catalog/items/get, GET /catalog/fields, POST /catalog/items/flag |
| \`catalog: edit_own\` | POST /catalog/items/create, POST /catalog/items/update, POST /catalog/items/availability, POST /catalog/items/upsert, POST /catalog/items/archive |
| \`reports: view\` | GET /dashboard, GET /reports/team (the key member's own report access applies on top — see **Team numbers**) |
| \`settings: manage\` | POST /exports, GET /exports, GET /exports/get, GET /exports/download, POST /imports, GET /imports, GET /imports/get, POST /imports/mapping, POST /imports/preview, POST /imports/confirm, POST /imports/rollback, GET /imports/failed-rows, POST /groups/monitor, POST /groups/sync |
| \`tasks: view_own\` | GET /tasks, GET /tasks/get, GET /tasks/my, GET /tasks/overdue, GET /tasks/search, GET /tasks/comments |
| \`tasks: edit_own\` | POST /tasks/create, POST /tasks/update, POST /tasks/complete, POST /tasks/delete, POST /tasks/assign, POST /tasks/snooze, POST /tasks/bulk, POST /tasks/comments/add |
| \`agenda: view_own\` | GET /calendar/events, GET /calendar/events/get (view_all sees everyone's events), GET /scheduling/services, GET /scheduling/resources, GET /scheduling/slots, GET /scheduling/appointments, GET /scheduling/appointments/get, GET /scheduling/pending (view_own sees only the appointments where the key's member is the professional or the creator; view_all and up see all) |
| \`agenda: view_all\` | GET /scheduling/closures/get |
| \`agenda: edit\` | POST /calendar/events/create, POST /calendar/events/update, POST /calendar/events/delete, POST /calendar/events/reschedule, POST /calendar/events/complete, POST /calendar/events/cancel, POST /scheduling/appointments/preview, POST /scheduling/appointments/book, POST /scheduling/appointments/reschedule, POST /scheduling/appointments/cancel, POST /scheduling/appointments/status, POST /scheduling/appointments/undo-status, POST /scheduling/appointments/resources, POST /scheduling/resources/day, POST /scheduling/resources/reopen, POST /scheduling/conflicts/resolve (edit changes ANY event of the org; legacy keys without \`agenda\` inherit it from \`tasks\`: edit_own/edit_all/full become edit; closing or reopening the WHOLE agenda or a resource type, i.e. without \`resourceId\`, also needs \`agenda: manage\`) |
| valid API key only | GET /me, GET /team-members (without \`team: view\` only \`{_id, name, type, role, status}\` per member — no e-mail nor permissions), GET /notifications/preferences, PUT /notifications/preferences (self-scoped — mirrors the app, which requires only membership for these; a read-only key cannot PUT) |
| valid API key + permission of each event's AREA | GET /events (filtered on the server; asking for a type the key cannot read = 403; portfolio-restricted key = 403 — see **Event feed**), GET /events/types (catalog of names) |

**Own × everyone's (12/2026).** Lead writes (update, move-stage, assign, activities) and task writes check the record too: \`edit_all\` (or above) writes any record; \`edit_own\` writes leads assigned to the key's member or unassigned and tasks the member created or is assigned to. Exception kept for compatibility: members whose ROLE default is \`edit_own\` (\`agent\`, \`ai\`) still write any record, as before; the own-only rule applies when the level was lowered on purpose (e.g. a manager set to \`edit_own\`, or a key preset over an admin). Refusal = 403 "Permissão insuficiente: você só pode alterar os seus próprios registros".

**Agenda with an agent key.** \`preview\`, \`book\`, \`reschedule\` and \`cancel\` follow the organization's AI booking policy (same as the built-in AI scheduler): \`aiBookingMode: off\` = 403; \`propose\` = created as \`pending_approval\`; \`auto\` = booked (still pending on warnings, first visit or the daily cap). \`conversationId\` (the customer's 1:1 conversation) is required; contact and lead come from it: a \`contactId\`/\`leadId\` that is not the conversation's = 409 \`agent_policy\` \`reason: "outro_contato"\`/\`"outro_lead"\` (omit them to use the conversation's). Reschedule/cancel also need the AI change tools enabled (\`agenda.aiChangesEnabled\`; off = 409 \`agent_policy\` \`reason: "mudancas_desligadas"\`); every refusal by the AI change policy = 409 \`{ error, code: "agent_policy", reason }\`. \`force\`, \`status\`, \`undo-status\`, \`appointments/resources\`, \`resources/day\`, \`resources/reopen\`, \`conflicts/resolve\` and party bookings (\`companions\`) are person-only (403).

Public \`/api/v1\` routes (no API key, no permission): GET /forms/public, POST /forms/public/submit, POST /forms/public/partial, POST /forms/experiment/view, GET /embed.js, GET /openapi.json, POST /webhooks/resend (Resend signature).

**Role defaults vs. the table:** \`agent\` and \`ai\` keys (defaults: leads edit_own, contacts edit, inbox reply, tasks edit_own, reports view, agenda edit, campaigns view, everything else none) pass every write listed above at \`edit_own\`/\`reply\` and are refused on POST /leads/delete, GET /audit-logs and all export/import routes. \`manager\` keys are refused on POST /leads/delete and the export/import routes. Give the key an explicit permission override (or use an admin-linked key) when an integration needs those.

**Rate limit:** 300 requests per minute per API key (fixed 1-minute window). Exceeding it returns 429 with \`Rate limit exceeded — try again in a minute\`.

---

## Data Model

### Lead
The core sales entity tracked through a pipeline.

| Field | Type | Description |
|-------|------|-------------|
| title | string | Lead title (required) |
| contactId | Id<contacts> | Associated contact |
| boardId | Id<boards> | Pipeline board |
| stageId | Id<stages> | Current stage in pipeline |
| assignedTo | Id<teamMembers> | Assigned team member (human or AI) |
| value | number | Monetary value |
| currency | string | Currency code (default: BRL) |
| priority | enum | low, medium, high, urgent |
| temperature | enum | cold, warm, hot |
| sourceId | Id<leadSources> | Origin source |
| tags | string[] | Tags for categorization |
| customFields | Record<string, any> | User-defined fields |
| qualification | object | BANT scoring: budget, authority, need, timeline (booleans) + score (number) |
| conversationStatus | enum | new, active, waiting, closed |
| handoffState | object | Current handoff status if any |
| closedAt | number | Timestamp if closed (set when the lead enters a won/lost stage by ANY path — UI, bulk, API, AI; cleared when it is reopened) |
| closedType | enum | won, lost |
| closedReason | string | Reason given when closing (required by the UI and by the AI attendant for lost) |
| stageEnteredAt | number | When the lead entered its current stage (set on creation and on every stage change) |
| importedAt | number? | Set when the lead was created by an import; absent otherwise (or for imports older than this field) |

### Contact
A person or company associated with leads.

| Field | Type | Description |
|-------|------|-------------|
| firstName, lastName | string | Name |
| email | string | Email address |
| phone | string | Phone number |
| company | string | Company name |
| title | string | Job title |
| whatsappNumber | string | WhatsApp number |
| telegramUsername | string | Telegram handle |
| tags | string[] | Tags |
| photoUrl | string | Profile photo URL |
| bio | string | Short bio |
| linkedinUrl, instagramUrl, facebookUrl, twitterUrl | string | Social profiles |
| city, state, country | string | Location |
| industry | string | Industry |
| companySize | string | Company size category |
| cnpj | string | Brazilian company ID |
| companyWebsite | string | Company website |
| preferredContactTime | enum | morning, afternoon, evening |
| deviceType | enum | android, iphone, desktop, unknown |
| utmSource | string | UTM source |
| acquisitionChannel | string | How they were acquired |
| instagramFollowers, linkedinConnections | number | Social metrics |
| socialInfluenceScore | number | Influence score (0-100) |
| customFields | Record<string, any> | User-defined fields |
| enrichmentMeta | Record<string, {source, updatedAt, confidence}> | Provenance tracking for enriched fields |
| enrichmentExtra | Record<string, any> | Overflow for AI-discovered data |
| preferredLanguage | string? | Language the contact writes and reads (v0.80, translation module): a code such as \`pt-BR\`, \`es\`, \`en\`. Set by a human or by auto-detection; absent = unknown |

### Board (Pipeline)
A kanban board containing stages.

| Field | Type | Description |
|-------|------|-------------|
| name | string | Board name |
| description | string | Description |
| color | string | Display color |
| isDefault | boolean | Whether this is the default board for new leads |
| order | number | Display order |

### Stage
A column within a board.

| Field | Type | Description |
|-------|------|-------------|
| boardId | Id<boards> | Parent board |
| name | string | Stage name |
| color | string | Display color |
| order | number | Display order |
| isClosedWon | boolean | Marks as won stage |
| isClosedLost | boolean | Marks as lost stage |
| attentionAfterDays | number? | "No team contact for X days" alert (1–365) shown in the app's Requer atenção › Sem contato tab; absent = off; ignored on won/lost stages. Read-only over the API (set in the app). |

### Conversation
A message thread on a lead, scoped by channel.

| Field | Type | Description |
|-------|------|-------------|
| leadId | Id<leads> | Associated lead |
| channel | enum | whatsapp, telegram, email, webchat, internal |
| status | enum | active, closed |
| messageCount | number | Total messages |
| archivedAt | number? | When set, conversation is archived (hidden from the default inbox list) |
| labelIds | Id<conversationLabels>[]? | Org-scoped labels applied to the conversation |
| botSuspicion | object? | Anti-bot guardrail (v0.65): \`{ at, source: "heuristic"|"model", reason, score?, signals?, clearedAt?, clearedBy? }\`. Present without \`clearedAt\` = the AI attendant stopped replying because the other side looks like a bot (auto-reply, ticket confirmation, newsletter, another AI assistant); a \`bot_suspect\` handoff is open and the lead carries the bot tag (default \`bot-suspeito\`). Only a human clears it (return the conversation to the AI in the app, or reject that handoff) |
| translation | object? | Translation module (v0.80): \`{ lang?, source?: "auto"|"manual"|"contact", mode?: "auto"|"manual"|"off", detectedAt?, divergentStreak?, candidateLang? }\`. \`lang\` = the customer's language for this conversation; \`mode: "off"\` disables translation here; detection is sticky (a manual \`lang\` is never overwritten) |

### Unidades, departamentos, origem e Relatórios (v0.63, opcionais por organização)
Quatro módulos opcionais em \`organizations.settings.modules\`: \`units\` (unidades), \`departments\` (setores), \`attribution\` (origem de anúncio, investimento, ROAS/CAC) e \`central\` (Relatórios, em /app/central). Todos ausentes = DESLIGADOS: a organização vê o comportamento anterior (queries devolvem vazio, mutations recusam com "Módulo não habilitado").

| Table | Description |
|-------|-------------|
| units | Unidades da organização (módulo units) |
| departments | Setores de atendimento (módulo departments) |
| conversationTransfers | Histórico de transferências de conversa entre setores/membros |
| adSpend | Investimento em mídia por dia/campanha (módulo attribution) |

New fields: conversations.unitId, departmentId, assignedTo, contactKind, firstInboundAt, firstResponseAt, firstResponderType (ai | human); leads.unitId, contactKind (lead | guest | supplier | agency | other; ausente = lead), attribution. The REST list/get endpoints return the raw documents, so these fields appear automatically when set (\`GET /api/v1/conversations\`, \`GET /api/v1/leads/get\`).

Notification: in-app \`conversation_transferred\` (preference \`conversationTransferred\`).
Webhook: \`conversation.transferred\` — payload: conversationId, leadId (omitted if the conversation has no lead), transferId, fromDepartmentId, toDepartmentId, fromMemberId, toMemberId, byMemberId, note (ids ausentes = null).
\`settings.demoMode\`: when true the WhatsApp dispatch marks messages as delivered without any network call (demo organizations only).

There are NO REST or MCP write routes for these modules yet (transfer, assign unit/department, outcome, ad spend are app-UI only); REST/MCP only read the fields above.

### Message
An individual message in a conversation.

| Field | Type | Description |
|-------|------|-------------|
| conversationId | Id<conversations> | Parent conversation |
| leadId | Id<leads> | Associated lead |
| direction | enum | inbound, outbound, internal |
| senderId | Id<teamMembers> | Sender (null for contact inbound) |
| senderType | enum | contact, human, ai |
| content | string | Message text |
| contentType | enum | text, image, file, audio |
| attachments | Id<files>[]? | Attached files (images, audio, documents) |
| deliveryStatus | enum? | sent, delivered, read, failed (WhatsApp ticks) |
| isInternal | boolean | Internal note (not visible to contact) |
| mentionedUserIds | Id<teamMembers>[] | @mentioned team members |
| transcriptText | string? | Voice-note transcription (self-hosted Whisper), full-text searchable |
| translatedText | string? | Translation module (v0.80): the message in the TEAM's language. Inbound = translation of \`content\`; outbound = what the human typed (while \`content\` is the translated text that was sent); never replaces \`content\` |
| metadata.translation | object? | Translation module (v0.80): \`{ status: "pending"|"done"|"failed"|"skipped", role: "inbound"|"outbound"|"display", sourceLang?, targetLang?, confidence?, engine?: "libretranslate"|"llm", model?, edited?, error?, reason?: "low_confidence"|"short"|"same_language"|"ask_mode"|"language_off" (why it was skipped) or "long_text" (outbound held as failed: text over 4000 characters), candidateLang? (probable language when detection was uncertain), at }\`. Contains no message text. Absent when the module is off or the message was not translated |

### Handoff
An AI-to-human (or human-to-human) handoff request.

| Field | Type | Description |
|-------|------|-------------|
| leadId | Id<leads> | Lead being handed off |
| conversationId | Id<conversations>? | Source conversation (fallback: lead's most recent) |
| fromMemberId | Id<teamMembers> | Requester |
| toMemberId | Id<teamMembers> | Target (optional, any human if null) |
| reason | string | Why the handoff is needed |
| summary | string | Conversation summary |
| suggestedActions | string[] | Recommended next steps |
| status | enum | pending, accepted, rejected, canceled |
| origin | enum? | Who raised it: human, ai_keyword (customer typed a handoff keyword), ai_tool (the attendant called requestHandoff), ai_failure (the attendant failed), bot_suspect (anti-bot guardrail, v0.65 — the other side looks like a bot), ai_budget (v0.69 — the month's AI cap, conversations or spend in R$, was exceeded and the AI called a person). Only the internal core sets bot_suspect and ai_budget; they cannot be passed when requesting a handoff. Older rows have no origin |

### Team Member
A human or AI agent on the team.

| Field | Type | Description |
|-------|------|-------------|
| name | string | Display name |
| email | string | Email (humans) |
| role | enum | admin, manager, agent, ai |
| type | enum | human, ai |
| status | enum | active, inactive, busy |
| capabilities | string[] | What this member can do |
| permissions | object | Granular RBAC overrides (9 categories). Null = use role defaults |
| mustChangePassword | boolean | Forces password change on first login |
| invitedBy | Id<teamMembers> | Who invited this member |
| userId | Id<users> | Linked auth user |

### API Key
Authentication key for REST API and MCP access, tied to a team member.

| Field | Type | Description |
|-------|------|-------------|
| name | string | Key display name |
| teamMemberId | Id<teamMembers> | Associated team member |
| keyHash | string | SHA-256 hash (never stored in plaintext) |
| isActive | boolean | Whether the key is valid |
| permissions | object | Optional own permissions (12 categories). Effective = key ∩ member. Null = exactly the member's |
| actsAs | "agent" \\| "person" | Agent (robot) or person in person-only acknowledgements. Null (older keys) = follows the member type |
| expiresAt | number | Optional expiration timestamp |
| lastUsed | number | Last successful use timestamp |

### Permissions (RBAC)
9 permission categories, each with hierarchical levels:

| Category | Levels |
|----------|--------|
| leads | none, view_own, view_all, edit_own, edit_all, full |
| contacts | none, view, edit, full |
| inbox | none, view_own, view_all, reply, full |
| tasks | none, view_own, view_all, edit_own, edit_all, full |
| reports | none, view, full |
| team | none, view, manage |
| settings | none, view, manage |
| auditLogs | none, view |
| apiKeys | none, view, manage |
| catalog (optional module) | none, view, edit_own, edit_all, manage |

Role defaults: admin (full), manager (edit_all leads/tasks), agent (edit_own leads/tasks), ai (same as agent). Explicit permissions override role defaults.

### Field Definition (Custom Fields)
Schema for user-defined custom fields.

| Field | Type | Description |
|-------|------|-------------|
| name | string | Display name |
| key | string | Unique key for storage |
| type | enum | text, number, boolean, date, select, multiselect |
| entityType | enum | lead, contact (optional — applies to both if null) |
| options | string[] | Options for select/multiselect types |
| isRequired | boolean | Whether the field is required |
| order | number | Display order |

### Lead Source
Where leads come from.

| Field | Type | Description |
|-------|------|-------------|
| name | string | Source name |
| type | enum | website, social, email, phone, referral, api, other |
| isActive | boolean | Whether currently active |

### Task
A task or reminder in the CRM, optionally linked to leads/contacts, and optionally organized into a project/kanban.

| Field | Type | Description |
|-------|------|-------------|
| title | string | Task title (required) |
| description | string | Detailed description |
| type | enum | task, reminder |
| status | enum | pending, in_progress, completed, cancelled |
| priority | enum | low, medium, high, urgent |
| activityType | enum | todo, call, email, follow_up, meeting, research |
| dueDate | number | Due date timestamp |
| completedAt | number | Completion timestamp |
| snoozedUntil | number | Snoozed until timestamp |
| leadId | Id<leads> | Associated lead (optional) |
| contactId | Id<contacts> | Associated contact (optional) |
| assignedTo | Id<teamMembers> | Primary assignee — always mirrors assigneeIds[0] |
| assigneeIds | Id<teamMembers>[] | All assignees, human or AI (P1) |
| createdBy | Id<teamMembers> | Creator |
| recurrence | object | {pattern: daily/weekly/biweekly/monthly, endDate?} |
| recurrenceSourceId | Id<tasks> | Previous instance in a recurrence chain (lineage only) |
| parentTaskId | Id<tasks> | Parent task — real subtask hierarchy (P1) |
| blockedBy | Id<tasks>[] | Tasks that block this one — informational only, not enforced server-side (P1) |
| projectId | Id<taskProjects> | Project/list this task belongs to (P1) |
| columnId | Id<taskColumns> | Kanban column within the project (P1) |
| order | number | Manual sort position within the column (P1) |
| labelIds | Id<taskLabels>[] | Colored labels (P1) |
| reminderMinutesBefore | number | Minutes before dueDate to fire an early reminder, in addition to the due-date reminder (P1) |
| preDueReminderSentAt | number | Timestamp the early reminder was sent (internal bookkeeping) |
| checklist | array | [{id, title, completed}] embedded checklist items (not the same as subtasks) |
| tags | string[] | Free-form tags for categorization (legacy — labelIds is the P1 primary way to categorize) |

### Task Project
A project/list that groups tasks with its own kanban columns (P1).

| Field | Type | Description |
|-------|------|-------------|
| name | string | Project name |
| description | string | Optional description |
| color | string | Optional color |
| order | number | Display order |
| archivedAt | number | Set when archived (optional) |
| createdBy | Id<teamMembers> | Creator |

### Task Column
A kanban column belonging to a task project (P1). New projects get 3 default columns.

| Field | Type | Description |
|-------|------|-------------|
| projectId | Id<taskProjects> | Owning project |
| name | string | Column name |
| order | number | Display order |
| color | string | Optional color |
| isDoneColumn | boolean | Moving a task here completes it (and reopens it if moved out) |
| wipLimit | number | Informational work-in-progress limit — not enforced server-side |

### Task Label
An org-wide colored label usable on any task (P1).

| Field | Type | Description |
|-------|------|-------------|
| name | string | Label name (unique per org, case-insensitive) |
| color | string | Label color |

### Notification
An in-app notification (bell in the header), created alongside e-mail notifications (P1).

| Field | Type | Description |
|-------|------|-------------|
| memberId | Id<teamMembers> | Recipient |
| type | enum | task_assigned, task_comment_mention, task_due_soon, task_overdue, among others; since v0.69 also ai_spend_warning and ai_spend_reached (admins: month AI spend near / at the R$ cap — preference \`aiSpendAlert\`) |
| title | string | Notification title |
| body | string | Optional body text |
| taskId | Id<tasks> | Related task (optional) |
| actorId | Id<teamMembers> | Who triggered it (optional) |
| readAt | number | Set when marked read (optional) |

### Calendar Event
A time-ranged event on the calendar, optionally linked to leads/contacts.

| Field | Type | Description |
|-------|------|-------------|
| title | string | Event title (required) |
| description | string | Detailed description |
| eventType | enum | call, meeting, follow_up, demo, task, reminder, other |
| startTime | number | Start timestamp (Unix ms) |
| endTime | number | End timestamp (Unix ms) |
| allDay | boolean | All-day event flag |
| status | enum | scheduled, completed, cancelled |
| leadId | Id<leads> | Associated lead |
| contactId | Id<contacts> | Associated contact |
| taskId | Id<tasks> | Linked task |
| attendees | Id<teamMembers>[] | Event attendees |
| createdBy | Id<teamMembers> | Creator |
| assignedTo | Id<teamMembers> | Assigned team member |
| location | string | Meeting location |
| meetingUrl | string | Video conference URL |
| recurrence | object | {pattern: daily/weekly/biweekly/monthly, endDate?} |
| parentEventId | Id<calendarEvents> | Parent for recurring instances |
| notes | string | Additional notes |

### Task Comment
A comment on a task.

| Field | Type | Description |
|-------|------|-------------|
| taskId | Id<tasks> | Parent task |
| authorId | Id<teamMembers> | Comment author |
| authorType | enum | human, ai |
| content | string | Comment text |
| mentionedUserIds | Id<teamMembers>[] | @mentioned team members — each gets an in-app notification + taskCommentMention e-mail (P1) |

### File
File metadata for uploaded files (attachments, photos, documents).

| Field | Type | Description |
|-------|------|-------------|
| storageId | string | Convex storage ID |
| name | string | File name |
| mimeType | string | MIME type |
| size | number | File size in bytes |
| fileType | enum | message_attachment, contact_photo, member_avatar, lead_document, import_file, other |
| messageId | Id<messages> | Linked message (if attachment) |
| contactId | Id<contacts> | Linked contact (if photo) |
| leadId | Id<leads> | Linked lead (if document) |
| teamMemberId | Id<teamMembers> | Linked team member (if avatar) |
| uploadedBy | Id<teamMembers> | Who uploaded the file |
| metadata | Record<string, any> | Additional metadata |

### Export Job
An asynchronous data export (CSV per entity or full JSON backup). The generated file lives in Convex File Storage and expires after 7 days.

| Field | Type | Description |
|-------|------|-------------|
| requestedBy | Id<teamMembers> | Who asked for the export |
| status | enum | queued, running, completed, failed, expired (completed past its 7-day validity; file removed) |
| format | enum | csv, json |
| scope | enum | entity (single table, CSV), full_backup (whole org, JSON) |
| entity | enum | contacts, leads, tasks (required when scope=entity) |
| columns | string[] | Subset of CSV columns (optional) |
| progress | object | { processed, total?, currentEntity? } |
| resultStorageId | Id<_storage> | Generated blob (removed once expired) |
| resultFileName | string | e.g. hnbcrm-contatos-2026-08-23.csv |
| resultSize | number | File size in bytes |
| rowCount | number | Rows (CSV) or documents (backup) written |
| error | string | Failure message |
| expiresAt | number | createdAt + 7 days; an hourly cron deletes the blob |

Indexes: by_organization, by_organization_and_status, by_status_and_expires

### Import Job
A CSV import wizard run (contacts or leads), persisted server-side so the flow can be resumed.

| Field | Type | Description |
|-------|------|-------------|
| requestedBy | Id<teamMembers> | Who started the import |
| status | enum | mapping, previewing, preview_ready, running, completed, completed_with_errors, failed, rolling_back, rolled_back, canceled |
| entity | enum | contacts, leads |
| fileId | Id<files> (optional) | Source CSV (fileType import_file). Absent for phone contacts imports (\`source: "phone_vcf"\`: the .vcf never leaves the browser) |
| fileName | string | Original file name |
| source | "phone_vcf" (optional) | Set for "Importar contatos do celular" (app only); absent = CSV import |
| createLeads | boolean (optional) | Phone import: "create a lead in the funnel" was on |
| heartbeatAt | number (optional) | Last processed batch; a \`running\` job without a heartbeat for 15 min is closed as \`failed\` when the next import starts |
| detectedHeaders | string[] | Headers found in the file, in order |
| suggestedMapping | Record<string,string> | Auto-suggested header → field (PT-BR/EN aliases) |
| mapping | Record<string,string> | Header → field, \`cf:<key>\` for a custom field, or \`__ignore__\` |
| duplicateStrategy | enum | skip, update, create |
| matchFields | string[] | Duplicate match fields (contacts: email, phone) |
| dryRun | object | { totalRows, validRows, errorRows, newRows, updateRows, skipRows, sampleErrors (max 50), preview (max 10) } |
| progress | object | { processed, total, created, updated, skipped, failed } |
| error | string | Failure message |

Indexes: by_organization, by_organization_and_status

**REST note:** in the API the \`mapping\`/\`suggestedMapping\` keys are the raw file headers. Internally they are stored URI-encoded, because Convex field names must be ASCII and PT-BR headers carry accents.

### Import Job Batch
Rollback trail for an import: one document per batch of 50 rows.

| Field | Type | Description |
|-------|------|-------------|
| jobId | Id<importJobs> | Parent job |
| batchIndex | number | Zero-based batch position |
| createdIds | string[] | Contacts/leads created in this batch |
| updated | array | [{ id, before }] — only the changed fields, for the revert |
| errors | array | [{ row, message }] — feeds the failed-rows CSV |

Indexes: by_job, by_organization

### notificationPreferences
Per-member email notification preferences (opt-out model).
Fields: organizationId, teamMemberId, invite, handoffRequested, handoffResolved, taskOverdue, taskAssigned, leadAssigned, newMessage, dailyDigest, taskCommentMention, taskDueSoon, aiDraftPending, createdAt, updatedAt
Indexes: by_organization, by_organization_and_member, by_member

### Lead Document
Join table for lead-document relationships.

| Field | Type | Description |
|-------|------|-------------|
| leadId | Id<leads> | Associated lead |
| fileId | Id<files> | File record |
| title | string | Document title (optional, defaults to filename) |
| category | enum | contract, proposal, invoice, other |
| uploadedBy | Id<teamMembers> | Who uploaded the document |

### Form
An embeddable form that creates leads/contacts on submission.

| Field | Type | Description |
|-------|------|-------------|
| name | string | Form name |
| slug | string | URL-friendly slug (unique) |
| description | string | Optional description |
| status | enum | draft, published, archived |
| publishedAt | number | When the form was published |
| fields | array | Embedded field definitions (see below) |
| theme | object | Visual theme: primaryColor, backgroundColor, textColor, borderRadius, showBranding |
| settings | object | Lead creation settings: submitButtonText, successMessage, redirectUrl, leadTitle template, boardId, stageId, sourceId, assignmentMode (none/specific/round_robin), assignedTo, defaultPriority, defaultTemperature, tags, honeypotEnabled, submissionLimit, notifyOnSubmission, notifyMemberIds |
| createdBy | Id<teamMembers> | Form creator |
| submissionCount | number | Total submissions received |
| lastSubmissionAt | number | Timestamp of last submission |

**Form field types:** text, email, phone, number, select, textarea, checkbox, date

**Field properties:** id, type, label, placeholder, helpText, isRequired, validation, options, defaultValue, width (full/half), crmMapping ({entity: lead|contact, field: string})

### Form Submission
A submission from a public form.

| Field | Type | Description |
|-------|------|-------------|
| formId | Id<forms> | Parent form |
| data | Record<string, any> | Submitted field values keyed by field ID |
| leadId | Id<leads> | Created lead (if processed) |
| contactId | Id<contacts> | Created/matched contact (if processed) |
| ipAddress | string | Submitter IP address |
| userAgent | string | Browser user agent |
| referrer | string | Referrer URL |
| utmSource, utmMedium, utmCampaign | string | UTM tracking parameters |
| honeypotTriggered | boolean | Whether the spam honeypot was triggered |
| processingStatus | enum | processed, spam, error |

---

## REST API Endpoints

All endpoints are at \`/api/v1/*\` and require the \`X-API-Key\` header **plus** the minimum permission listed in the route→permission table under [Authentication](#authentication) — a key below the required level gets \`403 { error: "Permissão insuficiente" }\`.

### Lead Endpoints

#### POST /api/v1/leads/create
Internal lead creation (agents, integrations). **Never sends anything to the customer**: no welcome, no conversation, no outbound message. Search first with \`GET /contacts/lookup\`.

**Body:** title (required); contactId OR contact \`{firstName, lastName, email, phone, company}\` (ONE search in the same transaction: an existing contact with the same phone — normalized like WhatsApp, any format — or e-mail, case-insensitive, is reused, otherwise created; a phone that belongs to another contact is never written onto the reused one); boardId + stageId (optional; without boardId the tag routing / default board, first stage, is used, with NO auto-assignment to the AI attendant); assignedTo, value, currency, priority, temperature, tags, customFields, sourceId (optional); note (optional: saved as an internal \`note\` activity on the lead, never a message). Optional \`Idempotency-Key\` header (see "Idempotency on creates").

**Errors:** contactId/boardId of another organization or out of scope → 404; stageId not of boardId or invalid sourceId → 400; contactId together with contact → 400; e-mail of one contact and phone of ANOTHER → **409** \`{ code: "ambiguous_contact", emailContactId, phoneContactId }\` (nothing is created: send contactId); creating a contact, or completing the phone of the one found, needs \`contacts: edit\` on the key's effective permissions: without it an existing contact is reused UNCHANGED and a contact that would have to be created → **403** \`{ code: "contact_edit_required" }\` (nothing is created); \`assignedTo\` another member needs \`leads: edit_all\` (or a role whose default is edit_own) → 403.

**Response (201):** \`{ success: true, leadId, contactId?, contactCreated?, boardId, stageId?, noteActivityId? }\`. \`phoneNotSaved: true\` means the phone sent was NOT stored on the contact (it belongs to another contact, the contact already has other numbers, or an agent key sent a different number for a customer a person serves); it is kept in a note on the lead.

#### POST /api/v1/inbound/lead
Universal lead capture from a site/form. Creates lead + optional contact + optional conversation. **What it triggers:** the form \`message\` becomes a conversation (internal note on WhatsApp; on other channels a message recorded as sent by the key's member) and, when the organization turned on the automatic welcome and the contact has a phone and a consent tag, a **WhatsApp welcome message is queued to the customer**. For internal creation without any of that, use \`POST /api/v1/leads/create\`. Accepts an optional \`Idempotency-Key\`.

**Body:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | yes | Lead title |
| contact | object | no | {firstName, lastName, email, phone, company} |
| value | number | no | Deal value (default: 0) |
| currency | string | no | Currency code |
| priority | string | no | low, medium, high, urgent (default: medium) |
| temperature | string | no | cold, warm, hot (default: cold) |
| sourceId | Id | no | Lead source ID — must belong to the key's organization (otherwise **400 Invalid sourceId**, nothing is created) |
| tags | string[] | no | Tags (also drive routing and the WhatsApp welcome, see below) |
| customFields | object | no | Custom field values |
| message | string | no | Message the person typed in the form |
| channel | string | no | Channel for message (default: webchat) |
| utm_source, utm_medium, utm_campaign, utm_term, utm_content | string | no | UTM parameters of the landing page (≤ 200 chars each) |
| gclid, fbclid, fbc, trackingCode | string | no | Click ids / tracking code (≤ 200 chars each) |
| landingUrl, referrer | string | no | Landing page URL and referrer (≤ 2048 chars) |
| attribution | object | no | Same keys in camelCase (\`utmSource\`, \`gclid\`, …); flat keys win over this object |

**Behavior:**
- **Attribution (first touch):** the keys above are saved in \`leads.attribution\` (\`source\` is derived: gclid → \`google_ads\`; fbclid/fbc → \`meta_ads\` (wins over utm_source=instagram); otherwise a paid \`utm_medium\` (cpc, ppc, paid*, ads, display) maps utm_source aliases google/adwords → \`google_ads\` and facebook/fb/meta/ig/instagram → \`meta_ads\`; else \`utm_source\` lowercased, or \`site\`; \`campaignKey\` is \`utm_campaign\` normalized exactly like ad spend, so it matches the Central dashboard). Values are trimmed, empty ones dropped, longer ones cut (response lists them in \`attributionTruncated\`). Only fields still empty are filled — an existing attribution is never overwritten. \`landingUrl\`/\`referrer\` are stored as origin + path only (query/hash dropped; invalid URLs discarded) and alone do not create an attribution.
- **Phone normalization:** \`contact.phone\` is normalized to E.164 digits without "+" (numbers typed without a country code get the organization's default dialing code — Brazil +55 unless \`settings.defaultCountryCode\` says otherwise; \`+\`/\`00\` always win — e.g. \`+55 (11) 98765-4321\` → \`5511987654321\`; see "Phone numbers") and stored in the contact's \`phone\` and \`whatsappNumber\` — the same format the WhatsApp ingest uses, so the person's reply lands on the same contact. An existing contact with the same number (or email) is reused. Non-normalizable phones are stored as sent.
- **Routing by tag:** the organization may configure rules \`{ tag → board/stage }\`; the first rule whose tag is in \`tags\` wins. No match (or a rule pointing to an archived board) → default active board, first stage. Archived boards are never picked.
- **Auto-assign** (when enabled in AI settings) only picks an active AI **attendant**.
- **WhatsApp welcome (opt-in per organization):** when enabled and the lead has a phone and at least one of the configured consent tags, ONE welcome message is sent from the configured WhatsApp number (template with \`{primeiroNome}\`, \`{nome}\`, \`{titulo}\`, \`{tag:<prefix>}\`). Never sent twice to the same contact, never to numbers in the opt-out list; delivery failure opens a human handoff. The lead gets the tag \`contato:iniciado\`.
- **\`message\`:** when the welcome applies to the lead or \`channel\` is \`whatsapp\`, the form message is stored as an **internal note** ("Formulário do site: …") on the WhatsApp conversation — it is never sent to the customer. Otherwise (legacy) it is recorded as a message on a \`channel\` conversation (default webchat).

**Response (201):** \`{ success: true, leadId, contactId, boardId, stageId, routedByTag?, conversationId?, attributionSaved, attributionTruncated?, welcomeQueued, welcomeSkippedReason? }\` — \`welcomeSkippedReason\` is one of \`desligado\`, \`sem_telefone\`, \`sem_tag_exigida\`, \`opt_out\`, \`canal_inativo\`, \`canal_invalido\`, \`canal_desconectado\`, \`ja_contatado\`, \`mensagem_vazia\`, \`numero_sem_whatsapp\` (the gateway said the number is not on WhatsApp; a human handoff is opened), \`erro\` (only present when the welcome was enabled for this lead but did not go out). \`phoneNotSaved: true\` means the phone sent was NOT stored on the contact (it belongs to another contact, the contact already has other numbers, or an agent key sent a different number for a customer a person serves); it is kept in a note on the lead.

#### GET /api/v1/leads
List leads for the organization with cursor-based pagination.

**Query params:** boardId, stageId, assignedTo, contactId, limit, cursor, noTeamContactForDays, updatedSince (all optional; updatedSince = incremental sync, see **Incremental sync**)

**noTeamContactForDays** (integer 1..365): only active leads in OPEN stages (won/lost excluded) with no message from the team (human or AI) for at least N days, including customers who wrote and never got an answer; leads with no messages at all are excluded. Requires boardId or stageId. Single capped page (50 per stage, 200 total): no cursor, \`hasMore\` is always false and \`truncated: true\` (plus \`truncatedStageIds\`) says leads were left out. Not combinable with cursor, updatedSince, assignedTo or contactId (400); an invalid N is a 400.

**Response:** \`{ leads: [...], nextCursor, hasMore }\` (with noTeamContactForDays also \`truncated\`, \`truncatedStageIds\` and \`readCapped\`: true when the read itself did not cover everything, for a portfolio-scoped key that hit the read cap or a board with more than 50 stages / 30 open ones, so late leads may have gone unread; the 50-per-stage and 200-total cuts only set \`truncated\`). Each lead carries the contact stamps (epoch ms, all optional): \`lastCustomerMessageAt\`, \`lastHumanMessageAt\`, \`lastAiMessageAt\`, \`lastTeamContactAt\` (max of human and AI: the measure of the filter) and \`lastAutomatedMessageAt\` (campaigns/welcome/agenda: never counts as team contact). Lead webhook payloads stay minimal and do NOT include the stamps: read them through the API.

#### GET /api/v1/leads/get
Get a single lead.

**Query params:** id (required)

**Response:** \`{ lead: {...} }\`

#### POST /api/v1/leads/update
Update lead fields.

**Body:** leadId (required), title, value, priority, temperature, tags, customFields, sourceId, qualification (BANT: \`{ budget?, authority?, need?, timeline? }\` booleans; \`null\` = not sent; \`score\` is recomputed as the count of true values and the change is logged on the lead timeline as \`qualification_update\`; a BANT-only update emits only \`lead.qualification_updated\`, like the app)

**Response:** \`{ success: true }\`

#### POST /api/v1/leads/delete
Delete a lead. An agent key cannot delete a lead a person is serving (took over its conversation), nor one with a handoff waiting for a person (**409** \`human_owns_conversation\`). A lead only assigned to a person, with no conversation taken over, can be deleted.

**Body:** leadId (required)

**Response:** \`{ success: true }\`

#### POST /api/v1/leads/move-stage
Move lead to a different pipeline stage (the stage must belong to the lead's board). Moving into a won/lost stage closes the lead (\`closedAt\`/\`closedType\`) and fires \`lead.won\`/\`lead.lost\` once; moving back to an open stage reopens it (close fields cleared). Recorded with actorType \`api\`. An agent key cannot move to a won/lost stage a lead a person is serving or with a handoff waiting for a person (**409** \`human_owns_conversation\`); moves between open stages are unaffected.

**Body:** leadId (required), stageId (required), closedReason (optional — recommended for lost; sanitized, max 200 chars), finalValue (optional number — overwrites the lead value when closing), lossReasonKey (optional, stored only on lost stages; one of price, no_response, chose_competitor, timing, not_qualified, financing_denied, no_matching_option, insurance_not_accepted, no_available_slot, no_vacancy, plans_changed, shipping, out_of_stock, payment_method, schedule_mismatch, missing_feature, out_of_area, other — omitted or null means no key; any other value outside the list = 400). A new closedReason without lossReasonKey clears the stored key

**Response:** \`{ success: true }\`

#### POST /api/v1/leads/assign
Assign or unassign a lead. An agent key (every AI member key, and human keys created as agent) cannot change or clear the owner of a lead that belongs to another person: HTTP 409 code human_owns_conversation with ownerMemberId and nextStep. Leads without an owner, owned by an AI member or by the key's own member can be assigned.

**Body:** leadId (required), assignedTo (optional, omit to unassign)

**Response:** \`{ success: true }\`

#### POST /api/v1/leads/handoff
Request a handoff for a lead. Tell the customer BEFORE requesting the handoff: while it waits for a person, your messages to the customer are refused (internal notes still work). The refusal is **409** \`human_owns_conversation\` with \`handoffPending: true\`, for agent keys only.

**Body:** leadId (required), reason (required), toMemberId, summary, suggestedActions

**Response:** \`{ success: true, handoffId }\`

### Contact Endpoints

#### GET /api/v1/contacts
List contacts for the organization with cursor-based pagination.

**Query params:** limit, cursor, relation, updatedSince (all optional; updatedSince = incremental sync, see **Incremental sync**). \`relation\` = \`customer\`, \`personal\`, \`team\`, \`supplier\`, \`partner\`, \`automated\`, \`none\` (not classified) or \`non_customer\` (any non-customer type); with a filter a page can come back short with \`hasMore: true\` — keep following \`nextCursor\`.

**Response:** \`{ contacts: [...], nextCursor, hasMore }\`. Each contact may carry \`relation\` (contact type; absent = not classified, treated as a customer).

#### GET /api/v1/contacts/lookup
Exact lookup by phone and/or e-mail — **search before you create**. The phone is normalized like the WhatsApp ingest (any format; Brazilian mobiles match with or without the 9th digit), the e-mail matches as sent and lowercased. Only contacts the key can see.

**Query params:** phone, email (at least one)

**Response:** \`{ found, contacts: [{ _id, name, firstName, lastName, phone, whatsappNumber, email, company, relation, matchedBy }], normalizedPhone }\` (oldest first, at most 20)

#### POST /api/v1/contacts/create
Create a new contact. The phone (and whatsappNumber) is stored normalized (E.164 digits without "+"). When a contact the key can see already has the same phone or e-mail, the call answers **409** \`{ error, code: "duplicate", contactId, matchedBy }\` — use that contact; send \`allowDuplicate: true\` to create anyway. Optional \`Idempotency-Key\`.

**Body:** preferredLanguage (v0.80, language code such as \`es\`/\`pt-BR\`, validated against the catalog and normalized; invalid → 400), firstName, lastName, email, phone, company, title, whatsappNumber, telegramUsername, tags, photoUrl, bio, linkedinUrl, instagramUrl, facebookUrl, twitterUrl, city, state, country, industry, companySize, cnpj, companyWebsite, preferredContactTime, deviceType, utmSource, acquisitionChannel, instagramFollowers, linkedinConnections, socialInfluenceScore, customFields

**Response:** \`{ success: true, contactId }\`

#### GET /api/v1/contacts/get
Get a single contact.

**Query params:** id (required)

**Response:** \`{ contact: {...} }\`

#### POST /api/v1/contacts/update
Update contact fields.

**Body:** contactId (required), plus any contact fields to update. \`preferredLanguage\` (v0.80): language code, \`""\` clears it, invalid → 400. \`relation\`: contact type — \`personal\`, \`team\`, \`supplier\`, \`partner\`, \`automated\` mark the contact as NOT a customer (the AI attendant never replies or processes it, follow-ups and campaigns skip it, open leads are archived); \`customer\` brings it back as a lead (restores the most recent lead or creates one in the attendant's initial stage); \`null\` clears it. Changing \`relation\` needs \`contacts: edit\` and a HUMAN member key (agent keys → 403); invalid value → 400. Emits \`contact.updated\`. With an agent key, changing \`phone\`/\`whatsappNumber\` of a contact a person is serving, or writing that customer's number onto another contact, is **409** \`human_owns_conversation\` (nothing changes).

**Response:** \`{ success: true }\`

#### POST /api/v1/contacts/enrich
Enrich a contact with data from an external source.

**Body:** contactId (required), fields (required, object with field values), source (required, string describing data source), confidence (optional, 0-1). Agent keys: the same \`phone\`/\`whatsappNumber\` guard of \`POST /contacts/update\` (**409** \`human_owns_conversation\`).

**Response:** \`{ success: true }\`

#### GET /api/v1/contacts/gaps
Get enrichment gaps for a contact (which fields are missing).

**Query params:** id (required)

**Response:** \`{ contact: { missingFields: [...], enrichmentMeta: {...} } }\`

### Conversation Endpoints

#### GET /api/v1/conversations
List conversations with cursor-based pagination.

**Query params:** leadId, channel (whatsapp|telegram|email|webchat|internal|instagram|messenger), channelConfigId (one WhatsApp number, Facebook Page or Instagram account, from \`GET /conversations/channels\`), limit, cursor, kind, view (all optional). updatedSince = incremental sync (see **Incremental sync**; not combinable with the queue filters; raw rows, view is ignored)

**Queue mode:** any of \`unread=true|false\`, \`assignedTo=me|unassigned|<memberId>\` (the conversation's assignee), \`order=lastMessage\`, \`archived=true|false\` lists the conversations ordered by the last message, newest first (page default 50, max 200; cannot be combined with leadId or channel → 400). \`view=compact\` returns only \`_id, kind, channel, channelConfigId, status, archived, leadId, leadTitle, contactId, contactName, contactRelation, assignedTo, leadAssignedTo, unreadCount, lastMessageAt, lastInboundAt, lastMessageDirection, lastMessagePreview (≤140), aiPaused, botSuspected, serviceWindowExpiresAt\`; \`view=full\` (the default) returns the same rows as before.

\`kind\` selects which conversations come back: \`direct\` (the DEFAULT — 1:1 only,
each with lead/contact/assignee), \`group\` (WhatsApp group rooms, which have no
lead and carry \`groupChat: { subject, jid, participantsCount }\` instead) or
\`all\`. Every row also carries an explicit \`kind\` field. Integrations written
before group support keep working unchanged: without the param they never see a
group room.

**Response:** \`{ conversations: [...], nextCursor, hasMore }\`

#### GET /api/v1/conversations/messages
Get messages for a conversation. Works for a group room's conversation too (its id is \`group.conversationId\` from \`GET /api/v1/groups/get\`) — unlike the curated \`GET /api/v1/groups/messages\`, this returns the full message document, including \`metadata\`. On a group conversation, \`metadata.mediaDeferred\` marks an attachment the v0.62 media policy chose not to download (\`{ kind, mimeType?, filename?, fileLength?, expiresAt, reason: "policy", expired?, tooBig?, rejected? }\`) and \`metadata.mediaPurged\` marks one removed later by the storage cleanup job (\`{ at, kind }\`).

**Query params:** conversationId (required), limit (default 500, max 500), cursor (an invalid cursor is a 400)

Pagination starts from the MOST RECENT messages: each page holds the latest messages not returned yet, in chronological order inside the page; pass \`nextCursor\` as \`cursor\` to read older ones. An unknown conversation, one from another organization or one outside the key's scope answers **404** \`Conversation not found\` (before, it answered 200 with an empty list and returned only the 500 OLDEST messages).

When the translation module is on, messages may carry \`translatedText\` and \`metadata.translation\` (see "Automatic translation"). \`content\` is always the text that travelled the channel.

**Response:** \`{ messages: [...], nextCursor, hasMore }\`

#### POST /api/v1/conversations/send
Send a message to a conversation. Supports file attachments and replying to (quoting) another message.

**Body:** conversationId (required), content (required unless attachments given), contentType (default: text), isInternal (default: false), mentionedUserIds (optional), attachments (optional file ids), replyToMessageId (optional), language (optional, v0.80: \`"auto"\` translates to the conversation's language, \`"off"\` sends as written, or a language code such as \`es\` forces the outgoing language; absent = the conversation's own behaviour; ignored for internal notes and when the translation module is off)

Also optional: \`notOnWhatsappAck\` (boolean) — when the gateway already said the contact's current number is NOT on WhatsApp (\`contacts.whatsappCheck\`), the call answers **409** \`{ error, code: 409, notOnWhatsapp: true }\` until it is resent with \`notOnWhatsappAck: true\` (explicit human acknowledgement; audited, high severity). The acknowledgement is refused (**403** \`{ code: "human_ack_required" }\`) when the API key acts as an agent (every AI member key; human keys created as agent): a person must confirm. It also applies when the last messages to that number failed as "not found" (the number could not be marked).

Also optional: \`translation: { authoredText, sourceLang, targetLang, edited? }\` — for clients that translated the text themselves: \`content\` MUST already be the translated text, \`authoredText\` is what the author typed (stored as \`translatedText\`); malformed → 400. A per-message \`language\` code is stored in \`metadata.translationTarget\`. If translating the outgoing text fails, the message is stored with \`deliveryStatus: "failed"\` and \`metadata.deliveryError\` starting with "Tradução falhou: …" and nothing is sent.

Also optional: \`idempotencyKey\` (or the \`Idempotency-Key\` header, which wins; 1 to 128 chars of letters, digits, \`. _ : -\`). Within 24 h, per organization and per API key member, the same key with the same data returns the FIRST message without sending again → **200** \`created: false\`; the same key with different data → **409** \`{ error, code: "idempotency_key_reused" }\`. Without a key every call sends. The MCP tool generates one per call.

**Guards (customer-facing messages only; \`isInternal: true\` notes skip all of them).** Every refusal is a structured body \`{ error, code, nextStep, ... }\` (\`nextStep\` tells the agent what to do now; every guard refusal listed here carries it for an agent key, and other errors, such as validation, permission and rate limit, do not); nothing is stored:
- Recipient opted out AND has not written since → **409** \`{ code: "opt_out", optOut: true }\` for any key. The suppression list is for starting contact, not for answering someone who wrote after opting out: when the conversation's last customer message is newer than the opt-out, the reply goes through with no ack. Otherwise resend with \`optOutAck: true\` only after a person confirms (audited, high severity). \`optOutAck\` from an agent key → **403** \`{ code: "human_ack_required" }\`.
- Agent key only: contact marked as not a customer (personal, team, supplier, partner, automated) → **409** \`non_customer\`; conversation taken over by a person or with an accepted handoff (AI paused indefinitely and the lead assigned to an active human) → **409** \`human_owns_conversation\` with \`ownerMemberId\`, in that conversation and in every other 1:1 conversation of the same lead while the one the person holds is not archived; handoff still PENDING on the lead, waiting for a person → the same **409** \`human_owns_conversation\` with \`handoffPending: true\`, \`ownerMemberId\` (the recipient, or null) and \`nextStep\` (tell the customer you are calling someone BEFORE requesting the handoff; a handoff addressed to an AI member does not block); HNBCRM's built-in AI attendant answering the conversation on autopilot → **409** \`native_ai_active\` (not for the attendant's own key; to take over, assign the lead to yourself with \`POST /leads/assign\`, which turns the built-in attendant off for it, or pause the AI with \`POST /conversations/ai-pause\` if available). Also **409** \`human_owns_conversation\` with \`heldVia: "contact"\` when the same customer is served by a person (or a handoff waits for one) in ANOTHER lead of the contact or of a contact with the same number (with the per-owner wallet on, a lead tied to another number does not count, and a key that cannot see the lead gets no name nor \`ownerMemberId\`).
- Agent key only, on accounts that turned on "the AI waits when the team replies": a person typed a reply to the customer (in the app, including forward and catalog send, or on the phone), in this conversation or in another 1:1 conversation of the same lead → **409** \`human_owns_conversation\` with \`humanReplied: true\`, \`heldUntil\` (ms; null = until a person hands it back), \`retryAfterSeconds\` (timed waits only), \`ownerMemberId\` (or null) and \`nextStep\`. Every new team reply restarts the wait, also when your own \`ai-pause\` was already in place (your pause stays underneath and is yours again after \`heldUntil\`). While it lasts an agent key cannot pause, resume, archive or unarchive that conversation. These do NOT start a wait: a person's template, the first message of a new conversation, a person's send through this API, Telegram or the in-app Copilot, a scheduled message and an approved AI draft.
- \`notOnWhatsappAck\` from an agent key → **403** \`{ code: "human_ack_required" }\` (only a person confirms it).
- Official WhatsApp (Cloud API) with the 24 h window closed (no customer message in the last 24 h) → **409** \`window_closed\` for any key: use \`POST /conversations/send-template\`. Bridge conversations have no window; a WhatsApp conversation whose channel cannot be resolved is treated as official (same rule as the app).
- Agent key send cap → **429** \`{ code: "send_cap", scope, limit, retryAfterSeconds }\` with \`Retry-After\`: at most 5 AI messages in a row in a conversation without a customer reply (counted over the last 24 h, \`scope: "conversation"\`) and 30 per minute / 600 per hour per agent member, all its keys combined (\`agent_minute\` / \`agent_hour\`). The same agent guards and cap apply to \`POST /conversations/send-template\` and to the first message (\`content\`) of \`POST /conversations/start\` with an agent key (every AI member key, and human keys created as agent) (the conversation guards need a conversation that already existed; a new one still checks the contact type, a handoff waiting for a person and a person already serving the same lead on another channel).

**Response:** \`{ success: true, messageId, created }\` (201; 200 with \`created: false\` on an idempotent repeat)

#### Inbox actions
The same operations as the app buttons, on one conversation. Another organization's or an out-of-scope conversation → 404. The writes are audited with \`metadata.via: "api"\`.

- **POST /api/v1/conversations/read** \`{ conversationId }\` (\`inbox: view_own\`) — zeroes the unread counter. **Response:** \`{ success, cleared }\`
- **POST /api/v1/conversations/archive** \`{ conversationId, archived? }\` (\`inbox: reply\`; archived defaults to true, false unarchives). An agent key cannot archive or unarchive a conversation a person took over, nor unarchive one whose lead has a handoff waiting for a person: **409** \`human_owns_conversation\` with \`nextStep\`, nothing changes. **Response:** \`{ success, archived, changed }\`
- **POST /api/v1/conversations/assume** \`{ conversationId }\` (\`inbox: reply\`) — human member's key: the app's "Assume" (AI paused on the conversation, lead assigned to them) → \`mode: "assumed"\`; agent key (AI member, or a key with \`actsAs: "agent"\`): becomes the conversation's assignee without pausing the built-in attendant (needs the departments module, otherwise 400 explaining to use ai-pause or a handoff) → \`mode: "assigned"\`; refused with **409** \`{ code: "human_owns_conversation", ownerMemberId, nextStep }\` (nextStep: \`POST /leads/handoff\`) when another PERSON is the conversation's assignee, or the lead is with a person and the AI is paused. **Response:** \`{ success, mode, changed }\`
- **GET /api/v1/conversations/ai-state?conversationId=** (\`inbox: view_own\`). **Response:** \`{ conversationId, mode: "auto"|"suggest"|"classify"|"off", paused, aiPausedUntil, pauseSource: "human_reply"|null, leadAssignedTo, leadAssignedToType, conversationAssignedTo, handoffStatus, lastRun: { status, reason, at, afterLastInbound } | null }\`
- **POST /api/v1/conversations/ai-pause** \`{ conversationId, paused? }\` (\`inbox: reply\`; paused defaults to true, false resumes). An agent key only resumes a pause an agent made: lead or conversation with a person, or a pause made by a person → **409** \`human_owns_conversation\` (same body as the send guard). While the AI is waiting after a team reply (\`pauseSource: "human_reply"\`), an agent key can neither pause nor resume (**409** with \`humanReplied: true\`); a person's key can. If an agent pause sits underneath, \`aiPausedUntil\` stays indefinite and \`heldUntil\` in the 409 is when the wait ends. Pause/resume by an agent key is audited as \`medium\`. **Response:** \`{ success, paused, changed }\`

#### GET /api/v1/conversations/channels
List the organization's active channel accounts: WhatsApp numbers that can start conversations (v0.66) and, when the Meta Messaging module is on, Instagram and Messenger accounts. Never exposes tokens, gateway URLs or Page/Instagram ids. Requires \`inbox: view_own\`.

**Response:** \`{ channels: [{ id, channel: "whatsapp" | "instagram" | "messenger", transport: "meta" | "bridge" | "instagram" | "messenger", accountLabel, handle (masked phone tail or @handle, nullable), canStart, displayName, connected, provider?, phoneDisplay?, sessionState? }] }\`. WhatsApp items have \`canStart: true\` plus \`provider\` (meta|bridge), \`phoneDisplay\` and \`sessionState\`. Instagram/Messenger items have \`canStart: false\` and no \`provider\`/\`phoneDisplay\`; \`connected\` reflects a valid authorization.

#### POST /api/v1/conversations/start
Start a 1:1 WhatsApp conversation from the team side, without waiting for the contact to write (v0.66/v0.67). Requires \`inbox: reply\`, plus \`contacts: edit\` when a contact is created and \`leads: edit_own\` when a lead is created.

**Body:** channelConfigId (required, from \`GET /conversations/channels\`), phone or contactId (one required), firstName/lastName (used when a contact is created), boardId/stageId (used when a lead is created), content (optional first message — bridge only), optOutAck (optional boolean)

**Behavior:**
- \`phone\` is normalized with the organization's default country unless typed with \`+\`/\`00\` (see "Phone numbers").
- On **bridge** channels the number is verified with the gateway first (\`/user/check\` + \`/user/lid\`). A number that is not on WhatsApp → 400 "Este número não tem WhatsApp — confira os dígitos". The canonical spelling WhatsApp uses is adopted (e.g. Brazilian numbers registered without the 9th digit): \`phoneChanged: true\` when it differs from what was sent. \`verified: false\` means the gateway could not be reached — the conversation is still created.
- Every 1:1 conversation hangs off a lead: the lead a person is serving (for every caller; also the one inbound messages and campaigns use; a won, lost or archived lead does not count here), otherwise the contact's most recent lead (and its WhatsApp conversation, unarchived) is reused; otherwise a lead is created on \`boardId\`/\`stageId\` (default: default board, first stage), assigned to the API key's team member (never to the AI attendant), source "Conversa iniciada pela equipe". An existing conversation is switched to the chosen number (\`channelSwitched\`).
- \`content\` is accepted only on bridge. On Meta a new conversation is outside the 24h window, so the conversation opens empty and the first message must be a template via \`POST /conversations/send-template\`.
- Instagram and Messenger accounts cannot be used here: a \`channelConfigId\` of those channels → 400 "Instagram e Messenger não permitem iniciar conversa nem templates; a pessoa precisa escrever primeiro." (same for \`POST /conversations/send-template\` on their conversations).
- Opted-out number → **409** \`{ error, code: 409, optOut: true }\` until the caller resends with \`optOutAck: true\` (explicit human acknowledgement; audited, high severity). An agent key cannot give this acknowledgement: **403** \`{ code: "human_ack_required" }\` "Somente uma pessoa pode confirmar este envio — a IA e chaves de API que agem como agente não podem dar esse aceite" (same rule as \`notOnWhatsappAck\`).
- Agent key with \`content\`: on a conversation that already existed the agent guards of \`POST /conversations/send\` apply (**409** \`non_customer\`, \`human_owns_conversation\`, \`native_ai_active\`, structured body) and, new conversation or not, the first message counts toward the AI send cap (**429** \`send_cap\` with \`Retry-After\`). If a person took over ANY other non-archived 1:1 conversation of the same lead (another channel), or a handoff on that lead is waiting for a person, it is also **409** \`human_owns_conversation\`. Nothing is created or changed when refused. Without \`content\` the only guard is this: an agent cannot switch the number of, or unarchive, a conversation a person took over or whose lead has a handoff waiting for a person (**409** \`human_owns_conversation\`). The customer served by a person in another lead or duplicate contact is refused the same way (\`heldVia: "contact"\`). An agent key also cannot add a different number to a contact a person serves, or give another contact that customer's number; filling an empty field with the number the contact already has is allowed. Without \`content\`, opening a new conversation for a customer a person serves in another lead or contact is refused too.

**Response (201):** \`{ success: true, conversationId, leadId, contactId, createdContact, createdLead, createdConversation, unarchived, channelSwitched, messageId?, verified, canonicalPhone, phoneChanged, verifyReason? }\`. **Errors:** 400 validation (PT-BR message), 403 permission, 409 opt-out.

#### POST /api/v1/conversations/send-template
Send an approved WhatsApp Cloud API (Meta) template to an existing conversation (re-engagement outside the 24h window). Requires \`inbox: reply\`.

**Body:** conversationId, templateName, languageCode (all required, non-empty strings), components (optional array), optOutAck (optional boolean), idempotencyKey (optional; the \`Idempotency-Key\` header wins over the body field; 1 to 128 chars of letters, digits, \`. _ : -\`).

**Behavior:**
- Opt-out follows the same rule as \`POST /conversations/start\`: the contact's number (any Brazilian spelling, with or without the country code) in the opt-out list → **409** \`{ error, code: 409, optOut: true }\` and nothing is sent; resend with \`optOutAck: true\` to send anyway (explicit acknowledgement, audited with high severity). An agent key cannot give this acknowledgement: **403** \`{ code: "human_ack_required" }\` "Somente uma pessoa pode confirmar este envio — a IA e chaves de API que agem como agente não podem dar esse aceite" (same rule as \`notOnWhatsappAck\`).
- Agent key: the agent guards and send cap of \`POST /conversations/send\` apply too (**409** \`non_customer\`, \`human_owns_conversation\`, \`native_ai_active\`; **429** \`send_cap\` with \`Retry-After\`). The template reopens the window, it does not write over a person, the built-in attendant or a non-customer contact.
- Idempotency (24 h per organization): the same key with the same data (conversation, template, language, components) returns the FIRST message without sending again → **200** with \`created: false\`; the same key with different data → **409** \`{ error, code: "idempotency_key_reused" }\`. Without a key every call sends.
- Only WhatsApp conversations on the official (Meta) number: bridge → 400, Instagram/Messenger → 400, other channels → 400. A conversation of another organization (or outside the key member's portfolio) → 400 "Conversa não encontrada". Validation errors are always 4xx, so do not retry them.

**Response:** 201 \`{ success: true, messageId, created: true }\` (sent) or 200 \`{ success: true, messageId, created: false }\` (idempotent replay). **Errors:** 400 validation (PT-BR message), 401/403 key, 409 opt-out or reused key, 429 rate limit.

#### POST /api/v1/conversations/receive
Inject an inbound message from a contact — for external bridges on any channel. Creates the contact and lead if they don't exist; idempotent per externalId.

**Body:** content (required), contactPhone or contactId (one required), channel (default: whatsapp; for \`instagram\`/\`messenger\` send \`contactId\` only plus \`channelConfigId\` of the same organization and channel, otherwise 400), contentType (default: text), contactFirstName/contactLastName (optional, used when creating the contact), leadTitle (optional), externalId (optional, dedupes redeliveries)

**Response:** \`{ success: true, messageId, leadId, contactId }\`

The message is stored with \`metadata.via: "api_receive"\` (whatever the body says). It is the API key's word, not proof that the customer wrote: it never reopens the official WhatsApp 24 h window, never lifts an opt-out ("the customer wrote after opting out") and never resets the agent send cap of \`POST /conversations/send\` — only messages that arrive through the connected channel do. It does not clear the "not on WhatsApp" mark either. An agent key (every AI member key, and human keys created as agent) on \`whatsapp\` (the default), \`instagram\` or \`messenger\` → **403** \`{ code: "human_ack_required", humanRequired: true, nextStep }\`: messages on those channels come in through the connected channel. On other channels an agent key may record the message, but it does not wake the built-in AI attendant.

### Handoff Endpoints

#### GET /api/v1/handoffs
List handoffs with cursor-based pagination. Each item includes \`conversationId\` (the source conversation; \`null\` when it cannot be resolved), \`title\` (the lead title, or the WhatsApp group name for a handoff raised inside a room), \`isGroup\` (true when the handoff has no lead because it came from a group) and, since v0.65, \`origin\` (see the Handoff model; \`bot_suspect\` = the anti-bot guardrail stopped the AI and wants a human to check whether the other side is a real person; \`ai_budget\` = the month's AI cap was exceeded and a person must answer — both set only by the internal core).

**Query params:** status (pending, accepted, rejected, canceled), conversationId, leadId, since (created OR resolved from this instant, epoch ms or ISO; ascending by that change), limit, cursor (all optional)

**Response:** \`{ handoffs: [...], nextCursor, hasMore }\`

#### GET /api/v1/handoffs/pending
List pending handoffs (shortcut for status=pending).

**Response:** \`{ handoffs: [...] }\`

#### POST /api/v1/handoffs/accept
Accept a handoff (take over the conversation). An act of a person: an agent key (every AI member key, and human keys created as agent) gets **403** \`{ code: "human_ack_required", humanRequired: true }\`. The one exception is an AI member resolving a handoff that ANOTHER member addressed to it (\`toMemberId\` = the AI member). Even then, accepting is refused (409 human_owns_conversation) while the lead belongs to a person other than the one who requested the handoff.

**Body:** handoffId (required), notes (optional)

**Response:** \`{ success: true }\`

#### POST /api/v1/handoffs/reject
Reject a handoff (give the conversation back to the AI). Same rule for agent keys as accept: **403** \`human_ack_required\`, except a handoff another member addressed to that AI member.

**Body:** handoffId (required), notes (optional)

**Response:** \`{ success: true }\`

### Campaign Endpoints (WhatsApp bulk messaging)

Campaigns send WhatsApp messages in bulk through one channel (official Meta Cloud API or the unofficial bridge). Five audiences: \`segment\` (leads already in the CRM), \`import\`, \`manual\`, \`groups\` (bridge only — the recipient is the WhatsApp GROUP itself, one message per room, with its own lower caps of 20 rooms/day and ≥60 s between them) and \`group_members\` (bridge only — a private message to each participant of the chosen rooms, capped at 10 members per source group per day and automatically spread over days). New numbers become contact + lead + conversation at send time; replies flow through the normal inbox (and the AI attendant, which receives the campaign context). Every campaign enforces sending limits (safe defaults per channel age/tier, hard caps never exceeded), a business-hours window, the org-wide suppression list (opt-outs), and kill switches (low reply/delivery rate, consecutive failures, Meta quality errors). Statuses: draft → scheduled/running → paused/completed/canceled/failed. **Launching requires the human operator's explicit acknowledgements** (\`consentAck\` = consent/legal basis to contact the list; \`bridgeRiskAck\` on bridge channels = permanent ban risk; \`newNumberRiskAck\` when the bridge number was connected less than 3 days ago = the most-banned pattern, warned but not blocked) — never set them on a person's behalf without their confirmation. Recipient statuses: pending, queued, sent, delivered, read, replied, failed, skipped, opted_out. Meta error mapping: 131026/131047/130403 → failed (no retry); 131049 (per-user marketing cap) → one retry after 24h; 131050 (user opted out) → opted_out + suppression; 131048/132015 → campaign paused.

#### GET /api/v1/campaigns
List campaigns. **Query params:** status (optional). **Response:** \`{ campaigns: [{ _id, name, status, provider, contentKind, channel, creatorName, stats, pausedReason, ... }] }\`

#### GET /api/v1/campaigns/get
**Query params:** campaignId. **Response:** \`{ campaign }\` (content, audience, schedule, pacing, safety, stats, timeline).

#### GET /api/v1/campaigns/report
**Query params:** campaignId. **Response:** \`{ report: { stats, rates: { delivered, read, replied, failed, optedOut }, errorBreakdown, skipBreakdown, estimatedCostUsd, progress, timeline, audienceSource, byGroup } }\` — \`byGroup\` breaks sent/delivered/read/replied down per group (source or target), and is empty outside the group audiences.

#### GET /api/v1/campaigns/recipients
**Query params:** campaignId (required), status, search, limit (≤500), cursor. **Response:** \`{ recipients: [...], nextCursor, hasMore }\`

#### GET /api/v1/campaigns/safe-defaults
**Query params:** channelConfigId (required), tier. **Response:** \`{ defaults: { provider, warmupDay, safe, hardCap, newNumberRisk, warmupWarning, schedule, safety } }\` — \`newNumberRisk\` (string or null) is set when the bridge number was connected less than 3 days ago; launching then requires \`newNumberRiskAck\`.

#### POST /api/v1/campaigns/preview-audience
**Body:** \`source\` (\`segment\` default, \`groups\`, \`group_members\`), filters (boardId, stageIds, tags, assignedTo, temperature, priority, lastActivityBefore, lastActivityAfter, noContactForDays (integer 1-365: no customer or team message for at least N days; the cutoff is fixed at launch or at the scheduled start, if later; the audience is frozen at launch, so people who talk afterwards are not removed), body also accepts \`scheduleStartAt\` (ms, optional) so the preview uses the draft's scheduled start as reference, onlyOpenWindow, excludeCampaignedWithinDays, excludeRepliedToCampaigns), and for the group audiences \`groupChatIds\` + \`memberFilters\` (excludeAdmins, excludeExistingContacts, excludeCampaignedWithinDays, activeInGroupWithinDays, excludeGroupChatIds, includeKeys) + \`channelConfigId\`. **Response:** \`{ preview: { count, sample, excluded, scanned, truncated, funnel, perGroup, estimatedDays, reach, members, membersTruncated, membersTotal } }\` — \`funnel\` is total → withPhone → deduped → afterOptOut → final, and member phone samples come masked. For \`group_members\`, \`members\` lists every participant still in the room (up to 500, \`membersTruncated\` when there are more) as \`{ key, name?, phoneMasked, phone?, isAdmin, groupChatId, groupSubject, isContact, excludedReason? }\` — \`phone\` is the raw number and only appears for keys with \`inbox:view_all\`; \`excludedReason\` says why someone is out (\`admin\`, \`opted_out\`, \`duplicate\`, \`self\`, \`no_phone\`, \`existing_contact\`, \`campaigned_recently\`, \`inactive_in_group\`, \`in_excluded_group\`, \`not_selected\`). Pass those \`key\` values back in \`memberFilters.includeKeys\` (max 1024) to send to a hand-picked subset; unknown keys are ignored and the other filters still apply on top.

#### POST /api/v1/campaigns/create
Create a DRAFT. **Body:** name (required), channelConfigId (required), content (required: \`{ kind: "text"|"template", variants: [{ text, attachmentFileIds? }], contentType?, template?: { name, language, category?, headerFileId?, bodyParams?: [{ source: "field"|"const", value }] } }\`), audience (\`{ source: "segment"|"manual"|"import"|"groups"|"group_members", filters?, groupChatIds?, memberFilters?, targetBoardId?, targetStageId?, targetTags? }\`, default manual), schedule, pacing, safeMode, safety, description. On bridge channels with more than 30 recipients the message needs 2+ text variants or spintax \`{a|b}\`; links are refused unless \`safety.allowLinks\`. Meta text campaigns only reach recipients with an open 24h window (\`filters.onlyOpenWindow\`); use a template for new numbers. **Response:** \`{ success: true, campaignId }\` (201)

#### POST /api/v1/campaigns/update
**Body:** campaignId, patch (name, description, channelConfigId, content, audience, schedule, pacing, safeMode, safety). Drafts: everything; paused/scheduled: only schedule/pacing/safety/safeMode.

#### POST /api/v1/campaigns/delete
Draft/canceled/completed only (campaigns:full). **Body:** campaignId

#### POST /api/v1/campaigns/recipients
Add recipients to a DRAFT. **Body:** campaignId, optional \`sourceGroupChatId\` (the group those numbers came from — kept for the per-group report) + one of: \`entries: [{ phone, name?, vars? }]\` (≤500) — or \`csv\` (text ≤5 MB) / \`fileId\` (uploaded with fileType import_file) with \`mapping: { phone, name?, email?, company?, varsColumns? }\` and \`dryRun\`. Without mapping the CSV call returns headers + suggestedMapping. **Response:** \`{ success, added, invalid, duplicates, suppressed, existingContacts?, preview? }\`

#### POST /api/v1/campaigns/launch
**Body:** campaignId, consentAck (required true), bridgeRiskAck (required true on bridge), newNumberRiskAck (required true when safe-defaults returns newNumberRisk — bridge number connected < 3 days ago), groupMembersDmAck (required true when \`audience.source = "group_members"\` — direct-messaging people who never contacted the business), overrideAck + overrideWord "ENTENDO" (only when limits exceed the safe defaults), tierAtLaunch, templateQualityAtLaunch. **Response:** \`{ success, status: "running"|"scheduled", warnings, estimatedCostUsd }\`. Launching is an act of a PERSON: an agent key (every AI member key, and human keys created as agent) is refused with **403** \`{ code: "human_ack_required" }\` even with \`campaigns: full\` (the agent leaves the draft ready and asks a human to launch it in the app).

#### POST /api/v1/campaigns/pause · POST /api/v1/campaigns/resume · POST /api/v1/campaigns/cancel · POST /api/v1/campaigns/retry-failed
**Body:** campaignId (+ reason on pause). retry-failed re-queues eligible failures (131049 elapsed, network errors) → \`{ requeued, resumeRequired, pauseCode? }\`. Allowed on \`completed\` (the campaign goes back to running; the channel must be active and the account not read-only, otherwise 400 and nothing is re-queued) and \`paused\` (failures go back to the queue but the campaign STAYS paused: \`resumeRequired: true\`, call \`/campaigns/resume\` to send; when the pause is \`pauseCode: "plan_quota"\` the monthly job resumes it by itself, so \`resumeRequired: false\` and \`pauseCode\` is returned). A \`canceled\` campaign → 400 (duplicate it to send again); running/scheduled → 400. Resuming, retrying a \`completed\` campaign (it sends again) and retrying one paused with \`pauseCode: "plan_quota"\` (it resumes by itself) are acts of a PERSON: an agent key → **403** \`{ code: "human_ack_required" }\`; pausing, canceling and retrying another \`paused\` campaign stay available to it. A campaign paused before its recipient list finished building (\`pauseCode: "snapshot_failed"\`, or any pause while it was still \`scheduled\`) goes back to \`scheduled\` on resume and finishes building the list before anything is sent.

### Opt-out (suppression) Endpoints

#### GET /api/v1/opt-outs
**Query params:** search (digits), limit, cursor. **Response:** \`{ optOuts: [{ _id, phone, source: keyword|meta_131050|manual|import, campaignId?, contactId?, reason?, createdAt }], nextCursor, hasMore }\`

#### POST /api/v1/opt-outs
**Body:** phone or contactId, reason. Idempotent. **Response:** \`{ success, optOutId }\` (201)

#### DELETE /api/v1/opt-outs
**Query params:** optOutId. campaigns:full; audited as high. An act of a PERSON: an agent key → **403** \`{ code: "human_ack_required" }\`.

### WhatsApp Template Endpoints (Meta Cloud API)

#### GET /api/v1/whatsapp/templates
**Query params:** channelConfigId (required), onlyApproved. **Response:** \`{ templates: [{ name, language, category, status, qualityScore, components, bodyText, headerFormat, bodyParamCount, buttons }] }\`

#### POST /api/v1/whatsapp/templates/sync
**Body:** channelConfigId. Pulls templates from Meta into the cache. **Response:** \`{ success, synced, removed, approved }\`

#### GET /api/v1/whatsapp/tier
**Query params:** channelConfigId. **Response:** \`{ tier: "TIER_250"|"TIER_2K"|"TIER_10K"|"TIER_100K"|"TIER_UNLIMITED"|"unknown", limit }\`

### WhatsApp Group Endpoints

WhatsApp groups are available on **bridge channels only** (the unofficial gateway) and only after the risk acknowledgement is accepted on that number. Following a room is **opt-in per group**: the CRM lists every group the number belongs to, but only ingests messages from the ones marked as followed — the number is also in family and school groups, and ingesting everything would be a leak, not a feature. Group members do NOT become contacts or leads automatically; they live in the group's \`participants[]\`, with \`contactId\` filled in only when the phone already belonged to a contact. **Joining, leaving, creating a group and changing participants have no REST route on purpose** — they are irreversible and reach people outside the company, so they stay in the app, behind human confirmation. **Media download policy (v0.62):** each media type (image/audio/video/document) downloads \`all\` (always), \`mentions\` (default — only messages directed at us: mention, quote of our message, AI keyword, or a message we sent from the phone) or \`off\` (never); a number-level default lives on the channel config, with an optional per-group override. Media the policy skips is never a failure — the message carries \`metadata.mediaDeferred\` instead and stays downloadable on demand for 14 days. **There is no REST route to change the media policy or to trigger an on-demand download** — both are app-only (Settings → bridge number card, and /app/grupos), same as join/leave.

#### GET /api/v1/groups
**Query params:** channelConfigId (optional), includeRemoved (optional). **Response:** \`{ groups: [{ _id, jid, subject, monitored, participantsCount, weAreAdmin, isAnnounce, isEphemeral, lastMessageAt, mediaPolicy, effectiveMedia, ... }] }\` — the participant list is NOT included (a group can hold 1024 members); use \`/groups/get\`. \`mediaPolicy\` is the group's own override per media type (\`"inherit"\` when it follows the number's default); \`effectiveMedia\` is the resolved mode per type (\`all\`/\`mentions\`/\`off\`) after applying that override over the number's default.

#### GET /api/v1/groups/get
**Query params:** groupChatId (required). **Response:** \`{ group: { ...group, participants: [{ lid, phone, name, isAdmin, isSuperAdmin, contactId, isSelf }], selfKey, selfKnown, ai, mediaPolicy, effectiveMedia } }\`. A group of another organization returns 404. \`participants\` is EMPTY for a group that is not monitored — member names and phone numbers belong to third parties and are only stored while the room is actually being followed. \`isSelf\` marks the connected number; \`selfKey\` (its raw identifier) is only returned to a key with settings:manage, and \`selfKnown\` says whether the CRM knows it at all. \`mediaPolicy\`/\`effectiveMedia\` are the same per-type media download fields as in \`/groups\` (v0.62).

#### GET /api/v1/groups/messages
**Query params:** groupChatId (required), limit (default 50, max 200). **Response:** \`{ messages: [{ _id, direction, content, contentType, deliveryStatus, readBy, mentions, senderName, senderPhone, senderLid, senderContactId, senderContactName, transcriptText, imageDescription, createdAt }] }\` — NEWEST first. The author of an inbound group message is a member, not a team member: \`senderName\` comes from their WhatsApp PushName. This shape is a curated projection and does **not** include \`metadata\` — to see whether a given attachment was deferred by the media policy (\`metadata.mediaDeferred\`) or later purged (\`metadata.mediaPurged\`, v0.62), call \`GET /api/v1/conversations/messages\` with the same conversation (its id is \`group.conversationId\` from \`/groups/get\`), which returns the full message document.

#### POST /api/v1/groups/send
Send a message in a FOLLOWED group. **Body:** groupChatId (required), content (or attachments), contentType, mentions (JIDs of mentioned members → \`ContextInfo.MentionedJID\`), replyToMessageId, attachments. The "@name" in the text is your choice; \`mentions\` is what makes WhatsApp highlight and notify. Same send path as \`/conversations/send\` (pacing, webhook \`message.sent\`, dispatch), including the optional \`idempotencyKey\` / \`Idempotency-Key\` (200 \`created: false\` on a repeat, 409 \`idempotency_key_reused\` with other data) and the AI send cap (429 \`send_cap\`, \`Retry-After\`; "a customer reply" is any message from someone else in the room). **Response:** \`{ success: true, messageId, conversationId, created }\` (201)

#### POST /api/v1/groups/monitor
Start or stop following a group. Following creates the group conversation in the inbox; unfollowing ARCHIVES it (the history already ingested is never deleted). **Body:** groupChatId, monitored (boolean). Requires \`settings: manage\`. **Response:** \`{ success, groupChatId, monitored }\`

#### POST /api/v1/groups/sync
Refresh the group list of a number from the gateway (names, admins, participants). It NEVER turns following on or off — that is always a person's decision. **Body:** channelConfigId. Requires \`settings: manage\`. **Response:** \`{ success, upserted, removed, detail }\`

### Scheduled Group Post Endpoints

A scheduled group post is "every day at noon the assistant posts in group X". It combines targets (followed groups of the SAME channel), a schedule (local times, weekdays, timezone), content (a library of ready-made messages rotated sequentially/randomly, or AI generation) and an approval policy. Statuses: draft → active → paused/ended. Activation is \`campaigns: full\` because from that moment the CRM writes by itself into rooms full of real people.

#### GET /api/v1/group-posts
**Query params:** status (draft|active|paused|ended), channelConfigId. **Response:** \`{ posts: [{ _id, name, status, scheduleText, targetNames, nextRunAt, stats, pendingApproval, ... }] }\`

#### GET /api/v1/group-posts/get
**Query params:** groupPostId. **Response:** \`{ post: { ...post, scheduleText, targets: [{ groupChatId, subject, jid, monitored, left }], channel } }\`

#### POST /api/v1/group-posts/create
Create a DRAFT. **Body:** name, groupChatIds (all followed, same channel), schedule (\`{ timezone, times: ["12:00"], days?: [1..7], startAt?, endAt?, jitterMinutes? }\`), content (\`{ kind: "library", library: { items: [{ text, attachmentFileIds? }], order: "sequential"|"random", noRepeatWindow? } }\` or \`{ kind: "ai", ai: { prompt, persona?, customPersona?, requiresApproval?, generateMinutesBefore?, onMissedApproval? } }\`). AI content requires the organization's AI and the group AI switch to be on; \`requiresApproval: false\` additionally requires \`campaigns: full\`, and so does \`onMissedApproval: "send"\` (the pending text is published unapproved when the deadline passes); without it → 403. **Response:** \`{ success, groupPostId }\` (201)

#### POST /api/v1/group-posts/update
**Body:** groupPostId + any of name, groupChatIds, schedule, content. An active post is rescheduled on the spot; changing the content invalidates any text waiting for approval. With \`campaigns: manage\` only: on an ACTIVE post you may rename (sending the same groupChatIds/schedule/content back is fine), but really changing groups, schedule or content → 403 (pause it first or ask someone with \`campaigns: full\`); setting AI content with \`onMissedApproval: "send"\` (on any status) also needs \`full\`. Drafts and paused posts stay fully editable with \`manage\`, but when someone without \`full\` really changes groups, schedule or content of a post that was already activated, the post is flagged \`reactivationRequired: true\` and resuming it (\`/group-posts/activate\`) then needs \`full\` (403 "esta publicação foi alterada depois de pausada…"); activating clears the flag. Renaming does not flag. With an agent key (every AI member key, and human keys created as agent), really changing groups, schedule or content of an ACTIVE post → **403** \`{ code: "human_ack_required" }\` even with \`campaigns: full\` (pause it and leave the change ready for a person to reactivate).

#### POST /api/v1/group-posts/activate
**Body:** groupPostId. Re-validates every target (someone may have stopped following the room) and the schedule. Audited as \`high\`. Requires \`campaigns: full\`. An act of a PERSON (first activation and resuming): an agent key → **403** \`{ code: "human_ack_required" }\`.

#### POST /api/v1/group-posts/pause
**Body:** groupPostId, reason (optional).

#### POST /api/v1/group-posts/approve · POST /api/v1/group-posts/reject
Decide on the AI text waiting for review. **Body:** groupPostId (+ editedText on approve, reason on reject). Approving is the human check on that text: an agent key → **403** \`{ code: "human_ack_required" }\` with or without \`editedText\`; rejecting stays available to it.

### Reference Endpoints

#### GET /api/v1/boards
List boards with their stages.

**Response:** \`{ boards: [{ ...board, stages: [...] }] }\`

#### GET /api/v1/team-members
List team members. With \`team: view\` each member comes with the full record; without it, only \`_id\`, \`name\`, \`type\`, \`role\`, \`status\` and \`removed\`.

**Response:** \`{ members: [...] }\`

**People inside other records** (\`assignee\` on leads, conversations and tasks, \`creator\` on a task, \`author\` on a task comment, \`sender\` on a message, \`fromMember\`, \`toMember\` and \`acceptedBy\` on a handoff) come as a short card: \`_id\`, \`name\`, \`type\`, \`role\`, \`status\`, \`removed\` (true when the person left the team) and, for AI members that have one, \`agentProfile: { kind }\`. Keys with \`team: view\` also get \`email\`, when the member has one. Keys of the \`agent\` and \`ai\` roles do not have \`team: view\` by default, so they do not get the embedded \`email\`: to match people by e-mail, use or create a key with \`team: view\` (the member behind the key needs it too). For anything else about a member, call \`GET /api/v1/team-members\` with a key that has \`team: view\` and match by \`_id\`.

#### GET /api/v1/field-definitions
List custom field definitions.

**Response:** \`{ fields: [...] }\`

#### GET /api/v1/lead-sources
List lead sources for the organization.

**Response:** \`{ sources: [...] }\`

### Activity Endpoints

#### GET /api/v1/activities
Get the activity timeline for a lead with cursor-based pagination.

**Query params:** leadId (required), limit (optional, default 50, max 200), cursor (optional)

**Response:** \`{ activities: [...], nextCursor, hasMore }\`

#### POST /api/v1/activities
Create an activity on a lead.

**Body:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| leadId | Id | yes | Lead to log activity on |
| type | string | yes | note, call, email_sent |
| content | string | no | Activity description |
| metadata | object | no | Additional structured data |

**Response:** \`{ success: true, activityId }\`

### Task Endpoints

Note (P1): task responses from every GET/list endpoint below now include the raw P1 document fields (\`projectId\`, \`columnId\`, \`order\`, \`labelIds\`, \`assigneeIds\`, \`blockedBy\`, \`recurrenceSourceId\`, \`reminderMinutesBefore\`, \`preDueReminderSentAt\`) when present, since these are plain fields on the task document. They are returned as raw IDs, not resolved objects. None of the write endpoints below (create/update) accept new P1 params yet — projects, columns, labels, and multi-assignee are managed only through the app UI for now.

#### GET /api/v1/tasks
List tasks with optional filters and cursor-based pagination.

**Query params:** status (pending, in_progress, completed, cancelled), priority, assignedTo, leadId, contactId, type, activityType, dueBefore, dueAfter, limit, cursor, updatedSince (all optional; updatedSince = incremental sync, see **Incremental sync**). Task dates (\`dueDate\`, \`recurrence.endDate\`, \`dueBefore\`, \`dueAfter\`) accept unix time in MILLISECONDS (a number below 1e11 looks like seconds and is a 400; decimals are truncated) or an ISO 8601 string. With \`Z\` or an offset (\`2026-12-14T15:00:00-03:00\`) it is that instant. WITHOUT an offset (\`2026-12-14T15:00\`) it is read in the ORGANIZATION's timezone (\`settings.timezone\`). A date alone (\`2026-12-14\`) means 23:59 of that day in the organization's timezone — what the app stores when a due date is picked without a time. Impossible dates (\`2026-02-30\`), a time that does not exist in that timezone (daylight-saving gap) and anything else are a 400; a date is never silently ignored.

**Response:** \`{ tasks: [...], nextCursor, hasMore }\`

#### GET /api/v1/tasks/get
Get a single task.

**Query params:** id (required)

**Response:** \`{ task: {...} }\`. Since v0.60, the task document also carries an \`aiFollowUp\` field (\`null\` when the task is not an AI follow-up): \`{ status: "scheduled"|"queued"|"drafted"|"done"|"not_needed"|"needs_human"|"canceled", dueAt, note: string|null, reason: string|null, chainIndex, conversationId, agentMemberId }\`. This means the AI attendant that owns the task is going to re-read the conversation and act on it (send a message, or decide none is needed) at \`dueAt\` — a bot editing \`dueDate\`/\`assignedTo\` on such a task is changing when/whether a customer gets contacted, not just reassigning busywork. Scheduling or resolving a follow-up is app/attendant-only for now — there is no write endpoint for \`aiFollowUps\` yet.

#### GET /api/v1/tasks/my
Get the authenticated agent's pending and in-progress tasks, most urgent first.

**Query params:** limit (optional, max 500)

**Response:** \`{ tasks: [...] }\`

#### GET /api/v1/tasks/overdue
List overdue tasks (due date in the past, status pending/in_progress), most recently overdue first (due date desc). Tasks without a due date never appear.

**Query params:** limit (1 to 500, default 200), cursor (optional, the \`nextCursor\` of the previous page; a malformed cursor, including one from before this order, → 400: restart without cursor)

**Response:** \`{ tasks: [...], nextCursor, hasMore }\`

#### GET /api/v1/tasks/search
Search tasks by text (title, description).

**Query params:** q (required), limit (optional, default 50, max 100)

**Response:** \`{ tasks: [...] }\`

#### POST /api/v1/tasks/create
Create a new task or reminder.

**Body:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | yes | Task title |
| type | string | no | task, reminder (default: task) |
| priority | string | no | low, medium, high, urgent (default: medium) |
| activityType | string | no | todo, call, email, follow_up, meeting, research |
| description | string | no | Detailed description |
| dueDate | number \\| string | no | Due date: ms or ISO 8601; without offset = organization timezone; date alone = 23:59 there (see GET /tasks) |
| leadId | Id | no | Associated lead |
| contactId | Id | no | Associated contact |
| assignedTo | Id | no | Team member to assign |
| recurrence | object | no | {pattern, endDate?} (endDate: same date rules as dueDate) |
| checklist | array | no | [{id, title, completed}] |
| tags | string[] | no | Tags |

**Response:** \`{ success: true, taskId }\`

#### POST /api/v1/tasks/update
Update task fields.

**Body:** taskId (required), title, description, priority, activityType, dueDate (same date rules as GET /tasks), tags, checklist (\`[{id, title, completed}]\`, replaces the whole list), assignedTo (team member id: if already an assignee nothing changes and the other assignees are kept; otherwise it becomes the single assignee, same rule as \`POST /tasks/assign\`; \`null\` = no assignee; omitted = unchanged; an invalid id or a member that cannot be assigned is a 400 whose message starts with \`assignedTo\`). Everything is applied in one transaction: an invalid assignee fails the whole call.

**Response:** \`{ success: true }\`

#### POST /api/v1/tasks/complete
Mark a task as completed.

**Body:** taskId (required)

**Response:** \`{ success: true }\`

#### POST /api/v1/tasks/delete
Delete a task.

**Body:** taskId (required)

**Response:** \`{ success: true }\`

#### POST /api/v1/tasks/assign
Assign or unassign a task.

**Body:** taskId (required), assignedTo (optional, omit to unassign)

**Response:** \`{ success: true }\`

#### POST /api/v1/tasks/snooze
Snooze a task until a future date.

**Body:** taskId (required), snoozedUntil (required, timestamp ms)

**Response:** \`{ success: true }\`

#### POST /api/v1/tasks/bulk
Bulk operations on multiple tasks.

**Body:** taskIds (required, array), action (required: complete, delete, assign), assignedTo (optional, for assign action)

**Response:** \`{ success: true }\`

#### GET /api/v1/tasks/comments
List comments on a task with cursor-based pagination.

**Query params:** taskId (required), limit (optional), cursor (optional)

**Response:** \`{ comments: [...], nextCursor, hasMore }\`

#### POST /api/v1/tasks/comments/add
Add a comment to a task.

**Body:** taskId (required), content (required), mentionedUserIds (optional)

**Response:** \`{ success: true, commentId }\`

### Calendar Endpoints

#### GET /api/v1/calendar/events
List calendar events in a date range with optional filters.

**Query params:** startDate (required), endDate (required), assignedTo, eventType, status, leadId, contactId, includeTasks (all optional)

**Response:** \`{ events: [...] }\`

#### GET /api/v1/calendar/events/get
Get a single calendar event.

**Query params:** id (required)

**Response:** \`{ event: {...} }\`

#### POST /api/v1/calendar/events/create
Create a new calendar event.

**Body:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| title | string | yes | Event title |
| eventType | string | yes | call, meeting, follow_up, demo, task, reminder, other |
| startTime | number | yes | Start timestamp (ms) |
| endTime | number | yes | End timestamp (ms) |
| allDay | boolean | no | All-day event |
| description | string | no | Description |
| leadId | Id | no | Associated lead |
| contactId | Id | no | Associated contact |
| assignedTo | Id | no | Assigned team member |
| attendees | Id[] | no | Attendee IDs |
| location | string | no | Location |
| meetingUrl | string | no | Meeting URL |
| recurrence | object | no | {pattern, endDate?} |
| notes | string | no | Notes |

**Response:** \`{ success: true, eventId }\`

#### POST /api/v1/calendar/events/update
Update calendar event fields.

**Body:** eventId (required), title, description, eventType, startTime, endTime, allDay, location, meetingUrl, notes (all optional)

**Response:** \`{ success: true }\`

#### POST /api/v1/calendar/events/delete
Delete a calendar event (cascades to child recurring events).

**Body:** eventId (required)

**Response:** \`{ success: true }\`

#### POST /api/v1/calendar/events/reschedule
Reschedule a calendar event.

**Body:** eventId (required), newStartTime (required), newEndTime (optional — auto-calculated from duration)

**Response:** \`{ success: true }\`

#### POST /api/v1/calendar/events/complete
Mark a calendar event as completed. If recurring, auto-generates next instance (in the organization timezone). Only a scheduled event can be completed.

**Body:** eventId (required)

**Response:** \`{ success: true }\`

#### POST /api/v1/calendar/events/cancel
Mark a scheduled calendar event as cancelled.

**Body:** eventId (required)

**Response:** \`{ success: true }\`

### Scheduling Endpoints (Agenda v2)

Appointments for services that use resources (people, rooms, equipment), with the SAME rules as the app screens (capacity, hours, buffers, closures, notice). The organization needs the optional **Scheduling** module on: otherwise every route answers \`400 { error: "Módulo não habilitado: Agenda" }\`. The key's member is the actor (origin \`api\`). An **agent key** (\`key.actsAs = agent\` in \`GET /me\`; always for AI members) books, reschedules and cancels under the SAME policy as the built-in AI: \`organization.agenda.aiBookingMode\` off = 403, propose = created as \`pending_approval\` for the team to approve, auto = booked; reschedule/cancel need \`aiChangesEnabled\` (off = \`409 { code: "agent_policy", reason: "mudancas_desligadas" }\`) and a refusal by the AI change rules is \`409 { code: "agent_policy", reason }\`; a \`contactId\`/\`leadId\` different from the conversation's = 409 \`agent_policy\` (\`outro_contato\`/\`outro_lead\`). Send the customer's 1:1 \`conversationId\` (contact and lead come from it); \`force\`, \`fromAppointmentId\` and \`companions\` are refused. Person-only (agent key = 403): status changes, undo, changing resources, closing/reopening resources and resolving conflicts.

**Permissions model.** The key's own permissions apply (when stored on the key; otherwise the member's), the same on reads and writes; a key can never do more than it declares, and closing the whole agenda needs \`agenda: manage\`. **Limits (read cost):** appointment lists span at most 31 days per request (400 above; paginate with \`cursor\`), slots default to a 3-day window (max 7), \`pending\` takes \`limit\` (default 20, max 50 per section); a query that exceeds the server read cap is a 400 asking to narrow the window/resources. Appointment rows are an API projection (no \`organizationId\`, \`_creationTime\`, \`blockStart/End\`, \`createdBy\`).

**Dates.** Inputs accept \`startsAt\` (ISO 8601 WITH offset, e.g. \`2026-11-27T14:30:00-03:00\`), \`startsAtLocal\` (\`YYYY-MM-DDTHH:mm\` in the organization timezone) or \`startTime\` (epoch ms, what a Slot returns); send one (several must be the same instant). A local time that does not exist (daylight-saving jump) is a 400. Every output carries \`startsAt\`, \`startsAtLocal\`, \`endsAt\`, \`endsAtLocal\` and \`timezone\` next to the epoch values; day filters (\`from\`, \`to\`) are local dates \`YYYY-MM-DD\`.

**Never invent a time.** Use the times returned by \`GET /scheduling/slots\`; always call \`POST /scheduling/appointments/preview\` before \`book\`.

| Route | Permission | What it does |
|-------|-----------|--------------|
| GET /scheduling/services | agenda: view_own | Active services (duration, variants, requirements; price only for view_all and up) |
| GET /scheduling/resources | agenda: view_own | Active resources (person, room, equipment) with the weekly hours |
| GET /scheduling/slots | agenda: view_own | Free times: \`serviceId\`, \`from\` [, \`to\` up to 7 days], \`period\` (manha, tarde, noite, qualquer), \`resourceIds\` (comma list), \`partySize\` (1-4), \`rescheduleAppointmentId\`, \`variantKey\`, \`limit\` (default 3, max 50) |
| GET /scheduling/appointments | agenda: view_own | By local date range (\`from\` [, \`to\`], \`status\`, \`limit\` 1-100, \`cursor\`) → \`{ timezone, appointments, hasMore, nextCursor }\` (stable cursor) |
| GET /scheduling/appointments/get | agenda: view_own | One appointment (\`id\`): open conflicts, who booked, status history. 404 is identical for missing, other-org and not-visible |
| GET /scheduling/pending | agenda: view_own | \`{ approvals, conflicts, noOutcome, suggestions, capped }\` (up to 50 each; suggestions need view_all) |
| POST /scheduling/appointments/preview | agenda: edit | Dry run of a booking (or of a reschedule with \`rescheduleAppointmentId\`); writes nothing |
| POST /scheduling/appointments/book | agenda: edit | Book. **Idempotency required** |
| POST /scheduling/appointments/reschedule | agenda: edit | New appointment + the old one \`rescheduled\`, atomically. \`notifyCustomer?: true\` sends the customer notice (API default: no notice) |
| POST /scheduling/appointments/cancel | agenda: edit | \`{ appointmentId, reason?, cancelledBy?: staff|client, notifyCustomer?: boolean (true = notify; default no) }\` → \`{ lateCancel }\` |
| POST /scheduling/appointments/status | agenda: edit | \`{ appointmentId, to: scheduled(approve) | confirmed | checked_in | completed | no_show }\` or \`{ action: approve | reject }\` (reject refuses a PENDING proposal = cancel; on any other status it is a 400 "use cancelar" and nothing changes). \`notifyCustomer?: true\` sends the customer notice (API default: no notice) |
| POST /scheduling/appointments/undo-status | agenda: edit | Undo the last status change → \`{ restoredTo }\` |
| POST /scheduling/appointments/resources | agenda: edit | Change room/professional/equipment (\`resourceIds\`, \`force?\`) |
| POST /scheduling/resources/day | agenda: edit (manage without \`resourceId\`) | Close a resource/day (or \`kind: custom | extra | block\` with \`intervals\`); \`mode: preview\` (default) or \`commit\` |
| POST /scheduling/resources/reopen | agenda: edit (manage without \`resourceId\`) | Remove manual exceptions; same preview |
| GET /scheduling/closures/get | agenda: view_all | Progress of a batched closure (\`runId\`) |
| POST /scheduling/conflicts/resolve | agenda: edit | \`{ conflictId, action: { type: resource | reschedule | cancel | manual, ... }, notifyCustomer?: boolean (true = notify; default no) }\` |

**\`conversationId\` in appointments.** Appointment reads (\`GET /scheduling/appointments\`, \`/appointments/get\`, \`/pending\`) OMIT \`conversationId\` when the key's member can see the appointment but not its conversation (its own professional slot for a customer outside its portfolio under owner-scoped access, or a member without \`inbox\` access). Treat the field as optional; its absence does not mean the appointment has no conversation.

**Slots.** A key with \`agenda: edit\` or higher gets the staff audience (\`resourceNames\`, \`reasons\`, \`reasonCodes\`, \`score\`); lower keys get the same times with those fields empty. Slot = \`{ startTime, endTime, localDate, label, resourceIds, resourceNames, score, reasons, reasonCodes, startsAt, startsAtLocal, endsAt, endsAtLocal, timezone }\`. \`reasonCodes\` (staff audience): \`ADJACENT\`, \`ADJACENT_BEFORE\`, \`ADJACENT_AFTER\`, \`EDGE_OF_DAY\`, \`DEAD_GAP\`, \`NEW_RESOURCE\`, \`EARLY\`, \`BALANCE\`, \`PREFERENCE\`. \`reason\` ≠ \`ok\` explains an empty list: \`service_unavailable\`, \`no_matching_resource\`, \`unverifiable\` (a read cap stopped it from being checked safely: the time is NOT offered), \`appointment_unavailable\`. A slot is a hint, not a lock: another booking can take it before you book, so handle the 409 below.

**Reads (0.8.0).** \`GET /scheduling/appointments/get\` adds \`customerNotices[]\` and \`reminders[]\` (up to 5 each, \`delivery: sent | failed | pending\`) and, for a group, \`party { size, siblings[] }\` plus \`partyNeedsResolve\`; lists do not carry delivery. Any appointment projection (list, detail, approvals, pending) carries \`expired: true\` for a pending proposal whose deadline or start passed. \`book\` and \`preview\` accept \`fromAppointmentId\` ("book again"): without \`conversationId\` it inherits the origin's conversation, and the customer only when \`contactId\` is omitted or the same; unknown, other-org or invisible origin = 404; ignored when \`rescheduleAppointmentId\` is sent.

**Group booking.** \`companions: [{ guestName, resourceIds? }]\` (1 to 3) books the main person plus companions all-or-nothing (e.g. a couple in a double room); idempotent per group; the response adds \`appointmentIds\` and \`partySize\`. \`requireTogether: true\` refuses (409) instead of putting the group in different rooms; slots of services that allow it carry \`partyPlacement: together | split\`.

**Book body.** \`{ serviceId, startsAt|startsAtLocal|startTime, contactId?, leadId?, conversationId?, resourceIds? (the Slot's plan), variantKey?, force?, notes?, requestId? }\` plus the header \`Idempotency-Key\`. Response \`201 { success, appointmentId, status, created, duplicate, inConflict, warnings }\`. **Idempotency:** the key (header \`Idempotency-Key\` OR body \`requestId\`, 1-128 chars of letters, digits, \`. _ : -\`) is REQUIRED, otherwise 400. The same key with the same data returns the SAME appointment (\`200\`, \`created: false\`); the same key with different data (service, start, contact/lead/conversation, \`variantKey\` or, when sent, the set of \`resourceIds\`) is \`409 { error, code: "idempotency_key_reused" }\` (a different \`notes\` is not: it returns the existing appointment). Reschedule accepts the key too (optional).

**409 on a rule (\`sched_rules\`).** Capacity taken, outside hours, closed resource, etc.:
\`\`\`json
{
  "error": "Esse horário não está disponível.",
  "code": "sched_rules",
  "violations": [{ "code": "CAPACITY_EXCEEDED", "severity": "block", "message": "..." }],
  "alternatives": [{ "startTime": 1781528400000, "endTime": 1781532000000, "localDate": "2026-06-15", "label": "seg, 15/06 às 11:00", "resourceIds": ["..."], "resourceNames": ["..."], "score": 0.8, "reasons": [], "reasonCodes": [], "startsAt": "2026-06-15T11:00:00-03:00", "startsAtLocal": "2026-06-15T11:00", "endsAt": "2026-06-15T12:00:00-03:00", "endsAtLocal": "2026-06-15T12:00", "timezone": "America/Sao_Paulo" }]
}
\`\`\`
\`alternatives\` has up to 3 same-day times in the Slot format; book one of them (send its \`startsAtLocal\` and \`resourceIds\`) instead of guessing. \`severity: "warn"\` violations (e.g. \`OUTSIDE_HOURS\`, \`BUFFER_OVERLAP\`, \`RESOURCE_CLOSED\`, \`CLIENT_OVERLAP\`, \`MAX_ACTIVE_PER_CONTACT\`) can be accepted by a human decision with \`force: ["CODE"]\`; \`severity: "block"\` (\`CAPACITY_EXCEEDED\`, \`DURATION_TOO_LONG\`, \`WRONG_ORG_OR_INACTIVE\`) NEVER passes, even if listed in \`force\`. Other errors: 400 (malformed id, invalid date or body), 401, 403 (\`Permissão insuficiente\`), 404 (not found or not yours, same body), 429.

**Closing a resource (safe flow).** \`POST /scheduling/resources/day { resourceId, fromLocalDate, toLocalDate?, kind?, intervals?, reasonCode?, reason? }\` answers a PREVIEW by default (\`mode: "preview"\`): \`affected\`, \`reallocated\`, \`conflicts\`, \`items[]\` (appointment, outcome \`reallocated\`/\`conflict\`, target resource). Then repeat with \`mode: "commit"\`, \`acceptAffected: true\` and \`expectedAffected\` = the preview's \`affected\` (a different count is refused). Rooms/equipment are reallocated; people become open conflicts (\`GET /scheduling/pending\`, resolve with \`POST /scheduling/conflicts/resolve\`). Above 40 affected the work continues in batches: poll \`GET /scheduling/closures/get?runId=\`. Closing the whole agenda (no \`resourceId\`) needs \`agenda: manage\`.

**Side effects (same as the app).** Audit log (\`schedAppointment\`, \`via: "rest"\`, \`origin: "api"\`), activity on the lead timeline when \`leadId\` is set (\`appointment_booked\`, \`appointment_changed\`, \`appointment_completed\`) and webhooks (see **Webhook Events**: \`appointment.*\`).

### Catalog Endpoints

Items the organization sells or manages (products, services, properties, vehicles). Optional **Catalog** module: while it is off, every route answers \`403 Permissão insuficiente\`, exactly as for a key without the \`catalog\` category. Prices are integer cents in the organization currency. Read \`GET /catalog/fields\` first: it lists the business-specific fields (key, type, options, required, filterable) and what THIS key may do (\`access\`).

**Who sees and edits what.** \`visibility: "team"\` items are visible to everyone; \`"admins"\` items only to their owner and to human admins/managers. An item the key cannot see answers the SAME 404 as one that does not exist. \`catalog: edit_own\` writes only items owned by the key's member (and only when the organization lets members register items); \`edit_all\` and up write every item they see. A key that sees the item but cannot write it gets 403. **AI members never write items** (create, update, availability, upsert, archive = 403); they can read and flag. An agent key of a human member writes with that person's permissions. \`visibility: "private"\` is refused (400).

Single-item POST routes identify the item by exactly ONE of \`id\`, \`code\`, \`externalCode\`. Unknown body fields or query parameters are a 400 that lists the accepted ones.

| Route | Permission | What it does |
|-------|-----------|--------------|
| GET /catalog/items | catalog: view | List by name (\`limit\` 1-200, default 50; \`cursor\`) or search with \`q\` (up to 50 by relevance, no cursor). Filters: \`view\` (all, company, mine, management), \`category\`, \`brand\`, \`tag\`, \`missing\` (foto, categoria, marca, perfil), \`availability\`, \`visible\`, \`itemType\`, \`minPriceCents\`, \`maxPriceCents\`, \`fieldFilters\` (JSON: \`[{"key":"quartos","op":"gte","value":2}]\`; op eq, in, gte, lte, between, is_true, is_false). → \`{ items, hasMore, nextCursor }\`. A page may be short or EMPTY with \`hasMore: true\`: keep following the cursor. Archived items are included unless \`visible=true\` |
| GET /catalog/items/get | catalog: view | \`{ item }\` with description, photos, variants, scheduled prices, \`fieldDetails\`, attachments, \`openFlags\` |
| GET /catalog/fields | catalog: view | \`{ fields, itemLabels, access }\` |
| POST /catalog/items/create | catalog: edit_own | \`{ name, priceCents, ... }\` → 201 \`{ success, id, code, photoWarnings }\`. Accepts \`Idempotency-Key\`. \`priceCents\` is optional only with \`priceMode: "on_quote"\`; required business fields are enforced |
| POST /catalog/items/update | catalog: edit_own | Only the fields sent change; \`null\` clears. New codes go in \`newCode\` / \`newExternalCode\` → \`{ success, id, code, photoWarnings }\` |
| POST /catalog/items/availability | catalog: edit_own | \`{ availability?, quantity?, note?, reopen?, confirm? }\` → \`{ availability, quantity, note, changed, needsReopenConfirm }\`. availability: available, unavailable, reserved, on_request. The team shortcut of the app does not apply to API keys: the key must be able to EDIT the item |
| POST /catalog/items/upsert | catalog: edit_own | Up to 100 \`items\`, matched by \`externalCode\`, then \`code\` → \`{ created, updated, unchanged, items: [{ index, outcome, id }], errors: [{ index, message }] }\`. \`dryRun: true\` only checks (default false = writes). Accepts \`Idempotency-Key\`. A refused line does not stop the others |
| POST /catalog/items/archive | catalog: edit_own | \`visible: false\`; \`archived: false\` restores. Reversible: the API never deletes items |
| POST /catalog/items/flag | catalog: view | \`{ reason: price, availability, photo, info or other, note? }\` tells the owner something is wrong; idempotent per reason while open. A read-only key cannot flag |

**Photos.** On create and update, \`imageUrls\` is the whole ordered list (max 10). Each new URL is downloaded (public https only, JPG/PNG/WebP by content, 5 MB) and stored; a photo that fails goes to \`photoWarnings: [{ url, message }]\` and the item is still saved. On upsert the https URL is stored as a link, not downloaded.

**Stock sync.** Send \`{ "items": [{ "externalCode": "ERP-1", "quantity": 0 }] }\` to upsert: an existing item needs only its code and what changed. Quantity 0 makes it unavailable; quantity back above 0 does not reopen it (send \`availability: "available"\`).

**Side effects (same as the app).** Audit log (\`catalogItem\`, \`actorType: "api"\`, or \`"ai"\` for an AI member) and webhooks \`catalog.item.created\`, \`catalog.item.updated\`, \`catalog.item.availability_changed\`; deleting an item in the app fires \`catalog.item.removed\` with only \`{ itemId, code? }\`; a spreadsheet import in the app, and undoing it, fire one \`catalog.items.imported\` per batch (deleted items come in \`removedItemIds\`). Items with \`visibility: "admins"\` never fire webhooks, because a webhook is read by the whole organization.

### File Storage Endpoints

#### POST /api/v1/files/upload-url
Generate a presigned upload URL for file storage.

**Response:** \`{ uploadUrl }\`

**Flow:**
1. Call this endpoint to get an upload URL
2. POST the file directly to the returned URL
3. Extract \`storageId\` from the response
4. Call POST /api/v1/files to save metadata

#### POST /api/v1/files
Save file metadata after uploading to storage.

**Body:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| storageId | string | yes | Storage ID from upload response |
| name | string | yes | File name |
| mimeType | string | yes | MIME type |
| size | number | yes | File size in bytes |
| fileType | string | yes | message_attachment, contact_photo, member_avatar, lead_document, import_file, other |
| messageId | Id | no | Link to message (for attachments) |
| contactId | Id | no | Link to contact (for photos) |
| leadId | Id | no | Link to lead (for documents) |
| metadata | object | no | Additional metadata |

**Allowed file types:**
- Images: jpeg, png, gif, webp (10MB max)
- Documents: pdf, doc, docx, xls, xlsx (20MB max)
- Text: txt, csv, json (10MB max)
- Audio: mp3, wav, ogg (10MB max)

**Quotas:**
- Free tier: 1GB total storage, 100 uploads/day
- Pro tier: 10GB total storage, 1000 uploads/day

The size and type that count are the REAL ones of the uploaded blob (the declared \`size\`/\`mimeType\` are only a fallback); over the limit or not an allowed type → 400 and the uploaded blob is deleted. \`leadId\`/\`contactId\`/\`messageId\` of another organization → 404.

**Response:** \`{ success: true, fileId, size, mimeType }\`

#### GET /api/v1/files/url
Get a download URL for a message attachment, lead document or contact photo. **Query params:** fileId (required). Any other file type, another organization's or out-of-scope file → 404. A message attachment also needs \`inbox: view_own\` on the key's effective permissions (without it → the same 404).

**Response:** \`{ fileId, url }\` — the URL works for as long as the file exists and needs no API key: treat it as a secret.

#### POST /api/v1/files/delete
Delete a file the API uploaded. **Body:** \`{ fileId }\` (required). Requires \`leads: edit_own\`; a lead document of a lead assigned to someone else also follows "own × everyone's" (403). Only the types the API uploads: a message attachment NOT yet used in a message (also needs \`inbox: view_own\`), a lead document or a contact photo. An attachment already in a conversation message → **409** \`{ code: "file_in_message" }\` (the message would lose it). Another type, another organization, out of the key's scope, or deleted already → **404** \`File not found\` (deleting twice is a 404). The blob is removed only when no other file row shares it. Audited with the key id.

**Response:** \`{ success: true, fileId, deleted: true }\`

The \`/files/:id\` and \`/files/:id/url\` forms of older docs never matched (the Convex router has no path parameters) and were removed: use \`POST /files/delete\` and \`GET /files/url?fileId=\`.

### Human approval request

#### POST /api/v1/approvals/request
For an act only a person may do (the server refused it, or a decision is needed). **Body:** \`{ kind: "campaign_launch" | "group_post_activate" | "opt_out_remove" | "custom", entityId?, note }\` — entityId is required except for custom (campaign, group post, contact; custom also accepts a lead, conversation or task). Requires \`inbox: reply\`. Notifies the active human members holding the level of the act (campaign kinds: \`campaigns: full\`; custom: \`inbox: reply\`) AND who can see the item (portfolio), with a link to the item in the app, and writes an audit entry (\`entityType: "approval_request"\`). The \`note\` (URLs removed) shows only in the app's bell and the audit; push and Telegram carry a fixed title. It performs nothing: the human decides in the app. Limits: one request per actor + kind + item per hour (custom without an item: 3 per hour) and 10 per actor per hour in total → **429** \`{ code: "approval_throttled", retryAfterSeconds }\` with \`Retry-After\`. Item of another organization → 404.

**Response (201):** \`{ success, kind, entityType, entityId, path, notified, warning? }\` (\`warning\` when nobody could be notified)

### Idempotency on creates
\`POST /leads/create\`, \`/inbound/lead\`, \`/contacts/create\`, \`/tasks/create\`, \`/campaigns/create\`, \`/activities\`, \`/calendar/events/create\`, \`/catalog/items/create\` and \`/catalog/items/upsert\` accept an optional \`Idempotency-Key\` header (or \`idempotencyKey\` in the body; 1–128 chars of \`A-Za-z0-9._:-\`, else 400). Within 24 h, per key + actor: the same body returns the first successful answer again with \`replayed: true\` and header \`Idempotent-Replayed: true\`; a different body → 409 \`idempotency_key_reused\`; the first call still running → 409 \`idempotency_in_progress\`. A failed call releases the key. Without the header nothing changes.

### Request validation
A body that is not valid JSON → **400** \`Invalid JSON body\` on every route. An invalid \`limit\` (not a number, zero or negative) → **400**; above the maximum it is capped. Argument errors name the field (\`Invalid value for <field>: …\`).

**Invalid cursor → 400 on every list.** A \`cursor\` that is not the \`nextCursor\` of the same list (corrupted, truncated, from another list or another sort) → **400** \`{ "error": "Invalid cursor: …", "code": "invalid_cursor" }\` on \`GET /leads\`, \`/contacts\`, \`/conversations\` (list and queue), \`/conversations/messages\`, \`/handoffs\`, \`/activities\`, \`/audit-logs\`, \`/tasks\`, \`/tasks/overdue\`, \`/tasks/comments\`, \`/calendar/events\`, \`/scheduling/appointments\`, \`/campaigns/recipients\`, \`/opt-outs\`, \`/catalog/items\` (and \`after\` on \`/events\`). Before 0.8.0 the first six answered 200 with an empty list and \`hasMore: false\`, which looks like the end of the list. Restart without \`cursor\`.

### Dashboard Endpoint

#### GET /api/v1/dashboard
Get pipeline analytics and summary statistics for the organization.

**Response:** \`{ totalLeads, leadsByStage, leadsBySource, recentActivity, teamPerformance, ... }\`

### Team numbers

#### GET /api/v1/reports/team
The same numbers, in the same structure, as the Team screens of the app.

**Query params:**
- \`view\`: \`now\` (default, snapshot of this moment), \`period\`, \`tasks\` (open tasks right now) or \`tasks_period\` (tasks created and completed in a period)
- \`from\`, \`to\`: \`YYYY-MM-DD\`, local days of the organization, inclusive; required with \`view=period\` and \`view=tasks_period\`, refused with the others; at most 92 days
- \`memberId\` (optional): one person instead of the team (only with \`now\` and \`period\`)

**Access** is that of the key's member: managers (admin or manager role with \`reports: view\`) read the team and any person; everyone else reads only their own (pass their own \`memberId\`, see \`GET /me\`); a key that acts as an agent (an AI member's key, or a person's key created with \`actsAs: agent\`) needs \`reports: full\` on the key itself to read the team or another person. With \`reports: view\`, a person's agent key reads only that person's own numbers and an AI member's key gets 403.

**Response:**
- \`view=now\`: \`{ access, now, activePeople, rows, totals, needsYou, median, stages, truncated, waitingMeasured, noFirstReplyMeasured }\`; with \`memberId\`: \`{ access, now, isSelf, member, median, stages, truncated, ... }\`
- \`view=period\`: \`{ access, now, current, previous: null, measuredSince }\`; \`current\` has \`rows\` and \`totals\` (team) or \`member\`, \`weeks\` and \`loss\` (one person)

- \`view=tasks\` (the key also needs \`tasks: view_own\`): for managers \`{ view: "team", access, now, today, rows, unassigned, totals, median, truncated }\`, one row per person AND per AI agent (\`type: "human" | "ai"\`, \`removed\` for someone who left and still holds open tasks) with \`open\`, \`overdue\`, \`dueToday\` and \`noDueDate\`, in alphabetical order; everyone else gets their own \`{ view: "mine", today, timeZone, memberId, counts, items, truncated }\` (\`items\`: up to 5 overdue, 5 due later today and 5 upcoming). A task with two assignees counts in both rows and once in \`totals\`. \`dueToday\` is the organization's local day at any hour, so a task due earlier today is in \`overdue\` and in \`dueToday\`. For the overdue tasks themselves, with assignee, use \`GET /tasks/overdue\`
- \`view=tasks_period\` (also \`tasks: view_own\`): \`{ view: "period", access, fromDay, toDay, days: [{ day, created, completed }], created, completed, onTime, late, noDueDate, medianMs, byKind, truncated }\`. \`onTime\`/\`late\` compare the completion with the due date the task has now; \`medianMs\` (creation to completion) is \`null\` under 5 completed tasks; \`byKind\` splits completed tasks by the main assignee (\`human\`, \`ai\`, \`unassigned\`; the task does not record who completed it) and is \`null\` for non-managers, who get only the tasks they are assigned to. Deleted tasks are not counted

Times are in milliseconds, money is grouped by currency, and no phone, e-mail or message content is returned, with one exception: a hand-written loss reason (\`loss.reasons[].text\`, up to 120 characters) comes in full to managers whose key also reads leads (\`leads: view_own\` or higher) and may contain whatever the team typed; otherwise it counts in \`loss.others\`. Every \`now\` and \`period\` response has \`notMeasured\`, the list of fields that were not measured (for example \`["received", "cohort"]\`): ignore their value even when it is 0, and say "not measured", never zero. In \`view=period\`, measuring starts on \`measuredSince\` (\`assignments\`: received and conversion; \`assignmentsLive\`: time to first reply, left without reply and still waiting; \`metrics\`: messages, reply time, won and lost). Before that day, or when it is \`null\`, the number is not measured; when the period starts before it, the number only counts from that day on. \`truncated\` flags tell when a number was cut.

**Errors:** **400** invalid \`view\`, dates or period over 92 days, or \`memberId\` with a tasks view; **403** team or another person's report without permission, a tasks view without \`tasks: view_own\`, team numbers not enabled for the organization yet, or a person's period other than the last 7 or 30 days without the Reports module; **404** \`memberId\` is not a person of this organization (an AI agent has no sheet). Do not retry a 403.

### Search Endpoint

#### GET /api/v1/contacts/search
Search contacts by name, email, company, or other text fields.

**Query params:** q (required, search text), limit (optional, default 20, max 100)

**Response:** \`{ contacts: [...] }\`

### Audit Log Endpoint

#### GET /api/v1/audit-logs
Get audit logs with filtering and cursor-based pagination.

**Query params:** entityType, action, severity, actorId, startDate, endDate, cursor, limit (all optional)

**Response:** \`{ logs: [...], nextCursor, hasMore }\`

### Notification Preferences
- GET /api/v1/notifications/preferences — Get notification preferences for the authenticated API key's team member
- PUT /api/v1/notifications/preferences — Update notification preferences. Body: { invite?: boolean, handoffRequested?: boolean, ... }

### Data Export / Import Endpoints

**The strictest endpoints of the API.** The API key must resolve to \`settings: manage\` (admin default) — anything lower gets \`403 { error: "Permissão insuficiente" }\`. Every other route is enforced too (see the table under Authentication), but at the level its in-app counterpart uses. Exporting the whole organization is a data-exfiltration surface, so every transition is written to \`auditLogs\` (full backup = severity \`high\`).

#### POST /api/v1/exports
Create an asynchronous export job (queued immediately, executed in the background).

**Body:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| format | string | yes | \`csv\` or \`json\` |
| scope | string | yes | \`entity\` (one table as CSV) or \`full_backup\` (whole org as JSON) |
| entity | string | when scope=entity | \`contacts\`, \`leads\` or \`tasks\` |
| columns | string[] | no | Subset of CSV columns (default: all) |

Valid combinations: \`scope=entity\` requires \`format=csv\`; \`scope=full_backup\` requires \`format=json\`. Only one active export job per organization (a job stuck for more than 30 min is auto-failed and frees the slot).

**Response:** \`{ success: true, jobId }\` (201)

#### GET /api/v1/exports
List the last 20 export jobs, newest first.

**Response:** \`{ jobs: [...] }\`

#### GET /api/v1/exports/get?id=<jobId>
Poll a single export job. Watch \`status\` (\`queued\` → \`running\` → \`completed\` | \`failed\`; a \`completed\` job becomes \`expired\` once its file is removed after 7 days) and \`progress.processed\`.

**Response:** \`{ job: { status, format, scope, entity, progress, resultFileName, resultSize, rowCount, error, expiresAt, ... } }\` — 404 when the job does not exist in this organization.

#### GET /api/v1/exports/download?id=<jobId>
Stream the generated file through the authenticated endpoint (no public storage URL is ever persisted).

**Response:** the file body with \`Content-Type: text/csv; charset=utf-8\` (or \`application/json\`) and \`Content-Disposition: attachment; filename="hnbcrm-contatos-2026-08-23.csv"\`. Returns 404 when the job is not \`completed\` or when the blob already expired (7 days, cleaned hourly by cron). CSV cells starting with \`=\`, \`+\`, \`@\` or TAB are prefixed with a single quote (\`'\`) as formula-injection protection (negative numbers are left intact); the import endpoints strip that prefix back, so export → reimport round-trips cleanly.

CSV exports carry a UTF-8 BOM (opens correctly in Excel/LibreOffice), ISO dates and flattened custom fields as \`cf_<key>\` columns. The JSON backup is \`{ format: "hnbcrm-backup", version: 1, exportedAt, organizationId, entities: { <table>: [...] } }\` with secrets stripped (no API keys, org secrets, channel credentials or webhook secrets).

#### POST /api/v1/imports
Create a CSV import job. Header detection runs in the background right after creation (job starts in status \`mapping\`).

**Body:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| entity | string | yes | \`contacts\` or \`leads\` |
| duplicateStrategy | string | yes | \`skip\` (default behaviour), \`update\` or \`create\` |
| fileName | string | yes | Name shown in the job history |
| csv | string | one of csv/fileId | Inline CSV content, max 5 MB |
| fileId | string | one of csv/fileId | ID of a file already saved via POST /api/v1/files with \`fileType: "import_file"\` (max 10 MB) |

Limits: 10.000 rows per job, 10 MB per file. Only one active import job per organization.

**Response:** \`{ success: true, jobId, fileId }\` (201)

#### GET /api/v1/imports
List the last 20 import jobs, newest first.

**Response:** \`{ jobs: [...] }\`

#### GET /api/v1/imports/get?id=<jobId>
Poll a single import job.

**Response:** \`{ job: { status, entity, fileName, detectedHeaders, suggestedMapping, mapping, duplicateStrategy, dryRun, progress, error, ... } }\`

Statuses: \`mapping\` → \`previewing\` → \`preview_ready\` → \`running\` → \`completed\` | \`completed_with_errors\`, plus \`failed\`, \`rolling_back\` → \`rolled_back\` and \`canceled\`. A \`running\` job with no progress for 15 minutes is closed as \`failed\` (it can then be undone or canceled).

#### POST /api/v1/imports/mapping
Set the column → field mapping. Keys are the **raw file headers** (the REST layer encodes them internally; \`detectedHeaders\`, \`suggestedMapping\` and \`mapping\` always come back with raw headers too).

**Body:** \`{ jobId, mapping }\` — e.g. \`{ "Nome": "firstName", "E-mail": "email", "Observações": "__ignore__" }\`

Values are a field name (\`firstName\`, \`lastName\`, \`email\`, \`phone\`, \`company\`, … for contacts; \`title\`, \`value\`, \`boardName\`, \`stageName\`, \`assigneeEmail\`, \`contactEmail\`, … for leads), \`cf:<key>\` for a custom field of the organization, or \`__ignore__\` to drop the column. Changing the mapping invalidates the previous dry-run. Only allowed before execution.

**Response:** \`{ success: true }\`

#### POST /api/v1/imports/preview
Queue the dry-run. **Body:** \`{ jobId }\`. When it finishes the job sits at \`preview_ready\` with \`dryRun: { totalRows, validRows, errorRows, newRows, updateRows, skipRows, sampleErrors (max 50), preview (max 10 rows) }\` — read it with GET /api/v1/imports/get.

**Response:** \`{ success: true }\`

#### POST /api/v1/imports/confirm
Run the import for real, in batches of 50 rows. Only from \`preview_ready\` and only when \`dryRun.validRows > 0\`. **Body:** \`{ jobId }\`. Follow \`progress: { processed, total, created, updated, skipped, failed }\`.

**Response:** \`{ success: true }\`

#### POST /api/v1/imports/rollback
Undo a finished import: deletes the created records and reverts the updated ones to their previous values (status \`rolling_back\`, then \`rolled_back\`). For \`completed\` / \`completed_with_errors\`, and \`failed\` jobs that had started writing. Leads created by the import are deleted through the regular lead deletion (audit + \`lead.deleted\`). Side effects already fired (activities, webhooks) are NOT reverted. **Body:** \`{ jobId }\`

**Response:** \`{ success: true }\`

#### GET /api/v1/imports/failed-rows?id=<jobId>
Download a CSV with only the rows that failed — original columns plus an \`erro\` column — ready to fix and re-import.

**Response:** \`text/csv\` body with \`Content-Disposition: attachment\` (empty body when there are no errors).

### Public Form Endpoints (no auth required)

#### GET /api/v1/forms/public
Get a published form by slug.

**Query params:** slug (required)

**Response:** \`{ form: { name, description, fields, theme, settings: { submitButtonText, successMessage, redirectUrl, honeypotEnabled } } }\`

#### POST /api/v1/forms/public/submit
Submit data to a published form. Creates a lead + contact automatically.

**Body:**
| Param | Type | Required | Description |
|-------|------|----------|-------------|
| slug | string | yes | Form slug |
| data | object | yes | Field values keyed by field ID |
| _honeypot | any | no | Honeypot field (if filled, submission is marked as spam) |

**Response:** \`{ success: true, leadId, contactId }\`

### Webhooks (Inbound)
- POST /api/v1/webhooks/resend — Resend email delivery webhook (authenticated via RESEND_WEBHOOK_SECRET, not API key)

### Notification Event Types
| Event | Description |
|-------|-------------|
| invite | Team member invited to organization |
| handoffRequested | AI-to-human handoff requested — in-app + e-mail (to the named recipient, or to every member who can reply in the inbox when none) |
| handoffResolved | Handoff accepted or rejected |
| taskOverdue | Assigned task is overdue |
| taskAssigned | Task assigned to member |
| leadAssigned | Lead assigned to member |
| newMessage | New inbound message on assigned lead |
| dailyDigest | Daily summary of CRM activity |
| aiDraftPending | In-app: an AI draft is waiting for review on your lead |
| conversationTransferred | In-app: a conversation was transferred to you or your department (departments module) |
| channelSessionLost | In-app + e-mail (v0.69.1): a WhatsApp number lost its connection (logged out, banned, or offline) or an Instagram/Messenger connection needs reconnecting (expired, invalid or removed on Facebook) — sent to members with settings:manage |
| aiSpendAlert | In-app (\`ai_spend_warning\` / \`ai_spend_reached\`) + e-mail, admins only (settings:manage): the month's approximate AI spend crossed the warning % (default 80) or reached the R$ cap — once per month each (v0.69) |

---

## Agent Skill

HNBCRM ships an open-standard Agent Skill at \`.claude/skills/hnbcrm/\` that teaches any AI agent to operate as a CRM team member — managing leads, enriching contacts, handling conversations, and executing handoffs.

### Skill Files
- **SKILL.md** — Main skill: role definition, bootstrap sequence, core workflows, best practices
- **references/WORKFLOWS.md** — Step-by-step playbooks for lead intake, qualification, pipeline advancement, contact enrichment, handoff execution, conversation management
- **references/API_REFERENCE.md** — Complete MCP tool ↔ REST endpoint mapping with parameters and response formats
- **references/DATA_MODEL.md** — All entity tables, fields, and enum values
- **references/SETUP.md** — Platform-specific MCP configuration (Claude Code/Desktop, Cursor, VS Code, Gemini CLI, Hermes Agent, OpenClaw)

### Getting Started
1. Install the MCP server: \`npx hnbcrm-mcp\` (set HNBCRM_API_URL and HNBCRM_API_KEY env vars)
2. Copy the skill: \`cp -r .claude/skills/hnbcrm/ ~/.your-agent/skills/hnbcrm/\`
3. The agent reads SKILL.md and bootstraps by calling \`crm_whoami\`, \`crm_list_team\` and \`crm_list_boards\`

---

## MCP Server Tools

The HNBCRM MCP server (\`npx hnbcrm-mcp\`) exposes 127 tools for AI agents:

### Lead Management

#### crm_list_leads
List leads with optional filters.
- **boardId** (string, optional): Filter by board
- **stageId** (string, optional): Filter by stage
- **assignedTo** (string, optional): Filter by assigned team member
- **contactId** (string, optional): Only the leads of this contact
- **noTeamContactForDays** (integer 1-365, optional): Only leads with no message from the team (human or AI) for at least N days, including customers who wrote and never got an answer; requires boardId or stageId; leads with no messages at all are excluded. Open stages only; one capped page (\`truncated\` tells when leads were left out)
- **updatedSince** (number | string, optional): Incremental sync — only records changed from this instant (ms or ISO; a date alone = 00:00 in the org timezone), ascending, raw records; not combinable with the other filters; use the answer's \`syncedUntil\` as the next value

#### crm_get_lead
Get a single lead by ID.
- **leadId** (string, required): The lead ID

#### crm_create_lead
Create a lead for internal work via \`POST /api/v1/leads/create\`: never sends anything to the customer. Search first with \`crm_find_contact\`.
- **title** (string, required): Lead title
- **contactId** (string, optional) or **contact** (object, optional): {firstName, lastName, email, phone, company}; an existing contact with the same phone/e-mail is reused
- **boardId**, **stageId**, **assignedTo** (string, optional)
- **value**, **currency**, **priority**, **temperature**, **tags**, **customFields**, **sourceId** (optional)
- **note** (string, optional): Internal note on the lead timeline
- **idempotencyKey** (string, optional): generated per call when omitted

#### crm_update_lead
Update lead fields.
- **leadId** (string, required): The lead ID
- **title, value, priority, temperature, tags, customFields, sourceId, qualification** (optional)

#### crm_list_lead_sources
List the lead sources configured for the organization (the valid values for a lead's source). Same as \`GET /api/v1/lead-sources\`.

#### crm_delete_lead
Delete a lead.
- **leadId** (string, required): The lead ID

#### crm_move_lead
Move a lead to a different pipeline stage.
- **leadId** (string, required): The lead ID
- **stageId** (string, required): Target stage ID
- **closedReason** (string, optional): Short reason when the target is a won/lost stage (recommended for lost)
- **lossReasonKey** (string, optional): Loss reason key, stored only on lost stages; one of price, no_response, chose_competitor, timing, not_qualified, financing_denied, no_matching_option, insurance_not_accepted, no_available_slot, no_vacancy, plans_changed, shipping, out_of_stock, payment_method, schedule_mismatch, missing_feature, out_of_area, other
- **finalValue** (number, optional): Final deal value when closing (overwrites the lead value)

#### crm_assign_lead
Assign or unassign a lead. An agent key (every AI member key, and human keys created as agent) cannot change or clear the owner of a lead that belongs to another person: HTTP 409 code human_owns_conversation with ownerMemberId and nextStep. Leads without an owner, owned by an AI member or by the key's own member can be assigned.
- **leadId** (string, required): The lead ID
- **assignedTo** (string, optional): Team member ID (omit to unassign)

### Contact Management

#### crm_list_contacts
List all contacts in the organization.
- **updatedSince** (number | string, optional): Incremental sync — only records changed from this instant (ms or ISO; a date alone = 00:00 in the org timezone), ascending, raw records; not combinable with the other filters; use the answer's \`syncedUntil\` as the next value

#### crm_get_contact
Get a single contact by ID.
- **contactId** (string, required): The contact ID

#### crm_create_contact
Create a new contact.
- **firstName, lastName, email, phone, company, title** and all enrichment fields (optional)

#### crm_update_contact
Update contact fields.
- **contactId** (string, required): The contact ID
- Plus any contact fields to update

#### crm_enrich_contact
Add enrichment data to a contact from an external source.
- **contactId** (string, required): The contact ID
- **fields** (object, required): Field values to enrich
- **source** (string, required): Data source name
- **confidence** (number, optional): Confidence score 0-1

#### crm_get_contact_gaps
Identify missing/enrichable fields on a contact.
- **contactId** (string, required): The contact ID

#### crm_find_contact
Exact lookup by phone (any format) and/or e-mail — search before you create. Same as \`GET /api/v1/contacts/lookup\`.
- **phone** (string, optional), **email** (string, optional)

#### crm_search_contacts
Search contacts by name, email, company, or other text fields.
- **query** (string, required): Search text
- **limit** (number, optional): Max results (default 20, max 100)

### Conversations

#### crm_list_conversations
The inbox queue: use \`unread=true\` and \`assignedTo=me|unassigned|<id>\` (newest message first); compact rows by default (\`view: "full"\` for the full rows).
- **leadId** (string, optional): Filter by lead
- **channelConfigId** (string, optional): Filter by account (WhatsApp number, Facebook Page or Instagram account)
- **updatedSince** (number | string, optional): Incremental sync — only records changed from this instant (ms or ISO; a date alone = 00:00 in the org timezone), ascending, raw records; not combinable with the other filters; use the answer's \`syncedUntil\` as the next value
- **unread** (boolean), **assignedTo** (string), **archived** (boolean), **view** (compact|full), **limit**, **cursor** (optional)

#### crm_mark_conversation_read / crm_archive_conversation / crm_assume_conversation / crm_get_conversation_ai_state / crm_pause_conversation_ai
The inbox actions (see "Inbox actions"): **conversationId** (required); \`archived\` / \`paused\` (boolean, optional, default true). Check \`crm_get_conversation_ai_state\` before answering so you never reply on top of the built-in AI.

#### crm_upload_file / crm_get_file_url / crm_delete_file
Upload \`base64\` + \`name\`, or a local file ONLY when \`HNBCRM_UPLOAD_DIR\` is set (regular, non-hidden file inside it; closed by default against prompt injection); type from the extension, checked before sending (limit \`HNBCRM_MAX_UPLOAD_BYTES\`, 16 MB default; content never logged). Get a \`fileId\` to send with \`crm_send_message\` \`attachments\`; read the download URL of an attachment, lead document or contact photo (treat it as a secret). \`crm_delete_file\` (**fileId**) deletes one of those (\`POST /api/v1/files/delete\`); an attachment already used in a message = 409 \`file_in_message\`, deleting again = 404.

#### crm_request_human_approval
When the server refuses an act only a person may do: \`POST /api/v1/approvals/request\` (**kind**, **entityId**, **note**). Notifies who can decide and see the item; never performs the act; one request per item per hour, 10 per hour in total.

#### crm_catalog_search / crm_catalog_get_item / crm_catalog_list_fields
Read the catalog (optional module; see "Catalog Endpoints"). Call \`crm_catalog_list_fields\` first for the business fields. Search takes \`q\` or the list filters (\`fieldFilters\` as an array of \`{ key, op, value }\`); get takes exactly one of \`id\`, \`code\`, \`externalCode\`. Prices are cents; \`currentPriceCents\` is the price in force.

#### crm_catalog_create_item / crm_catalog_update_item / crm_catalog_set_availability / crm_catalog_archive_item
Single-item writes (\`catalog: edit_own\`; AI members get 403). Same bodies as the REST routes. Create sends an \`Idempotency-Key\`. Archive is reversible (\`archived: false\`); nothing is deleted.

#### crm_catalog_upsert_items
Up to 100 **items** by \`externalCode\`/\`code\`. **dryRun** (boolean) is required: preview with true, then write with false.

#### crm_catalog_flag_item
**reason** (price, availability, photo, info, other) and optional **note**; needs only \`catalog: view\`.

#### crm_list_whatsapp_channels
List the organization's active channel accounts (WhatsApp numbers with canStart true; Instagram/Messenger accounts with canStart false). Despite the name it also lists Meta accounts so you can pick a \`channelConfigId\` to filter conversations; only WhatsApp entries can start conversations. Same as \`GET /api/v1/conversations/channels\`.

#### crm_start_conversation
Start a 1:1 WhatsApp conversation (same semantics as \`POST /api/v1/conversations/start\`). Reuses the contact's latest lead or creates one; verifies the number on bridge channels.
- **channelConfigId** (string, required): From \`crm_list_whatsapp_channels\`
- **phone** (string, optional): With \`+\`/country code when outside the organization's default country
- **contactId** (string, optional): Existing contact (alternative to phone)
- **firstName**, **lastName** (string, optional): For a newly created contact
- **boardId**, **stageId** (string, optional): For a newly created lead
- **content** (string, optional): First message — bridge only; on Meta send a template afterwards
- **optOutAck** (boolean, optional): Set ONLY after a human confirmed contacting an opted-out number

#### crm_get_messages
Get messages for a conversation, MOST RECENT first, paginated: **limit** (default 50, max 200) and **cursor** (the \`nextCursor\` of the previous page, to read older messages); returns \`{ messages, hasMore, nextCursor }\`, chronological inside each page. An unknown conversation is a 404. Also works for a WhatsApp group room's conversation (its id is \`group.conversationId\` from \`crm_get_group\`); on a group, \`metadata.mediaDeferred\`/\`metadata.mediaPurged\` mark an attachment the media policy skipped or later purged (v0.62) — \`crm_list_groups\`/\`crm_get_group\` do not expose this, it only shows up here (full message document) or in the app.
- **conversationId** (string, required): The conversation ID
- **limit** (number, optional), **cursor** (string, optional)

Messages may include \`translatedText\` (the team-language version) and \`metadata.translation\` (v0.80, translation module). \`content\` is always the text that travelled the channel with the customer, in the customer's language.

#### crm_send_template_message
Send an approved Meta (Cloud API) WhatsApp template into an existing conversation (Meta channels only), to re-engage a customer outside the 24h window. Sends a real message and may be billed: only when a human wants it. Same as \`POST /api/v1/conversations/send-template\`.
- **conversationId**, **templateName**, **languageCode** (required), **components** (optional)
- **idempotencyKey** (required in the tool; 1-128 chars of \`A-Za-z0-9._:-\`): reuse it to retry the same send; the same key with other data is 409 \`idempotency_key_reused\`
- **optOutAck** (optional): a number in opt-out is 409 \`optOut: true\`; set it only after a human confirmed (agent keys cannot)

#### crm_send_message
Send a message to a conversation.
- **conversationId** (string, required): The conversation ID
- **content** (string, required): Message content
- **contentType** (string, optional): text, image, file, audio
- **isInternal** (boolean, optional): Mark as internal note
- **language** (string, optional): \`"auto"\` | \`"off"\` | language code (e.g. \`es\`) — translation of the outgoing text (v0.80, module \`translation\`); default = conversation behaviour

### Handoffs

#### crm_request_handoff
Request a handoff for a lead. Tell the customer BEFORE requesting the handoff: while it waits for a person, your messages to the customer are refused (internal notes still work).
- **leadId** (string, required): The lead ID
- **reason** (string, required): Why the handoff is needed
- **toMemberId** (string, optional): Target team member
- **summary** (string, optional): Conversation summary
- **suggestedActions** (string[], optional): Recommended next steps

#### crm_list_handoffs
List handoff requests, optionally filtered by status. Each item carries \`origin\` (human, ai_keyword, ai_tool, ai_failure, bot_suspect, ai_budget — the last two are set only by the internal core).
- **status** (string, optional): Filter by status (pending, accepted, rejected, canceled)
- **conversationId** / **leadId** (string, optional): Only the handoffs of one conversation / lead
- **since** (number | string, optional): Created OR resolved from this instant, ascending

#### crm_accept_handoff
Accept a pending handoff request. An act of a person: an agent key (every AI member key, and human keys created as agent) gets HTTP 403 code human_ack_required. The one exception is an AI member resolving a handoff that ANOTHER member addressed to it (toMemberId = the AI member).
- **handoffId** (string, required): The handoff ID
- **notes** (string, optional): Notes about accepting

#### crm_reject_handoff
Reject a pending handoff request. On a \`bot_suspect\` handoff this means "the other side is a real person": the bot suspicion is cleared, the bot tag removed and the conversation goes back to the AI attendant — only a person rejects one. Same rule for agent keys as crm_accept_handoff.
- **handoffId** (string, required): The handoff ID
- **notes** (string, optional): Reason for rejection

### Pipeline & Reference Data

#### crm_whoami
Who am I: organization, member, key (actsAs, readOnly), effective permissions and rate limits (GET /api/v1/me). Call it first.

#### crm_list_boards
List all pipeline boards with their stages.

#### crm_list_team
List all team members in the organization.

#### crm_list_field_definitions
List the organization's custom fields (keys, types, options) — read before filling \`customFields\`.

#### crm_get_dashboard
Get pipeline analytics and summary statistics.

#### crm_get_team_report
Team numbers as on the Team screens (\`GET /reports/team\`). Returns no phone, e-mail or message content, except hand-written loss reasons (up to 120 characters, managers with lead read access only), which may contain whatever the team typed.
- **view** (string, optional): now (default), period, tasks (open, overdue and due-today tasks per person and per AI agent, plus unassigned; your own tasks when you are not a manager) or tasks_period (created and completed per day, on time vs late, median time to complete)
- **from**, **to** (string): YYYY-MM-DD, required with view=period and view=tasks_period, up to 92 days
- **memberId** (string, optional): one person; required to read your own when you are not a manager; not accepted by the tasks views
- A key that acts as an agent needs \`reports: full\` to read the team or someone else (tasks views included). Fields listed in \`notMeasured\` were not measured: never report them as zero.

### Activities

#### crm_get_activities
Get the activity timeline for a lead.
- **leadId** (string, required): The lead ID
- **limit** (number, optional): Max results (default 50, max 200)

#### crm_create_activity
Log an activity on a lead (note, call, or email).
- **leadId** (string, required): The lead ID
- **type** (string, required): note, call, email_sent
- **content** (string, optional): Activity description
- **metadata** (object, optional): Additional structured data

### Tasks

#### crm_list_tasks
List tasks with optional filters.
- **updatedSince** (number | string, optional): Incremental sync — only records changed from this instant (ms or ISO; a date alone = 00:00 in the org timezone), ascending, raw records; not combinable with the other filters; use the answer's \`syncedUntil\` as the next value
- **status** (string, optional): Filter by status (pending, in_progress, completed, cancelled)
- **priority** (string, optional): Filter by priority
- **assignedTo** (string, optional): Filter by assigned team member
- **leadId** (string, optional): Filter by lead
- **contactId** (string, optional): Filter by contact
- **type** (string, optional): Filter by type (task, reminder)
- **activityType** (string, optional): Filter by CRM activity type
- **dueBefore** (number, optional): Due before timestamp
- **dueAfter** (number, optional): Due after timestamp

#### crm_get_task
Get a single task by ID.
- **taskId** (string, required): The task ID

#### crm_list_my_tasks
Get the authenticated agent's pending and in-progress tasks, sorted by urgency.
- **limit** (number, optional): Max results

#### crm_assign_task
Assign a task to a team member, or unassign it by omitting **assignedTo**. **taskId** (required). The API does not tell your own tasks from other people's: reassign someone else's only when a human asked.

#### crm_list_overdue_tasks
Open tasks past their due date, most recently overdue first. **limit** (default 200, max 500), **cursor** (the returned \`nextCursor\`). Members restricted to their own portfolio see only their own.

#### crm_search_tasks
Search tasks by text.
- **query** (string, required): Search text
- **limit** (number, optional): Max results (default 50)

#### crm_create_task
Create a new task or reminder.
- **title** (string, required): Task title
- **type** (string, optional): task, reminder
- **priority** (string, optional): low, medium, high, urgent
- **activityType** (string, optional): todo, call, email, follow_up, meeting, research
- **description** (string, optional): Detailed description
- **dueDate** (number, optional): Due date timestamp
- **leadId** (string, optional): Associated lead
- **contactId** (string, optional): Associated contact
- **assignedTo** (string, optional): Team member to assign
- **checklist** (array, optional): [{id, title, completed}]
- **tags** (string[], optional): Tags

#### crm_update_task
Update task fields.
- **taskId** (string, required): The task ID
- **title, description, priority, activityType, dueDate, tags, checklist, assignedTo** (optional). \`assignedTo\` is applied (\`null\` removes the assignee); \`dueDate\` accepts epoch ms or ISO 8601 (an ISO date without offset is read in the organization's timezone, a date alone means 23:59 there)

#### crm_complete_task
Mark a task as completed.
- **taskId** (string, required): The task ID

#### crm_delete_task
Delete a task.
- **taskId** (string, required): The task ID

#### crm_snooze_task
Snooze a task until a future date.
- **taskId** (string, required): The task ID
- **snoozedUntil** (number, required): Timestamp to snooze until

#### crm_bulk_complete_tasks
Complete multiple tasks at once.
- **taskIds** (string[], required): Task IDs
- **action** (string, optional): Bulk action to perform (default: complete)

#### crm_list_task_comments
List comments on a task.
- **taskId** (string, required): The task ID

#### crm_add_task_comment
Add a comment to a task.
- **taskId** (string, required): The task ID
- **content** (string, required): Comment content
- **mentionedUserIds** (string[], optional): Mentioned team member IDs

### Calendar

#### calendar_list_events
List calendar events in a date range with optional filters.
- **startDate** (number, required): Start of date range (timestamp ms)
- **endDate** (number, required): End of date range (timestamp ms)
- **assignedTo** (string, optional): Filter by assigned team member
- **eventType** (string, optional): Filter by event type
- **status** (string, optional): Filter by status
- **leadId** (string, optional): Filter by lead
- **contactId** (string, optional): Filter by contact
- **includeTasks** (boolean, optional): Include tasks with dueDate in range

#### calendar_create_event
Create a new calendar event.
- **title** (string, required): Event title
- **eventType** (string, required): call, meeting, follow_up, demo, task, reminder, other
- **startTime** (number, required): Start timestamp (ms)
- **endTime** (number, required): End timestamp (ms)
- **allDay** (boolean, optional): All-day event
- **description, leadId, contactId, assignedTo, attendees, location, meetingUrl, recurrence, notes** (optional)

#### calendar_get_event
Get a single calendar event by ID.
- **eventId** (string, required): The event ID

#### calendar_update_event
Update calendar event fields.
- **eventId** (string, required): The event ID
- **title, description, eventType, startTime, endTime, allDay, location, meetingUrl, notes** (optional)

#### calendar_delete_event
Delete a calendar event (cascades to recurring children).
- **eventId** (string, required): The event ID

#### calendar_reschedule_event
Reschedule a calendar event to a new time.
- **eventId** (string, required): The event ID
- **newStartTime** (number, required): New start timestamp (ms)
- **newEndTime** (number, optional): New end timestamp (auto-calculated if omitted)

#### calendar_complete_event
Mark a calendar event as completed (a recurring event generates its next instance).
- **eventId** (string, required): Event ID

#### calendar_cancel_event
Mark a scheduled calendar event as cancelled.
- **eventId** (string, required): Event ID

### Scheduling (Agenda v2)

Tools for appointments that use resources (people, rooms, equipment); they call \`/api/v1/scheduling/*\` with the SAME rules as the app screens. All dates are LOCAL (\`YYYY-MM-DDTHH:mm\` in the organization timezone). Rules for agents: **never invent a time** (use only times returned by \`crm_find_slots\`), **always preview before booking** (\`crm_preview_appointment\`), **handle a 409** by offering one of its \`alternatives\` (the tool result carries \`violations\` and \`alternatives\`), and **always send an \`idempotencyKey\`** when booking (reuse the SAME key when retrying the same request). Needs the Scheduling module on and \`agenda\` permission on the key (view_own to read, edit to write, manage to close the whole agenda).

#### crm_list_scheduling_services
List the active services (duration, variants, requirements, price). No parameters.

#### crm_list_scheduling_resources
List the active resources (people, rooms, equipment) with their weekly hours. No parameters.

#### crm_find_slots
Find free times for a service (window of up to 7 days). The only valid source of times to offer or book.
- **serviceId** (string, required)
- **from** (string, required): First day, \`YYYY-MM-DD\`
- **to** (string, optional): Last day (max 7 days)
- **period** (string, optional): manha, tarde, noite, qualquer
- **resourceIds** (string[], optional): Restrict to these resources
- **partySize** (number, optional): People at the same time (1-4)
- **rescheduleAppointmentId** (string, optional): When rescheduling, the appointment being moved
- **variantKey**, **limit** (optional)

#### crm_list_agenda
List appointments of a day or date range (stable cursor).
- **from** (string, required), **to** (string, optional), **status**, **limit**, **cursor** (optional)

#### crm_get_appointment
Get one appointment with open conflicts and status history. **appointmentId** (string, required). Also returns \`customerNotices[]\` and \`reminders[]\` with \`delivery\` (\`sent\`, \`failed\` or \`pending\`; only \`sent\` means the customer was told) and, for a group, \`party { size, siblings[] }\` and \`partyNeedsResolve\`. A pending proposal that ran out of time carries \`expired: true\`.

#### crm_list_scheduling_pending
Approvals, open conflicts, appointments without an outcome and one-tap suggestions. No parameters.

#### crm_preview_appointment
Dry run of a booking: resource plan and warnings, nothing is written. Always call before \`crm_book_appointment\`.
- **serviceId** (string, required), **startsAtLocal** (string, required)
- **contactId**, **leadId**, **conversationId**, **resourceIds**, **variantKey**, **force**, **notes**, **rescheduleAppointmentId**, **fromAppointmentId** (book again: inherits the origin's conversation; human keys only) (optional)

#### crm_book_appointment
Book an appointment. **idempotencyKey** (string, required) plus the preview fields. Returns the appointment; a retry with the same key returns the same appointment.

#### crm_reschedule_appointment
Move an appointment to a new time (new appointment + old one rescheduled, atomically). **appointmentId**, **startsAtLocal** (required); **resourceIds**, **force**, **idempotencyKey** (optional)

#### crm_cancel_appointment
Cancel an appointment. **appointmentId** (required); **reason**, **cancelledBy** (staff | client) (optional)

#### crm_set_appointment_status
Change status. **appointmentId**, **action** (required): approve (accept a pending proposal), confirm, check_in, complete, no_show, reject (refuse a proposal = cancel); **reason** (optional, with reject)

#### crm_undo_appointment_status
Undo the last status change. **appointmentId** (required)

#### crm_change_appointment_resources
Change room/professional/equipment. **appointmentId**, **resourceIds** (required); **force** (optional)

#### crm_close_resource
Close a resource (or hours) on a date range. Defaults to a PREVIEW: read \`affected\`/\`items\`, then repeat with \`mode: "commit"\`, \`acceptAffected: true\` and \`expectedAffected\` = the preview's \`affected\`. Closing the whole agenda (no resourceId) needs \`agenda: manage\`.
- **fromLocalDate** (required), **toLocalDate**, **resourceId**, **resourceKind**, **kind** (closed | custom | extra | block), **intervals**, **reasonCode**, **reason**, **mode**, **acceptAffected**, **expectedAffected**

#### crm_reopen_resource
Reopen (remove manual exceptions). Same preview/commit flow. **fromLocalDate** (required); **toLocalDate**, **resourceId**, **resourceKind**, **kind**, **mode**, **acceptAffected**, **expectedAffected**

#### crm_get_closure_run
Progress of a batched closure. **runId** (string, required)

#### crm_resolve_conflict
Resolve an open conflict. **conflictId**, **action** (required): resource (+ **resourceIds**), reschedule (+ **startsAtLocal**, optional **resourceIds**), cancel (+ **reason**), manual (+ **note**); **force** (optional)

### Campaigns (WhatsApp bulk messaging)

#### crm_list_campaigns
List campaigns with status and counters. **status** (optional).

#### crm_get_campaign / crm_campaign_report
Campaign details / report (rates, error breakdown, cost, progress). **campaignId** (required).

#### crm_create_campaign
Create a DRAFT campaign. **name**, **channelConfigId**, **content** (required), audience, schedule, pacing, safety. Never launches.

#### crm_add_campaign_recipients
**campaignId** + **entries[]** (≤500) or **csv** + **mapping** (+ dryRun).

#### crm_update_campaign / crm_delete_campaign
Update: **campaignId**, **patch**. A draft takes any field; a paused or scheduled campaign takes only description, schedule, pacing, safeMode and safety; running or finished ones cannot be edited; never launches. Delete: **campaignId**, **confirm** (must be \`true\`, only after a human said yes); irreversible, needs campaigns:full; a running, scheduled or paused campaign must be canceled first.

#### crm_preview_campaign_audience / crm_get_campaign_safe_defaults
Preview: how many recipients a segment or group audience would reach, with a sample (**filters**, **source**, **groupChatIds**, **memberFilters**); sends nothing. Safe defaults: pacing, caps and warm-up for a **channelConfigId** (+ **tier**, **audienceSource**).

#### crm_retry_failed_campaign_recipients
Re-queue the failed recipients of **campaignId**. Refused on a canceled campaign; on a paused one it re-queues WITHOUT resuming (\`resumeRequired: true\`); on a completed one the campaign runs again and messages go out right away. Ask a human first.

#### crm_sync_whatsapp_templates / crm_get_whatsapp_tier
Refresh a Meta channel's cached templates / read its messaging-limit tier (pass it to the safe defaults and to **tierAtLaunch**). **channelConfigId**.

#### crm_launch_campaign
**campaignId**, **consentAck** (required — human confirmation of consent/legal basis), bridgeRiskAck (bridge), newNumberRiskAck (bridge number connected < 3 days ago), overrideAck/overrideWord (above safe limits), tierAtLaunch. Requires campaigns:full.

#### crm_pause_campaign / crm_resume_campaign / crm_cancel_campaign
**campaignId** (+ reason on pause).

#### crm_list_opt_outs / crm_add_opt_out
Suppression list: list (search, limit, cursor) / add (phone or contactId, reason).

#### crm_list_whatsapp_templates
Meta templates cached for a channel. **channelConfigId**, onlyApproved.

### WhatsApp Groups

#### crm_list_groups
Groups known to the org's bridge channels. **channelConfigId**, includeRemoved (optional). Following a room is opt-in per group, so a listed group is not necessarily ingested. Each group carries \`mediaPolicy\`/\`effectiveMedia\` — the per-type (image/audio/video/document) media download policy, v0.62.

#### crm_get_group
One group with the full participant list (PushName, phone, LID, admin flags, linked contact), the room's AI policy and its media download policy (\`mediaPolicy\`/\`effectiveMedia\`, v0.62). **groupChatId** (required).

#### crm_send_group_message
Send a message to a FOLLOWED group. **groupChatId**, **content** (required), mentions (JIDs), replyToMessageId. Writes to a room with people outside the company and cannot be unsent.

#### crm_list_group_posts / crm_get_group_post
Scheduled group posts: list (status, channelConfigId) / detail (**groupPostId**).

#### crm_create_group_post
Create a DRAFT scheduled post. **name**, **groupChatIds** (same channel, all followed), **schedule** (timezone, times, days), **content** (library of messages or AI prompt). Never publishes — activating is done by a human in the app (campaigns:full).

#### crm_get_group_messages / crm_set_group_monitored / crm_sync_groups
Read the latest messages of a followed group (**groupChatId**, **limit** up to 200). Follow or stop following a group (**groupChatId**, **monitored**, **confirm**; stopping deletes the stored participant list and archives the room's conversation, so it needs \`confirm: true\`; settings:manage). Refresh a bridge number's group list (**channelConfigId**; follows nothing; settings:manage).

#### crm_update_group_post / crm_reject_group_post
Edit a scheduled post (**groupPostId**, name, groupChatIds, schedule, content); it never changes the status. On an ACTIVE post, changing groups, schedule or content needs campaigns:full (pause it first or ask a human), and a paused post changed this way must be reactivated by a human. Reject discards the AI text waiting for review (**groupPostId**, **confirm: true**, reason).

#### crm_pause_group_post
Pause an active scheduled post. **groupPostId**, reason (optional).

#### crm_approve_group_post
Approve the AI text waiting for review. **groupPostId**, editedText (optional).

### Events

#### crm_poll_events
Pull the same events webhooks deliver (see **Event feed**). **after** (nextCursor or \`now\`), **types** (string[]), **limit** (max 200). Keep \`nextCursor\`, call again at once while \`hasMore\`, otherwise poll every 15–30 s. \`event_feed_disabled\` = the feed is off: stop and tell the user an admin turns it on in Settings → Event feed.

#### crm_list_event_types
Every event name with area, description, piiFields, feed and whether this key can read it.

---

## Webhook Events

Webhooks can be configured per organization (Settings → Webhooks). Events fire after the change is saved. The list below is generated from the single event catalog (\`convex/lib/webhookEvents.ts\`, ${WEBHOOK_EVENTS.length} events) — the same list the settings screen, \`GET /api/v1/events/types\` and the OpenAPI use.

${webhookEventsMarkdownTable()}

Subscribe with the exact event names (or \`"*"\` for all); the \`appointment.*\` and \`calendar_event.*\` groups are subscribable like any other name.

### Webhook delivery contract

- **Body:** \`POST\` with JSON \`{ id, event, timestamp, data }\`. \`id\` (\`evt_…\`) identifies the event and is the same on every retry and manual resend: store processed ids and ignore repeats. No ordering guarantee between events. \`timestamp\` (ms) is the event time (when it was queued) and is the same on every attempt; the time of each attempt is \`X-HNBCRM-Timestamp\`.
- **Transport:** only public \`https://\` URLs are accepted when creating a webhook or changing its URL (internal/private/loopback/link-local/metadata addresses are refused at save time and again after DNS on every attempt). Redirects are never followed (the signed body never goes to another address): 302/303 count as delivered, any other 3xx as a failure ("Redirecionamento 30x: atualize a URL para o destino final."), none is retried. Each attempt waits up to 30 s; any 2xx counts as delivered; at most 16 KB of the response is read and discarded. Webhooks saved before this rule with \`http://\` or an internal address are not delivered (permanent failure, no retry) until the URL is changed to a public \`https://\` one.
- **Headers:** \`X-HNBCRM-Event\`, \`X-HNBCRM-Event-Id\` (= body \`id\`), \`X-HNBCRM-Delivery-Id\` (same for all attempts of one delivery), \`X-HNBCRM-Timestamp\` (Unix seconds of this attempt), \`X-HNBCRM-Signature: v1=<hex>\` = HMAC-SHA256 with the webhook secret over \`\${timestamp}.\${raw body}\`. For 24 h after a secret rotation the header carries two signatures, comma-separated (\`v1=<new>,v1=<previous>\`): accept if any matches.
- **Verify (v1):** use the raw body bytes (before JSON parsing); reject if \`|now - X-HNBCRM-Timestamp| > 300\` s; compute the HMAC and compare in constant time (\`crypto.timingSafeEqual\` on equal-length buffers / \`hmac.compare_digest\`) with each \`v1=\` value; dedupe on \`X-HNBCRM-Event-Id\`.
- **Legacy (still sent, unchanged):** \`X-Webhook-Event\` and \`X-Webhook-Signature: sha256=<hex>\` = HMAC-SHA256 of the raw body only (no timestamp, so no replay protection). Strip the \`sha256=\` prefix before comparing. Uses the current secret only.
- **Secret:** generated by the server (\`whsec_\` + 32 random bytes), shown once on creation, later only via "Ver segredo" (settings:manage, audited); never returned by list endpoints. "Gerar novo segredo" rotates with the 24 h overlap above.
- **Retries:** up to 6 attempts per delivery: immediately, then 30 s, 5 min, 30 min, 2 h and 6 h after each retryable failure (4xx/5xx or connection/DNS error), about 8.5 h in total. A timeout (30 s), a redirect and a refused address are NOT retried (the receiver may already have the event). HTTP 410 (Gone) fails the delivery at once with no retries (it still counts toward auto-disable); 404 is an ordinary failure. Each webhook has its own queue (max 10 concurrent requests); a slow receiver does not delay other webhooks.
- **History and auto-disable:** delivery results (HTTP status, duration, attempt, short error; never the payload or response body) are kept 7 days and shown in Settings > Webhooks > Entregas with "Reenviar" and "Enviar teste" (event \`webhook.test\`, fictitious data). After 10 consecutive failures spanning more than 24 h the webhook is disabled automatically, admins get an in-app notice and the reason is shown; reactivate manually.
- **Permissions:** reading webhooks needs \`settings: view\` (only \`settings: manage\` sees the full URL; view-only gets the origin, since the path may carry a receiver token); creating, editing, deleting, rotating/revealing the secret, testing and resending need \`settings: manage\` and an account with e-mail.

**Subscription rules.** Saving a subscription with a name that is not in the catalog is refused with the closest suggestion ("you meant campaign.canceled?"); names saved before the catalog existed stay and are only flagged. \`webhook.test\` is RESERVED (the "Enviar teste" button sends it to one webhook only): it cannot be subscribed and never appears in the event feed. Legacy spellings are kept on purpose: \`task.cancelled\`, \`calendar_event.cancelled\`, \`appointment.cancelled\` (two "l") vs \`campaign.canceled\`, \`handoff.canceled\` (one); \`teamMember.*\` is camelCase. **Opt-in event:** \`message.status_updated\` (one per delivery receipt — high volume) is delivered ONLY to webhooks that list it by name; a \`"*"\` subscription does not receive it. Receipts by watermark arrive as ONE event with \`messageIds[]\` (up to 200).

**"Mascarar dados pessoais" (\`redactPii\`).** Each webhook has this option; new webhooks start with it ON, webhooks created before it keep the full payload until someone turns it on. With it ON (and ALWAYS in the event feed): free text and person identifiers are removed (\`content\`, \`text\`, \`note\`, \`notes\`, \`summary\`, \`senderName\`, \`senderLid\` and any e-mail field), phone fields keep only the last 4 digits (at any depth: nested objects and arrays), \`changes\`/\`previous\` become only the field names in \`changedFields\`, \`lead.*\` events drop \`title\` and \`reason\` (the typed closing reason; \`lossReasonKey\` stays), \`handoff.*\` drop \`reason\` and \`task.followup_needs_human\` drops \`reason\` (\`reasonCode\` stays). Fetch the details through the API with the ids in the payload (\`leadId\`, \`contactId\`, \`messageId\`…), with your key's permissions. Masking happens when the event is queued, before the body is built and signed; "Reenviar" resends the same stored body.

## Event feed (pull) — \`GET /api/v1/events\`

For integrations without a public URL (scripts, AI agents, MCP): the same events, pulled with a cursor. **Off by default**; an admin turns it on in Settings → Event feed (\`settings: manage\`). While off, nothing is stored and the route answers **409** \`{ "error": "...", "code": "event_feed_disabled" }\`. Cost while off: one index read per transaction that emits an event, no writes. Events are kept ${EVENT_FEED_RETENTION_DAYS} days. High-volume events are webhook-only and never appear here: \`message.status_updated\` and \`group.message.received\`.

- **Query:** \`after\` (the \`nextCursor\` of the previous call, or \`now\` = only what happens from now on; omitted = from the oldest kept event), \`types\` (comma-separated names; unknown or reserved name = 400), \`limit\` (default 50, max 200).
- **Response:** \`{ events: [{ id, type, createdAt, data }], nextCursor, hasMore }\`, ascending. The cursor is opaque and never skips or repeats an event (several events in the same millisecond included). ALWAYS keep \`nextCursor\`, even when \`events\` is empty. \`hasMore: true\` = call again at once; otherwise poll every 15–30 s. Events only appear ~5 s after they happen (consolidation window). \`id\` = the webhook body \`id\` = \`X-HNBCRM-Event-Id\`.
- **Permissions per area:** the route only needs a valid key; each event requires the permission of its area and is filtered on the server: leads, conversations/messages/handoffs, groups, tasks and agenda need the "see all" level (\`view_all\`); contacts \`contacts: view\`; campaigns \`campaigns: view\`; channels and forms \`settings: view\`; export/import \`settings: manage\`; team \`team: view\`. Asking for a type the key cannot read = 403. A key whose member only sees their own portfolio (memberScope on, role agent) gets **403**: events carry no owner, so use the lists with \`updatedSince\` instead.
- **What is stored (7 days):** the event name, its time and \`data\` after the "Mascarar dados pessoais" policy above — ids, statuses, field names, masked phones; never message text, notes, names of senders or e-mails.
- **Turning it off and on:** turning it off stops writing at once; events already stored stay readable by nobody (the route answers 409) and are deleted by the normal 7-day cleanup. Turning it back on starts writing again from that moment: events that happened while it was off are lost for the feed (webhooks are unaffected). A cursor saved before keeps working and continues after the last event it read; events older than 7 days are gone.
- \`GET /api/v1/events/types\` → \`{ events: [{ name, area, areaLabel, description, descriptionEn, piiFields, feed, optIn, readable }], total, retentionDays }\`.
- MCP: \`crm_poll_events\`, \`crm_list_event_types\`.

## Incremental sync — \`updatedSince\`

\`GET /api/v1/leads\`, \`/contacts\`, \`/conversations\` and \`/tasks\` accept \`updatedSince\` (epoch ms or ISO 8601; ISO without offset = organization timezone; a DATE ALONE means 00:00 of that day in the organization's timezone). The answer is the RAW records (no embedded joins) whose \`updatedAt\` is ≥ the instant, in ascending \`updatedAt\`, with \`nextCursor\`/\`hasMore\` (pass \`cursor=nextCursor\` together with the same \`updatedSince\`) and \`syncedUntil\` (server time minus 10 s). **Use \`syncedUntil\` as the next \`updatedSince\`** once \`hasMore\` is false. Delivery is at-least-once: a record changed during the scan comes back later — dedupe by \`_id\`. It cannot be combined with the other filters of the list (400). Some internal bookkeeping does not bump \`updatedAt\` (read marks, avatar refresh, translation language, search index), so it is not a change log; use the event feed for that. \`GET /api/v1/handoffs\` accepts \`conversationId\`, \`leadId\` and \`since\` (handoffs created OR resolved from the instant, ascending by that change; a malformed id = 400).

---

## Phone numbers

Phone numbers are normalized per organization (v0.67) to E.164 digits **without** "+", stored in \`phone\` / \`whatsappNumber\`:
- Numbers typed or imported WITHOUT a country code get the organization's default dialing code (\`settings.defaultCountryCode\`, set in Settings → Organization profile and in onboarding; absent = 55, Brazil).
- A leading \`+\` or \`00\` always wins and the typed country's rules apply: Brazil (DDD + 9th digit), US/Canada (10 digits, area code 2–9), others (trunk 0 removed, 6–12 national digits).
- Numbers that already carry a country code (12+ digits) are never altered.
- Applies to: \`POST /conversations/start\`, \`POST /inbound/lead\`, contacts (\`normalizePhone\`), campaign recipients (manual list, CSV, segment, group members), opt-outs and follow-ups. What WhatsApp delivers already in E.164 is stored as is.
- Integrations: send phones with \`+\` and the country code whenever the contact is outside the organization's default country.

---

## WhatsApp Channel

WhatsApp is delivered per organization through channel configs (the \`channelConfigs\` table) with a \`provider\` field. Both providers share the same \`whatsapp\` conversation channel; outbound dispatch branches by provider.

### meta (official — WhatsApp Cloud API)
- Uses the Meta Graph API. Inbound webhook: \`POST /webhooks/whatsapp\` (subscription handshake via \`GET /webhooks/whatsapp\`, verify token per number).
- Enforces WhatsApp's 24-hour customer service window. Outside the window, only approved message templates can be sent.

### bridge (unofficial — self-hosted gateway)
- Uses a self-hosted wuzapi gateway (WhatsApp Web protocol via whatsmeow), paired by QR code. Inbound webhook: \`POST /webhooks/bridge\`, verified by HMAC-SHA256 (\`WA_BRIDGE_HMAC_SECRET\`).
- No 24-hour window and no templates — conversations can be replied to at any time.
- Opt-in per organization. It relies on a protocol not sanctioned by Meta, violates WhatsApp's Terms of Service, and the number may be permanently banned; the organization accepts this risk.

### Outbound pacing (anti-burst)
Every WhatsApp send claims a slot on two cursors before dispatch:
- Per conversation: 6.5s between messages to the same recipient (Meta pair rate limit, error 131056, with safety margin). Applies to both providers.
- Per phone number: Meta 1s + 0–2s jitter; bridge 4s + 0–6s jitter when the conversation is reactive (customer inbound within 24h) or 8s + 0–7s jitter for cold sends. Bridge values are engineering estimates, not official limits.
- Bridge sends from the AI attendant or the scheduler simulate typing ("composing" presence) proportional to message length before sending. Manual sends are never artificially delayed.
- Meta throttling errors (131056 pair rate, 130429 throughput, 80007 account rate limit) are retried with the officially documented 4^X-second backoff (max 3 retries). Error 131048 (number restricted after spam reports) is NOT retried: the message fails, the channel queue freezes for 30 minutes, and operators are alerted.

## Automatic translation (v0.80, optional per organization)

Optional module, OFF by default: \`organizations.settings.modules.translation\` (toggled in the app, Settings → Tradução automática). With it off, nothing below applies and no field is written. It is configured in-app only; REST/MCP read the fields and can choose the outgoing language per send.

- **Engine chain:** a self-hosted LibreTranslate (\`LIBRETRANSLATE_URL\`) first, then the organization's LLM route (product \`translation\`) as fallback; \`settings.translation.provider\` can pin \`"libretranslate"\` or \`"llm"\`. With no provider available the translation is stored as \`failed\` and nothing is silently lost.
- **Source of truth:** \`messages.content\` is ALWAYS the text that travelled the channel. The team-language version is \`messages.translatedText\`; status and provenance are in \`messages.metadata.translation\` (no message text there).
- **Inbound:** the customer's message keeps its original \`content\`; the translation is written once, asynchronously (\`status\` goes \`pending\` → \`done\` / \`failed\` / \`skipped\`). A message in the team language is stored as \`skipped\` only in conversations that already have a foreign language (or a candidate); in a conversation without one nothing is written.
- **Outbound:** a message typed in the team language is translated BEFORE dispatch: \`content\` becomes the translated text that is sent, \`translatedText\` keeps what the human typed. A failed outbound translation is never sent on its own; a human retries or sends it untranslated (audited). A text longer than 4000 characters that would need translation is held the same way (\`status: "failed"\`, \`reason: "long_text"\`).
- **Language of a conversation:** outbound target resolved in this order: a manual override of the conversation, the conversation's auto-detected \`conversations.translation.lang\`, \`contacts.preferredLanguage\`, then the last detected inbound (the phone dial code is only a hint, never applied on its own). Detection is sticky: one short message does not flip it, and the first language is fixed only with evidence (two consecutive messages in the same language, a strong detection on a long text, or agreement with \`contacts.preferredLanguage\`/the dial code).
- **Outbound mode (in-app only):** \`settings.translation.outboundMode\` (\`direct\` | \`quick_review\` — the default when absent — | \`strict_review\`) only changes the app composer (live preview before sending). REST/MCP sends are always translated by the server before dispatch, whatever the mode.
- **Not translated:** internal notes, WhatsApp group rooms, campaign sends.
- **Built-in attendant:** with \`agentProfile.language: "auto"\` it answers in the lead's language; the team sees a display translation (\`role: "display"\`).
- **API:** \`POST /conversations/send\` and MCP \`crm_send_message\` accept \`language\` (\`"auto"\` | \`"off"\` | code; anything else → 400). \`"off"\` in a conversation with a foreign language is audited. Webhooks \`message.received\`/\`message.sent\` carry no message text and are unchanged.
- **Language codes:** BCP-47 short codes: \`pt-BR\`, \`pt-PT\`, \`es\`, \`en\`, \`fr\`, \`it\`, \`de\`, \`nl\`, \`ja\`, \`zh\`, \`ar\`, \`ru\`, \`ko\`, \`tr\`, \`pl\`, \`hi\`. Region is ignored when deciding "same language".

---

## Built-in AI (Copilot & Attendant)

Two native AI products, opt-in per organization (\`aiConfig.enabled\` defaults to false; activation requires an LGPD acknowledgment). They are configured in-app (Settings → IA) and are NOT exposed through the public REST API. External AI agents via API key/MCP are a separate, unrelated mechanism.

### Copilot (in-app assistant)
- Authenticated SSE chat (\`POST /api/copilot/stream\`, Convex JWT). Acts AS the logged-in user: every tool call runs under that user's RBAC permissions and is audited with \`via: "copilot"\`.
- Read and write tools over the CRM; destructive actions (e.g. delete lead) require a two-phase pending-action confirmed by the same human.
- Can be toggled independently per organization (\`copilotEnabled\`).

### Attendant (WhatsApp virtual attendant)
- Replies to customer conversations on WhatsApp. Default mode \`suggest\`: generates an internal draft reviewed in the inbox (send/edit/discard). \`autopilot\` (sends without review) is server-gated behind acceptance metrics: 10+ reviewed suggestions with 60%+ acceptance.
- Channel eligibility: official Meta channels always; bridge channels ONLY after an explicit organization-level ban-risk acceptance, revocable at any time (revocation aborts in-flight generations).
- Safety: record-scoped tools (only the triggering conversation/lead/contact), static tool registry with denylist, untrusted-data envelope around CRM content, LGPD disclosure on first reply, deterministic pre-LLM handoff keywords ("humano"), reply caps per conversation/hour, monthly conversation budget.
- Pipeline rules per attendant (\`pipelineConfig\`): initial board/stage for new inbound leads, deterministic stage advance when BANT qualification reaches a threshold, natural-language funnel rules injected into the prompt, and an \`allowMoveStages\` switch enforced server-side.
- Audited runs in \`agentRuns\` (tokens/cost/tools — no transcripts/PII). Human-initiated runs are flagged \`humanInitiated\`.
- Translation (v0.80) is a third AI-routed product (\`translation\`) used only as the fallback engine of the optional translation module; still not exposed over REST.

### Coaching loop (app UI only — no REST/MCP surface)
- On a pending draft, a human can add a plain-language instruction ("shorter", "warmer", "offer an alternative") and regenerate it. The superseded draft becomes \`revised\` and is chained to the new one; \`revised\` drafts are excluded from the acceptance metrics that gate autopilot.
- A human can also ask the attendant for a draft from scratch (with an optional instruction), or hand a conversation back to the AI — which unpauses it, reassigns it to the attendant, and cancels any pending handoff.
- Coach-initiated turns ALWAYS produce a draft for review, even in organizations running autopilot.

### AI enums
- Attendant mode: \`suggest\` | \`autopilot\` | \`classify\` (only classifies: qualification, temperature, stage; never replies)
- AI draft status (message metadata): \`pending\` | \`sent\` | \`sent_edited\` | \`discarded\` | \`revised\`
- Provider mode: \`platform\` | \`byo\`

---

## Enum Reference

### Priority
\`low\` | \`medium\` | \`high\` | \`urgent\`

### Temperature
\`cold\` | \`warm\` | \`hot\`

### Conversation Status
\`new\` | \`active\` | \`waiting\` | \`closed\`

### Translation Status (v0.80)
\`pending\` | \`done\` | \`failed\` | \`skipped\`

### Translation Role (v0.80)
\`inbound\` | \`outbound\` | \`display\`

### Translation Mode (conversation, v0.80)
\`auto\` | \`manual\` | \`off\`

### Language Codes (v0.80)
\`pt-BR\`, \`pt-PT\`, \`es\`, \`en\`, \`fr\`, \`it\`, \`de\`, \`nl\`, \`ja\`, \`zh\`, \`ar\`, \`ru\`, \`ko\`, \`tr\`, \`pl\`, \`hi\`

### Conversation Channel
\`whatsapp\` | \`telegram\` | \`email\` | \`webchat\` | \`internal\`

### Message Direction
\`inbound\` | \`outbound\` | \`internal\`

### Message Content Type
\`text\` | \`image\` | \`file\` | \`audio\`

### Sender Type
\`contact\` | \`human\` | \`ai\`

### Handoff Status
\`pending\` | \`accepted\` | \`rejected\` | \`canceled\`

### Team Member Role
\`admin\` | \`manager\` | \`agent\` | \`ai\`

### Team Member Type
\`human\` | \`ai\`

### Team Member Status
\`active\` | \`inactive\` | \`busy\`

### Permission Category
\`leads\` | \`contacts\` | \`inbox\` | \`tasks\` | \`reports\` | \`team\` | \`settings\` | \`auditLogs\` | \`apiKeys\`

### Lead Source Type
\`website\` | \`social\` | \`email\` | \`phone\` | \`referral\` | \`api\` | \`other\`

### Custom Field Type
\`text\` | \`number\` | \`boolean\` | \`date\` | \`select\` | \`multiselect\`

### Task Type
\`task\` | \`reminder\`

### Task Status
\`pending\` | \`in_progress\` | \`completed\` | \`cancelled\`

### Task Activity Type
\`todo\` | \`call\` | \`email\` | \`follow_up\` | \`meeting\` | \`research\`

### Recurrence Pattern
\`daily\` | \`weekly\` | \`biweekly\` | \`monthly\`

### Activity Type
\`note\` | \`call\` | \`email_sent\` | \`stage_change\` | \`assignment\` | \`handoff\` | \`qualification_update\` | \`created\` | \`message_sent\` | \`event_created\` | \`event_completed\` | \`appointment_booked\` | \`appointment_changed\` | \`appointment_completed\`

### Calendar Event Type
\`call\` | \`meeting\` | \`follow_up\` | \`demo\` | \`task\` | \`reminder\` | \`other\`

### Calendar Event Status
\`scheduled\` | \`completed\` | \`cancelled\`

### Audit Log Action
\`create\` | \`update\` | \`delete\` | \`move\` | \`assign\` | \`handoff\`

### Audit Log Severity
\`low\` | \`medium\` | \`high\` | \`critical\`

### File Type
\`message_attachment\` | \`contact_photo\` | \`member_avatar\` | \`lead_document\` | \`import_file\` | \`other\`

### Lead Document Category
\`contract\` | \`proposal\` | \`invoice\` | \`other\`

### Export Job Status
\`queued\` | \`running\` | \`completed\` | \`failed\` | \`expired\`

### Export Scope
\`entity\` | \`full_backup\`

### Import Job Status
\`mapping\` | \`previewing\` | \`preview_ready\` | \`running\` | \`completed\` | \`completed_with_errors\` | \`failed\` | \`rolling_back\` | \`rolled_back\` | \`canceled\`

### Import Duplicate Strategy
\`skip\` | \`update\` | \`create\`
`;
