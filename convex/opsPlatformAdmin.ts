// Ops do painel /admin (todas internas, `dryRun` padrão true, saída sem PII: e-mail só mascarado).
// Rodar com `npx convex run [--prod] opsPlatformAdmin:<fn> '{...}'`, sempre em dry run antes.
import { ConvexError, v } from "convex/values";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { findPasswordAccountsAnyCase } from "./authHelpers";
import { maskEmailForLog } from "./lib/emailAddress";
import { isMembershipRevoked } from "./lib/auth";
import { isPlatformAdminUser, parsePlatformAdminEmails } from "./lib/platformAdmin";
import { emptyDayCounters, previousSpDay, spDayKey } from "./lib/platformStats";
import { channelConnectedAtOf, earliestAiAttendanceAt } from "./lib/platformActivation";
import { emptyFleetAcc } from "./lib/platformFeatureUsage";
import { catalogSignature, runFeatureUsageBatch } from "./platformFeatureUsage";
import { countFirstAiAttendanceOfDay, refreshFirstAiAttendanceOfDay } from "./platformStats";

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

type Phase = "users" | "orgs" | "trials" | "invoices" | "channels" | "activation" | "write" | "insert";
const PHASES: readonly Phase[] = ["users", "orgs", "trials", "invoices", "channels", "activation", "write", "insert"];
const phaseValidator = v.union(
  v.literal("users"),
  v.literal("orgs"),
  v.literal("trials"),
  v.literal("invoices"),
  v.literal("channels"),
  v.literal("activation"),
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
  channelsConnected: v.number(),
  orgsActivated: v.number(),
  firstPayments: v.number(),
});
type AccDay = typeof accDayValidator.type;
type Rebuilt = Omit<AccDay, "day">;
const REBUILT_KEYS = [
  "signups",
  "orgsCreated",
  "trialsStarted",
  "paymentsCount",
  "paymentsCents",
  "refundsCents",
  "channelsConnected",
  "orgsActivated",
  "firstPayments",
] as const;

const zeroRebuilt = (): Rebuilt => ({
  signups: 0,
  orgsCreated: 0,
  trialsStarted: 0,
  paymentsCount: 0,
  paymentsCents: 0,
  refundsCents: 0,
  channelsConnected: 0,
  orgsActivated: 0,
  firstPayments: 0,
});


function addTo(map: Map<string, AccDay>, at: number | undefined, key: keyof Rebuilt, amount: number) {
  if (at === undefined || !Number.isFinite(at) || !Number.isFinite(amount) || amount <= 0) return;
  const day = spDayKey(at);
  const row = map.get(day) ?? { day, ...zeroRebuilt() };
  row[key] += Math.round(amount);
  map.set(day, row);
}

/** Máximo de orgs no acumulador `firstPaid` (vai nos args do reagendamento; limite de array do Convex = 8192). */
const FIRST_PAID_MAX = 8000;

const nextPhase = (p: Phase): Phase | null => PHASES[PHASES.indexOf(p) + 1] ?? null;

