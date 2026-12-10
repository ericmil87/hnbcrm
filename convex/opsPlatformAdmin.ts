// Ops do painel /admin (todas internas, `dryRun` padrão true, saída sem PII: e-mail só mascarado).
// Rodar com `npx convex run [--prod] opsPlatformAdmin:<fn> '{...}'`, sempre em dry run antes.
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { findPasswordAccountsAnyCase } from "./authHelpers";
import { maskEmailForLog } from "./lib/emailAddress";
import { isMembershipRevoked } from "./lib/auth";
import { isPlatformAdminUser, parsePlatformAdminEmails } from "./lib/platformAdmin";
import { emptyDayCounters, spDayKey } from "./lib/platformStats";

// ── Bootstrap do super-admin ──────────────────────────────────────────────────────

/** Usuários (sem duplicata) donos de conta de senha com o e-mail, em qualquer caixa. */
async function usersForEmail(ctx: QueryCtx | MutationCtx, email: string): Promise<Doc<"users">[]> {
  const accounts = await findPasswordAccountsAnyCase(ctx, email);
  const seen = new Set<string>();
  const out: Doc<"users">[] = [];
  for (const a of accounts) {
    if (seen.has(a.userId)) continue;
    seen.add(a.userId);
    const user = await ctx.db.get(a.userId);
    if (user) out.push(user);
  }
  return out;
}

const statusEntryValidator = v.object({
  email: v.string(), // mascarado (`***@dominio`)
  accounts: v.number(),
  /** Mais de uma conta para o mesmo endereço (variante de caixa legada): conferir à mão. */
  problem: v.boolean(),
  accountDetails: v.array(
    v.object({
      verified: v.boolean(),
      createdDay: v.string(), // dia de SP
      mustChangePassword: v.boolean(),
      orgs: v.number(), // vínculos ativos (até 50)
      isAdminNow: v.boolean(),
    }),
  ),
});

/**
 * Diagnóstico do bootstrap (só leitura): para cada e-mail de `PLATFORM_ADMIN_EMAILS`, as contas
 * de senha com esse endereço (qualquer caixa) e, por conta, confirmada?, dia de criação, senha
 * temporária pendente (conta criada por convite) e nº de orgs. Sem e-mail inteiro na saída.
 * NÃO existe op que confirme o e-mail: a confirmação é sempre pelo código de 6 dígitos.
 */
export const internalPlatformAdminStatus = internalQuery({
  args: {},
  returns: v.object({ envConfigured: v.boolean(), entries: v.array(statusEntryValidator) }),
  handler: async (ctx) => {
    const emails = parsePlatformAdminEmails(process.env.PLATFORM_ADMIN_EMAILS);
    const entries = [];
    for (const email of emails) {
      const users = await usersForEmail(ctx, email);
      const accountDetails = [];
      for (const u of users) {
        const memberships = await ctx.db
          .query("teamMembers")
          .withIndex("by_user", (q) => q.eq("userId", u._id))
          .take(50);
        accountDetails.push({
          verified: typeof u.emailVerificationTime === "number",
          createdDay: spDayKey(u._creationTime),
          mustChangePassword: memberships.some((m) => m.mustChangePassword === true),
          orgs: memberships.filter((m) => !isMembershipRevoked(m)).length,
          isAdminNow: isPlatformAdminUser(u),
        });
      }
      entries.push({ email: maskEmailForLog(email), accounts: users.length, problem: users.length > 1, accountDetails });
    }
    return { envConfigured: emails.length > 0, entries };
  },
});

// ── Backfill dos contadores diários ───────────────────────────────────────────────

type Phase = "users" | "orgs" | "trials" | "invoices" | "write" | "insert";
const PHASES: readonly Phase[] = ["users", "orgs", "trials", "invoices", "write", "insert"];
const phaseValidator = v.union(
  v.literal("users"),
  v.literal("orgs"),
  v.literal("trials"),
  v.literal("invoices"),
  v.literal("write"),
  v.literal("insert"),
);

const accDayValidator = v.object({
  day: v.string(),
  signups: v.number(),
  orgsCreated: v.number(),
  trialsStarted: v.number(),
  paymentsCount: v.number(),
  paymentsCents: v.number(),
  refundsCents: v.number(),
});
type AccDay = typeof accDayValidator.type;
type Rebuilt = Omit<AccDay, "day">;
const REBUILT_KEYS = ["signups", "orgsCreated", "trialsStarted", "paymentsCount", "paymentsCents", "refundsCents"] as const;

const zeroRebuilt = (): Rebuilt => ({ signups: 0, orgsCreated: 0, trialsStarted: 0, paymentsCount: 0, paymentsCents: 0, refundsCents: 0 });

function addTo(map: Map<string, AccDay>, at: number | undefined, key: keyof Rebuilt, amount: number) {
  if (at === undefined || !Number.isFinite(at) || !Number.isFinite(amount) || amount <= 0) return;
  const day = spDayKey(at);
  const row = map.get(day) ?? { day, ...zeroRebuilt() };
  row[key] += Math.round(amount);
  map.set(day, row);
}

const nextPhase = (p: Phase): Phase | null => PHASES[PHASES.indexOf(p) + 1] ?? null;

