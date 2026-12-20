---
paths:
  - "convex/**"
---

# Convex rules that models get wrong (summary)

Full official guide (validators, pagination, components, vector/full-text search, storage, crons, testing, reference snippets): `docs/architecture/convex-guidelines.md` — read it before using a Convex API you are unsure about. Project-specific rules: `backend-invariants.md`.

## Version of this repo
The guide targets Convex `^1.44.0`; installed are **convex 1.31.2** and **convex-test 0.0.41** (checked 10/12/2026). Verified present in 1.31.2: staged indexes (`staged: true`), `v.object().pick/omit/partial/extend`, pagination read budgets (`maximumRowsRead`, `maximumBytesRead`, `splitCursor`). Do NOT exist: `schema.doc`/`docValidator`, the nested `transactionLimits` third argument of `ctx.runQuery`/`runMutation` (1.41+). Check any other API against the installed version before using it.

## Functions
- New syntax with `args` AND `returns` validators on EVERY function (use `v.null()` when nothing is returned).
- Not called from the client = `internalQuery`/`internalMutation`/`internalAction`. Never register a function through `api`/`internal`.
- `ctx.runQuery/runMutation/runAction` take a `FunctionReference`, never the function. Same-file calls need an explicit return-type annotation (`const r: string = await ctx.runQuery(...)`). Never call `ctx.runQuery`/`runMutation` inside a `query`; extract a plain helper. Keep action→query/mutation calls few (split transactions race).
- Scheduler (`ctx.scheduler.runAfter/runAt`, crons) takes only `internal.*`, never `api.*`. Crons: `crons.interval`/`crons.cron` with a reference; `crons.ts` exports the `cronJobs()` object as default.
- Node built-ins need `"use node";` at the top of a file that holds ONLY actions; `fetch()` does not need Node.
- Actions have no `ctx.db`: read/write through `ctx.run*`.
- `await req.json()` in an `httpAction` is `unknown`: narrow every field, answer 400 on failure.

## Validators and schema
- `v.record` keys must be `v.string()` or `v.id(...)`; a union of literals as key passes `tsc` and convex-test but fails at push — use `v.object` with fixed keys (`validatorRecordKeys.test.ts`). Object/record keys cannot start with `$` or `_`. `undefined` is not a value (returned as `null`).
- Discriminated unions: `v.union(v.object({kind: v.literal(...)}), …)`.
- Index names include every field: `by_<a>` / `by_<a>_and_<b>`; query fields in declared order (another order = another index). `_creationTime` is the implicit last key; do not re-sort ties in JS.
- Unbounded lists never live in one document: child table + FK. High-churn data (heartbeat, typing, presence) in its own table.
- New index on a big table: `staged: true`, drop `staged` in a later deploy before querying.
- `Id<"t">`/`Doc<"t">` from `./_generated/dataModel`; contexts `QueryCtx`/`MutationCtx`/`ActionCtx`, never `any`. `Record<Id<"users">, string>` needs both types.

## Queries and mutations
- `.withIndex()` with every index-supported predicate in the range; never `.filter()`; `.take(n)` then a JS filter silently drops rows.
- No `Date.now()` / wall clock in a query (pass time as an arg or materialize it with a scheduled mutation). Fine in mutations and actions.
- Never `.collect()` an unbounded table: `.take(n)` or paginate. Never `.collect().length` (no count operator). `.unique()` throws on duplicates.
- Pagination: `paginationOpts: paginationOptsValidator` passed UNCHANGED to `.paginate()`; return validator `paginationResultValidator(item)`. Only ONE `.paginate()` per function.
- Batched work over a growing table resumes by a saved `.paginate` cursor, never by offset (`take(offset + n)`); size each batch from the worst-case reads per item (campaign snapshot: ≈53 docs / 6 ranges per lead → 150).
- `ctx.db.patch` = shallow merge, `ctx.db.replace` = whole document; both throw if the document is missing. Queries cannot delete: read in batches, `ctx.db.delete` in a mutation.
- Big mutation work: process a batch, then `ctx.scheduler.runAfter(0, internal.…)` the continuation.
- Limits per transaction: 32k documents scanned, 16 MiB read, 4,096 index ranges (each `db.get`/`db.query`), 16k documents written, 1 MiB per document, 8 MiB payload, ~1 s query CPU, 10 min action; arrays ≤ 8192 items, objects ≤ 1024 keys. "Too many reads/writes" = missing index or `collect()` on a growing table.
- Auth: derive identity server-side (`ctx.auth.getUserIdentity()`, may be `null`; key on `tokenIdentifier`); never accept a user id arg for authorization. Without `convex/auth.config.ts` identity is always `null`.
- Counts/ranks/sums over many rows: `@convex-dev/aggregate`, updated in the same mutation as every write. Quotas/throttling: `@convex-dev/rate-limiter`, not hand-rolled counters.
- Storage: `ctx.storage.getUrl` (signed URL or `null`); metadata via `ctx.db.system.get("_storage", id)`, never `getMetadata`.
- Tests: `convexTest(schema, import.meta.glob("./**/*.ts"))` under `convex/`; convex-test does not catch every server rejection (e.g. two `.paginate()`, literal `v.record` keys).
