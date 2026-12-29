# Self-hosting HNBCRM on your own server

[Português](SELF-HOSTING.pt-BR.md)

HNBCRM is developed against Convex Cloud (backend) and Vercel (frontend). This guide runs the same code on one server you control: the open-source Convex backend in Docker, the static frontend, and Caddy in front of both.

**Status: proof of concept.** On 2026-12-28 the path below was run end to end on one Linux machine with Docker, over plain HTTP on local addresses: backend up, functions deployed, frontend built and served, an account and an organization created, the main screen loaded. It has **not** been run on a real VPS with real domains and TLS, and no integration (e-mail, WhatsApp, AI) was exercised. Read [Tested × not tested](#tested--not-tested) before you depend on it. Nobody runs HNBCRM this way in production that we know of.

## What you get

| Piece | What it is | Where it runs |
|---|---|---|
| Convex backend | Database, functions, scheduler, crons, file storage | Container `backend` (ports 3210 and 3211, loopback only) |
| Convex dashboard | Data browser, logs, env vars | Container `dashboard` (port 6791, loopback only) |
| Frontend | Static files from `npm run build` | Served by Caddy from `dist/` |
| Caddy | TLS certificates and reverse proxy | Container `caddy` (ports 80 and 443) |

Files: [`docker/selfhost/docker-compose.yml`](../docker/selfhost/docker-compose.yml), [`docker/selfhost/Caddyfile`](../docker/selfhost/Caddyfile), [`docker/selfhost/.env.selfhost.example`](../docker/selfhost/.env.selfhost.example), [`docker/selfhost/generate-auth-keys.mjs`](../docker/selfhost/generate-auth-keys.mjs).

## Requirements

- A Linux server with Docker Engine and the Compose plugin. Install Docker from Docker's own packages, **not the snap**: the PoC machine had the snap build and hit two problems with it (see [Troubleshooting](#troubleshooting)).
- Three DNS names pointing to the server, for example `crm.example.com` (app), `api.crm.example.com` (Convex API) and `site.crm.example.com` (Convex HTTP actions: REST API, webhooks, auth). Ports 80 and 443 open.
- Node.js and npm on the machine that deploys functions and builds the frontend (it can be the server or your laptop). The repository pins Node 24 in `.nvmrc`; the PoC used Node 22.15 and it worked.
- This repository checked out, with `npm ci` done.

### Server size

Measured in the PoC (one account, one organization, no traffic):

| What | Memory | Time |
|---|---|---|
| `backend` container, after deploy and use | about 480 MiB | starts in about 6 s |
| `dashboard` container | 85 to 340 MiB | |
| `caddy` container | 20 to 40 MiB | |
| `npx convex deploy` (CLI process, typecheck off) | 680 MiB peak | 67 s on an empty database |
| `npm run build` | 2.8 GiB peak | 56 s |
| Docker images | about 1.1 GB on disk | |
| Data volume after the PoC | 86 MB | |

These are numbers from an idle install on a 12-thread desktop, not a sizing study. A reasonable reading: 2 vCPU and 4 GB of RAM if you build the frontend on the server; 2 GB may be enough if you build elsewhere and copy `dist/`, but that was not tried. How memory and disk grow with real conversations, media and AI runs was not measured.

## 1. Start the stack

```bash
git clone https://github.com/ericmil87/hnbcrm.git
cd hnbcrm
npm ci

cp docker/selfhost/.env.selfhost.example docker/selfhost/.env.selfhost
# edit docker/selfhost/.env.selfhost: the three addresses, the two origins and
# INSTANCE_SECRET (openssl rand -hex 32)

mkdir -p dist   # Caddy mounts this folder; the build fills it in step 5
cd docker/selfhost
docker compose --env-file .env.selfhost up -d
docker compose --env-file .env.selfhost ps
```

`.env.selfhost` holds `INSTANCE_SECRET`. The admin key derives from it, so treat the file as a secret (`chmod 600`) and keep a copy: with the secret and the data volume you can rebuild the server. It is covered by the repository's `.gitignore` (`.env.*`).

What the addresses mean:

| Variable | Example | Used by |
|---|---|---|
| `APP_ADDRESS` | `crm.example.com` | Caddy site of the frontend |
| `API_ADDRESS` | `api.crm.example.com` | Caddy site of the Convex API (proxied to port 3210) |
| `SITE_ADDRESS` | `site.crm.example.com` | Caddy site of the HTTP actions (proxied to port 3211) |
| `CONVEX_CLOUD_ORIGIN` | `https://api.crm.example.com` | The backend: becomes `CONVEX_CLOUD_URL` inside functions and the host of file URLs |
| `CONVEX_SITE_ORIGIN` | `https://site.crm.example.com` | The backend: becomes `CONVEX_SITE_URL` inside functions, the JWT issuer and the base of every webhook URL |

The backend validates logins by fetching `<CONVEX_SITE_ORIGIN>/.well-known/openid-configuration` and `/.well-known/jwks.json` **from inside its container**. The name must resolve and connect from there too, not only from your browser. With public DNS names this normally just works; behind NAT without hairpin routing it will not.

Check:

```bash
curl https://api.crm.example.com/version      # any 200 answer means the API is reachable
```

## 2. Admin key and CLI target

```bash
docker compose --env-file .env.selfhost exec backend ./generate_admin_key.sh
```

Put the URL and the key in a file **outside the repository**, for example `~/hnbcrm-selfhost-cli.env`. The key contains a `|`, so quote it:

```bash
CONVEX_SELF_HOSTED_URL='https://api.crm.example.com'
CONVEX_SELF_HOSTED_ADMIN_KEY='<the admin key>'
```

Load it in the shell where you run the Convex CLI, from the repository root:

```bash
set -a; . ~/hnbcrm-selfhost-cli.env; set +a
npx convex env list        # must answer from YOUR server ("No environment variables set." the first time)
```

The CLI in this repository (convex 1.31.2) picks the self-hosted deployment when both variables are set. Two things to keep straight:

- If the checkout also has a `.env.local` with `CONVEX_DEPLOYMENT` (a Convex Cloud project), the CLI refuses to run with both set (according to its source; not exercised in the PoC). Use a clean checkout for self-hosting.
- Without those two variables, `npx convex deploy` targets a Convex Cloud project. Check `npx convex env list` first when in doubt.

## 3. Auth keys and backend environment variables

Sign-in uses `@convex-dev/auth`, which needs a signing key pair and the address of the frontend. Its setup wizard does not support self-hosted deployments, so the keys are generated by a script that follows the library's manual setup:

```bash
node docker/selfhost/generate-auth-keys.mjs ~/hnbcrm-keys
npx convex env set JWT_PRIVATE_KEY < ~/hnbcrm-keys/jwt_private_key
npx convex env set JWKS < ~/hnbcrm-keys/jwks.json
npx convex env set SITE_URL https://crm.example.com
```

Keep `~/hnbcrm-keys` backed up and private. Replacing the keys signs everybody out.

Those three are all the PoC set. The rest of the table is what the code reads; "not tested" means exactly that.

### Required

| Variable | What it does |
|---|---|
| `JWT_PRIVATE_KEY`, `JWKS` | Sign and verify session tokens. `JWT_PRIVATE_KEY` is also the secret behind the 6-digit e-mail codes |
| `SITE_URL` | Address of the frontend, used by the auth library for redirects |

`CONVEX_SITE_URL` and `CONVEX_CLOUD_URL` are provided by the backend from the origins in `.env.selfhost`; do not set them with `convex env set`.

### Needed as soon as you go past the first login (not tested in the PoC)

| Variable | What it does | Without it |
|---|---|---|
| `APP_URL` | Base of every link in e-mails and notifications | Links point to `https://hnbcrm.com` |
| `RESEND_API_KEY` | Outbound e-mail through Resend (invites, password reset, verification codes, notifications) | No e-mail leaves. Password reset and e-mail verification cannot complete |
| `RESEND_FROM_EMAIL` | Sender, on a domain you verified at Resend | Default is `HNBCRM <noreply@mail.hnbcrm.com>`, which your Resend account cannot send from |
| `RESEND_WEBHOOK_SECRET` | Validates Resend delivery events at `/api/v1/webhooks/resend` | Delivery status is not recorded |
| `CHANNEL_ENCRYPTION_KEY` | Encrypts channel and provider secrets at rest (`openssl rand -base64 32`) | Saving a channel or an organization's own LLM key fails. Losing the key makes stored secrets unreadable |
| `PLATFORM_ADMIN_EMAILS` | Who can open `/admin` (comma-separated). The account must also confirm its e-mail with a code, so it needs working e-mail | Nobody is a platform admin |
| `ALLOWED_ORIGIN` | `Access-Control-Allow-Origin` of the REST API and the streaming endpoints | `*` |

### Optional, by feature (none tested in the PoC)

| Feature | Variables |
|---|---|
| WhatsApp bridge (wuzapi) | `WA_BRIDGE_HMAC_SECRET` (validates `POST /webhooks/bridge`), `WA_BRIDGE_DEFAULT_URL` + `WA_BRIDGE_ADMIN_TOKEN` (a default gateway offered in the channel form) |
| Meta (Instagram, Messenger, WhatsApp Cloud sign-in) | `META_MESSAGING_APP_ID`, `META_MESSAGING_APP_SECRET`, `META_MESSAGING_LOGIN_CONFIG_ID`, `META_MESSAGING_WEBHOOK_VERIFY_TOKEN` |
| AI (copilot, attendant) | `OPENCODE_GO_API` (default provider), `OPENROUTER_API_KEY` (fallback, and voice), `LLM_PLATFORM_ORDER` (route order), `OPENROUTER_MANAGEMENT_KEY`, `OPENROUTER_LOW_BALANCE_USD` |
| Voice transcription | `WHISPER_SERVICE_URL`, `WHISPER_SERVICE_TOKEN`, `WHISPER_LOCAL_RTF`, `GROQ_API_KEY`, `GROQ_CUSTOMER_AUDIO`, `GROQ_LONG_AUDIO_SECONDS` |
| Translation | `LIBRETRANSLATE_URL`, `LIBRETRANSLATE_API_KEY` (see `docs/LIBRETRANSLATE-SETUP.md`) |
| Telegram copilot | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` |
| Web push | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` |
| Billing (Asaas, Brazil) | `ASAAS_API_KEY`, `ASAAS_ENV`, `ASAAS_WEBHOOK_TOKEN`, `BILLING_TRIAL_ON_SIGNUP`, `BILLING_CARD_CHECKOUT`, `NOTIFICATION_UNSUB_SECRET` |
| Platform alerts by e-mail | `PLATFORM_ALERT_EMAIL`, `PLATFORM_ALERT_STUCK_OUTBOUND_MIN`, `PLATFORM_ALERT_LLM_ERROR_BURST` |
| Switches | `CRONS_DISABLED=1` (crons do nothing), `RETENTION_DISABLED=1` (no data-retention sweep), `RESEND_TEST_MODE=true` (Resend sandbox: only `@resend.dev` recipients), `MIN_CLIENT_BUILD` (force old frontends to reload) |

The full list of names is `grep -rhoE "process\.env\.[A-Z0-9_]+" convex | sort -u`. Area documents under `docs/architecture/` explain each feature's variables.

### Frontend (build time)

| Variable | What it does |
|---|---|
| `VITE_CONVEX_URL` | **Required.** The Convex API address (`https://api.crm.example.com`) |
| `VITE_SITE_URL` | Canonical address in SEO tags and the sitemap. Default `https://hnbcrm.com` |
| `VITE_I18N_LOCALES` | Extra interface languages, for example `es,en`. Unset = Portuguese only |
| `VITE_SUPPORT_EMAIL`, `VITE_COMMUNITY_URL` | Links in the help menu and the landing page |
| `VITE_POSTHOG_KEY` | PostHog analytics. Unset = no analytics code is loaded and no consent banner is shown |

## 4. Deploy the functions

```bash
set -a; . ~/hnbcrm-selfhost-cli.env; set +a
npx convex env list                           # confirm the target once more
npx convex deploy -y --typecheck disable
```

`--typecheck disable` skips a `tsc` run that takes about 2 GB of RAM; drop the flag on a machine that has it. The first deploy creates about 540 indexes and installs the Resend component. Lines that mention `dashboard.convex.dev` in the CLI output are generic text; nothing is sent there. The deploy may rewrite `convex/_generated/api.d.ts`; `git checkout convex/_generated` afterwards if you want a clean tree.

`sharp` and `unpdf` are declared as external packages in `convex.json`. An action that uses `sharp` ran correctly on the self-hosted backend in the PoC (its container ships Node 24). `unpdf` was not exercised.

## 5. Build and publish the frontend

```bash
VITE_CONVEX_URL=https://api.crm.example.com \
VITE_SITE_URL=https://crm.example.com \
npm run build
```

The output goes to `dist/`, which the `caddy` container mounts (`FRONTEND_DIST` in `.env.selfhost` changes the folder). If you build on another machine, copy the contents of `dist/` into that folder on the server. In the PoC the build existed before Caddy started; rebuilding under a running Caddy was not tried, so run `docker compose --env-file .env.selfhost restart caddy` if it serves old files.

What Caddy does (see the `Caddyfile`):

- `/assets/*`, `/fonts/*`, the service worker and the manifest are served as files; a missing one is a 404.
- Any other path tries the file, then `<path>/index.html` (the prerendered public pages), then `spa-fallback.html` (the app shell).
- `/llms.txt`, `/llms-full.txt` and `/openapi.json` are proxied to the backend.
- On the API host, `/api/v1/forms/*`, `/api/v1/public/*`, `/api/v1/embed.js`, `/api/copilot/*` and `/api/onboarding/*` go to the HTTP-actions port. See [Known gaps in the code](#known-gaps-in-the-code) for why.

`/` is the HNBCRM marketing site as built from this repository (pricing, manifesto, terms). The app itself is at `/entrar` and `/app`.

## 6. First account

Open `https://crm.example.com/entrar`, type an e-mail, create a password, then "Criar organização". That is the whole flow; the PoC did it with a fictitious address and reached the dashboard.

Things to know:

- **Sign-up is open.** Anyone who can reach `/entrar` can create an account and an organization. The PoC found no setting that closes registration; restrict access at the proxy or the network if that matters.
- The e-mail is not verified at sign-up. Password reset, invites and `/admin` need working e-mail.
- Without `BILLING_TRIAL_ON_SIGNUP`, a new organization is created with billing status `legacy`, which the entitlement code treats as ungated (no plan limits). Observed in the PoC database.

## 7. Turning features on

What to configure and where. None of this section was run in the PoC, except the catalog command.

**E-mail (Resend).** Verify a sending domain at Resend, then `npx convex env set` for `RESEND_API_KEY`, `RESEND_FROM_EMAIL` and `APP_URL`. Point a Resend webhook to `https://site.crm.example.com/api/v1/webhooks/resend` and set `RESEND_WEBHOOK_SECRET`. Details: `docs/architecture/email.md`. (The "Test Mode" paragraph in the root README is outdated: real sending is the default, and the sandbox is opt-in through `RESEND_TEST_MODE=true`.)

**WhatsApp through the bridge (wuzapi).** HNBCRM talks to a wuzapi gateway that you run separately; this repository has no compose file for it. Set `CHANNEL_ENCRYPTION_KEY` and `WA_BRIDGE_HMAC_SECRET`, then create the channel in Configurações → Canais. The gateway must post events to `https://site.crm.example.com/webhooks/bridge`. Read `docs/architecture/whatsapp-bridge.md` first.

**WhatsApp Cloud API and other Meta channels.** A Meta app is required. Webhooks: `https://site.crm.example.com/webhooks/whatsapp` and `/webhooks/meta-messaging`. Steps: `docs/META-MESSAGING-SETUP.md`, `docs/architecture/meta-messaging.md`. The channel form shows the webhook address on the wrong host when self-hosted (see known gaps); use the `site.` address.

**AI.** Off by default for every organization. Set a platform key (`OPENCODE_GO_API` and/or `OPENROUTER_API_KEY`) or let each organization save its own key in Configurações → IA (needs `CHANNEL_ENCRYPTION_KEY`). An admin then enables AI in the organization and accepts the data-processing notice. Diagnosis: `npx convex run aiDiagnostics:pingChain '{}'`. Details: `docs/architecture/ai-core.md`.

**Modules that hnbcrm.com releases from the platform side.** The catalog module starts in release mode `selected`: no organization can turn it on until the platform releases it. On your own server, release it for everyone:

```bash
npx convex run opsCatalog:internalSetCatalogReleaseMode '{"mode":"all"}'                   # preview (dryRun)
npx convex run opsCatalog:internalSetCatalogReleaseMode '{"mode":"all","dryRun":false}'    # apply
```

Both commands ran in the PoC (`before: selected`, `after: all`, `applied: true`). After that an organization admin turns the module on in Configurações → Catálogo (that click was not done in the PoC). For one organization only: `opsCatalog:internalSetCatalogReleaseState '{"organizationId":"…","state":"released","dryRun":false}'`. See `docs/architecture/catalog.md`.

**Platform admin (`/admin`).** Set `PLATFORM_ADMIN_EMAILS`, sign in with that e-mail and confirm the 6-digit code sent to it. Check with `npx convex run opsPlatformAdmin:internalPlatformAdminStatus '{}'` (ran in the PoC with the variable unset: `envConfigured: false`). Details: `docs/architecture/platform-admin.md`.

**MCP server and REST API.** The base address is the HTTP-actions host: `HNBCRM_API_URL=https://site.crm.example.com`. In the PoC `GET /api/v1/openapi.json` answered 200 and a call without a key answered 401; creating a key and calling with it was not done.

## 8. Dashboard

The dashboard listens on `127.0.0.1:6791` only. Reach it with a tunnel and log in with the admin key:

```bash
ssh -L 6791:127.0.0.1:6791 user@server     # then open http://localhost:6791
```

The PoC only checked that the port answers; nobody logged in to it. The admin key gives full read and write access to the database: do not publish the dashboard without thinking about that.

## 9. Backup and restore

```bash
npx convex export --include-file-storage --path ~/backups/hnbcrm-$(date +%F).zip
npx convex env list > ~/backups/hnbcrm-env-$(date +%F).txt     # contains secrets
```

Restore into a backend (this **replaces** everything in it):

```bash
npx convex import --replace-all -y ~/backups/hnbcrm-2026-12-28.zip
```

In the PoC a backup with one uploaded file was exported (2 s) and imported into a second, empty backend container (7 s); users, organizations and the file came back with the same ids.

A backup does not contain:

- Environment variables. Set them again from your copy before deploying.
- `INSTANCE_SECRET` and the auth keys. Keep them with the backup.
- Scheduled functions. After a restore, re-arm them: `npx convex run opsMigration:internalRearmScheduledMessages '{}'`, `opsMigration:internalRearmGroupPosts '{}'` and `opsMigration:internalRedispatchStuckOutbound '{}'` (each defaults to `dryRun`; none was run in the PoC, where nothing was scheduled).

Restoring to a new server in full is: start the stack, set the environment variables, deploy the functions, import the backup, re-arm. Only the import step was tested.

Copying the Docker volume while the backend runs is not a supported backup; use `convex export`.

## 10. Updating

HNBCRM (the code in this repository):

1. Take a backup.
2. `git pull`, `npm ci`.
3. Read `CHANGELOG.md` for one-time operations of the versions you are crossing (backfills run with `npx convex run`).
4. `npx convex deploy -y` first, then `npm run build`. Backend before frontend: a new frontend may call functions that the old backend does not have.

Convex backend (the Docker image): follow [Convex's upgrade notes](https://github.com/convex/convex-backend/blob/main/self-hosted/advanced/upgrading.md). Take a backup, set a newer `CONVEX_BACKEND_TAG` and `CONVEX_DASHBOARD_TAG`, `docker compose --env-file .env.selfhost up -d`, and watch the backend log for the migration lines. If the in-place migration fails, their fallback is export, fresh volume, import. Pin the tags you tested: `latest` moves.

No update of either kind was tested. Restarting the backend container was: data and sessions survived, and login worked afterwards.

## Database and file storage

Default: a SQLite file and local files in the `convex-data` volume. This is the only configuration the PoC ran.

The backend also accepts Postgres or MySQL (`POSTGRES_URL` / `MYSQL_URL`) and S3-compatible storage (the `S3_*` and `AWS_*` variables in the env example). The variables are wired in the compose file but were not tested with HNBCRM. Convex's notes: [Postgres/MySQL](https://github.com/convex/convex-backend/blob/main/self-hosted/advanced/postgres_or_mysql.md), [S3](https://github.com/convex/convex-backend/blob/main/self-hosted/advanced/s3_storage.md). Moving between storage providers is an export and import.

## What leaves your server

Checked in the code and the images on 2026-12-28:

- **Convex backend beacon.** The self-hosted backend reports an anonymous random id and its version to Convex. `DISABLE_BEACON=true` in `.env.selfhost` turns it off.
- **Frontend analytics.** PostHog code is only loaded when the build has `VITE_POSTHOG_KEY`. Without it there is no analytics and no cookie banner.
- **HNBCRM's own lead capture.** On hnbcrm.com each new organization also creates a lead in the operator's internal organization. That is driven by `HNBCRM_INTERNAL_ORG_ID`; unset, nothing is created and `POST /api/v1/public/contact` answers 503.
- **Defaults that name hnbcrm.com.** `APP_URL`, `RESEND_FROM_EMAIL` and `VITE_SITE_URL` default to hnbcrm.com addresses. They send nothing there, but e-mail links and SEO tags will be wrong until you set them. The public pages are the HNBCRM marketing site, with its prices and terms.
- **Services you configure.** Resend, the LLM providers, Meta, Telegram, your wuzapi gateway, web push services. This guide did not audit every outbound request in the code.

There is no license key or activation. HNBCRM is under the MIT license (`LICENSE`). The Convex backend and dashboard images have their own license: see the [convex-backend repository](https://github.com/convex/convex-backend).

## Known gaps in the code

Found while preparing this guide. None was fixed here.

1. **The frontend assumes Convex Cloud host names.** It gets the HTTP-actions address by replacing `.convex.cloud` with `.convex.site` (or `.cloud` with `.site`) in `VITE_CONVEX_URL`. With any other host the replacement does nothing, so the browser calls HTTP actions on the API host. Affected: public forms and the embed script, newsletter and contact forms, the copilot stream, the onboarding stream. The `Caddyfile` works around it by forwarding those paths on the API host to the HTTP-actions port. The forward was checked for `/api/v1/public/*` only (same answer from both hosts); the other paths use the same rule but need a configured feature to try.
2. **Addresses shown in the interface are wrong when self-hosted,** for the same reason: the WhatsApp Cloud webhook address in the channel form, the base URL preset in the developers playground (it can be edited there), and the public-form embed snippet show the API host. Use the HTTP-actions host for webhooks.
3. **Audio players only accept `https` file URLs** on Convex hosts or on the host of `VITE_CONVEX_URL`. Fine with TLS; over plain HTTP they stay hidden.
4. **`vercel.json` is the only maintained description of routing and headers.** The `Caddyfile` copies the routing by hand and a subset of the headers (no Content-Security-Policy report-only header, no `X-Robots-Tag` rules). The two can drift.
5. **No switch to close public sign-up** was found.
6. **`convex.json` asks for Node 24** for Node actions. Convex documents that this setting is not supported on self-hosted backends; the image tested ships Node 24.22, so it matched by coincidence of versions, not by configuration.

## Tested × not tested

Date: 2026-12-28. HNBCRM 0.101.0, `convex` CLI 1.31.2, image `ghcr.io/convex/convex-backend:latest` built 2026-12-21 (revision `26984c6a`), Docker 29.9, Node 22.15 on the build machine. One machine, SQLite, local file storage, plain HTTP on local addresses.

| Step | Result |
|---|---|
| `docker compose up` with the files in `docker/selfhost/` (backend, dashboard, Caddy) | Worked |
| Admin key, `convex env set/list` against the container, through Caddy | Worked |
| Auth keys from `generate-auth-keys.mjs`, set through stdin | Worked |
| `convex deploy` of all functions, schema and the Resend component | Worked (67 s) |
| `npm run build` pointed at the backend, served by Caddy (public pages, app shell, 404 for missing assets, `/llms.txt`, `/openapi.json`) | Worked |
| Sign-up with e-mail and password, organization, dashboard screen | Worked |
| Sign-out, sign-in, backend container restart | Worked |
| Scheduler (functions scheduled by the mutations) and a 5-minute cron | Ran |
| File upload to storage, Node action with `sharp` | Worked |
| `convex run` of internal ops (catalog release, platform admin status) | Worked |
| Backup with files, restore into a second empty backend | Worked |
| `caddy validate` of the `Caddyfile` with domain names | Valid (no certificate was requested) |

Not tested:

- A real VPS, real DNS names, TLS certificates from Let's Encrypt, a firewall.
- E-mail of any kind: Resend, password reset, invites, verification codes, therefore `/admin`.
- WhatsApp (bridge or Meta), Instagram, Messenger, Telegram, web push.
- AI: copilot, attendant, onboarding chat, transcription, vision, translation.
- Billing, campaigns, groups, public forms, imports and exports from the interface, the REST API with a key, the MCP server.
- Postgres, MySQL, S3 storage.
- Updating HNBCRM or the Convex image; restoring a full server from a backup; re-arming scheduled functions.
- Load, concurrency, long uptime, growth of memory and disk. Convex states that the self-hosted backend supports the free-tier feature set and that the cloud product is the one optimized for scale; its concurrency knobs (`APPLICATION_MAX_CONCURRENT_*`) were left at their defaults.
- The dashboard beyond "the port answers"; the phone layout; the PWA install and service-worker update.
- Docker installed from Docker's packages (the PoC machine had the snap).

## Troubleshooting

- **`CONVEX_SELF_HOSTED_ADMIN_KEY`: "command not found" when loading the env file.** The key contains `|`. Quote the value.
- **Login fails right after sign-up, or every query is unauthenticated.** Check `JWKS`, `JWT_PRIVATE_KEY` and that `curl <CONVEX_SITE_ORIGIN>/.well-known/openid-configuration` works from inside the container: `docker compose --env-file .env.selfhost exec backend curl -s <CONVEX_SITE_ORIGIN>/.well-known/openid-configuration`.
- **Caddy answers 404 for every page and `/srv/app` is empty.** The mounted folder is not the one with the build. With the snap build of Docker, folders outside your home directory (such as `/tmp`) are not visible to the daemon and show up empty.
- **`docker stop` or `docker compose down` says "permission denied".** Seen with the snap build of Docker and AppArmor. Use Docker's own packages.
- **Startup log shows `Search indexes bootstrapping and not yet available`.** Seen for a moment at every start; it went away by itself.
- **`REDACT_LOGS_TO_CLIENT=false` still hides errors.** Any non-empty value turns it on. Leave it empty.
