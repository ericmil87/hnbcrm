---
paths:
  - "convex/**/*.test.ts"
  - "src/**/*.test.ts"
  - "src/**/*.test.tsx"
  - "vitest.config.mts"
---

# Test rules (vitest + convex-test)

## Running
- Suite: `npm run test` (`vitest run`, ≈5 min locally, ~11 min in CI). One file: `npx vitest run convex/x.test.ts`; one case: add `-t "name"`. CI must not depend on `.env.local` or a real deployment.
- `vitest.config.mts` has two projects: `backend-e-lib` (`edge-runtime`; `convex/**/*.test.ts`, `src/**/*.test.ts`, `convex-test` inlined, `testTimeout: 30_000`) and `componentes` (`jsdom`; `src/**/*.test.tsx`, setup `src/test/setup.ts`). Do not add files outside those globs. A test that reads source from disk starts with `// @vitest-environment node`.

## convex-test
- Header `/// <reference types="vite/client" />`; `const modules = import.meta.glob("./**/!(*.*.*)*.*s");`; create `t = convexTest(schema, modules)` per test. No shared helper: each file defines its own `seed(t)` (organizations, then `users` + `teamMembers` per member). Template: `convex/leadDelete.test.ts`.
- Act with `t.withIdentity({ subject: "<userId>|s1" })`; internal functions run without identity. Fake timers: `vi.useFakeTimers()` in `beforeEach`, `vi.useRealTimers()` in `afterEach`.
- Scheduled functions: `await t.finishAllScheduledFunctions(vi.runAllTimers)`; never interleave `finishInProgressScheduledFunctions` with `t.run`. To assert scheduling only, read `_scheduled_functions`.
- A test that leaves scheduled jobs pending MUST end with `cancelPendingJobs(t)` (pattern in `convex/bridgeSessionEvents.test.ts`); otherwise the job fires inside the next test.
- Webhook assertions need an ACTIVE `webhooks` row (`events:["*"]`, `isActive:true`), because `scheduleWebhookEvent` schedules nothing without one.
- Resend is NOT registered: `sendTransactionalEmail` always returns `false`, so `toBe(false)` proves nothing; spy `console.error` (`convex/alertEmails.test.ts`), `mockRestore()` in `finally`.
- `convex-test` does not validate `returns`; for validators that enumerate keys add a pure parity test (`convex/modulesValidatorsParity.test.ts`).
- Pure functions (`convex/lib/*.ts`, `src/lib/*.ts`): plain `describe`/`it` in a sibling `*.test.ts`.

## Do not change
- `convex/groupMediaPolicy.test.ts` "fetch do sob demanda tem timeout menor que a trava" keeps `{ retry: 2 }` and its timings (load-sensitive).
- Never use `retry`/`skip` to hide a timeout: a timed-out test keeps running and breaks the next ("previous transaction was still open"); a heavy test sets its own larger timeout.
- Fixtures: short and obviously fake (`sk-test-...`, `fake-hmac-secret-...`); `secretScan` fails the build on real-looking tokens. Bridge fixtures in `convex/__fixtures__/` are real or marked synthetic in the JSON.

## Build-guard tests (read source; a failure means a rule was broken)
- When one fails, read its message and fix the code; never delete or loosen it. When you add a port or invariant, add a guard in the same style. Exceptions inside a guard are listed in the test with a reason.
- `secretScan`, `customerNamesScan` (digests only; `scripts/customer-term-hash.mjs`), `anonymousLogin`, `seedSecurity`, `routerPermissions`, `webhookDispatchPort`, `leadStageMovePort`, `metricsRollupPort`, `schedulingPort`, `llmOutputGuardWiring`, `agentToolSecurity`, `agentTextsPort`, `storageUsage`, `bridgeIngress`, `exportSecurity`, `emailConfig`, `openapiSpec`, `claudeMdNoLoss`. What each pins: `docs/architecture/backend-core.md`.
