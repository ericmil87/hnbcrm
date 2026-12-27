/**
 * Ops de billing (B1). Tudo `internal*`, `dryRun` default true; quem roda é o
 * operador (`npx convex run --prod opsBilling:...` só depois de um dry run).
 * A escrita de `organizations.billing` passa pela porta
 * `lib/entitlementsOps.applySubscriptionChange`. Saída sem e-mail/telefone.
 * Ordem de migração: docs do plano de precificação (§4).
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { orgBillingValidator } from "./schema";
import { applySubscriptionChange, validateBillingChange, type OrgBillingInput } from "./lib/entitlementsOps";
import { resolveEntitlements } from "./lib/entitlements";
import { MODULE_GATE, PLANS, type GatedModule } from "./lib/plans";
import { isValidMonthKey, monthKeyUtc, monthStartUtcMs, nextMonthStartUtcMs } from "./lib/aiSpend";
import { contactKeyOf, getOrgUsageMonthly, recordAttendance, totalAttendances } from "./lib/attendanceLedger";
import { agentRunsRetentionCutoff } from "./retention";
import { rearmScheduledMessagesForOrg } from "./billingCron";
import {
  ASAAS_WEBHOOK_EVENTS,
  asaasConfig,
  asaasWebhookToken,
  asaasWebhookUrl,
  AsaasError,
  createWebhook,
  getAccountName,
  getPayment,
  getSubscription,
  isAsaasEnabled,
  listSubscriptionPaymentsPage,
  listWebhooks,
  updateWebhook,
  type AsaasPaymentStatusRow,
} from "./lib/asaasApi";
import {
  AUDIT_CODES,
  auditSubscription,
  isDivergent,
  openChargeCount,
  localOnlyFindings,
  repricedChargeCents,
  RESYNC_REFUSALS,
  remoteSubscriptionGone,
  resyncLocalRefusal,
  resyncMirrorPlan,
  resyncTargetValid,
  unpaidTrialSubscription,
  type AuditLocal,
  type AuditRemote,
  type ResyncOpenCharge,
  type ResyncRefusal,
} from "./lib/asaasAudit";
import { billingWatchExcluded } from "./lib/platformSentinel";
import {
  MANUAL_PAID_REFUSALS,
  manualPaidExpired,
  manualPaidLocalRefusal,
  parseManualPaidInput,
  type ManualPaidRefusal,
  type ManualPaidValue,
} from "./lib/manualPaid";
import { syncSubscriptionDescription } from "./lib/asaasDescription";
import { isValidCpfCnpj, maskCpfCnpj } from "./lib/brDocument";
import { dayToMs, invoiceStatusOf } from "./lib/billingInvoices";
import { billingDayOf, pastDueGraceExpired, resolvePeriod } from "./lib/billingPeriod";
import { isDeliverableEmail, maskEmailForLog } from "./lib/emailAddress";
import { repriceAfterLockExpiry } from "./lib/lockExpiry";
import { CHECKOUT_ORPHAN } from "./lib/checkoutLink";
import { UPG_ORPHAN } from "./lib/prorata";
import { firstDueDate, priceCheckout } from "./lib/checkoutPricing";
import { runAsaasCheckout } from "./lib/asaasCheckout";
import { maskDigitRuns } from "./lib/telegramFormat";
import { unsubSecretsFromEnv } from "./lib/billingUnsub";

const DAY_MS = 24 * 60 * 60 * 1000;
const LEGACY_NOTICE_DAYS = 60;

const planValidator = orgBillingValidator.fields.plan;
const statusValidator = orgBillingValidator.fields.status;

function assertInt(name: string, n: number, min: number, max: number) {
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new ConvexError(`${name} deve ser um inteiro entre ${min} e ${max}`);
  }
}

const OVERRIDE_MAX = 10_000_000;
const PRICE_LOCK_MAX_BRL = 1_000_000;

/** Módulos ligados na org que ficariam fora do plano (avisa; NUNCA desliga). */
function modulesOutsidePlan(org: Doc<"organizations">, next: OrgBillingInput, now: number): string[] {
  // Compara pelo plano, ignorando o bloqueio de status (read_only zera tudo).
  const probe = resolveEntitlements(
    { settings: org.settings, billing: { ...next, status: next.status === "legacy" ? "legacy" : "active", updatedAt: now } },
    now
  );
  const enabled = org.settings.modules ?? {};
  const out: string[] = [];
  for (const [key, gate] of Object.entries(MODULE_GATE) as [keyof typeof enabled, GatedModule][]) {
    if (enabled[key] === true && !probe.modules[gate]) out.push(String(key));
  }
  return out;
}

export const internalSetOrgPlan = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    plan: planValidator,
    status: statusValidator,
    units: v.optional(v.number()),
    extraChannels: v.optional(v.number()),
    addons: v.optional(v.object({ groups: v.optional(v.boolean()) })),
    overrides: orgBillingValidator.fields.overrides,
    priceLock: orgBillingValidator.fields.priceLock,
    /** Silencia todos os avisos de plano da org (`billing.quiet`). */
    quiet: v.optional(v.boolean()),
    trialEndsAt: v.optional(v.number()),
    /** Permite `trialEndsAt` no passado (teste vencido de propósito). */
    force: v.optional(v.boolean()),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    applied: v.boolean(),
    before: v.union(orgBillingValidator, v.null()),
    after: orgBillingValidator,
    outOfPlanModules: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const now = Date.now();

    if (args.plan === "empresa") {
      const units = args.units ?? org.billing?.units;
      if (units === undefined) throw new ConvexError("Empresa exige units (>= 1)");
      assertInt("units", units, 1, 1000);
    } else if (args.units !== undefined) {
      throw new ConvexError("units só vale para o plano Empresa");
    }
    if (args.extraChannels !== undefined) assertInt("extraChannels", args.extraChannels, 0, 1000);
    // Teto de canais extra do plano (vale também ao trocar de plano mantendo os extras gravados).
    const effectiveExtra = args.extraChannels ?? org.billing?.extraChannels ?? 0;
    const maxExtra = args.plan !== undefined ? PLANS[args.plan].maxExtraChannels : null;
    if (args.plan !== undefined && maxExtra !== null && effectiveExtra > maxExtra) {
      throw new ConvexError(
        `O plano ${PLANS[args.plan].label} aceita até ${maxExtra} canais extras (pedido: ${effectiveExtra}). Escolha um plano maior.`
      );
    }
    if (args.addons?.groups === true && args.plan !== "essencial") {
      throw new ConvexError("O add-on Grupos só existe no Essencial");
    }
    if (args.status === "trial") {
      const trialEndsAt = args.trialEndsAt ?? org.billing?.trialEndsAt;
      if (trialEndsAt === undefined) throw new ConvexError("Status trial exige trialEndsAt");
      if (trialEndsAt <= now && args.force !== true) {
        throw new ConvexError("trialEndsAt deve estar no futuro (use force para um teste já vencido)");
      }
    }
    const ov = args.overrides;
    if (ov) {
      if (ov.aiAttendances !== undefined) assertInt("overrides.aiAttendances", ov.aiAttendances, 0, OVERRIDE_MAX);
      if (ov.campaignSends !== undefined) assertInt("overrides.campaignSends", ov.campaignSends, 0, OVERRIDE_MAX);
      if (ov.channels !== undefined) assertInt("overrides.channels", ov.channels, 0, 1000);
      if (ov.groupsWithAi !== undefined) assertInt("overrides.groupsWithAi", ov.groupsWithAi, 0, 1000);
    }
    if (args.priceLock) {
      if (args.priceLock.monthlyBrl !== undefined) {
        assertInt("priceLock.monthlyBrl", args.priceLock.monthlyBrl, 0, PRICE_LOCK_MAX_BRL);
      }
      if (args.priceLock.discountPct !== undefined) {
        if (!(args.priceLock.discountPct >= 0 && args.priceLock.discountPct <= 100)) {
          throw new ConvexError("discountPct deve estar entre 0 e 100");
        }
      }
    }

    const { updatedAt: _u, ...current } = org.billing ?? ({ updatedAt: 0 } as { updatedAt: number });
    void _u;
    const next = {
      ...current,
      plan: args.plan,
      status: args.status,
      ...(args.plan === "empresa" ? { units: args.units ?? org.billing?.units } : {}),
      ...(args.extraChannels !== undefined ? { extraChannels: args.extraChannels } : {}),
      ...(args.addons !== undefined ? { addons: args.addons } : {}),
      ...(args.overrides !== undefined ? { overrides: args.overrides } : {}),
      ...(args.priceLock !== undefined ? { priceLock: args.priceLock } : {}),
      ...(args.quiet !== undefined ? { quiet: args.quiet } : {}),
      ...(args.trialEndsAt !== undefined ? { trialEndsAt: args.trialEndsAt } : {}),
    } as OrgBillingInput;
    if (args.plan !== "empresa") delete next.units;
    // Carência legada do cartão (campo sem escritor desde 08/12): sai fora do teste ou se o operador encurta o teste.
    if (next.cardGraceUntil !== undefined) {
      const shortened = args.trialEndsAt !== undefined && org.billing?.trialEndsAt !== undefined && args.trialEndsAt < org.billing.trialEndsAt;
      if (args.status !== "trial" || shortened) delete next.cardGraceUntil;
    }
    if (args.plan !== "essencial" && next.addons) next.addons = { ...next.addons, groups: undefined };

    // A MESMA validação da porta, antes do dry run: ele não aprova o que a porta recusa.
    validateBillingChange(org.billing ?? null, next, "ops");

    const outOfPlanModules = modulesOutsidePlan(org, next, now);
    if (dryRun) {
      return {
        dryRun,
        applied: false,
        before: org.billing ?? null,
        after: { ...next, updatedAt: now },
        outOfPlanModules,
      };
    }
    const wasBlocked = !resolveEntitlements(org, now).outboundAllowed;
    const res = await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { billing: next },
      source: "ops",
      reason: "internalSetOrgPlan",
    });
    // Saiu do modo leitura: as mensagens agendadas (que ficaram pending) são re-armadas.
    // Campanhas pausadas com `plan_read_only` NÃO são retomadas: o cliente retoma.
    if (wasBlocked && res.after && resolveEntitlements({ settings: org.settings, billing: res.after }, now).outboundAllowed) {
      await rearmScheduledMessagesForOrg(ctx, args.organizationId);
    }
    return { dryRun, applied: true, before: res.before, after: res.after!, outOfPlanModules };
  },
});

export const internalGrantCredits = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    attendances: v.number(),
    months: v.optional(v.number()),
    source: v.union(v.literal("pack"), v.literal("courtesy"), v.literal("migration")),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    granted: v.number(),
    expiresAt: v.number(),
    creditId: v.union(v.id("usageCredits"), v.null()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    assertInt("attendances", args.attendances, 1, 1_000_000);
    const months = args.months ?? 12;
    assertInt("months", months, 1, 36);
    const now = Date.now();
    const d = new Date(now);
    d.setUTCMonth(d.getUTCMonth() + months);
    const expiresAt = d.getTime();
    if (dryRun) return { dryRun, granted: args.attendances, expiresAt, creditId: null };
    const creditId = await ctx.db.insert("usageCredits", {
      organizationId: args.organizationId,
      kind: "ai_attendances",
      granted: args.attendances,
      consumed: 0,
      expiresAt,
      source: args.source,
      createdAt: now,
      createdBy: "ops",
    });
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "create",
      actorType: "system",
      metadata: { kind: "usage_credit", creditId, attendances: args.attendances, months, source: args.source },
      description: "Pacote de atendimentos IA creditado",
      severity: "medium",
      createdAt: now,
    });
    return { dryRun, granted: args.attendances, expiresAt, creditId };
  },
});

/**
 * Orgs sem `billing` viram `legacy` (sem plano). `legacyNoticeAt`/`legacyUntil` só são
 * gravados com `noticeAt` EXPLÍCITO; sem ele fica só `{status:"legacy"}`. Com `noticeAt`, orgs que já
 * são `legacy` mas sem `legacyNoticeAt` (as criadas pelo cadastro novo) também recebem
 * a data do aviso. SEM audit por org (`audit:"none"` na porta): o Histórico de cada org
 * não pode mostrar uma linha de billing antes do aviso; a contagem sai no retorno.
 */
