<p align="center">
  <img src="public/pwa-512x512.png" alt="HNBCRM" width="120" />
</p>

<h1 align="center">HNBCRM</h1>

<p align="center">
  <strong>Open-source CRM (MIT) with WhatsApp, a sales funnel and handoffs, where AI agents work on the same team as people.</strong>
</p>

<p align="center">
  <a href="https://github.com/ericmil87/hnbcrm/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/ericmil87/hnbcrm/actions/workflows/ci.yml/badge.svg" /></a>
  <img alt="Version" src="https://img.shields.io/github/package-json/v/ericmil87/hnbcrm?label=version" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-green" />
  <img alt="127 tools over MCP" src="https://img.shields.io/badge/MCP%20tools-127-blue" />
</p>

<p align="center">
  <a href="README.pt-BR.md">Português</a> · <a href="https://hnbcrm.com">hnbcrm.com</a> · <a href="https://hnbcrm.com/manifesto">Manifesto</a> · <a href="https://hnbcrm.com/llms.txt">llms.txt</a>
</p>

---

HNBCRM (Humans & Bots CRM) is an open-source, multi-tenant CRM for teams that mix people and AI agents, built around WhatsApp. Leads, conversations and handoffs live in one pipeline and one inbox, in real time. A number connects through our own bridge (QR code) or the official Meta Cloud API. **Not through Evolution API (yet).**

An AI agent — the built-in attendant, or one you bring through the REST API or the MCP server — comes in through the same permissioned door as a team member: a name, a role, scoped permissions and an audit trail. Acts that only a person can confirm (resuming a campaign, releasing a number that asked not to be contacted) are refused to agent keys.

