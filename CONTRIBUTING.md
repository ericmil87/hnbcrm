# Contributing to HNBCRM

Thanks for your interest in contributing! This guide will help you get started.

## What to expect

- **One maintainer reads everything.** The project has a single maintainer, who spends about five hours a week on the community (see [GOVERNANCE.md](GOVERNANCE.md)). We aim to give a first reply to an issue or pull request within five business days. This is a goal, not a guarantee, and a full review of a large change takes longer.
- **The answer may be "not now" or "no".** It comes with the reason.
- **Open a draft pull request early for large work.** If your change adds a module, touches many files or changes how something behaves, open an issue or a draft pull request before you finish, and say what you have not decided yet. It is cheaper for both sides than reviewing a finished change that went in a direction we cannot merge.
- **Your code and the paid service.** What you contribute is MIT and also runs in the paid hosted service at hnbcrm.com. Which hosted plan includes a feature is the maintainer's decision. See "License and what stays free" in [GOVERNANCE.md](GOVERNANCE.md).
- **Conversation in Portuguese or English.** Either is fine in issues, pull requests and code comments.
- **Community spaces are not customer support.** Customers of the hosted service use the support area inside the app.

## Prerequisites

- Node.js 24 (see `.nvmrc`)
- npm

## Development Setup

```bash
git clone https://github.com/ericmil87/hnbcrm.git
cd hnbcrm
npm ci
npm ci --prefix mcp-server     # the tests and type checks import mcp-server/src
npm run dev
```

This starts both the Vite frontend (port 5173) and the Convex backend in parallel.

## Project Structure

```
src/           React frontend (Vite, TailwindCSS, react-router v7)
convex/        Convex backend (queries, mutations, actions, HTTP API)
mcp-server/    MCP server for AI agent integration
public/        Static assets (logos)
```

## Code Style

- **TypeScript** everywhere — strict mode, always include type annotations for function args/returns
- **TailwindCSS** — dark theme first, mobile-first responsive (`md:`, `lg:` breakpoints)
- **PT-BR** — all user-facing text is in Portuguese (BR)
- **Convex rules** — `.claude/rules/convex-official.md` (summary of the official guidelines; full text in `docs/architecture/convex-guidelines.md`) and `.claude/rules/backend-invariants.md` (project single ports, auth, side effects); the root `CLAUDE.md` keeps only the summary
- **Why things are the way they are** — `docs/architecture/README.md` indexes the decisions and measured gotchas per area; read the area file before changing it
- **Icons** — use `lucide-react`, never emoji

## Making Changes

1. Fork the repository
2. Create a feature branch from `main`:
   ```bash
   git checkout -b feat/your-feature
   ```
3. Make your changes
4. Run the type checks and the tests, as CI does (no Convex deployment needed):
   ```bash
   npx tsc -p convex && npx tsc -p tsconfig.app.json && npx tsc -p tsconfig.node.json
   npm run test                             # full suite, several minutes
   npx vitest run path/to/file.test.ts      # while developing: only the files you touched
   ```
   `npm run lint` is not a local-only check: it also pushes to your Convex development deployment.
5. Commit with a descriptive message, signed off (see "Sign your commits" below):
   ```bash
   git commit -s -m "feat: add widget to dashboard"
   ```
6. Push and open a Pull Request. On your first pull request from a fork, CI waits for the maintainer to approve the run.

## Commit Messages

Follow the convention used throughout the project:

| Prefix | Use for |
|--------|---------|
| `feat:` | New features |
| `fix:` | Bug fixes |
| `docs:` | Documentation changes |
| `refactor:` | Code restructuring without behavior change |
| `style:` | Formatting, styling changes |
| `chore:` | Build, tooling, dependency updates |

## Sign your commits (DCO)

