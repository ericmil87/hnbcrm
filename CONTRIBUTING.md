# Contributing to HNBCRM

Thanks for your interest in contributing! This guide will help you get started.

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
5. Commit with a descriptive message:
   ```bash
   git commit -m "feat: add widget to dashboard"
   ```
6. Push and open a Pull Request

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

## Reporting Issues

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

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
