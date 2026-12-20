/**
 * Avisos de plano (billing B4). Porta unica: `notifyBillingAdmins` cria o aviso (sino, push,
 * Telegram e e-mail pelas preferencias) para cada humano ativo com `settings:manage`.
 * NUNCA para org legacy/sem plano.
 *
 * Disparo idempotente 1x por limiar/mes: o carimbo (`planWarnedAt`, `planReachedAt`,
 * `overageCapReachedAt`, `campaignWarnedAt`, `campaignReachedAt` em `orgUsageMonthly`) e
 * gravado ANTES de notificar, na mesma transacao (padrao `maybeNotifySpend`). Cruzar 100% de
 * uma vez manda so o de 100% e carimba os dois.
 *
 * `billing.usageAlert` (nivel do mes para o banner do front) so muda nos cruzamentos, pela
 * porta `applySubscriptionChange` (audit "none": o aviso ja deixa o proprio audit).
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import { createNotification, type NotificationType } from "./notify";
import { notificationCopy, type NotificationCopy } from "./notificationCopy";
import { dictionaryFor } from "./notificationDict";
import { memberUiLocale, type UiLocale } from "./uiLocale";
import { isMembershipRevoked } from "./auth";
import { hasPermission, resolvePermissions, type Role } from "./permissions";
import { attendancePeriodStart, resolveEntitlements, usageCrossings } from "./entitlements";
import { attendancesUsedInPeriod } from "./attendanceUsage";
import { applySubscriptionChange } from "./entitlementsOps";
import { formatBrl, monthKeyUtc } from "./aiSpend";
import { appUrl } from "./appUrl";
import { PREFERENCE_FLAG } from "./notificationPolicy";

export type BillingNoticeType =
  | "plan_usage_warning"
  | "plan_usage_reached"
  | "plan_overage_cap_reached"
  | "trial_ending"
  | "plan_read_only"
  | "plan_payment_overdue"
  | "plan_payment_received"
  | "plan_charge_upcoming"
  | "plan_changed"
  | "plan_change_scheduled"
  | "plan_cancel_scheduled"
  | "plan_canceled"
  | "plan_refunded";

export type BillingNoticeData = {
  meter?: "ai" | "campaign";
  pct?: number;
  month?: string;
  overageEnabled?: boolean;
  /** Centavos (teto do excedente). */
  capBrlCents?: number;
  /** `trial_ending`: dias restantes e data (texto ja formatado, ex.: "20/12/2026"). */
  daysLeft?: number;
  endsAt?: string;
  /** `plan_read_only`: por que a conta entrou em so leitura (`endsAt` = fim do teste, opcional). */
  reason?: "trial_ended" | "manual" | "card_refused" | "card_pending";
  /** `plan_payment_overdue`: vencimento da fatura em atraso (texto ja formatado). */
  dueDate?: string;
  /** Ciclo de vida: nome do plano, valor ("R$ 497,00") e datas (textos ja formatados). */
  planLabel?: string;
  amountBrl?: string;
  effectiveAt?: string;
  /** `plan_refunded`: estorno de cobrança duplicada (troca de plano), não reembolso da conta. */
  duplicate?: boolean;
  /** Forma de cobrança (`plan_charge_upcoming`/`plan_payment_received`); ausente = fatura. */
  paymentMethod?: "card" | "invoice";
  /** `plan_payment_received`: próxima cobrança (valor e data já formatados). */
  nextChargeBrl?: string;
  nextChargeDate?: string;
  /** `plan_payment_received`: 1º pagamento do cartão novo (troca de forma de pagamento/cartão, PR 3). */
  cardSwitch?: boolean;
};

/** Humanos ativos que administram a org (`settings:manage`). Cap 25. */
export async function spendAlertRecipients(
  ctx: { db: QueryCtx["db"] },
  organizationId: Id<"organizations">
): Promise<Doc<"teamMembers">[]> {
  const members = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "human"))
    .collect();
  return members
    .filter(
      (m) =>
        !isMembershipRevoked(m) &&
        hasPermission(resolvePermissions(m.role as Role, m.permissions ?? undefined), "settings", "manage")
    )
    .slice(0, 25);
}