export const internalBackfillLegacy = internalMutation({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    /** Data do aviso dos 60 dias (epoch ms). Padrão: agora, fixado na 1ª página. */
    noticeAt: v.optional(v.number()),
    /** Uso interno do reagendamento: preencher o aviso em orgs legacy sem data. */
    fillNotice: v.optional(v.boolean()),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    changed: v.number(),
    noticeFilled: v.number(),
    skipped: v.number(),
    noticeAt: v.number(),
    legacyUntil: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = Math.min(Math.max(Math.floor(args.pageSize ?? 100), 1), 150);
    const fillNotice = args.fillNotice ?? args.noticeAt !== undefined;
    const noticeAt = args.noticeAt ?? Date.now();
    assertInt("noticeAt", noticeAt, 0, 8_640_000_000_000_000);
    const legacyUntil = noticeAt + LEGACY_NOTICE_DAYS * DAY_MS;
    const page = await ctx.db.query("organizations").paginate({ numItems: pageSize, cursor: args.cursor ?? null });
    let changed = 0;
    let noticeFilled = 0;
    let skipped = 0;
    for (const org of page.page) {
      const current = org.billing;
      const needsLegacy = !current;
      const needsNotice = fillNotice && current?.status === "legacy" && current.legacyNoticeAt === undefined;
      if (!needsLegacy && !needsNotice) {
        skipped++;
        continue;
      }
      if (needsLegacy) changed++;
      else noticeFilled++;
      if (dryRun) continue;
      const { updatedAt: _u, ...base } = current ?? { updatedAt: 0 };
      void _u;
      await applySubscriptionChange(ctx, {
        organizationId: org._id,
        // Sem `noticeAt` explícito grava só `{status:"legacy"}`: o aviso dos 60 dias é uma
        // decisão de data do operador, nunca um padrão "agora".
        patch: {
          billing: fillNotice
            ? { ...base, status: "legacy", legacyNoticeAt: noticeAt, legacyUntil }
            : { ...base, status: "legacy" },
        },
        source: "ops",
        reason: "internalBackfillLegacy",
        audit: "none",
      });
    }
    if (!dryRun && !page.isDone) {
      await ctx.scheduler.runAfter(0, internal.opsBilling.internalBackfillLegacy, {
        cursor: page.continueCursor,
        pageSize,
        noticeAt,
        fillNotice,
        dryRun: false,
      });
    }
    return {
      dryRun,
      scanned: page.page.length,
      changed,
      noticeFilled,
      skipped,
      noticeAt,
      legacyUntil,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/** Faturas lidas para decidir "nunca pagou" (por vencimento, mais recentes primeiro; trava de leitura). */
const PAID_CHECK_INVOICES = 200;

/**
 * Alguma fatura de ASSINATURA da org já foi paga (estornada conta como paga, como `paidSubscriptionCount`)?
 * Só leitura local (o relatório não fala com o Asaas).
 */
async function hasPaidSubscriptionInvoice(ctx: QueryCtx, organizationId: Id<"organizations">): Promise<boolean> {
  const invoices = await ctx.db
    .query("billingInvoices")
    .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", organizationId))
    .order("desc")
    .take(PAID_CHECK_INVOICES);
  return invoices.some((i) => i.kind === "subscription" && (i.status === "paid" || i.status === "refunded"));
}

/** Só leitura: o "painel do operador" até existir cobrança. Sem e-mail/telefone. */
export const internalBillingReport = internalQuery({
  args: {
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    /** Obrigatório: query não lê o relógio. Quem roda passa `Date.now()`. */
    now: v.number(),
  },
  returns: v.object({
    month: v.string(),
    rows: v.array(
      v.object({
        organizationId: v.id("organizations"),
        name: v.string(),
        status: v.string(),
        plan: v.union(v.string(), v.null()),
        units: v.union(v.number(), v.null()),
        extraChannels: v.number(),
        activeChannels: v.number(),
        aiConversationsThisMonth: v.number(),
        aiAttendancesLimit: v.union(v.number(), v.null()),
        trialEndsInDays: v.union(v.number(), v.null()),
        trialEndingSoon: v.boolean(),
        /** Trava CONGELADA vencida: não reprecifica sozinha; avisar o cliente e o Eric decide. */
        frozenLockExpired: v.boolean(),
        legacyUntil: v.union(v.number(), v.null()),
        /** Cartão recorrente (PR 2): forma da assinatura (`null` sem assinatura) e cobrança recusada aberta. */
        paymentMethod: v.union(v.literal("card"), v.literal("invoice"), v.null()),
        cardIssue: v.boolean(),
        /** Fim da trava de fundador vencido há mais de 1 dia e ainda sem repreço (ex.: PUT recusado sem tokenização). */
        repriceBlocked: v.boolean(),
        /** Reembolso abortado: estorno de cobrança do ajuste falhou (ids em `adjustmentRefundIssue`). */
        adjustmentRefundIssue: v.boolean(),
        /** Atraso visível (P1.1): espelho da assinatura e carência do `past_due` (só leitura, nada corta). */
        paymentStatus: v.union(v.literal("ok"), v.literal("pending"), v.literal("overdue"), v.null()),
        currentPeriodEnd: v.union(v.number(), v.null()),
        graceUntil: v.union(v.number(), v.null()),
        /** `past_due` com `graceUntil` <= `now` da op. */
        graceExpired: v.boolean(),
        /**
         * Teste vencido (`read_only` vinda do teste ou `trial` já vencido) com assinatura vinculada no Asaas e
         * NENHUMA fatura de assinatura paga: a assinatura segue viva e cobrando. Só lista (decisão do Eric,
         * 10/12/2026): apagar no Asaas é manual. legacy/quiet nunca marcadas.
         */
        unpaidSubscriptionAfterTrial: v.boolean(),
        /** Mesmo caso com o teste AINDA válido (assinou no teste e não pagou). Só lista; legacy/quiet nunca. */
        unpaidSubscriptionInTrial: v.boolean(),
        /** "Pago até" manual ("AAAA-MM-DD"): plano pago por fora da assinatura; vencido não muda nada sozinho. */
        manualPaidUntil: v.union(v.string(), v.null()),
        manualPaidExpired: v.boolean(),
      })
    ),
    /**
     * Só na 1ª página: eventos de assinatura de checkout sem dono (órfã: checkout substituído, pago numa
     * aba antiga, divergente). O Eric estorna ou cancela por op; nunca automático para dinheiro recebido.
     */
    cardOrphans: v.array(
      v.object({
        receivedAt: v.number(),
        event: v.string(),
        organizationId: v.union(v.id("organizations"), v.null()),
        reason: v.string(),
      })
    ),
    /** Só na 1ª página: cobranças `upg:` pagas sem pedido nem fatura. O Eric decide; nada automático. */
    upgOrphans: v.array(
      v.object({
        receivedAt: v.number(),
        event: v.string(),
        organizationId: v.union(v.id("organizations"), v.null()),
        reason: v.string(),
      })
    ),
    /** `NOTIFICATION_UNSUB_SECRET` ausente/curto: e-mails de `billingNotices` ficam RETIDOS. */
    unsubSecretMissing: v.boolean(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const now = args.now;
    const month = monthKeyUtc(now);
    const pageSize = Math.min(Math.max(Math.floor(args.pageSize ?? 50), 1), 100);
    const page = await ctx.db.query("organizations").paginate({ numItems: pageSize, cursor: args.cursor ?? null });
    const rows = [];
    for (const org of page.page) {
      const ent = resolveEntitlements(org, now);
      const usage = await ctx.db
        .query("aiUsageMonthly")
        .withIndex("by_organization_and_month", (q) => q.eq("organizationId", org._id).eq("month", month))
        .unique();
      // Itera o índice (sem `take` + filtro, que subconta org com muitos canais);
      // o teto é só uma trava de segurança de leitura.
      let activeChannels = 0;
      let seen = 0;
      for await (const c of ctx.db
        .query("channelConfigs")
        .withIndex("by_organization", (q) => q.eq("organizationId", org._id))) {
        if (c.status !== "disabled") activeChannels++;
        if (++seen >= 500) break;
      }
      const trialEndsAt = org.billing?.status === "trial" ? org.billing.trialEndsAt : undefined;
      const days = trialEndsAt === undefined ? null : Math.ceil((trialEndsAt - now) / DAY_MS);
      const sub = await ctx.db
        .query("orgSubscriptions")
        .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
        .first();
      const linked = sub?.providerSubscriptionId !== undefined;
      const lockUntil = org.billing?.priceLock?.until;
      const trial = unpaidTrialSubscription(org.billing, linked, now);
      const neverPaid = trial !== null && !(await hasPaidSubscriptionInvoice(ctx, org._id));
      rows.push({
        organizationId: org._id,
        name: maskDigitRuns(org.name),
        status: ent.status,
        plan: org.billing?.plan ?? null,
        units: org.billing?.units ?? null,
        extraChannels: org.billing?.extraChannels ?? 0,
        activeChannels,
        aiConversationsThisMonth: totalAttendances(usage, await getOrgUsageMonthly(ctx, org._id, month)),
        aiAttendancesLimit: Number.isFinite(ent.limits.aiAttendances) ? ent.limits.aiAttendances : null,
        trialEndsInDays: days,
        trialEndingSoon: days !== null && days <= 7,
        frozenLockExpired:
          org.billing?.priceLock?.kind === "frozen" &&
          org.billing.priceLock.until !== undefined &&
          org.billing.priceLock.until <= now,
        legacyUntil: org.billing?.legacyUntil ?? null,
        paymentMethod: linked ? (sub?.paymentMethod === "card" ? ("card" as const) : ("invoice" as const)) : null,
        cardIssue: linked && sub?.paymentMethod === "card" && sub.cardIssue !== undefined,
        repriceBlocked: lockUntil !== undefined && lockUntil <= now - DAY_MS && repriceAfterLockExpiry(org, sub, now) !== null,
        adjustmentRefundIssue: sub?.adjustmentRefundIssue !== undefined,
        paymentStatus: sub?.paymentStatus ?? null,
        currentPeriodEnd: sub?.currentPeriodEnd ?? null,
        graceUntil: sub?.graceUntil ?? null,
        graceExpired: pastDueGraceExpired(org.billing?.status, sub?.graceUntil, now),
        unpaidSubscriptionAfterTrial: neverPaid && trial === "expired",
        unpaidSubscriptionInTrial: neverPaid && trial === "valid",
        manualPaidUntil: sub?.manualPaid ? billingDayOf(sub.manualPaid.until) : null,
        manualPaidExpired: manualPaidExpired(sub?.manualPaid?.until, now),
      });
    }
    const cardOrphans: Array<{ receivedAt: number; event: string; organizationId: Id<"organizations"> | null; reason: string }> = [];
    const upgOrphans: typeof cardOrphans = [];
    if (!args.cursor) {
      const failed = await ctx.db
        .query("billingWebhookEvents")
        .withIndex("by_status_and_received_at", (q) => q.eq("status", "failed"))
        .order("desc")
        .take(200);
      for (const e of failed) {
        if (e.error?.startsWith(UPG_ORPHAN)) {
          upgOrphans.push({ receivedAt: e.receivedAt, event: e.event, organizationId: e.organizationId ?? null, reason: e.error });
          continue;
        }
        if (!e.error?.startsWith(CHECKOUT_ORPHAN)) continue;
        cardOrphans.push({ receivedAt: e.receivedAt, event: e.event, organizationId: e.organizationId ?? null, reason: e.error });
      }
    }
    return {
      month,
      rows,
      cardOrphans,
      upgOrphans,
      unsubSecretMissing: unsubSecretsFromEnv().current === undefined,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

const BACKFILL_ORG_SCAN = 1000;
const COST_AUDIT_SCAN = 2000;

/**
 * Percorre runs `attendant` TERMINADAS COM SUCESSO e conta (ou grava, com `record`) o
 * contato distinto de cada uma que ainda não tem linha no mês. Run com erro/abortada não
 * vira atendimento (B4).
 */
async function scanAttendantRuns(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; month: string; runs: Doc<"agentRuns">[]; record: boolean }
): Promise<{ newContacts: number; inserted: number }> {
  let newContacts = 0;
  let inserted = 0;
  const seen = new Set<string>();
  for (const run of args.runs) {
    if (run.kind !== "attendant" || run.status !== "done" || !run.conversationId || !run.leadId) continue;
    const lead = await ctx.db.get(run.leadId);
    if (!lead || lead.organizationId !== args.organizationId) continue;
    const contactKey = contactKeyOf(lead);
    if (seen.has(contactKey)) continue;
    seen.add(contactKey);
    const existing = await ctx.db
      .query("aiAttendances")
      .withIndex("by_organization_and_month_and_contact", (q) =>
        q.eq("organizationId", args.organizationId).eq("month", args.month).eq("contactKey", contactKey)
      )
      .first();
    if (existing) continue;
    newContacts++;
    if (!args.record) continue;
    const res = await recordAttendance(ctx, {
      organizationId: args.organizationId,
      month: args.month,
      contactKey,
      conversationId: run.conversationId,
      firstAt: run.startedAt,
      billing: "legacy",
      mode: "backfill",
    });
    if (res.inserted) inserted++;
  }
  return { newContacts, inserted };
}

/**
 * Recria o livro `aiAttendances` de um mês a partir de `agentRuns` (kind `attendant`
 * que TERMINARAM bem: run com erro/abortada não vira atendimento, B4). Modo `backfill`:
 * insere a linha com classe `legacy` e NÃO incrementa o contador (A1: ele já foi
 * alimentado pelo claim antigo/`internalBackfillMonthlyUsage`). Idempotente.
 *
 * Aproximação: uma run `done` que decidiu "nada a enviar" (follow-up) também vira linha;
 * o livro só é cobrado a partir do B6, e o dry run mostra os números antes.
 *
 * Sem `organizationId`: pagina as ORGS por `cursor`/`pageSize`. O dry run devolve
 * `perOrg` (contatos novos por org, lendo até ${BACKFILL_ORG_SCAN} runs de cada; `truncated`
 * avisa quando passou disso); a run real agenda uma execução por org da página e a
 * próxima página de orgs.
 */
export const internalBackfillAttendances = internalMutation({
  args: {
    month: v.string(),
    organizationId: v.optional(v.id("organizations")),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    month: v.string(),
    organizationId: v.union(v.id("organizations"), v.null()),
    scannedRuns: v.number(),
    newContacts: v.number(),
    inserted: v.number(),
    scheduled: v.number(),
    perOrg: v.array(
      v.object({ organizationId: v.id("organizations"), newContacts: v.number(), truncated: v.boolean() })
    ),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    warning: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!isValidMonthKey(args.month)) throw new ConvexError("Mês inválido (use AAAA-MM)");
    const start = monthStartUtcMs(args.month);
    const end = nextMonthStartUtcMs(args.month);
    const cutoff = agentRunsRetentionCutoff(Date.now());
    const warning =
      start < cutoff
        ? `As runs de ${args.month} podem já ter sido apagadas pela retenção de agentRuns: o livro sairia incompleto.`
        : null;
    if (warning && !dryRun) throw new ConvexError(`Backfill recusado: ${warning}`);

    if (!args.organizationId) {
      const pageSize = Math.min(Math.max(Math.floor(args.pageSize ?? 20), 1), 50);
      const orgPage = await ctx.db.query("organizations").paginate({ numItems: pageSize, cursor: args.cursor ?? null });
      const perOrg: { organizationId: Id<"organizations">; newContacts: number; truncated: boolean }[] = [];
      let totalNew = 0;
      for (const org of orgPage.page) {
        if (dryRun) {
          const runs = await ctx.db
            .query("agentRuns")
            .withIndex("by_organization_and_started", (q) =>
              q.eq("organizationId", org._id).gte("startedAt", start).lt("startedAt", end)
            )
            .take(BACKFILL_ORG_SCAN + 1);
          const truncated = runs.length > BACKFILL_ORG_SCAN;
          const { newContacts } = await scanAttendantRuns(ctx, {
            organizationId: org._id,
            month: args.month,
            runs: truncated ? runs.slice(0, BACKFILL_ORG_SCAN) : runs,
            record: false,
          });
          totalNew += newContacts;
          perOrg.push({ organizationId: org._id, newContacts, truncated });
        } else {
          await ctx.scheduler.runAfter(0, internal.opsBilling.internalBackfillAttendances, {
            month: args.month,
            organizationId: org._id,
            dryRun: false,
          });
        }
      }
      if (!dryRun && !orgPage.isDone) {
        await ctx.scheduler.runAfter(0, internal.opsBilling.internalBackfillAttendances, {
          month: args.month,
          cursor: orgPage.continueCursor,
          pageSize,
          dryRun: false,
        });
      }
      return {
        dryRun,
        month: args.month,
        organizationId: null,
        scannedRuns: 0,
        newContacts: totalNew,
        inserted: 0,
        scheduled: dryRun ? 0 : orgPage.page.length,
        perOrg,
        isDone: orgPage.isDone,
        continueCursor: orgPage.isDone ? null : orgPage.continueCursor,
        warning,
      };
    }

    const organizationId = args.organizationId;
    const pageSize = Math.min(Math.max(Math.floor(args.pageSize ?? 150), 1), 200);
    const page = await ctx.db
      .query("agentRuns")
      .withIndex("by_organization_and_started", (q) =>
        q.eq("organizationId", organizationId).gte("startedAt", start).lt("startedAt", end)
      )
      .paginate({ numItems: pageSize, cursor: args.cursor ?? null });
    const { newContacts, inserted } = await scanAttendantRuns(ctx, {
      organizationId,
      month: args.month,
      runs: page.page,
      record: !dryRun,
    });
    if (!dryRun && !page.isDone) {
      await ctx.scheduler.runAfter(0, internal.opsBilling.internalBackfillAttendances, {
        month: args.month,
        organizationId,
        cursor: page.continueCursor,
        pageSize,
        dryRun: false,
      });
    }
    return {
      dryRun,
      month: args.month,
      organizationId,
      scannedRuns: page.page.length,
      newContacts,
      inserted,
      scheduled: 0,
      perOrg: [],
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      warning,
    };
  },
});

/**
 * Só leitura: runs concluídas com custo 0 ou ausente, por tipo e provedor, nos últimos
 * `sinceDays` (≤ 30). Mostra onde o custo some (ex.: provedor que não manda `usage` no
 * stream). Pagina por org; sem texto, e-mail ou telefone na saída.
 */
export const internalCostAudit = internalQuery({
  args: {
    sinceDays: v.optional(v.number()),
    /** Obrigatório: query não lê o relógio. */
    now: v.number(),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    sinceDays: v.number(),
    rows: v.array(
      v.object({
        kind: v.string(),
        provider: v.string(),
        finishedRuns: v.number(),
        zeroCostRuns: v.number(),
        noTokensRuns: v.number(),
      })
    ),
    /** Orgs desta página com mais runs que o teto de leitura (a contagem delas está cortada). */
    truncatedOrgs: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const sinceDays = args.sinceDays ?? 30;
    assertInt("sinceDays", sinceDays, 1, 30);
    const since = args.now - sinceDays * DAY_MS;
    const pageSize = Math.min(Math.max(Math.floor(args.pageSize ?? 25), 1), 50);
    const page = await ctx.db.query("organizations").paginate({ numItems: pageSize, cursor: args.cursor ?? null });
    const agg = new Map<string, { kind: string; provider: string; finishedRuns: number; zeroCostRuns: number; noTokensRuns: number }>();
    let truncatedOrgs = 0;
    for (const org of page.page) {
      const runs = await ctx.db
        .query("agentRuns")
        .withIndex("by_organization_and_started", (q) => q.eq("organizationId", org._id).gte("startedAt", since))
        .take(COST_AUDIT_SCAN + 1);
      if (runs.length > COST_AUDIT_SCAN) {
        truncatedOrgs++;
        runs.length = COST_AUDIT_SCAN;
      }
      for (const run of runs) {
        if (run.finishedAt === undefined || run.status === "running") continue;
        const provider = run.provider ?? "desconhecido";
        const key = `${run.kind}|${provider}`;
        const row = agg.get(key) ?? { kind: run.kind, provider, finishedRuns: 0, zeroCostRuns: 0, noTokensRuns: 0 };
        row.finishedRuns++;
        if (!run.costUsdEstimate) row.zeroCostRuns++;
        if (!run.promptTokens && !run.completionTokens) row.noTokensRuns++;
        agg.set(key, row);
      }
    }
    return { sinceDays, rows: [...agg.values()], truncatedOrgs, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

const ACTIVITY_DAYS = 30;
const ACTIVITY_SCAN_CAP = 1000;

/**
 * Só leitura: atividade dos últimos 30 dias por org, para reconferir as `canceled` ANTES do
 * deploy do B7 (que transforma `canceled` em corte real de IA e envio) e devolver a `legacy`
 * quem voltou a usar. Sem e-mail, telefone nem texto de mensagem; o nome da org sai mascarado.
 * Contagens são limitadas (`capped`) para não estourar leitura.
 */
export const internalOrgActivityReport = internalQuery({
  args: {
    /** Obrigatório: query não lê o relógio. */
    now: v.number(),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    since: v.number(),
    rows: v.array(
      v.object({
        organizationId: v.id("organizations"),
        name: v.string(),
        status: v.string(),
        plan: v.union(v.string(), v.null()),
        createdAt: v.number(),
        humanMembers: v.number(),
        activeChannels: v.number(),
        conversationsActive30d: v.number(),
        inboundConversations30d: v.number(),
        lastMessageAt: v.union(v.number(), v.null()),
        leadsCreated30d: v.number(),
        aiRuns30d: v.number(),
        capped: v.boolean(),
        /** Conta `canceled` com sinal de uso: candidata a voltar para `legacy` antes do corte. */
        looksActive: v.boolean(),
      })
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const since = args.now - ACTIVITY_DAYS * DAY_MS;
    const pageSize = Math.min(Math.max(Math.floor(args.pageSize ?? 25), 1), 50);
    const page = await ctx.db.query("organizations").paginate({ numItems: pageSize, cursor: args.cursor ?? null });
    const rows = [];
    for (const org of page.page) {
      let capped = false;
      const members = await ctx.db
        .query("teamMembers")
        .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
        .take(ACTIVITY_SCAN_CAP + 1);
      if (members.length > ACTIVITY_SCAN_CAP) capped = true;
      const humanMembers = members.filter((m) => m.type === "human" && m.removedAt === undefined && m.status !== "inactive").length;

      let activeChannels = 0;
      let seenChannels = 0;
      for await (const c of ctx.db
        .query("channelConfigs")
        .withIndex("by_organization", (q) => q.eq("organizationId", org._id))) {
        if (c.status === "active") activeChannels++;
        if (++seenChannels >= 500) {
          capped = true;
          break;
        }
      }

      const convs = await ctx.db
        .query("conversations")
        .withIndex("by_organization_and_last_message", (q) => q.eq("organizationId", org._id).gte("lastMessageAt", since))
        .order("desc")
        .take(ACTIVITY_SCAN_CAP + 1);
      if (convs.length > ACTIVITY_SCAN_CAP) capped = true;
      const counted = convs.slice(0, ACTIVITY_SCAN_CAP);
      const inboundConversations30d = counted.filter((c) => (c.lastInboundAt ?? 0) >= since).length;

      const leads = await ctx.db
        .query("leads")
        .withIndex("by_organization_and_created", (q) => q.eq("organizationId", org._id).gte("createdAt", since))
        .take(ACTIVITY_SCAN_CAP + 1);
      if (leads.length > ACTIVITY_SCAN_CAP) capped = true;
      const runs = await ctx.db
        .query("agentRuns")
        .withIndex("by_organization_and_started", (q) => q.eq("organizationId", org._id).gte("startedAt", since))
        .take(ACTIVITY_SCAN_CAP + 1);
      if (runs.length > ACTIVITY_SCAN_CAP) capped = true;

      const leadsCreated30d = Math.min(leads.length, ACTIVITY_SCAN_CAP);
      const aiRuns30d = Math.min(runs.length, ACTIVITY_SCAN_CAP);
      const status = org.billing ? org.billing.status : "none";
      rows.push({
        organizationId: org._id,
        name: maskDigitRuns(org.name),
        status,
        plan: org.billing?.plan ?? null,
        createdAt: org.createdAt,
        humanMembers,
        activeChannels,
        conversationsActive30d: counted.length,
        inboundConversations30d,
        lastMessageAt: counted[0]?.lastMessageAt ?? null,
        leadsCreated30d,
        aiRuns30d,
        capped,
        looksActive:
          status === "canceled" &&
          (activeChannels > 0 || counted.length > 0 || leadsCreated30d > 0 || aiRuns30d > 0),
      });
    }
    return { since, rows, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

// ── Asaas (cobrança): ops ───────────────────────────────────────────────────
// Actions (fetch) em `internal*`, `dryRun` padrão true. Só `lib/asaasApi.ts` fala com o Asaas.

/** "Acme Comércio Ltda" -> "Acm•••" (confirma a conta certa sem expor o nome inteiro). */
function maskName(name: string | null): string | null {
  if (!name) return null;
  const clean = maskDigitRuns(name).trim();
  return `${clean.slice(0, 3)}•••`;
}

/** Confirma a chave e o ambiente (sandbox x produção) e devolve o nome da conta mascarado. */
export const internalAsaasPing = internalAction({
  args: {},
  returns: v.object({
    enabled: v.boolean(),
    env: v.union(v.literal("production"), v.literal("sandbox"), v.null()),
    ok: v.boolean(),
    accountName: v.union(v.string(), v.null()),
    webhookTokenConfigured: v.boolean(),
  }),
  handler: async () => {
    const cfg = asaasConfig();
    const webhookTokenConfigured = (asaasWebhookToken()?.length ?? 0) >= 32;
    if (!cfg) return { enabled: false, env: null, ok: false, accountName: null, webhookTokenConfigured };
    try {
      return { enabled: true, env: cfg.env, ok: true, accountName: maskName(await getAccountName()), webhookTokenConfigured };
    } catch {
      return { enabled: true, env: cfg.env, ok: false, accountName: null, webhookTokenConfigured };
    }
  },
});

/**
 * Cria o webhook no Asaas (`${CONVEX_SITE_URL}/webhooks/asaas`, token = `ASAAS_WEBHOOK_TOKEN`,
 * eventos de pagamento e de assinatura). Idempotente: se já existe um webhook com a mesma URL, não
 * duplica. `email`: caixa que o Asaas avisa se a fila do webhook parar (obrigatório no Asaas).
 */
export const internalAsaasConfigureWebhook = internalAction({
  args: { dryRun: v.optional(v.boolean()), email: v.optional(v.string()) },
  returns: v.object({
    dryRun: v.boolean(),
    action: v.union(v.literal("exists"), v.literal("would_create"), v.literal("created")),
    url: v.string(),
    events: v.array(v.string()),
  }),
  handler: async (_ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!isAsaasEnabled()) throw new ConvexError("Chave da API do Asaas não configurada neste deployment");
    const token = asaasWebhookToken();
    if (!token || token.length < 32) throw new ConvexError("Token do webhook do Asaas ausente ou com menos de 32 caracteres");
    const site = process.env.CONVEX_SITE_URL?.trim();
    if (!site) throw new ConvexError("CONVEX_SITE_URL ausente neste deployment");
    const url = asaasWebhookUrl(site);
    const existing = (await listWebhooks()).find((w) => w.url === url);
    if (existing) return { dryRun, action: "exists" as const, url, events: [...ASAAS_WEBHOOK_EVENTS] };
    if (dryRun) return { dryRun, action: "would_create" as const, url, events: [...ASAAS_WEBHOOK_EVENTS] };
    const email = args.email?.trim().toLowerCase();
    if (!email || !isDeliverableEmail(email)) throw new ConvexError("Informe `email` (caixa de avisos do webhook) para criar de verdade");
    await createWebhook({ name: "HNBCRM", url, email, authToken: token });
    return { dryRun, action: "created" as const, url, events: [...ASAAS_WEBHOOK_EVENTS] };
  },
});

/**
 * Atualiza a LISTA DE EVENTOS do webhook já criado (`internalAsaasConfigureWebhook` devolve `exists` e
 * não mexe nele): o cartão recorrente precisa de `CHECKOUT_PAID`, `CHECKOUT_EXPIRED`,
 * `SUBSCRIPTION_CREATED` e `PAYMENT_CREDIT_CARD_CAPTURE_REFUSED` (D15). Grava a UNIÃO dos eventos já
 * ligados com `ASAAS_WEBHOOK_EVENTS` (nunca desliga nada). Dry run (padrão) só mostra o que falta.
 * `email` opcional (a caixa de avisos da fila; sai mascarado). Sem webhook da URL: `missing`.
 */
export const internalAsaasUpdateWebhookEvents = internalAction({
  args: { dryRun: v.optional(v.boolean()), email: v.optional(v.string()) },
  returns: v.object({
    dryRun: v.boolean(),
    action: v.union(v.literal("missing"), v.literal("up_to_date"), v.literal("would_update"), v.literal("updated")),
    url: v.string(),
    missingEvents: v.array(v.string()),
    events: v.array(v.string()),
    email: v.union(v.string(), v.null()),
  }),
  handler: async (_ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!isAsaasEnabled()) throw new ConvexError("Chave da API do Asaas não configurada neste deployment");
    const site = process.env.CONVEX_SITE_URL?.trim();
    if (!site) throw new ConvexError("CONVEX_SITE_URL ausente neste deployment");
    const url = asaasWebhookUrl(site);
    const email = args.email?.trim().toLowerCase();
    if (email !== undefined && email !== "" && !isDeliverableEmail(email)) throw new ConvexError("`email` inválido");
    const maskedEmail = email ? maskEmailForLog(email) : null;
    const existing = (await listWebhooks()).find((w) => w.url === url);
    if (!existing?.id) {
      const all = [...ASAAS_WEBHOOK_EVENTS];
      return { dryRun, action: "missing" as const, url, missingEvents: all, events: all, email: maskedEmail };
    }
    // UNIÃO: o que já está ligado no Asaas (inclusive eventos que o app não lista) continua ligado.
    const current = new Set(existing.events ?? []);
    const missingEvents = ASAAS_WEBHOOK_EVENTS.filter((e) => !current.has(e));
    const events = [...current, ...missingEvents];
    if (missingEvents.length === 0) return { dryRun, action: "up_to_date" as const, url, missingEvents, events, email: maskedEmail };
    if (dryRun) return { dryRun, action: "would_update" as const, url, missingEvents, events, email: maskedEmail };
    await updateWebhook(existing.id, { events, ...(email ? { email } : {}) });
    return { dryRun, action: "updated" as const, url, missingEvents, events, email: maskedEmail };
  },
});

/**
 * Venda manual: cria cliente + assinatura no Asaas para uma org, com preço NEGOCIADO opcional
 * (`valueBrl` = valor de CADA cobrança, mensal ou anual; fundador, preço travado, Empresa). Sem
 * `valueBrl` usa o catálogo (+ `priceLock` da org). O status/plano da org NÃO muda: só o pagamento
 * confirmado (webhook) libera o plano. Saída sem documento nem e-mail.
 */
export const internalAsaasCreateSubscriptionForOrg = internalAction({
  args: {
    organizationId: v.id("organizations"),
    plan: v.union(v.literal("essencial"), v.literal("profissional"), v.literal("escala"), v.literal("empresa")),
    cycle: v.union(v.literal("monthly"), v.literal("yearly")),
    valueBrl: v.optional(v.number()),
    groupsAddon: v.optional(v.boolean()),
    billingName: v.string(),
    document: v.string(),
    billingEmail: v.string(),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    plan: v.string(),
    cycle: v.string(),
    chargeBrl: v.number(),
    monthlyBrl: v.number(),
    nextDueDate: v.string(),
    document: v.string(),
    invoiceUrl: v.union(v.string(), v.null()),
    created: v.boolean(),
  }),
  handler: async (ctx, args): Promise<{
    dryRun: boolean;
    plan: string;
    cycle: string;
    chargeBrl: number;
    monthlyBrl: number;
    nextDueDate: string;
    document: string;
    invoiceUrl: string | null;
    created: boolean;
  }> => {
    const dryRun = args.dryRun !== false;
    if (!dryRun && !isAsaasEnabled()) throw new ConvexError("Chave da API do Asaas não configurada neste deployment");
    if (!isValidCpfCnpj(args.document)) throw new ConvexError("CPF/CNPJ inválido");
    const billingEmail = args.billingEmail.trim().toLowerCase();
    if (!isDeliverableEmail(billingEmail)) throw new ConvexError("E-mail financeiro inválido");
    const billingName = args.billingName.trim();
    if (billingName.length < 2 || billingName.length > 120) throw new ConvexError("billingName deve ter 2 a 120 caracteres");
    if (args.valueBrl !== undefined && !(Number.isFinite(args.valueBrl) && args.valueBrl > 0 && args.valueBrl <= 1_000_000)) {
      throw new ConvexError("valueBrl deve estar entre 0 e 1.000.000");
    }
    if (args.plan === "empresa" && args.valueBrl === undefined) {
      throw new ConvexError("Empresa não tem preço de tabela: informe valueBrl (valor de cada cobrança)");
    }
    const info = await ctx.runQuery(internal.billingAsaas.internalCheckoutContextOps, { organizationId: args.organizationId });
    if ((info.status === "active" || info.status === "past_due") && info.providerSubscriptionId) {
      throw new ConvexError("A org já tem assinatura no Asaas (evita cobrança em duplicidade)");
    }
    const now = Date.now();
    let chargeBrl: number;
    let monthlyBrl: number;
    if (args.valueBrl !== undefined) {
      chargeBrl = Math.round(args.valueBrl * 100) / 100;
      monthlyBrl = Math.round((args.cycle === "yearly" ? chargeBrl / 10 : chargeBrl) * 100) / 100;
    } else {
      const priced = priceCheckout({
        plan: args.plan,
        cycle: args.cycle,
        groupsAddon: args.groupsAddon === true,
        billing: { plan: info.plan ?? undefined, extraChannels: info.extraChannels, priceLock: info.priceLock ?? undefined },
        now,
      });
      if (!priced.ok) throw new ConvexError("Plano ou add-on inválido para o preço de tabela");
      chargeBrl = priced.price.chargeBrl;
      monthlyBrl = priced.price.monthlyBrl;
    }
    const trialValid = info.status === "trial" && info.trialEndsAt !== null && info.trialEndsAt > now;
    const nextDueDate = firstDueDate(now, trialValid ? (info.trialEndsAt ?? undefined) : undefined);
    const summary = {
      dryRun,
      plan: args.plan,
      cycle: args.cycle,
      chargeBrl,
      monthlyBrl,
      nextDueDate,
      document: maskCpfCnpj(args.document),
    };
    if (dryRun) return { ...summary, invoiceUrl: null, created: false };
    const out = await runAsaasCheckout(ctx, {
      organizationId: args.organizationId,
      plan: args.plan,
      cycle: args.cycle,
      groupsAddon: args.groupsAddon === true,
      extraChannels: info.extraChannels,
      billingName,
      document: args.document,
      billingEmail,
      monthlyBrl,
      chargeBrl,
      nextDueDate,
      quiet: info.quiet,
      previousSubscriptionId: info.providerSubscriptionId,
      viaOps: true,
    });
    return { ...summary, invoiceUrl: out.invoiceUrl, created: true };
  },
});

/**
 * Relê no Asaas as faturas ABERTAS (pending/overdue) e corrige o status local (cancelada, paga,
 * estornada, vencida). Conserta fatura que ficou "Aguardando pagamento" depois de assinatura
 * cancelada. Corrige SÓ a fatura: uma que o Asaas diz PAGA e o app não processou vem em
 * `paidNotProcessed` (o estado da org é decisão do operador). `dryRun` padrão true; pagina por
 * `cursor`/`pageSize` (rode de novo com o `continueCursor` até `isDone`). Saída sem PII.
 */
export const internalReconcileInvoices = internalAction({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    unchanged: v.number(),
    changes: v.array(
      v.object({ invoiceId: v.id("billingInvoices"), from: v.string(), to: v.string(), applied: v.boolean() })
    ),
    paidNotProcessed: v.array(v.id("billingInvoices")),
    errors: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!isAsaasEnabled()) throw new ConvexError("Chave da API do Asaas não configurada neste deployment");
    const page: {
      items: Array<{ invoiceId: Id<"billingInvoices">; organizationId: Id<"organizations">; providerPaymentId: string; status: string }>;
      isDone: boolean;
      continueCursor: string;
    } = await ctx.runQuery(internal.billingAsaas.internalOpenInvoicesPage, {
      organizationId: args.organizationId,
      cursor: args.cursor,
      pageSize: args.pageSize,
    });
    const changes: Array<{ invoiceId: Id<"billingInvoices">; from: string; to: string; applied: boolean }> = [];
    const paidNotProcessed: Id<"billingInvoices">[] = [];
    let unchanged = 0;
    let errors = 0;
    for (const item of page.items) {
      let next: "pending" | "paid" | "overdue" | "canceled" | "refunded";
      let paidAt: number | undefined;
      try {
        const payment = await getPayment(item.providerPaymentId);
        next = invoiceStatusOf({ status: payment.status, deleted: payment.deleted });
        paidAt = dayToMs(payment.paymentDate ?? payment.confirmedDate ?? undefined);
      } catch (e) {
        if (e instanceof AsaasError && e.status === 404) next = "canceled";
        else {
          errors++;
          continue;
        }
      }
      if (next === item.status) {
        unchanged++;
        continue;
      }
      if (next === "paid") {
        paidNotProcessed.push(item.invoiceId);
        if (!dryRun) {
          await ctx.runMutation(internal.billingAsaas.internalSetInvoiceStatus, { invoiceId: item.invoiceId, status: "paid", paidAt });
        }
        changes.push({ invoiceId: item.invoiceId, from: item.status, to: next, applied: !dryRun });
        continue;
      }
      if (!dryRun) await ctx.runMutation(internal.billingAsaas.internalSetInvoiceStatus, { invoiceId: item.invoiceId, status: next });
      changes.push({ invoiceId: item.invoiceId, from: item.status, to: next, applied: !dryRun });
    }
    return {
      dryRun,
      scanned: page.items.length,
      unchanged,
      changes,
      paidNotProcessed,
      errors,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

/**
 * Preenche `orgSubscriptions.currentPeriodStart/End` das orgs `active`/`past_due` com assinatura Asaas
 * que pagaram ANTES de o app gravar o fim do ciclo. Mesma regra do app: vencimento da última fatura de
 * assinatura paga da assinatura atual (início) + 1 ciclo (fim). Sem fatura paga: pula (nada a inferir).
 * `dryRun` padrão true; pagina por `cursor`/`pageSize` (a execução real se reagenda sozinha). Sem audit
 * por org (`audit:"none"`, como `internalBackfillLegacy`); a saída traz só ids de org e datas, sem PII.
 */
export const internalBackfillPeriodEnd = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    skipped: v.number(),
    noPaidInvoice: v.number(),
    changes: v.array(
      v.object({ organizationId: v.id("organizations"), periodStart: v.number(), periodEnd: v.number(), applied: v.boolean() })
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = Math.min(Math.max(Math.floor(args.pageSize ?? 50), 1), 100);
    let rows: Doc<"orgSubscriptions">[];
    let isDone = true;
    let continueCursor = "";
    if (args.organizationId) {
      const orgId = args.organizationId;
      const one = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).first();
      rows = one ? [one] : [];
    } else {
      const page = await ctx.db.query("orgSubscriptions").paginate({ numItems: pageSize, cursor: args.cursor ?? null });
      rows = page.page;
      isDone = page.isDone;
      continueCursor = page.continueCursor;
    }
    let skipped = 0;
    let noPaidInvoice = 0;
    const changes: Array<{ organizationId: Id<"organizations">; periodStart: number; periodEnd: number; applied: boolean }> = [];
    for (const sub of rows) {
      if (sub.billingProvider !== "asaas" || !sub.providerSubscriptionId || sub.currentPeriodEnd !== undefined) {
        skipped++;
        continue;
      }
      const org = await ctx.db.get(sub.organizationId);
      if (!org?.billing || (org.billing.status !== "active" && org.billing.status !== "past_due")) {
        skipped++;
        continue;
      }
      const invoices = await ctx.db
        .query("billingInvoices")
        .withIndex("by_organization_and_due_date", (q) => q.eq("organizationId", sub.organizationId))
        .order("desc")
        .take(200);
      const period = resolvePeriod({ cycle: sub.billingCycle, invoices, subscriptionIds: [sub.providerSubscriptionId] });
      if (period.periodStart === null || period.periodEnd === null) {
        noPaidInvoice++;
        continue;
      }
      changes.push({ organizationId: sub.organizationId, periodStart: period.periodStart, periodEnd: period.periodEnd, applied: !dryRun });
      if (dryRun) continue;
      await applySubscriptionChange(ctx, {
        organizationId: sub.organizationId,
        patch: {
          subscription: {
            currentPeriodEnd: period.periodEnd,
            ...(sub.currentPeriodStart === undefined ? { currentPeriodStart: period.periodStart } : {}),
          },
        },
        source: "ops",
        reason: "internalBackfillPeriodEnd",
        audit: "none",
      });
    }
    if (!dryRun && !isDone) {
      await ctx.scheduler.runAfter(0, internal.opsBilling.internalBackfillPeriodEnd, { cursor: continueCursor, pageSize, dryRun: false });
    }
    return { dryRun, scanned: rows.length, skipped, noPaidInvoice, changes, isDone, continueCursor };
  },
});

/**
 * Descrição da assinatura no Asaas (v0.84.1): as assinaturas criadas pelo Checkout do Asaas nasceram com
 * `description` vazia (e as cobranças herdam vazio). Percorre `orgSubscriptions` com assinatura vinculada
 * (legacy sem assinatura nunca entra), relê cada uma na API e, só onde a descrição está vazia ou no formato
 * antigo (`descriptionNeedsUpdate`), grava a esperada (`expectedSubscriptionDescription`) pela porta
 * (`setSubscriptionDescription`: só descrição + `updatePendingPayments:false`, nunca valor nem `nextDueDate`;
 * cobranças já geradas, inclusive as com valor antigo de propósito, não mudam). Assinatura apagada/inativa, org
 * cancelada ou com cancelamento agendado: pula. `dryRun` padrão true; pagina por `cursor`/`pageSize` (rode de
 * novo com o `continueCursor` até `isDone`). Saída só com ids de org e contagens (sem PII, sem texto do Asaas).
 */
export const internalAsaasBackfillSubscriptionDescriptions = internalAction({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    skipped: v.number(),
    inactive: v.number(),
    unchanged: v.number(),
    toUpdate: v.number(),
    updated: v.number(),
    errors: v.number(),
    organizationIds: v.array(v.id("organizations")),
    failedOrganizationIds: v.array(v.id("organizations")),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    if (!isAsaasEnabled()) throw new ConvexError("Chave da API do Asaas não configurada neste deployment");
    const page: {
      items: Array<{ organizationId: Id<"organizations">; providerSubscriptionId: string; expected: string | null }>;
      isDone: boolean;
      continueCursor: string;
    } = await ctx.runQuery(internal.billingAsaas.internalDescriptionPage, {
      organizationId: args.organizationId,
      cursor: args.cursor,
      pageSize: args.pageSize,
    });
    let skipped = 0;
    let inactive = 0;
    let unchanged = 0;
    let updated = 0;
    let errors = 0;
    const organizationIds: Id<"organizations">[] = [];
    const failedOrganizationIds: Id<"organizations">[] = [];
    for (const item of page.items) {
      if (item.expected === null) {
        skipped++;
        continue;
      }
      const out = await syncSubscriptionDescription(item.providerSubscriptionId, item.expected, { dryRun });
      if (out.outcome === "inactive") inactive++;
      else if (out.outcome === "unchanged") unchanged++;
      else if (out.outcome === "failed") {
        errors++;
        failedOrganizationIds.push(item.organizationId);
      } else {
        organizationIds.push(item.organizationId);
        if (out.outcome === "updated") updated++;
      }
    }
    return {
      dryRun,
      scanned: page.items.length,
      skipped,
      inactive,
      unchanged,
      toUpdate: organizationIds.length,
      updated,
      errors,
      organizationIds,
      failedOrganizationIds,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

// ── Auditoria local × Asaas da assinatura (P2.2, N8): SÓ LEITURA ───────────
// Nenhuma mutation, nenhum PUT/POST/DELETE no Asaas (só `getSubscription` e `listSubscriptionPaymentsPage`,
// ambos GET). Por isso não há `dryRun`: não existe execução "de verdade" que escreva. legacy/quiet ficam fora
// (nem chamam a API). Saída sem PII: id e nome da org (dígitos mascarados), status e divergências.

/** Chamadas ao Asaas por org: 1 GET da assinatura + até `AUDIT_PAYMENT_PAGES` páginas de cobranças. */
const AUDIT_PAYMENT_PAGES = 3;
const AUDIT_PAYMENT_PAGE_SIZE = 100;
/** Teto de chamadas ao Asaas por execução: o `pageSize` é limitado para nunca passar disso. */
const AUDIT_MAX_API_CALLS = 80;
const AUDIT_MAX_PAGE_SIZE = Math.floor(AUDIT_MAX_API_CALLS / (1 + AUDIT_PAYMENT_PAGES));
/** Relógio da action (limite do Convex: 10 min). Passou disso, as orgs restantes da página saem `unknown`. */
const AUDIT_TIME_BUDGET_MS = 8 * 60 * 1000;
/** Orgs sem assinatura vinculada lidas na 1ª página (trava de leitura; hoje são poucas). */
const AUDIT_UNLINKED_SCAN = 500;

const auditLocalValidator = v.object({
  status: v.union(v.string(), v.null()),
  cancelAt: v.union(v.number(), v.null()),
  chargeCents: v.union(v.number(), v.null()),
  billingCycle: v.union(v.literal("monthly"), v.literal("yearly"), v.literal("quarterly"), v.null()),
  paymentMethod: v.union(v.literal("card"), v.literal("invoice"), v.null()),
  currentPeriodEnd: v.union(v.number(), v.null()),
  paymentStatus: v.union(v.literal("ok"), v.literal("pending"), v.literal("overdue"), v.null()),
  scheduledChange: v.union(
    v.object({ cycle: v.union(v.literal("monthly"), v.literal("yearly")), chargeCents: v.number(), effectiveAt: v.number() }),
    v.null()
  ),
  pendingAdjustment: v.union(v.object({ chargeCents: v.number(), cycle: v.union(v.literal("monthly"), v.literal("yearly")) }), v.null()),
  pendingUpgrade: v.boolean(),
  /** Repreço do fim da trava em vigor (`repricedChargeCents`): o Asaas cobra este valor e `chargeCents` ainda não. */
  repricedChargeCents: v.union(v.number(), v.null()),
  /** "Pago até" manual (meia-noite UTC). */
  manualPaidUntil: v.union(v.number(), v.null()),
});

type AuditPageItem = {
  organizationId: Id<"organizations">;
  name: string;
  providerSubscriptionId: string;
  local: {
    status: string | null;
    cancelAt: number | null;
    chargeCents: number | null;
    billingCycle: "monthly" | "yearly" | "quarterly" | null;
    paymentMethod: "card" | "invoice" | null;
    currentPeriodEnd: number | null;
    paymentStatus: "ok" | "pending" | "overdue" | null;
    scheduledChange: { cycle: "monthly" | "yearly"; chargeCents: number; effectiveAt: number } | null;
    pendingAdjustment: { chargeCents: number; cycle: "monthly" | "yearly" } | null;
    pendingUpgrade: boolean;
    repricedChargeCents: number | null;
    manualPaidUntil: number | null;
  };
};
type AuditUnlinked = {
  organizationId: Id<"organizations">;
  name: string;
  status: string;
  code: "subscription_unlinked" | "manual_paid_expired";
};

const unlinkedValidator = v.object({
  organizationId: v.id("organizations"),
  name: v.string(),
  status: v.string(),
  code: v.union(v.literal("subscription_unlinked"), v.literal("manual_paid_expired")),
});

/**
 * Org pagante (`active`/`past_due`) com provedor Asaas, sem `cancelAt` e SEM `providerSubscriptionId`: o espelho
 * diz que cobra pelo Asaas, mas não há assinatura para auditar (o índice da auditoria só lê vinculadas).
 * Com `manualPaid` a falta de assinatura é esperada: só aparece quando o "pago até" venceu (informativo).
 */
function unlinkedOf(org: Doc<"organizations"> | null, sub: Doc<"orgSubscriptions">, now: number): AuditUnlinked | null {
  if (!org || billingWatchExcluded(org.billing)) return null;
  if (sub.providerSubscriptionId || sub.billingProvider !== "asaas" || sub.cancelAt !== undefined) return null;
  const status = org.billing?.status;
  if (status !== "active" && status !== "past_due") return null;
  if (sub.manualPaid && !manualPaidExpired(sub.manualPaid.until, now)) return null;
  const code = sub.manualPaid ? ("manual_paid_expired" as const) : ("subscription_unlinked" as const);
  return { organizationId: org._id, name: maskDigitRuns(org.name), status, code };
}

/** Página de assinaturas vinculadas para a auditoria. Interna: o id do Asaas só vai à action, nunca à saída. */
export const internalAuditSubscriptionsPage = internalQuery({
  args: {
    organizationId: v.optional(v.id("organizations")),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.number(),
    /** Query não lê o relógio: a action passa `Date.now()`. */
    now: v.number(),
  },
  returns: v.object({
    items: v.array(
      v.object({
        organizationId: v.id("organizations"),
        name: v.string(),
        providerSubscriptionId: v.string(),
        local: auditLocalValidator,
      })
    ),
    skipped: v.number(),
    /** Só na 1ª página (ou com `organizationId`). */
    unlinked: v.array(unlinkedValidator),
    unlinkedTruncated: v.boolean(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const orgId = args.organizationId;
    const numItems = Math.min(Math.max(Math.floor(args.pageSize), 1), AUDIT_MAX_PAGE_SIZE);
    let rows: Doc<"orgSubscriptions">[];
    let isDone = true;
    let continueCursor = "";
    const unlinked: AuditUnlinked[] = [];
    let unlinkedTruncated = false;
    if (orgId) {
      const one = await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", orgId)).first();
      rows = one ? [one] : [];
    } else {
      // Range "qualquer string" no índice: só as assinaturas vinculadas (id ausente fica antes de "").
      const page = await ctx.db
        .query("orgSubscriptions")
        .withIndex("by_provider_subscription", (q) => q.gt("providerSubscriptionId", ""))
        .paginate({ numItems, cursor: args.cursor ?? null });
      rows = page.page;
      isDone = page.isDone;
      continueCursor = page.continueCursor;
      if (!args.cursor) {
        // Mesmo índice, faixa "sem id": só as assinaturas NÃO vinculadas (sem `.paginate()` extra).
        const loose = await ctx.db
          .query("orgSubscriptions")
          .withIndex("by_provider_subscription", (q) => q.eq("providerSubscriptionId", undefined))
          // As mais novas primeiro: se passar do teto, o corte fica nas mais antigas.
          .order("desc")
          .take(AUDIT_UNLINKED_SCAN + 1);
        unlinkedTruncated = loose.length > AUDIT_UNLINKED_SCAN;
        for (const sub of loose.slice(0, AUDIT_UNLINKED_SCAN)) {
          const u = unlinkedOf(await ctx.db.get(sub.organizationId), sub, args.now);
          if (u) unlinked.push(u);
        }
      }
    }
    let skipped = 0;
    const items: AuditPageItem[] = [];
    for (const sub of rows) {
      const org = await ctx.db.get(sub.organizationId);
      if (!sub.providerSubscriptionId || sub.billingProvider === "manual") {
        // Com `organizationId`: a org sem assinatura vinculada também é apontada.
        const u = orgId ? unlinkedOf(org, sub, args.now) : null;
        if (u) unlinked.push(u);
        else skipped++;
        continue;
      }
      // VIP (legacy + quiet) e org sem billing: fora de tudo, nem chegam à API.
      if (!org || billingWatchExcluded(org.billing)) {
        skipped++;
        continue;
      }
      const sc = sub.scheduledChange;
      const adj = sub.pendingAdjustment;
      items.push({
        organizationId: org._id,
        name: maskDigitRuns(org.name),
        providerSubscriptionId: sub.providerSubscriptionId,
        local: {
          status: org.billing?.status ?? null,
          cancelAt: sub.cancelAt ?? null,
          chargeCents: sub.chargeCents ?? null,
          billingCycle: sub.billingCycle ?? null,
          paymentMethod: sub.paymentMethod ?? null,
          currentPeriodEnd: sub.currentPeriodEnd ?? null,
          paymentStatus: sub.paymentStatus ?? null,
          scheduledChange: sc ? { cycle: sc.cycle, chargeCents: sc.chargeCents, effectiveAt: sc.effectiveAt } : null,
          pendingAdjustment: adj ? { chargeCents: adj.chargeCents, cycle: adj.cycle } : null,
          pendingUpgrade: sub.pendingUpgrade !== undefined,
          repricedChargeCents: repricedChargeCents(org.billing, sub),
          manualPaidUntil: sub.manualPaid?.until ?? null,
        },
      });
    }
    return { items, skipped, unlinked, unlinkedTruncated, isDone, continueCursor };
  },
});

function toAuditLocal(l: AuditPageItem["local"], now: number): AuditLocal {
  return {
    status: l.status ?? undefined,
    cancelAt: l.cancelAt ?? undefined,
    chargeCents: l.chargeCents ?? undefined,
    billingCycle: l.billingCycle ?? undefined,
    paymentMethod: l.paymentMethod ?? undefined,
    currentPeriodEnd: l.currentPeriodEnd ?? undefined,
    paymentStatus: l.paymentStatus ?? undefined,
    scheduledChange: l.scheduledChange ?? undefined,
    pendingAdjustment: l.pendingAdjustment ?? undefined,
    pendingUpgrade: l.pendingUpgrade,
    repricedChargeCents: l.repricedChargeCents ?? undefined,
    manualPaid: l.manualPaidUntil !== null ? { day: billingDayOf(l.manualPaidUntil), expired: manualPaidExpired(l.manualPaidUntil, now) } : undefined,
  };
}

const auditCodeValidator = v.union(...AUDIT_CODES.map((c) => v.literal(c)));
const auditSideValidator = v.union(v.number(), v.string(), v.null());

/**
 * Compara, por org com assinatura vinculada, o espelho local com a assinatura e as cobranças RELIDAS no Asaas
 * e devolve as divergências (`lib/asaasAudit.ts`): `subscription_missing`, `value_mismatch`,
 * `charge_cents_missing`, `cycle_mismatch`, `payment_method_mismatch`, `next_due_mismatch`,
 * `open_charge_value_mismatch`, `overdue_open`, `period_end_missing`, `manual_paid_with_live_subscription`. Org
 * com `manualPaid` (paga por fora) e assinatura apagada não diverge; `manual_paid_expired` só informa. Na 1ª página, `unlinked` lista as orgs
 * pagantes com provedor Asaas sem assinatura vinculada (`subscription_unlinked`, só leitura local). SÓ LEITURA
 * (sem `dryRun`: não há o que aplicar); o operador decide cada caso. Pagina por `cursor`/`pageSize` (rode de
 * novo com o `continueCursor` até `isDone`), com teto de `AUDIT_MAX_API_CALLS` chamadas e ~8 min de relógio
 * por execução. Org não lida = linha `unknown` (`reason` `api_error` com o status HTTP, 0 = rede; ou
 * `time_budget`: rode de novo só ela com `organizationId`), com os achados só locais; a rodada não aborta.
 * legacy/quiet: só contados em `skipped`.
 */
export const internalAsaasAuditSubscriptions = internalAction({
  args: {
    organizationId: v.optional(v.id("organizations")),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    scanned: v.number(),
    skipped: v.number(),
    divergent: v.number(),
    unknown: v.number(),
    apiCalls: v.number(),
    rows: v.array(
      v.object({
        organizationId: v.id("organizations"),
        name: v.string(),
        status: v.union(v.string(), v.null()),
        result: v.union(v.literal("ok"), v.literal("divergent"), v.literal("unknown")),
        /** Só em `unknown`: por que a org não foi lida. */
        reason: v.union(v.literal("api_error"), v.literal("time_budget"), v.null()),
        /** Só em `unknown` por `api_error`: status HTTP da falha (0 = rede/tempo esgotado). */
        httpStatus: v.union(v.number(), v.null()),
        findings: v.array(
          v.object({ code: auditCodeValidator, local: auditSideValidator, remote: auditSideValidator, dueDay: v.union(v.string(), v.null()) })
        ),
        /** Contexto para ler as divergências (estados em que o Asaas e o espelho podem diferir de propósito). */
        context: v.object({
          scheduledChange: v.boolean(),
          pendingAdjustment: v.boolean(),
          pendingUpgrade: v.boolean(),
          /** Repreço do fim da trava em vigor: o valor de tabela é aceito até `chargeCents` acompanhar. */
          repriced: v.boolean(),
          /** "Pago até" manual: plano pago por fora da assinatura (e o dia, "AAAA-MM-DD"). */
          manualPaid: v.boolean(),
          manualPaidUntil: v.union(v.string(), v.null()),
        }),
        /** Mais cobranças do que as lidas (`AUDIT_PAYMENT_PAGES` × 100): a comparação das cobranças é parcial. */
        paymentsTruncated: v.boolean(),
      })
    ),
    unlinked: v.array(unlinkedValidator),
    unlinkedTruncated: v.boolean(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    if (!isAsaasEnabled()) throw new ConvexError("Chave da API do Asaas não configurada neste deployment");
    const startedAt = Date.now();
    const pageSize = Math.min(Math.max(Math.floor(args.pageSize ?? AUDIT_MAX_PAGE_SIZE), 1), AUDIT_MAX_PAGE_SIZE);
    const page: {
      items: AuditPageItem[];
      skipped: number;
      unlinked: AuditUnlinked[];
      unlinkedTruncated: boolean;
      isDone: boolean;
      continueCursor: string;
    } = await ctx.runQuery(internal.opsBilling.internalAuditSubscriptionsPage, {
      organizationId: args.organizationId,
      cursor: args.cursor,
      pageSize,
      now: startedAt,
    });
    let apiCalls = 0;
    const rows = [];
    for (const item of page.items) {
      const context = {
        scheduledChange: item.local.scheduledChange !== null,
        pendingAdjustment: item.local.pendingAdjustment !== null,
        pendingUpgrade: item.local.pendingUpgrade,
        repriced: item.local.repricedChargeCents !== null,
        manualPaid: item.local.manualPaidUntil !== null,
        manualPaidUntil: dayOrNull(item.local.manualPaidUntil),
      };
      const local = toAuditLocal(item.local, startedAt);
      const base = { organizationId: item.organizationId, name: item.name, status: item.local.status, context };
      const unknownRow = (reason: "api_error" | "time_budget", httpStatus: number | null, paymentsTruncated: boolean) => ({
        ...base,
        result: "unknown" as const,
        reason,
        httpStatus,
        findings: localOnlyFindings(local),
        paymentsTruncated,
      });
      if (Date.now() - startedAt > AUDIT_TIME_BUDGET_MS) {
        rows.push(unknownRow("time_budget", null, false));
        continue;
      }
      let remote: AuditRemote;
      let paymentsTruncated = false;
      let subscription: Awaited<ReturnType<typeof getSubscription>> | null = null;
      try {
        apiCalls++;
        subscription = await getSubscription(item.providerSubscriptionId);
        const payments: AsaasPaymentStatusRow[] = [];
        for (let p = 0; p < AUDIT_PAYMENT_PAGES; p++) {
          apiCalls++;
          const r = await listSubscriptionPaymentsPage(item.providerSubscriptionId, {
            offset: p * AUDIT_PAYMENT_PAGE_SIZE,
            limit: AUDIT_PAYMENT_PAGE_SIZE,
          });
          payments.push(...r.payments);
          if (!r.hasMore) break;
          if (p === AUDIT_PAYMENT_PAGES - 1) paymentsTruncated = true;
        }
        remote = { kind: "found", subscription, payments };
      } catch (e) {
        // 404 só da ASSINATURA = sumiu no Asaas; falha na lista de cobranças é desconhecido.
        if (subscription === null && e instanceof AsaasError && e.status === 404) {
          remote = { kind: "not_found" };
        } else {
          rows.push(unknownRow("api_error", e instanceof AsaasError ? e.status : 0, paymentsTruncated));
          continue;
        }
      }
      const findings = auditSubscription(local, remote);
      rows.push({
        ...base,
        result: isDivergent(findings) ? ("divergent" as const) : ("ok" as const),
        reason: null,
        httpStatus: null,
        findings,
        paymentsTruncated,
      });
    }
    return {
      scanned: page.items.length,
      skipped: page.skipped,
      divergent: rows.filter((r) => r.result === "divergent").length,
      unknown: rows.filter((r) => r.result === "unknown").length,
      apiCalls,
      rows,
      unlinked: page.unlinked,
      unlinkedTruncated: page.unlinkedTruncated,
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
  },
});

// ── Correção do espelho a partir do Asaas (só `chargeCents`/`currentPeriodEnd`) ──
// O operador roda, UMA org por vez, dry run antes. Sem cron, sem varredura, sem chamada a partir da auditoria.
// No Asaas só GET (assinatura + cobranças). Grava pela porta (`source:"ops"`) com UM audit high.

const resyncRefusalValidator = v.union(...RESYNC_REFUSALS.map((r) => v.literal(r)));
/** O que a action leu e a mutation reconfere (o plano entra para detectar troca de plano no meio). */
const resyncReadValidator = v.object({
  chargeCents: v.union(v.number(), v.null()),
  currentPeriodEnd: v.union(v.number(), v.null()),
  plan: v.union(v.string(), v.null()),
});

type ResyncContext =
  | { ok: false; reason: ResyncRefusal }
  | {
      ok: true;
      providerSubscriptionId: string;
      billingCycle: "monthly" | "yearly" | "quarterly" | null;
      paymentMethod: "card" | "invoice" | null;
      chargeCents: number | null;
      currentPeriodEnd: number | null;
      plan: string | null;
    };

async function subscriptionOf(ctx: QueryCtx, organizationId: Id<"organizations">): Promise<Doc<"orgSubscriptions"> | null> {
  return await ctx.db.query("orgSubscriptions").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).first();
}

/** Estado local para o resync. Interna: o id do Asaas só vai à action, nunca à saída da op. */
export const internalResyncMirrorContext = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.union(
    v.object({ ok: v.literal(false), reason: resyncRefusalValidator }),
    v.object({
      ok: v.literal(true),
      providerSubscriptionId: v.string(),
      billingCycle: v.union(v.literal("monthly"), v.literal("yearly"), v.literal("quarterly"), v.null()),
      paymentMethod: v.union(v.literal("card"), v.literal("invoice"), v.null()),
      chargeCents: v.union(v.number(), v.null()),
      currentPeriodEnd: v.union(v.number(), v.null()),
      plan: v.union(v.string(), v.null()),
    })
  ),
  handler: async (ctx, args): Promise<ResyncContext> => {
    const org = await ctx.db.get(args.organizationId);
    const sub = await subscriptionOf(ctx, args.organizationId);
    const refusal = resyncLocalRefusal(org?.billing, sub);
    if (refusal || !sub?.providerSubscriptionId) return { ok: false, reason: refusal ?? "no_subscription" };
    return {
      ok: true,
      providerSubscriptionId: sub.providerSubscriptionId,
      billingCycle: sub.billingCycle ?? null,
      paymentMethod: sub.paymentMethod ?? null,
      chargeCents: sub.chargeCents ?? null,
      currentPeriodEnd: sub.currentPeriodEnd ?? null,
      plan: org?.billing?.plan ?? null,
    };
  },
});

const dayOrNull = (ms: number | null) => (ms === null ? null : billingDayOf(ms));

type ResyncOutput = {
  dryRun: boolean;
  applied: boolean;
  reason: ResyncRefusal | null;
  httpStatus: number | null;
  before: { chargeCents: number | null; currentPeriodEnd: string | null } | null;
  after: { chargeCents: number; currentPeriodEnd: string } | null;
  wouldChange: boolean;
  /** Cobrança aberta mais cedo no Asaas (centavos e dia), para o operador conferir; `null` sem aberta ou sem leitura. */
  openChargeCents: number | null;
  openChargeDue: string | null;
};

type ResyncApplyResult = { applied: boolean; reason: "changed" | "invalid_target" | null };

/**
 * Grava o alvo do resync. Valida o alvo aqui dentro (`resyncTargetValid`: valor inteiro em faixa, meia-noite
 * UTC, não antes de hoje; fora disso `invalid_target`) e reconfere que NADA mudou desde a leitura da action
 * (mesma assinatura, mesmos `chargeCents`/`currentPeriodEnd`, mesmo plano, nenhum pendente/cancelamento/recusa
 * de cartão novo, `paymentStatus` ok, ainda `active` fora de VIP): mudou = não grava (`changed`). Só
 * `chargeCents`/`currentPeriodEnd` (os que mudam), pela porta, com UM audit high.
 */
export const internalApplyResyncMirror = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    providerSubscriptionId: v.string(),
    before: resyncReadValidator,
    after: v.object({ chargeCents: v.number(), currentPeriodEnd: v.number() }),
  },
  returns: v.object({ applied: v.boolean(), reason: v.union(v.literal("changed"), v.literal("invalid_target"), v.null()) }),
  handler: async (ctx, args): Promise<ResyncApplyResult> => {
    if (!resyncTargetValid(args.after, Date.now())) return { applied: false, reason: "invalid_target" };
    const org = await ctx.db.get(args.organizationId);
    const sub = await subscriptionOf(ctx, args.organizationId);
    if (
      resyncLocalRefusal(org?.billing, sub) !== null ||
      !sub ||
      sub.providerSubscriptionId !== args.providerSubscriptionId ||
      (sub.chargeCents ?? null) !== args.before.chargeCents ||
      (sub.currentPeriodEnd ?? null) !== args.before.currentPeriodEnd ||
      (org?.billing?.plan ?? null) !== args.before.plan
    ) {
      return { applied: false, reason: "changed" };
    }
    const patch: { chargeCents?: number; currentPeriodEnd?: number } = {};
    const notes: string[] = [];
    if (args.after.chargeCents !== args.before.chargeCents) {
      patch.chargeCents = args.after.chargeCents;
      notes.push(`chargeCents ${args.before.chargeCents ?? "ausente"} -> ${args.after.chargeCents}`);
    }
    if (args.after.currentPeriodEnd !== args.before.currentPeriodEnd) {
      patch.currentPeriodEnd = args.after.currentPeriodEnd;
      notes.push(`currentPeriodEnd ${dayOrNull(args.before.currentPeriodEnd) ?? "ausente"} -> ${billingDayOf(args.after.currentPeriodEnd)}`);
    }
    if (notes.length === 0) return { applied: false, reason: null };
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: patch },
      source: "ops",
      reason: `internalAsaasResyncSubscriptionMirror (espelho relido do Asaas): ${notes.join("; ")}`,
      severity: "high",
    });
    return { applied: true, reason: null };
  },
});

/**
 * Corrige o espelho `orgSubscriptions.chargeCents`/`currentPeriodEnd` de UMA org a partir da assinatura e das
 * cobranças relidas no Asaas (só GET), quando o valor/data mudaram no Asaas sem pagamento que atualizasse o
 * espelho (ex.: valor ajustado no painel do Asaas). Alvo e recusas em `lib/asaasAudit.ts` (`resyncMirrorPlan`,
 * `resyncLocalRefusal`): legacy/quiet/sem billing, status diferente de `active` (inclusive `past_due`), sem
 * assinatura Asaas, cancelamento ou troca/ajuste/checkout pendente, cartão recusado em aberto, `paymentStatus`
 * diferente de ok, assinatura apagada/inativa, cobrança vencida, ciclo/forma divergentes, cobrança aberta com
 * valor diferente da assinatura, pagamento ainda não refletido, data no passado e falha de API recusam sem
 * escrever. `dryRun` padrão true: devolve antes/depois (dias AAAA-MM-DD, centavos), `wouldChange` e a cobrança
 * aberta mais cedo (`openChargeCents`/`openChargeDue`). Real:
 * `internalApplyResyncMirror` (porta, `source:"ops"`, audit high). Não toca `billing`, `basePriceCents`,
 * `addons`, `paymentStatus`, faturas nem `chargeNoticeFor`. Saída sem id do Asaas e sem PII.
 */
export const internalAsaasResyncSubscriptionMirror = internalAction({
  args: { organizationId: v.id("organizations"), dryRun: v.optional(v.boolean()) },
  returns: v.object({
    dryRun: v.boolean(),
    applied: v.boolean(),
    reason: v.union(resyncRefusalValidator, v.null()),
    /** Só em `api_error`: status HTTP da falha (0 = rede/tempo esgotado). */
    httpStatus: v.union(v.number(), v.null()),
    before: v.union(v.object({ chargeCents: v.union(v.number(), v.null()), currentPeriodEnd: v.union(v.string(), v.null()) }), v.null()),
    after: v.union(v.object({ chargeCents: v.number(), currentPeriodEnd: v.string() }), v.null()),
    wouldChange: v.boolean(),
    /** Cobrança aberta mais cedo no Asaas (centavos; `null` sem aberta, sem leitura ou sem valor) e seu vencimento. */
    openChargeCents: v.union(v.number(), v.null()),
    openChargeDue: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args): Promise<ResyncOutput> => {
    const dryRun = args.dryRun !== false;
    if (!isAsaasEnabled()) throw new ConvexError("Chave da API do Asaas não configurada neste deployment");
    const refuse = (reason: ResyncRefusal, httpStatus: number | null = null, open: ResyncOpenCharge | null = null): ResyncOutput => ({
      dryRun,
      applied: false,
      reason,
      httpStatus,
      before: null,
      after: null,
      wouldChange: false,
      openChargeCents: open?.cents ?? null,
      openChargeDue: open?.day ?? null,
    });
    const local: ResyncContext = await ctx.runQuery(internal.opsBilling.internalResyncMirrorContext, { organizationId: args.organizationId });
    if (!local.ok) return refuse(local.reason);

    let remote: AuditRemote;
    let subscription: Awaited<ReturnType<typeof getSubscription>> | null = null;
    try {
      subscription = await getSubscription(local.providerSubscriptionId);
      const payments: AsaasPaymentStatusRow[] = [];
      for (let p = 0; p < AUDIT_PAYMENT_PAGES; p++) {
        const r = await listSubscriptionPaymentsPage(local.providerSubscriptionId, { offset: p * AUDIT_PAYMENT_PAGE_SIZE, limit: AUDIT_PAYMENT_PAGE_SIZE });
        payments.push(...r.payments);
        if (!r.hasMore) break;
        if (p === AUDIT_PAYMENT_PAGES - 1) return refuse("payments_truncated");
      }
      remote = { kind: "found", subscription, payments };
    } catch (e) {
      // 404 só da ASSINATURA = sumiu no Asaas; qualquer outra falha (inclusive na lista) = não grava.
      if (subscription === null && e instanceof AsaasError && e.status === 404) remote = { kind: "not_found" };
      else return refuse("api_error", e instanceof AsaasError ? e.status : 0);
    }

    const plan = resyncMirrorPlan(
      {
        chargeCents: local.chargeCents ?? undefined,
        currentPeriodEnd: local.currentPeriodEnd ?? undefined,
        billingCycle: local.billingCycle ?? undefined,
        paymentMethod: local.paymentMethod ?? undefined,
      },
      remote,
      Date.now()
    );
    if (!plan.ok) return refuse(plan.reason, null, plan.open ?? null);
    const out = {
      dryRun,
      httpStatus: null,
      before: { chargeCents: plan.before.chargeCents, currentPeriodEnd: dayOrNull(plan.before.currentPeriodEnd) },
      after: { chargeCents: plan.after.chargeCents, currentPeriodEnd: billingDayOf(plan.after.currentPeriodEnd) },
      wouldChange: plan.wouldChange,
      openChargeCents: plan.open?.cents ?? null,
      openChargeDue: plan.open?.day ?? null,
    };
    if (dryRun || !plan.wouldChange) return { ...out, applied: false, reason: null };
    const res: ResyncApplyResult = await ctx.runMutation(internal.opsBilling.internalApplyResyncMirror, {
      organizationId: args.organizationId,
      providerSubscriptionId: local.providerSubscriptionId,
      before: { ...plan.before, plan: local.plan },
      after: plan.after,
    });
    return { ...out, applied: res.applied, reason: res.reason };
  },
});

// ── "Pago até" manual (plano pago por fora da assinatura do Asaas) ─────────
// Uma org por vez, dry run antes. No Asaas só GET (assinatura + cobranças). Grava só `manualPaid`, pela porta.

const manualPaidRefusalValidator = v.union(...MANUAL_PAID_REFUSALS.map((r) => v.literal(r)));
const manualPaidInputArgs = {
  organizationId: v.id("organizations"),
  /** Último dia pago, "AAAA-MM-DD". Obrigatório sem `clear`. */
  until: v.optional(v.string()),
  amountCents: v.optional(v.number()),
  /** Só para o operador: não vai a e-mail nem ao audit. */
  note: v.optional(v.string()),
  clear: v.optional(v.boolean()),
};
const manualPaidViewValidator = v.union(
  v.object({ until: v.string(), amountCents: v.union(v.number(), v.null()), note: v.union(v.string(), v.null()) }),
  v.null()
);
type ManualPaidView = { until: string; amountCents: number | null; note: string | null } | null;

const manualPaidView = (mp: ManualPaidValue | null | undefined): ManualPaidView =>
  mp ? { until: billingDayOf(mp.until), amountCents: mp.amountCents ?? null, note: mp.note !== undefined ? maskDigitRuns(mp.note) : null } : null;

type ManualPaidContext = {
  reason: ManualPaidRefusal | null;
  providerSubscriptionId: string | null;
  setAt: number | null;
  /** O campo já aponta para a assinatura vinculada de hoje (ou não há nenhuma). */
  sameSubscription: boolean;
  current: ManualPaidValue | null;
};

/** Estado local para a op. Interna: o id do Asaas só vai à action, nunca à saída. */
export const internalManualPaidContext = internalQuery({
  args: { organizationId: v.id("organizations"), clear: v.boolean() },
  returns: v.object({
    reason: v.union(manualPaidRefusalValidator, v.null()),
    providerSubscriptionId: v.union(v.string(), v.null()),
    setAt: v.union(v.number(), v.null()),
    sameSubscription: v.boolean(),
    current: v.union(v.object({ until: v.number(), amountCents: v.optional(v.number()), note: v.optional(v.string()) }), v.null()),
  }),
  handler: async (ctx, args): Promise<ManualPaidContext> => {
    const org = await ctx.db.get(args.organizationId);
    const sub = await subscriptionOf(ctx, args.organizationId);
    const mp = sub?.manualPaid;
    return {
      reason: manualPaidLocalRefusal(org?.billing, sub, args.clear),
      providerSubscriptionId: sub?.providerSubscriptionId ?? null,
      setAt: mp?.setAt ?? null,
      sameSubscription: mp?.endedSubscriptionId === sub?.providerSubscriptionId,
      current: mp ? { until: mp.until, amountCents: mp.amountCents, note: mp.note } : null,
    };
  },
});

type ManualPaidApplyResult = { applied: boolean; reason: ManualPaidRefusal | null };

/**
 * Grava (ou limpa) o `manualPaid`. Revalida entrada e estado local aqui dentro e confere que a assinatura
 * vinculada e o campo são os mesmos que a action leu (`changed`). O carimbo dos avisos só sobrevive se a data
 * não mudou. O audit é genérico (sem data, valor nem nota): os admins da org leem o Histórico inteiro, também
 * pela REST.
 */
export const internalApplyManualPaid = internalMutation({
  args: {
    ...manualPaidInputArgs,
    read: v.object({ providerSubscriptionId: v.union(v.string(), v.null()), setAt: v.union(v.number(), v.null()) }),
  },
  returns: v.object({ applied: v.boolean(), reason: v.union(manualPaidRefusalValidator, v.null()) }),
  handler: async (ctx, args): Promise<ManualPaidApplyResult> => {
    const now = Date.now();
    const parsed = parseManualPaidInput(args, now);
    if (!parsed.ok) return { applied: false, reason: parsed.reason };
    const org = await ctx.db.get(args.organizationId);
    const sub = await subscriptionOf(ctx, args.organizationId);
    const refusal = manualPaidLocalRefusal(org?.billing, sub, parsed.value === null);
    if (refusal) return { applied: false, reason: refusal };
    const current = sub?.manualPaid;
    if ((sub?.providerSubscriptionId ?? null) !== args.read.providerSubscriptionId || (current?.setAt ?? null) !== args.read.setAt) {
      return { applied: false, reason: "changed" };
    }
    if (parsed.value === null && !current) return { applied: false, reason: null };
    const next = parsed.value && {
      ...parsed.value,
      setAt: now,
      ...(sub?.providerSubscriptionId ? { endedSubscriptionId: sub.providerSubscriptionId } : {}),
      ...(current?.notified && current.until === parsed.value.until ? { notified: current.notified } : {}),
    };
    await applySubscriptionChange(ctx, {
      organizationId: args.organizationId,
      patch: { subscription: { manualPaid: next ?? undefined } },
      source: "ops",
      reason: "Registro interno de renovação atualizado",
      severity: "high",
    });
    // Antes/depois só aqui e no retorno da op: `platformAdminAudit` exige um super-admin logado como autor, e
    // uma op interna não tem usuário. Sem nome, nota nem id do Asaas.
    const logged = (mp: ManualPaidValue | null | undefined) => (mp ? { until: billingDayOf(mp.until), amountCents: mp.amountCents ?? null } : null);
    console.log(
      JSON.stringify({ event: "manual_paid_updated", organizationId: args.organizationId, before: logged(current), after: logged(next) })
    );
    return { applied: true, reason: null };
  },
});

/**
 * Registra que a org pagou o plano POR FORA da assinatura do Asaas, até o dia `until` (inclusive). Serve para
 * avisar o DONO da renovação (`billing_manual_renewal_due`), para a auditoria não acusar a assinatura apagada e
 * para o relatório. Vencido, NADA muda sozinho. Substitui o campo inteiro: `amountCents`/`note` omitidos somem.
 * `clear:true` remove. Recusa sem escrever (`reason`, `lib/manualPaid.ts`): VIP/sem billing, status que não
 * paga, data inválida/no passado, nota longa, espelho com `currentPeriodEnd`, mudança pendente e assinatura
 * vinculada que o Asaas não confirme apagada/inativa e SEM cobrança aberta (GET; falha de leitura ou lista
 * truncada também recusam). `dryRun` padrão true. Não toca `billing`, plano, faturas, `chargeCents`, `currentPeriodEnd` nem escreve no Asaas.
 */
export const internalSetManualPaidUntil = internalAction({
  args: { ...manualPaidInputArgs, dryRun: v.optional(v.boolean()) },
  returns: v.object({
    dryRun: v.boolean(),
    applied: v.boolean(),
    reason: v.union(manualPaidRefusalValidator, v.null()),
    /** Só em `api_error`: status HTTP da falha (0 = rede/tempo esgotado). */
    httpStatus: v.union(v.number(), v.null()),
    before: manualPaidViewValidator,
    after: manualPaidViewValidator,
    wouldChange: v.boolean(),
    /** Cobranças abertas vistas na assinatura vinculada; `null` = lista não lida (sem assinatura, `clear`, outra recusa). */
    openCharges: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    const { dryRun: dryRunArg, ...input } = args;
    const dryRun = dryRunArg !== false;
    let openCharges: number | null = null;
    const refuse = (reason: ManualPaidRefusal, before: ManualPaidView = null, httpStatus: number | null = null) => ({
      dryRun,
      applied: false,
      reason,
      httpStatus,
      before,
      after: before,
      wouldChange: false,
      openCharges,
    });
    const parsed = parseManualPaidInput(input, Date.now());
    if (!parsed.ok) return refuse(parsed.reason);
    const local: ManualPaidContext = await ctx.runQuery(internal.opsBilling.internalManualPaidContext, {
      organizationId: args.organizationId,
      clear: parsed.value === null,
    });
    const before = manualPaidView(local.current);
    if (local.reason) return refuse(local.reason, before);
    if (parsed.value !== null && local.providerSubscriptionId !== null) {
      if (!isAsaasEnabled()) throw new ConvexError("Chave da API do Asaas não configurada neste deployment");
      let remote: AuditRemote;
      try {
        remote = { kind: "found", subscription: await getSubscription(local.providerSubscriptionId), payments: [] };
      } catch (e) {
        if (!(e instanceof AsaasError && e.status === 404)) return refuse("api_error", before, e instanceof AsaasError ? e.status : 0);
        remote = { kind: "not_found" };
      }
      if (!remoteSubscriptionGone(remote)) return refuse("live_subscription", before);
      // Inativa não é apagada: a cobrança que ficou aberta ainda vence e o webhook a casaria com esta org. Depois
      // de um DELETE a lista vem vazia (o caso esperado).
      const payments: AsaasPaymentStatusRow[] = [];
      let truncated = false;
      try {
        for (let p = 0; p < AUDIT_PAYMENT_PAGES; p++) {
          const r = await listSubscriptionPaymentsPage(local.providerSubscriptionId, { offset: p * AUDIT_PAYMENT_PAGE_SIZE, limit: AUDIT_PAYMENT_PAGE_SIZE });
          payments.push(...r.payments);
          if (!r.hasMore) break;
          truncated = p === AUDIT_PAYMENT_PAGES - 1;
        }
      } catch (e) {
        // Assinatura 404 e lista 404: não há cobrança. Qualquer outra falha = não sabemos.
        if (!(remote.kind === "not_found" && e instanceof AsaasError && e.status === 404)) {
          return refuse("api_error", before, e instanceof AsaasError ? e.status : 0);
        }
      }
      openCharges = openChargeCount(payments);
      if (openCharges > 0) return refuse("open_charges", before);
      if (truncated) return refuse("payments_truncated", before);
    }
    const after = manualPaidView(parsed.value);
    const next = parsed.value;
    const cur = local.current;
    const unchanged =
      next === null
        ? cur === null
        : cur !== null && local.sameSubscription && cur.until === next.until && cur.amountCents === next.amountCents && cur.note === next.note;
    const out = { dryRun, httpStatus: null, before, after, wouldChange: !unchanged, openCharges };
    if (dryRun || !out.wouldChange) return { ...out, applied: false, reason: null };
    const res: ManualPaidApplyResult = await ctx.runMutation(internal.opsBilling.internalApplyManualPaid, {
      ...input,
      read: { providerSubscriptionId: local.providerSubscriptionId, setAt: local.setAt },
    });
    return { ...out, applied: res.applied, reason: res.reason };
  },
});