Contributions are accepted under the [Developer Certificate of Origin 1.1](https://developercertificate.org/) (DCO), not under a contributor license agreement. The DCO is a short statement that you wrote the change, or otherwise have the right to submit it, under the license of this repository.

You certify it by adding a `Signed-off-by` line to each commit, with a name and e-mail you are willing to have in the public history:

```bash
git commit -s -m "fix: handle empty phone number"
```

`-s` appends the line from your `user.name` and `user.email`:

```
Signed-off-by: Your Name <you@example.com>
```

Forgot it? `git commit --amend -s --no-edit` fixes the last commit and `git rebase --signoff main` fixes every commit of your branch; then push with `--force-with-lease`.

- Only a person can sign off. An AI tool or agent cannot certify the DCO.
- There is no automated DCO check on pull requests yet. The maintainer looks for the sign-off during review and will ask for it if it is missing.
- The sign-off applies from the commit that carries it. It says nothing about contributions made before this section existed.

## Using AI to contribute

Contributions made with AI tools are accepted. The same rule applies to you and to the maintainer:

1. **A person is responsible.** Someone reads the change before sending it, understands it, can explain and defend every line, and answers the review. That person signs off the commits.
2. **Disclose significant use in the pull request description.** If an AI tool wrote a substantial part of the change (code, tests or text), say so in the description, in a sentence: what you used it for and what you checked yourself. Autocomplete and spell-checking do not need a mention.
3. **Disclosure goes in the pull request text, not in a commit trailer.** This repository does not use AI attribution trailers such as `Co-Authored-By` naming an AI tool; please leave them out of your commits. A trailer names a tool but does not say who answers for the change. The pull request description does, and it is where the review happens.
4. **An agent may open an issue or a pull request** if it says that it is an agent and names the person responsible for it.
5. **A pull request with nobody responsible behind it, or more of them than one maintainer can review, is closed**, with the reason.

Part of the history of this repository has commits authored under the name of an AI tool; those predate this policy.

## No real customer data

The people who use HNBCRM handle real customer conversations, so this rule is strict:

- No real customer, screenshot or real case in an issue, pull request, discussion, commit, test or doc without written authorization from whoever operates that account.
- Examples are always fictional: made-up names, phone numbers, e-mails and message text. Removing the name from a real conversation is not enough.
- The build enforces part of this: `convex/secretScan.test.ts` fails on anything that looks like a real token, and `convex/customerNamesScan.test.ts` fails on a list of names it knows only by hash. If one of them fails on your change, replace the value; do not edit the test.

## Reporting Issues

Security problems do not go in a public issue: see [SECURITY.md](SECURITY.md).

When opening an issue, include:

- Steps to reproduce the problem
- Expected vs actual behavior
- Browser and OS (for frontend issues)
- Relevant error messages or console output

## Environment Variables

| Variable | Where | Description |
|----------|-------|-------------|
| `VITE_CONVEX_URL` | `.env.local` | Convex deployment URL (auto-set by `npx convex dev`) |
| `CONVEX_DEPLOYMENT` | `.env.local` | Convex deployment name (auto-set) |
| `VITE_COMMUNITY_URL` | `.env.local` / Vercel (optional) | `https://` invite link of the community WhatsApp group shown on the landing (nav link + Comunidade section). Unset, empty or not `https://` = hidden. Read via `src/lib/communityLink.ts`. Example: `VITE_COMMUNITY_URL=https://chat.whatsapp.com/<invite-code>` |
| `VITE_POSTHOG_KEY` | Vercel (optional) | Public project token of PostHog (product analytics, replay on public pages only). Unset = analytics fully off: no script, no network, no cookie banner. Build-time. Region/hosts: `src/lib/analytics/hosts.ts` + the `/ingest` rewrites in `vercel.json`. |
| `VITE_POSTHOG_DEV` | `.env.local` (optional) | `true` also enables analytics in `vite` dev (with `VITE_POSTHOG_KEY`); otherwise dev and tests are always inert. |

For production deployment on Vercel, only `VITE_CONVEX_URL` is required in the project settings; `VITE_COMMUNITY_URL` is optional (build-time, so a redeploy is needed after changing it).

## Notes

- Tests use vitest + convex-test and live next to the code (`convex/**/*.test.ts`, `src/**/*.test.ts`)
- Seed data is available via `convex/seed.ts` for local development
- The HTTP API is documented in `convex/router.ts`

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE), and you certify that with the sign-off described in "Sign your commits" above. What the project commits to keep free, and how a change to the license would be announced, is in [GOVERNANCE.md](GOVERNANCE.md). Use of the HNBCRM name and logo is covered by [TRADEMARK.md](TRADEMARK.md), not by the license.