/** Org com plano de verdade (legacy e sem billing nunca recebem aviso de plano). */
export function hasPaidPlanDoc(org: Doc<"organizations"> | null): org is Doc<"organizations"> {
  return !!org?.billing && org.billing.status !== "legacy" && !!org.billing.plan;
}

function billingCopy(type: BillingNoticeType, d: BillingNoticeData, locale?: UiLocale): NotificationCopy {
  const lang = { locale };
  switch (type) {
    case "plan_usage_warning":
      return notificationCopy({
        type,
        meter: d.meter ?? "ai",
        pct: d.pct ?? 80,
        month: d.month ?? "",
      }, lang);
    case "plan_usage_reached":
      return notificationCopy({ type, meter: d.meter ?? "ai", overageEnabled: d.overageEnabled === true }, lang);
    case "plan_overage_cap_reached":
      return notificationCopy({ type, capBrl: formatBrl((d.capBrlCents ?? 0) / 100) }, lang);
    case "trial_ending":
      return notificationCopy({ type, daysLeft: d.daysLeft ?? 1, endsAt: d.endsAt ?? "", ...(d.reason === "card_pending" ? { cardPending: true } : {}) }, lang);
    case "plan_read_only":
      return notificationCopy({ type, reason: d.reason === "trial_ended" || d.reason === "manual" ? d.reason : undefined, endsAt: d.endsAt }, lang);
    case "plan_payment_overdue":
      return notificationCopy({
        type,
        dueDate: d.dueDate,
        ...(d.reason === "card_refused" ? { cardRefused: true, amountBrl: d.amountBrl, ...(d.endsAt ? { worksUntil: d.endsAt } : {}) } : {}),
      }, lang);
    case "plan_payment_received":
      return notificationCopy({ type, planLabel: d.planLabel, amountBrl: d.amountBrl, ...(d.cardSwitch ? { cardSwitch: true } : {}) }, lang);
    case "plan_charge_upcoming":
      return notificationCopy({
        type,
        planLabel: d.planLabel,
        amountBrl: d.amountBrl,
        dueDate: d.dueDate,
        paymentMethod: d.paymentMethod,
      }, lang);
    case "plan_changed":
      return notificationCopy({ type, planLabel: d.planLabel ?? dictionaryFor(locale).fallback.newPlan }, lang);
    case "plan_change_scheduled":
      return notificationCopy({ type, planLabel: d.planLabel ?? dictionaryFor(locale).fallback.newPlan, effectiveAt: d.effectiveAt ?? "" }, lang);
    case "plan_cancel_scheduled":
      return notificationCopy({ type, endsAt: d.endsAt ?? "" }, lang);
    case "plan_canceled":
      return notificationCopy({ type }, lang);
    case "plan_refunded":
      return notificationCopy({ type, amountBrl: d.amountBrl, duplicate: d.duplicate }, lang);
  }
}

/**
 * Avisa os administradores da org. `dedupeKey` (ex.: `plan_usage_warning:ai:2026-11`) impede
 * um segundo aviso igual para o mesmo membro (lido ou nao). Devolve quantos membros avisou.
 * O chamador e quem carimba o limiar (antes de chamar).
 */