**Try it:** [hnbcrm.com](https://hnbcrm.com) (30-day trial; what each plan includes is on [hnbcrm.com/precos](https://hnbcrm.com/precos)), or run it yourself from this repository: [self-hosting guide](docs/SELF-HOSTING.md) (a proof of concept run locally; read its "Tested × not tested" section).

**Who it is for:** people who build and deploy agents for customer service and sales (agencies, freelancers, implementers), and the small businesses they serve. The interface is in Portuguese, Spanish and English; WhatsApp is the main channel.

<p align="center">
  <img src="public/screenshots/funil-wide.png" alt="Sales funnel (kanban) in HNBCRM, with fictional leads" width="49%" />
  <img src="public/screenshots/atendimento-wide.png" alt="Inbox in HNBCRM: the AI attendant answering a customer, with fictional data" width="49%" />
</p>

## Features

- **People and AI on one team** — Human members and AI members (the built-in attendant, or agents you bring) share the same pipeline, inbox and permission model. An AI member has a name, a role, scoped permissions and an audit trail
- **AI Copilot** — In-app assistant (opt-in per org) that reads and edits the CRM as the logged-in user (their RBAC), with streaming chat, tool use, and two-phase confirmation for destructive actions, and a floating button you can drag (and that remembers its position) so it never covers the composer
- **AI WhatsApp Attendant** — Virtual attendant that drafts replies to customers (suggest mode with human review by default; autopilot gated behind acceptance metrics), with per-record scoping, LGPD disclosure, deterministic human-handoff keywords, configurable pipeline rules and an anti-bot guardrail (stops replying to auto-responders, newsletters or other AI assistants, opens a handoff for a human to verify and tags the lead — on by default)
- **Anti-ban Send Queue** — Two-level pacing per conversation (Meta pair rate) and per phone number, humanized typing simulation on unofficial channels, official 4^X retry backoff, and automatic channel freeze on quality flags
- **Visual Pipeline** — Kanban boards with drag-and-drop, customizable stages, and deal aging indicators
- **Unified Inbox** — Multi-channel conversations with internal notes, reactions, replies/forwarding, emoji picker, full-text message search (including voice transcripts), quick replies (`/` shortcuts), scheduled messages with live countdown, labels & archiving with bulk actions, starting a conversation from the inbox (new or existing contact; the lead is reused or created in the chosen pipeline; the number is verified against WhatsApp on the unofficial gateway; explicit acknowledgement for opted-out numbers) and permanent lead deletion from the conversation menu
- **WhatsApp Channel** — Official Cloud API (24h window, templates) or self-hosted gateway (QR pairing), with media, voice notes, delivery/read ticks, typing presence both ways, and a channel health panel. Messages typed in the phone's own WhatsApp app are captured too, so the inbox matches the real conversation. A number can be active in only one account: pairing it elsewhere unlinks the previous device automatically, with a warning. Phone numbers are international: each organization sets a default country (Settings → Organization profile) applied to numbers typed without a country code, while `+`/`00` numbers keep their own country rules
- **WhatsApp Groups** (self-hosted gateway only) — Follow group rooms opt-in per group (members never become contacts/leads automatically), with AI mention/keyword replies, scheduled posts, and campaign audiences. Media downloads follow a per-type policy (image/audio/video/document: always, only when directed at us — the default — or never), set per number with per-group overrides; anything skipped stays downloadable on demand for 14 days instead of failing
- **Automatic Translation** (optional per org) — Inbound messages in another language get a translation in the team's language and replies can leave in the customer's language; self-hosted LibreTranslate first (setup: `docs/LIBRETRANSLATE-SETUP.md`), the organization's LLM route as fallback; a live preview in the composer with three review modes (quick review by default, send direct, review before sending); `content` always stays the wire text (`translatedText` / `metadata.translation` carry the rest)
- **Voice Transcription** — Self-hosted Whisper service transcribes voice notes locally (opt-in per org, no paid API), transcripts are searchable
- **Smart Handoffs** — Transfer leads between humans and AI with full conversation history
- **Contact Enrichment** — 20+ fields with social profiles, company data, and custom fields
- **Data Export/Import** — Per-entity CSV exports (denormalized columns + custom fields, BOM, formula-injection safe) and versioned full-org JSON backup (secrets always stripped, LGPD art. 18 portability); CSV import wizard for contacts and leads with PT-BR/EN header mapping suggestions, dry-run preview, duplicate strategies, and one-click rollback
- **REST API** — Full CRUD at `/api/v1/` with API key authentication, per-route RBAC enforcement (mirrors in-app permissions, fail-closed 403), 300 req/min rate limit per key, and HMAC webhooks
- **MCP Server** — AI agents connect via Model Context Protocol with 127 tools (the newest one, `crm_get_team_report`, ships in the next published package version) for full CRM access (leads, inbox, pipeline, tasks, calendar, scheduling, files, WhatsApp campaigns, WhatsApp groups, catalog); listed in the official MCP Registry manifest (`mcp-server/server.json`)
- **Agent Skills** — Open skill package (AgentSkills.io standard) with workflows, data model, and setup guides
- **Multi-tenant** — Organization-level isolation with role-based access (Admin, Manager, Agent, AI)
- **Real-time** — Powered by Convex for instant updates across all connected clients
- **Task Manager** — Projects with customizable kanban columns, colored labels, multiple assignees (human or AI), real subtasks with progress, informational dependencies, early + due-date reminders, @mentions, in-app notification bell, and saved filters
- **Calendar** — Day/week/month views with drag-to-reschedule and task integration
- **@Mentions** — Tag team members in internal notes with autocomplete
- **File Storage** — Message attachments, contact photos, lead documents with quota management
- **Embeddable Forms** — WYSIWYG form builder with public URLs, CRM field mapping, spam protection, and embed codes

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | [React 19](https://react.dev) + [TypeScript](https://typescriptlang.org) + [Vite](https://vite.dev) |
| Styling | [TailwindCSS](https://tailwindcss.com) (dark theme, mobile-first) |
| Routing | [react-router v7](https://reactrouter.com) |
| Backend | [Convex](https://convex.dev) (real-time queries, mutations, actions, HTTP endpoints) |
| Auth | [@convex-dev/auth](https://auth.convex.dev) (email + password; no anonymous accounts) |
| Drag & Drop | [@dnd-kit](https://dndkit.com) |
| Icons | [Lucide React](https://lucide.dev) |

## Quick Start (development)

**Prerequisites:** Node.js 24 (see `.nvmrc`) and npm.

```bash
git clone https://github.com/ericmil87/hnbcrm.git
cd hnbcrm
nvm use                        # Node 24
npm ci
npm ci --prefix mcp-server     # the tests and type checks import mcp-server/src
```

You do not need a Convex deployment to run the type checks or a single test file: `npx tsc -p convex` and `npx vitest run <file>` work on a clone. To run the whole app, `npm run dev` starts Vite and a Convex **development** deployment; sign-in needs the Convex Auth keys (`JWT_PRIVATE_KEY`, `JWKS`, `SITE_URL`) set on that deployment (see [docs/architecture/backend-core.md](docs/architecture/backend-core.md)). We do not have a tested step-by-step for that part yet.

To populate the development database with sample data, run the internal mutation from the CLI: `npx convex run seed:seedMockData '{"organizationId":"<id>"}'` (it is an `internalMutation` on purpose and can never be called from a client).

## Development

| Command | Description |
|---------|-------------|
| `npm run dev` | Start frontend (Vite) + backend (Convex) in parallel |
| `npm run dev:frontend` | Start only the Vite dev server |
| `npm run dev:backend` | Start only the Convex dev server |
| `npm run build` | Production build (Vite) |
| `npm run test` | Test suite (vitest + convex-test; about 21,000 tests, several minutes). While developing run only the files you touched: `npx vitest run path/to/file.test.ts` |
| `npm run lint` | Full check **for maintainers**: 3× `tsc` + `convex dev --once` (pushes to your Convex **dev** deployment) + Vite build. Without a deployment, run only the type checks: `npx tsc -p convex && npx tsc -p tsconfig.app.json && npx tsc -p tsconfig.node.json` |

## Project Structure

```
src/
  components/       UI components (pages, layout, ui primitives)
  pages/            Public pages (DevelopersPage)
  lib/              Utilities (routes, mentions, cn())
convex/
  schema.ts         All table definitions and indexes
  router.ts         REST API endpoints (/api/v1/*)
  leads.ts          Lead CRUD, stage moves, assignment
  calendar.ts       Calendar events (time-ranged) CRUD
  contacts.ts       Contact CRUD with enrichment
  conversations.ts  Multi-channel messaging, labels, message search
  whatsapp.ts       WhatsApp ingress + outbound dispatch (Cloud API / bridge)
  transcription.ts  Voice-note transcription (self-hosted Whisper)
  quickReplies.ts   Quick replies ("/" shortcuts in the composer)
  scheduledMessages.ts  Scheduled message delivery
  handoffs.ts       AI-to-human handoff workflow
  attendant.ts      AI WhatsApp attendant (queue, eligibility, transactional commits)
  copilot.ts        AI copilot tools + threads (SSE streaming in copilotHttp.ts)
  aiSettings.ts     Org AI config: activation + LGPD ack, toggles, models, budget
  lib/llm/          Provider-agnostic LLM layer (OpenAI-compatible, ZDR registry)
  lib/whatsappDispatch.ts  Two-level anti-burst send pacing + humanized typing
  llmsTxt.ts        /llms.txt endpoint content
  seed.ts           Development seed data
mcp-server/         MCP server package (hnbcrm-mcp)
docs/architecture/  Decisions, measured gotchas and version history per area (index: README.md)
.claude/rules/      Path-scoped rules for Claude Code (Convex, backend invariants, bridge, AI, frontend, tests)
.claude/agents/     Project subagents (frontend-specialist, convex-backend, reviewer)
.claude/skills/     Skills: hnbcrm (operate the CRM via MCP), convex-ops, release, review-checklist
scripts/claude/     Hook scripts and the docs no-loss guard
public/             Logo assets
```

### Working with Claude Code

The repository is set up so that each coding agent only loads the context it needs. See [docs/WORKING-WITH-CLAUDE-CODE.md](docs/WORKING-WITH-CLAUDE-CODE.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## API & Integrations

**REST API** — RESTful endpoints at `/api/v1/` authenticated via `X-API-Key` header. Covers leads, contacts, conversations, handoffs, tasks, calendar, boards, team members, and data export/import. Every route enforces the RBAC permission of the key's member (fail-closed, 403), rate-limited at 300 req/min per key. Route → permission table at `/llms-full.txt`; OpenAPI spec at `/api/v1/openapi.json`. See `convex/router.ts` for the source of truth.

**MCP Server** — The `mcp-server/` directory contains an MCP server (`hnbcrm-mcp`) with 127 tools, 5 resources and 3 prompts (the npm package gets the 127th in its next version) for AI agent integration. See [mcp-server/README.md](mcp-server/README.md) for setup.

**Agent Skills** — The `.claude/skills/hnbcrm/` directory contains a portable Agent Skill following the [AgentSkills.io](https://agentskills.io) open standard. Includes workflows, data model reference, API mapping, and platform setup guides. Copy the skill into any compatible agent workspace — [Hermes Agent](https://github.com/NousResearch/hermes-agent) (`~/.hermes/skills/`), Claude Code, Cursor, OpenClaw, and more.

**Webhooks** — HMAC-SHA256 signed webhook events for lead, conversation, and handoff state changes.

**llms.txt** — AI-readable documentation at [hnbcrm.com/llms.txt](https://hnbcrm.com/llms.txt) (summary) and [hnbcrm.com/llms-full.txt](https://hnbcrm.com/llms-full.txt) (full reference) for LLM-powered tools and agents; the OpenAPI spec is also at [hnbcrm.com/openapi.json](https://hnbcrm.com/openapi.json). `vercel.json` proxies these paths to the production backend, which generates them.

## For people who build agents

You do not have to use the built-in attendant. Any agent that speaks MCP or HTTP can work inside an HNBCRM organization:

- **MCP:** `npx hnbcrm-mcp` — 127 tools, 5 resources, 3 prompts (the 127th, `crm_get_team_report`, comes with the next published version) ([setup](mcp-server/README.md)). Listed in the official MCP Registry as `io.github.ericmil87/hnbcrm`. Set `HNBCRM_API_URL` to your deployment's **`.convex.site`** URL (`.convex.cloud` returns 404).
- **REST:** `/api/v1/*` with an `X-API-Key`; OpenAPI at [hnbcrm.com/openapi.json](https://hnbcrm.com/openapi.json); the full reference an LLM can read at [hnbcrm.com/llms-full.txt](https://hnbcrm.com/llms-full.txt).
- **Agent Skill:** [`.claude/skills/hnbcrm/`](.claude/skills/hnbcrm/SKILL.md), a portable skill (AgentSkills.io) that teaches an agent the workflows.
- **Who am I?** `crm_whoami` / `GET /api/v1/me` tells the agent its member, permissions and whether its key acts as `agent` or `person`.
- **Channels:** a WhatsApp number connects through our bridge (QR) or the official Meta Cloud API. An agent key cannot register an inbound WhatsApp, Instagram or Messenger message (`403` on `/conversations/receive`), and the `message.received` webhook does not carry the text: fetch the message by REST.
- **Refusals are machine-readable:** the guards answer with a `code` (for example `human_ack_required`), and the MCP tools add a `nextStep` for the common ones.

## Email Setup (Resend)

HNBCRM uses [@convex-dev/resend](https://github.com/get-convex/convex-resend) for transactional email delivery. The system sends notifications for team invites, handoff requests, task assignments, lead assignments, overdue reminders, and daily digests.

### Domain Configuration

Since the primary domain (`hnbcrm.com`) uses Gmail for sending/receiving, Resend is configured on a **subdomain** (`mail.hnbcrm.com`) to avoid MX/SPF conflicts.

**Steps:**

1. **Resend Dashboard** → Domains → Add Domain → `mail.hnbcrm.com`
2. **Cloudflare DNS** — Add the records Resend provides:
   - 3x CNAME records for DKIM (e.g., `resend._domainkey.mail.hnbcrm.com`)
   - 1x TXT record for SPF on `mail.hnbcrm.com`
   - 1x TXT record for DMARC (if not already on root domain)
3. **Verify** in Resend dashboard (near-instant with Cloudflare)

### Environment Variables

```bash
npx convex env set RESEND_API_KEY re_xxxxx
npx convex env set APP_URL https://app.hnbcrm.com.br
npx convex env set RESEND_FROM_EMAIL "HNBCRM <noreply@mail.hnbcrm.com>"
npx convex env set RESEND_WEBHOOK_SECRET whsec_xxxxx   # after webhook setup
```

### Webhook Setup

1. In the Resend dashboard, create a webhook pointing to:
   `https://<your-convex-deployment>.convex.site/api/v1/webhooks/resend`
2. Enable all `email.*` events
3. Copy the signing secret to `RESEND_WEBHOOK_SECRET`

### Test Mode

By default, `@convex-dev/resend` runs in **test mode** — only Resend test addresses receive emails. To enable production sending, update `convex/email.ts`:

```typescript
export const resend: Resend = new Resend(components.resend, {
  testMode: false,  // Enable real email delivery
  onEmailEvent: internal.email.handleEmailEvent,
});
```

### Architecture

- **Central dispatch**: `convex/email.ts` → `internal.email.dispatchNotification`
- **Templates**: `convex/emailTemplates.ts` (8 PT-BR templates, dark theme)
- **Preferences**: `notificationPreferences` table (opt-out model)
- **Daily digest**: Cron at 08:00 BRT via `convex/crons.ts`

## Deploy

The backend runs on [Convex Cloud](https://convex.dev) — no infrastructure to manage. The frontend is a static SPA that can be deployed anywhere.

### Vercel (recommended)

1. Import the repo on [vercel.com/new](https://vercel.com/new)
2. Set the environment variable:

   | Variable | Value |
   |----------|-------|
   | `VITE_CONVEX_URL` | Your Convex deployment URL (e.g. `https://your-app.convex.cloud`) |
   | `VITE_COMMUNITY_URL` | Optional: `https://` invite link of your community group, shown on the landing (unset = hidden) |
   | `VITE_POSTHOG_KEY` | Optional: PostHog project token (analytics; unset = fully off, no banner). `VITE_POSTHOG_DEV=true` enables it in `vite` dev |

3. Deploy — Vercel auto-detects Vite, uses `npm run build`, outputs from `dist/`

The included `vercel.json` handles SPA routing (all paths fallback to `index.html`).

### Convex Production

Dev and prod are separate Convex deployments. Backend goes to production either automatically (Vercel runs
`npx convex deploy --cmd 'npm run build' --cmd-url-env-var-name VITE_CONVEX_URL` on every push to `main`, with
`CONVEX_DEPLOY_KEY` set only for the Production environment) or manually:

```bash
npm run deploy:prod   # reads the prod deploy key from convex-prod-key.env.local (gitignored)
```

Local `npx convex dev` always targets the dev deployment. See `docs/OPS-SEPARAR-DEV-PROD.md` for the runbook.

See [Convex Hosting & Deployment](https://docs.convex.dev/production/) for details.

## Language

The app, the public site and most e-mails are available in Portuguese (BR, the source language), Spanish and English; the platform admin area, the public form pages and a few e-mails sent before we know your language (such as invitations) are Portuguese only. Identifiers and this README are in English; most of `docs/`, most code comments and the [CHANGELOG.md](CHANGELOG.md) are in Portuguese. Contributions in either language are fine. Translations by a native speaker are welcome.

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## License

[MIT](LICENSE). How the project is run and what it commits to keep free is in [GOVERNANCE.md](GOVERNANCE.md); use of the name and logo is in [TRADEMARK.md](TRADEMARK.md).

## Acknowledgments

Built with [Convex](https://convex.dev), [Lucide](https://lucide.dev), [@dnd-kit](https://dndkit.com), and [Sonner](https://sonner.emilkowal.dev).