/**
 * Reconstrói os contadores HISTÓRICOS de `platformDailyStats` a partir das fontes:
 * `signups` (`users._creationTime`), `orgsCreated` (`organizations.createdAt`), `trialsStarted`
 * (`trialGrants.startedAt`), `paymentsCount`/`paymentsCents` (faturas com `paidAt`, qualquer status, por
 * `paidAt`) e `refundsCents` (faturas `refunded`, pelo `refundedAt`; faturas antigas sem o carimbo caem no
 * `updatedAt`). RECALCULA E SUBSTITUI (idempotente): dias existentes sem evento voltam a 0 nesses
 * campos. Também reconstrói `channelsConnected` (canais por `firstConnectedAt`/`bridgeConnectedAt`/criação
 * do canal Meta, Instagram e Messenger), `orgsActivated` (1º canal conectado da org) e `firstPayments`
 * (menor `paidAt` por org) e CARIMBA `channelConfigs.firstConnectedAt` e `organizations.activatedAt`
 * (nunca sobrescreve; `dryRun` só conta em `stamped`). `activeUsers`/`activeOrgs` NÃO têm histórico:
 * nascem no deploy do heartbeat e este op nunca os toca. Não mexe em `subscriptionsActivated`/`subscriptionsCanceled` (sem histórico confiável),
 * `ticketsOpened` nem `snapshot`. O dia de HOJE (SP) nunca é escrito: fica com os hooks ao vivo.
 *
 * Fases paginadas: users → orgs → trials → invoices → channels → activation (acumulam por dia no `acc`) → write (patch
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
    /** Menor `paidAt` por org (acumulado nas páginas de faturas; vira `firstPayments` no fim da fase). */
    firstPaid: v.optional(v.array(v.object({ organizationId: v.string(), at: v.number() }))),
  },
  returns: v.object({
    dryRun: v.boolean(),
    phase: phaseValidator,
    processed: v.number(),
    written: v.number(),
    /** Carimbos `firstConnectedAt`/`activatedAt` gravados (ou que seriam, em dry run) nesta execução. */
    stamped: v.number(),
    days: v.number(),
    done: v.boolean(),
    totals: v.object({
      signups: v.number(),
      orgsCreated: v.number(),
      trialsStarted: v.number(),
      paymentsCount: v.number(),
      paymentsCents: v.number(),
      refundsCents: v.number(),
      channelsConnected: v.number(),
      orgsActivated: v.number(),
      firstPayments: v.number(),
    }),
    next: v.union(
      v.null(),
      v.object({
        phase: phaseValidator,
        cursor: v.union(v.string(), v.null()),
        acc: v.array(accDayValidator),
        firstPaid: v.array(v.object({ organizationId: v.string(), at: v.number() })),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const phase: Phase = args.phase ?? "users";
    const pageSize = Math.min(2000, Math.max(50, Math.floor(Number.isFinite(args.pageSize) ? (args.pageSize as number) : 500)));
    const writePage = Math.min(pageSize, 150);
    const cursor = args.cursor ?? null;
    const map = new Map<string, AccDay>((args.acc ?? []).map((d) => [d.day, { ...d }]));
    const firstPaid = new Map<string, number>((args.firstPaid ?? []).map((r) => [r.organizationId, r.at]));
    let stamped = 0;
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
        // Mesma regra do gancho ao vivo (`noteInvoiceStatusTransition`): pagamento = fatura que já teve
        // `paidAt` carimbado, qualquer que seja o status de hoje (paga, estornada, contestada que voltou
        // a pendente). Assim reexecutar nunca tira um pagante já contado.
        if (inv.paidAt !== undefined) {
          addTo(map, inv.paidAt, "paymentsCount", 1);
          addTo(map, inv.paidAt, "paymentsCents", inv.amountCents);
          const prev = firstPaid.get(inv.organizationId);
          if (prev === undefined) {
            // Teto do argumento de reagendamento (arrays do Convex: 8192 itens): falha alto, nunca em silêncio.
            if (firstPaid.size >= FIRST_PAID_MAX) throw new ConvexError("Orgs pagantes demais para o acumulador do backfill (teto 8000).");
            firstPaid.set(inv.organizationId, inv.paidAt);
          } else if (inv.paidAt < prev) firstPaid.set(inv.organizationId, inv.paidAt);
        }
        if (inv.status === "refunded") addTo(map, inv.refundedAt ?? inv.updatedAt, "refundsCents", inv.amountCents);
      }
      processed = page.page.length;
      isDone = page.isDone;
      continueCursor = page.continueCursor;
      if (isDone) {
        // Fim das faturas: cada org com pagamento vira 1 `firstPayments` no dia do 1º `paidAt`.
        for (const at of firstPaid.values()) addTo(map, at, "firstPayments", 1);
        firstPaid.clear();
      }
    } else if (phase === "channels") {
      // Carimba `firstConnectedAt` (nunca sobrescreve) e acumula `channelsConnected` por dia. Org demo não conta.
      const page = await ctx.db.query("channelConfigs").paginate({ cursor, numItems: pageSize });
      const demoCache = new Map<string, boolean>();
      for (const c of page.page) {
        const at = channelConnectedAtOf(c);
        if (at === null) continue;
        let demo = demoCache.get(c.organizationId);
        if (demo === undefined) {
          demo = (await ctx.db.get(c.organizationId))?.settings?.demoMode === true;
          demoCache.set(c.organizationId, demo);
        }
        if (!demo) addTo(map, at, "channelsConnected", 1);
        if (c.firstConnectedAt === undefined) {
          stamped++;
          if (!dryRun) await ctx.db.patch(c._id, { firstConnectedAt: at });
        }
      }
      processed = page.page.length;
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    } else if (phase === "activation") {
      // `activatedAt` = o 1º canal conectado da org; `orgsActivated` por dia. Lê os canais da org (≤ 50).
      const page = await ctx.db.query("organizations").paginate({ cursor, numItems: Math.min(pageSize, 200) });
      for (const o of page.page) {
        let at: number | null = o.activatedAt ?? null;
        if (at === null) {
          const configs = await ctx.db
            .query("channelConfigs")
            .withIndex("by_organization", (q) => q.eq("organizationId", o._id))
            .take(50);
          for (const c of configs) {
            const t = channelConnectedAtOf(c);
            if (t !== null && (at === null || t < at)) at = t;
          }
          if (at !== null) {
            stamped++;
            if (!dryRun) await ctx.db.patch(o._id, { activatedAt: at });
          }
        }
        if (at !== null && o.settings?.demoMode !== true) addTo(map, at, "orgsActivated", 1);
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
        const changed = REBUILT_KEYS.some((k) => (doc[k] ?? 0) !== target[k]);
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
    const firstPaidOut = [...firstPaid.entries()].map(([organizationId, at]) => ({ organizationId, at }));
    const next = after === null ? null : { phase: after, cursor: isDone ? null : continueCursor, acc, firstPaid: firstPaidOut };
    if (!dryRun && next) {
      await ctx.scheduler.runAfter(0, internal.opsPlatformAdmin.internalBackfillPlatformStats, {
        dryRun: false,
        phase: next.phase,
        cursor: next.cursor,
        pageSize,
        acc: next.acc,
        firstPaid: next.firstPaid,
      });
    }
    const totals = zeroRebuilt();
    for (const d of acc) for (const k of REBUILT_KEYS) totals[k] += d[k];
    return { dryRun, phase, processed, written, stamped, days: acc.length, done: next === null, totals, next };
  },
});

// ── Histórico do passo "1º atendimento da IA" ─────────────────────────────────────

const firstAiPhaseValidator = v.union(v.literal("stamp"), v.literal("recount"));
/** Orgs lidas por execução (cada org sem carimbo custa 1 leitura indexada; cada carimbo é 1 patch). */
const FIRST_AI_PAGE_DEFAULT = 100;
const FIRST_AI_PAGE_MAX = 150;

/**
 * Backfill de `organizations.firstAiAttendanceAt` e de `platformDailyStats.orgsFirstAiAttendance`
 * (o passo do funil nasceu sem histórico). Duas fases paginadas por cursor:
 *  - `stamp`: percorre `organizations`; para cada org NÃO demo e SEM carimbo lê o atendimento mais
 *    antigo pela MESMA função do caminho ao vivo (`earliestAiAttendanceAt`) e carimba uma vez
 *    (`patch` só se o carimbo ainda está ausente; a página inteira é uma transação, então reexecutar
 *    é inofensivo). Org sem atendimento não é tocada.
 *  - `recount`: percorre o índice `by_first_ai_attendance_at` e, para cada dia (SP) que aparece na
 *    página, regrava o contador pela escrita já existente (`refreshFirstAiAttendanceOfDay`: conta e
 *    substitui). Hoje e ontem ficam com o cron de 30 min. Um dia dividido entre páginas é só
 *    recontado duas vezes (idempotente).
 * `dryRun` (padrão true) processa UMA página da fase e devolve o plano e `next` (args para continuar
 * à mão); a execução real se reagenda até o fim (stamp -> recount). Saída sem PII: contagens, dias
 * e ids de org mascarados (4 últimos caracteres).
 */
export const internalBackfillFirstAiAttendance = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    phase: v.optional(firstAiPhaseValidator),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    phase: firstAiPhaseValidator,
    /** Orgs (stamp) ou orgs carimbadas (recount) lidas nesta página. */
    processed: v.number(),
    /** Carimbos que seriam gravados (dry run) ou foram gravados (stamp). */
    stamped: v.number(),
    /** Orgs puladas por serem de demonstração. */
    skippedDemo: v.number(),
    /** Dias de `platformDailyStats` que mudam (dry run) ou foram regravados (recount). */
    daysWritten: v.number(),
    /** Plano da página: dia (SP) -> orgs. Em `stamp` são os carimbos novos; em `recount`, a contagem do dia. */
    days: v.array(v.object({ day: v.string(), orgs: v.number() })),
    sampleOrgs: v.array(v.string()),
    done: v.boolean(),
    next: v.union(v.null(), v.object({ phase: firstAiPhaseValidator, cursor: v.union(v.string(), v.null()) })),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const phase = args.phase ?? "stamp";
    const cursor = args.cursor ?? null;
    const pageSize = Math.min(FIRST_AI_PAGE_MAX, Math.max(10, Math.floor(Number.isFinite(args.pageSize) ? (args.pageSize as number) : FIRST_AI_PAGE_DEFAULT)));
    const now = Date.now();
    const perDay = new Map<string, number>();
    const sample: string[] = [];
    let processed = 0;
    let stamped = 0;
    let skippedDemo = 0;
    let daysWritten = 0;
    let isDone: boolean;
    let continueCursor: string;

    if (phase === "stamp") {
      const page = await ctx.db.query("organizations").paginate({ cursor, numItems: pageSize });
      for (const o of page.page) {
        processed++;
        if (o.firstAiAttendanceAt !== undefined) continue;
        if (o.settings?.demoMode === true) {
          skippedDemo++;
          continue;
        }
        const at = await earliestAiAttendanceAt(ctx, o._id);
        if (at === null) continue;
        stamped++;
        const day = spDayKey(at);
        perDay.set(day, (perDay.get(day) ?? 0) + 1);
        if (sample.length < 5) sample.push(`…${String(o._id).slice(-4)}`);
        if (!dryRun) await ctx.db.patch(o._id, { firstAiAttendanceAt: at });
      }
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    } else {
      const today = spDayKey(now);
      const frozen = new Set([today, previousSpDay(today)]); // o cron de 30 min cuida de hoje e ontem
      const page = await ctx.db
        .query("organizations")
        .withIndex("by_first_ai_attendance_at", (q) => q.gte("firstAiAttendanceAt", 0))
        .paginate({ cursor, numItems: pageSize });
      const days = new Set<string>();
      for (const o of page.page) {
        processed++;
        if (o.settings?.demoMode === true || o.firstAiAttendanceAt === undefined) continue;
        days.add(spDayKey(o.firstAiAttendanceAt));
      }
      for (const day of [...days].sort()) {
        if (frozen.has(day)) continue;
        const count = await countFirstAiAttendanceOfDay(ctx, day);
        perDay.set(day, count);
        const doc = await ctx.db
          .query("platformDailyStats")
          .withIndex("by_day", (q) => q.eq("day", day))
          .first();
        if ((doc?.orgsFirstAiAttendance ?? 0) === count) continue;
        daysWritten++;
        if (!dryRun) await refreshFirstAiAttendanceOfDay(ctx, day, now);
      }
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    }

    const next = isDone ? (phase === "stamp" ? { phase: "recount" as const, cursor: null } : null) : { phase, cursor: continueCursor };
    if (!dryRun && next) {
      await ctx.scheduler.runAfter(0, internal.opsPlatformAdmin.internalBackfillFirstAiAttendance, {
        dryRun: false,
        phase: next.phase,
        cursor: next.cursor,
        pageSize,
      });
    }
    const days = [...perDay.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, orgs]) => ({ day, orgs }));
    return { dryRun, phase, processed, stamped, skippedDemo, daysWritten, days, sampleOrgs: sample, done: next === null, next };
  },
});