export async function notifyBillingAdmins(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; type: BillingNoticeType; data: BillingNoticeData; dedupeKey: string }
): Promise<number> {
  const org = await ctx.db.get(args.organizationId);
  if (!hasPaidPlanDoc(org) || org.billing?.quiet === true) return 0;
  // `copy` (português) alimenta o audit; sino e e-mail saem no idioma de cada administrador.
  const copy = billingCopy(args.type, args.data);
  const severity = args.type === "plan_usage_warning" || args.type === "trial_ending" ? "medium" : "high";
  let notified = 0;
  for (const admin of await spendAlertRecipients(ctx, args.organizationId)) {
    const dup = await ctx.db
      .query("notifications")
      .withIndex("by_member_and_coalesce_and_read", (q) => q.eq("memberId", admin._id).eq("coalesceKey", args.dedupeKey))
      .first();
    if (dup) continue;
    const id = await createNotification(ctx, {
      organizationId: args.organizationId,
      memberId: admin._id,
      type: args.type as NotificationType,
      copyFor: (locale) => billingCopy(args.type, args.data, locale),
      data: { ...args.data },
      coalesce: { key: args.dedupeKey },
    });
    notified += 1;
    // E-mail pela classe do tipo (`planAlert` uso, `billingNotices` desativavel, `billingCritical`
    // obrigatorio). Tipos de cobranca sao acionaveis: o sino sempre registra, entao `id` existe.
    if (id) {
      const adminCopy = billingCopy(args.type, args.data, memberUiLocale(admin));
      await ctx.scheduler.runAfter(0, internal.email.dispatchNotification, {
        organizationId: args.organizationId,
        recipientMemberId: admin._id,
        eventType: PREFERENCE_FLAG[args.type as NotificationType],
        templateData: {
          type: args.type,
          orgName: org.name,
          title: adminCopy.title,
          body: adminCopy.body,
          ctaUrl: `${appUrl()}/app/configuracoes?secao=billing`,
          ...(args.data.amountBrl ? { amountBrl: args.data.amountBrl } : {}),
          ...(args.data.dueDate ? { dueDate: args.data.dueDate } : {}),
          ...(args.data.planLabel ? { planLabel: args.data.planLabel } : {}),
          ...(args.data.paymentMethod ? { paymentMethod: args.data.paymentMethod } : {}),
          ...(args.data.nextChargeBrl ? { nextChargeBrl: args.data.nextChargeBrl } : {}),
          ...(args.data.nextChargeDate ? { nextChargeDate: args.data.nextChargeDate } : {}),
          ...(args.data.reason ? { reason: args.data.reason } : {}),
        },
      });
    }
  }
  await ctx.db.insert("auditLogs", {
    organizationId: args.organizationId,
    entityType: "organization",
    entityId: args.organizationId,
    action: "update",
    actorType: "system",
    metadata: { kind: "plan_notice", type: args.type, dedupeKey: args.dedupeKey },
    description: copy.title,
    severity,
    createdAt: Date.now(),
  });
  return notified;
}

type Level = "warn80" | "limit100";

/** Grava `billing.usageAlert` (pela porta; so nos cruzamentos). */
async function setUsageAlert(
  ctx: MutationCtx,
  org: Doc<"organizations">,
  month: string,
  meter: "ai" | "campaign",
  level: Level
): Promise<void> {
  const billing = org.billing;
  if (!billing || billing.quiet === true) return;
  const { updatedAt: _ignored, ...current } = billing;
  void _ignored;
  const prev = billing.usageAlert?.month === month ? billing.usageAlert : { month };
  await applySubscriptionChange(ctx, {
    organizationId: org._id,
    patch: { billing: { ...current, usageAlert: { ...prev, [meter]: level } } },
    source: "cron",
    reason: "Nível de uso do mês",
    audit: "none",
  });
}

/**
 * Atendimentos IA do mes depois de um commit `live`: avisos de 80%/100% da franquia e do
 * teto do excedente. Idempotente (carimbos em `orgUsageMonthly`).
 */