/**
 * Reconstrói os contadores HISTÓRICOS de `platformDailyStats` a partir das fontes:
 * `signups` (`users._creationTime`), `orgsCreated` (`organizations.createdAt`), `trialsStarted`
 * (`trialGrants.startedAt`), `paymentsCount`/`paymentsCents` (faturas `paid`/`refunded` por
 * `paidAt`) e `refundsCents` (faturas `refunded`, pelo `refundedAt`; faturas antigas sem o carimbo caem no
 * `updatedAt`). RECALCULA E SUBSTITUI (idempotente): dias existentes sem evento voltam a 0 nesses
 * campos. Não mexe em `subscriptionsActivated`/`subscriptionsCanceled` (sem histórico confiável),
 * `ticketsOpened` nem `snapshot`. O dia de HOJE (SP) nunca é escrito: fica com os hooks ao vivo.
 *
 * Fases paginadas: users → orgs → trials → invoices (acumulam por dia no `acc`) → write (patch
 * dos docs existentes, `by_day`) → insert (dias novos, até `pageSize` por execução). Dry run
 * processa UMA página e devolve `next` (os args para continuar à mão); real se reagenda até o fim.
 */
export const internalBackfillPlatformStats = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    phase: v.optional(phaseValidator),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    acc: v.optional(v.array(accDayValidator)),
  },
  returns: v.object({
    dryRun: v.boolean(),
    phase: phaseValidator,
    processed: v.number(),
    written: v.number(),
    days: v.number(),
    done: v.boolean(),
    totals: v.object({
      signups: v.number(),
      orgsCreated: v.number(),
      trialsStarted: v.number(),
      paymentsCount: v.number(),
      paymentsCents: v.number(),
      refundsCents: v.number(),
    }),
    next: v.union(
      v.null(),
      v.object({ phase: phaseValidator, cursor: v.union(v.string(), v.null()), acc: v.array(accDayValidator) }),
    ),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const phase: Phase = args.phase ?? "users";
    const pageSize = Math.min(2000, Math.max(50, Math.floor(Number.isFinite(args.pageSize) ? (args.pageSize as number) : 500)));
    const writePage = Math.min(pageSize, 150);
    const cursor = args.cursor ?? null;
    const map = new Map<string, AccDay>((args.acc ?? []).map((d) => [d.day, { ...d }]));
    const now = Date.now();
    const today = spDayKey(now);
    let processed = 0;
    let written = 0;
    let isDone = true;
    let continueCursor: string | null = null;

    if (phase === "users") {
      const page = await ctx.db.query("users").paginate({ cursor, numItems: pageSize });
      for (const u of page.page) addTo(map, u._creationTime, "signups", 1);
      processed = page.page.length;
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    } else if (phase === "orgs") {
      const page = await ctx.db.query("organizations").paginate({ cursor, numItems: pageSize });
      for (const o of page.page) addTo(map, o.createdAt, "orgsCreated", 1);
      processed = page.page.length;
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    } else if (phase === "trials") {
      const page = await ctx.db.query("trialGrants").paginate({ cursor, numItems: pageSize });
      for (const g of page.page) addTo(map, g.startedAt, "trialsStarted", 1);
      processed = page.page.length;
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    } else if (phase === "invoices") {
      const page = await ctx.db.query("billingInvoices").paginate({ cursor, numItems: pageSize });
      for (const inv of page.page) {
        if (inv.status === "paid" || inv.status === "refunded") {
          addTo(map, inv.paidAt, "paymentsCount", 1);
          addTo(map, inv.paidAt, "paymentsCents", inv.amountCents);
        }
        if (inv.status === "refunded") addTo(map, inv.refundedAt ?? inv.updatedAt, "refundsCents", inv.amountCents);
      }
      processed = page.page.length;
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    } else if (phase === "write") {
      const page = await ctx.db.query("platformDailyStats").withIndex("by_day").paginate({ cursor, numItems: writePage });
      for (const doc of page.page) {
        processed++;
        // Hoje (SP) fica com os hooks ao vivo: o backfill nunca sobrescreve o dia corrente.
        if (doc.day === today) continue;
        const target = map.get(doc.day) ?? { day: doc.day, ...zeroRebuilt() };
        const changed = REBUILT_KEYS.some((k) => doc[k] !== target[k]);
        if (!changed) continue;
        if (!dryRun) {
          const { day: _d, ...fields } = target;
          void _d;
          await ctx.db.patch(doc._id, { ...fields, updatedAt: now });
        }
        written++;
      }
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    } else {
      // insert: dias do acc sem doc, em ordem, `writePage` por execução (cursor = índice).
      const days = [...map.keys()].filter((d) => d !== today).sort();
      const start = Math.max(0, Number.parseInt(cursor ?? "0", 10) || 0);
      const slice = days.slice(start, start + writePage);
      for (const day of slice) {
        processed++;
        const exists = await ctx.db
          .query("platformDailyStats")
          .withIndex("by_day", (q) => q.eq("day", day))
          .first();
        if (exists) continue;
        if (!dryRun) {
          const { day: _d, ...fields } = map.get(day)!;
          void _d;
          await ctx.db.insert("platformDailyStats", { day, ...emptyDayCounters(), ...fields, updatedAt: now });
        }
        written++;
      }
      isDone = start + writePage >= days.length;
      continueCursor = String(start + writePage);
    }

    const acc = [...map.values()].sort((a, b) => a.day.localeCompare(b.day));
    const after = isDone ? nextPhase(phase) : phase;
    const next = after === null ? null : { phase: after, cursor: isDone ? null : continueCursor, acc };
    if (!dryRun && next) {
      await ctx.scheduler.runAfter(0, internal.opsPlatformAdmin.internalBackfillPlatformStats, {
        dryRun: false,
        phase: next.phase,
        cursor: next.cursor,
        pageSize,
        acc: next.acc,
      });
    }
    const totals = zeroRebuilt();
    for (const d of acc) for (const k of REBUILT_KEYS) totals[k] += d[k];
    return { dryRun, phase, processed, written, days: acc.length, done: next === null, totals, next };
  },
});