// ── "Uso por funcionalidade": recálculo sob demanda ───────────────────────────────

const featureAccValidator = v.array(v.object({ orgs: v.number(), volume: v.number() }));

/**
 * (Re)calcula o "Uso por funcionalidade" sem esperar o cron (backfill logo após o deploy). `dryRun`
 * (padrão true) processa UMA página (`pageSize`, padrão 15, máx. 50) SEM gravar nada e devolve o
 * que as orgs da página usam (`pageUse`, só contagens), `failed` e `next` (cursor/acc/totais/sig
 * para continuar à mão). Execução real agenda a rodada completa (`internalRefreshFeatureUsage`: um
 * lote por execução, agregado da frota no fim). Idempotente. Sem PII na saída.
 */
export const internalRecomputeFeatureUsage = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    acc: v.optional(featureAccValidator),
    totalOrgs: v.optional(v.number()),
    failedOrgs: v.optional(v.number()),
    sig: v.optional(v.string()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    processed: v.number(),
    counted: v.number(),
    failed: v.number(),
    done: v.boolean(),
    scheduled: v.boolean(),
    pageUse: v.array(v.object({ key: v.string(), orgs: v.number() })),
    next: v.union(
      v.null(),
      v.object({
        cursor: v.union(v.string(), v.null()),
        acc: featureAccValidator,
        totalOrgs: v.number(),
        failedOrgs: v.number(),
        sig: v.string(),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const cursor = args.cursor ?? null;
    const acc = args.acc ?? emptyFleetAcc();
    const totalOrgs = args.totalOrgs ?? 0;
    const failedOrgs = args.failedOrgs ?? 0;
    const sig = args.sig ?? catalogSignature();
    if (!dryRun) {
      await ctx.scheduler.runAfter(0, internal.platformFeatureUsage.internalRefreshFeatureUsage, { cursor, acc, totalOrgs, failedOrgs, sig });
      return { dryRun, processed: 0, counted: 0, failed: 0, done: false, scheduled: true, pageUse: [], next: null };
    }
    const r = await runFeatureUsageBatch(ctx, { cursor, acc, dryRun: true, now: Date.now(), pageSize: args.pageSize });
    return {
      dryRun,
      processed: r.processed,
      counted: r.counted,
      failed: r.failed,
      done: r.done,
      scheduled: false,
      pageUse: r.pageUse,
      next: r.done ? null : { cursor: r.continueCursor, acc: r.acc, totalOrgs: totalOrgs + r.counted, failedOrgs: failedOrgs + r.failed, sig },
    };
  },
});