export async function maybeNotifyPlanUsage(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; now: number }
): Promise<void> {
  const org = await ctx.db.get(args.organizationId);
  if (!hasPaidPlanDoc(org) || org.billing?.quiet === true) return;
  const e = resolveEntitlements(org, args.now);
  if (!e.gated) return;
  const month = monthKeyUtc(args.now);
  const meter = await ctx.db
    .query("orgUsageMonthly")
    .withIndex("by_organization_and_month", (q) => q.eq("organizationId", args.organizationId).eq("month", month))
    .unique();
  if (!meter) return;

  const periodStart = attendancePeriodStart(org.billing);
  const trial = e.status === "trial";
  const used = await attendancesUsedInPeriod(ctx, {
    organizationId: args.organizationId,
    now: args.now,
    periodStart,
    acrossMonths: trial,
    baseline: org.billing?.periodBaseline,
    scanCap: Number.isFinite(e.limits.aiAttendances) ? e.limits.aiAttendances : 50_000,
  });
  // Teste: carimbos e dedupe sao POR PERIODO (a franquia atravessa a virada do mes), guardados
  // no doc do mes em que o teste comecou. Plano pago: por mes.
  const anchorMonth = trial && periodStart !== undefined ? monthKeyUtc(periodStart) : month;
  let anchor = meter;
  if (anchorMonth !== month) {
    const found = await ctx.db
      .query("orgUsageMonthly")
      .withIndex("by_organization_and_month", (q) => q.eq("organizationId", args.organizationId).eq("month", anchorMonth))
      .unique();
    // Sem doc no mes de inicio (nao houve uso la): os carimbos ficam no mes corrente; o
    // `dedupeKey` por periodo continua impedindo o aviso repetido.
    if (found) anchor = found;
  }
  const periodKey = trial ? `trial:${org.billing?.trialEndsAt ?? "x"}` : month;
  const crossing = usageCrossings({
    used,
    limit: e.limits.aiAttendances,
    warnedAt: anchor.planWarnedAt,
    reachedAt: anchor.planReachedAt,
  });
  if (crossing.warn || crossing.reached) {
    // Carimbo ANTES de notificar; cruzar 100% de uma vez marca o 80% tambem.
    await ctx.db.patch(anchor._id, {
      ...(crossing.reached ? { planReachedAt: args.now } : {}),
      ...(anchor.planWarnedAt === undefined ? { planWarnedAt: args.now } : {}),
    });
    await setUsageAlert(ctx, org, month, "ai", crossing.reached ? "limit100" : "warn80");
    const pct = Math.round((used / e.limits.aiAttendances) * 100);
    if (crossing.reached) {
      await notifyBillingAdmins(ctx, {
        organizationId: args.organizationId,
        type: "plan_usage_reached",
        data: { meter: "ai", pct, month, overageEnabled: e.overage.enabled },
        dedupeKey: `plan_usage_reached:ai:${periodKey}`,
      });
    } else {
      await notifyBillingAdmins(ctx, {
        organizationId: args.organizationId,
        type: "plan_usage_warning",
        data: { meter: "ai", pct, month },
        dedupeKey: `plan_usage_warning:ai:${periodKey}`,
      });
    }
  }

  // Teto do excedente: o proximo atendimento ja nao cabe.
  const spent = meter.overageBrlCents ?? 0;
  if (
    e.overage.enabled &&
    spent > 0 &&
    spent + e.overage.unitBrlCents > e.overage.capBrlCents &&
    meter.overageCapReachedAt === undefined
  ) {
    await ctx.db.patch(meter._id, { overageCapReachedAt: args.now });
    await notifyBillingAdmins(ctx, {
      organizationId: args.organizationId,
      type: "plan_overage_cap_reached",
      data: { meter: "ai", month, capBrlCents: e.overage.capBrlCents },
      dedupeKey: `plan_overage_cap_reached:${month}`,
    });
  }
}

/** Envios de campanha: chamado por `bumpCampaignSends` com o contador ja atualizado. */
export async function maybeNotifyCampaignUsage(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; month: string; now: number; meterId: Id<"orgUsageMonthly"> }
): Promise<void> {
  const org = await ctx.db.get(args.organizationId);
  if (!hasPaidPlanDoc(org) || org.billing?.quiet === true) return;
  const e = resolveEntitlements(org, args.now);
  if (!e.gated) return;
  const meter = await ctx.db.get(args.meterId);
  if (!meter) return;
  const crossing = usageCrossings({
    used: meter.campaignSends,
    limit: e.limits.campaignSends,
    warnedAt: meter.campaignWarnedAt,
    reachedAt: meter.campaignReachedAt,
  });
  if (!crossing.warn && !crossing.reached) return;
  await ctx.db.patch(meter._id, {
    ...(crossing.reached ? { campaignReachedAt: args.now } : {}),
    ...(meter.campaignWarnedAt === undefined ? { campaignWarnedAt: args.now } : {}),
  });
  await setUsageAlert(ctx, org, args.month, "campaign", crossing.reached ? "limit100" : "warn80");
  const pct = Math.round((meter.campaignSends / e.limits.campaignSends) * 100);
  await notifyBillingAdmins(ctx, {
    organizationId: args.organizationId,
    type: crossing.reached ? "plan_usage_reached" : "plan_usage_warning",
    data: { meter: "campaign", pct, month: args.month },
    dedupeKey: `${crossing.reached ? "plan_usage_reached" : "plan_usage_warning"}:campaign:${args.month}`,
  });
}
