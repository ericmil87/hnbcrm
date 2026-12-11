/**
 * Conta VIP pelo painel /admin (regras puras). VIP = `billing.status === "legacy"` (sem plano,
 * `gated:false`, nunca cobrada nem avisada), como o dono definiu. Quem grava é
 * `platformAdmin.setVip` / `unsetVip`, e só pela porta do plano (`applySubscriptionChange`,
 * `source:"ops"`).
 *
 * Ligar VIP: `billing = {status:"legacy", quiet:true}` (o `quiet` espelha a convenção "VIP = legacy +
 * quiet" do código: silencia `notifyBillingAdmins`, recusa self-checkout/reativação, tira a org das
 * vigias do sentinela e da purga). Todo o resto do `billing` (plano, unidades, add-ons, teste,
 * `trialExtensions`...) sai; o retrato anterior fica em `auditLogs.changes.before` da org e em
 * `platformAdminAudit.details`.
 *
 * Assinatura viva no gateway: o app NÃO chama o Asaas daqui. O vínculo local é desfeito pelo MESMO
 * movimento do cancelamento/reembolso do app: `providerSubscriptionId` vai para
 * `lastProviderSubscriptionId` (o webhook tardio dessa assinatura cai em `viaLast`: só espelha a
 * fatura, nunca muda o status). Sem isso um `PAYMENT_CONFIRMED` levaria legacy -> active e desfaria o VIP
 * em silêncio (a porta permite `webhook` legacy -> active quando há `providerSubscriptionId`).
 * Cancelar a assinatura no Asaas continua sendo manual.
 *
 * Tirar do VIP: vira `trial` do plano escolhido por 3/7/14/30 dias (mesmas opções da prorrogação),
 * com o mesmo desenho do cadastro em teste (`initialTrialBilling`) e a franquia de IA aberta pela
 * porta (`opensNewPeriod`: legacy -> plano abre período novo).
 */
import type { Doc } from "../_generated/dataModel";
import { initialTrialBilling, type OrgBillingInput } from "./entitlementsOps";
import { noticesAfterExtension, TRIAL_EXTENSION_DAYS, isValidExtensionDays } from "./trialExtension";

type BillingDoc = NonNullable<Doc<"organizations">["billing"]>;
type SubDoc = Doc<"orgSubscriptions">;

/** Prazos de teste aceitos ao tirar do VIP (as mesmas opções da prorrogação). */
export const UNSET_VIP_TRIAL_DAYS = TRIAL_EXTENSION_DAYS;
export const VIP_REASON_MIN = 3;
export const VIP_REASON_MAX = 200;
export const VIP_SET_ORG_REASON = "Conta marcada como VIP (sem cobrança) pela equipe da plataforma";
export const VIP_UNSET_ORG_REASON = "Conta tirada do VIP: teste iniciado pela equipe da plataforma";
const DAY_MS = 24 * 60 * 60 * 1000;

export function isVipBilling(billing: BillingDoc | null | undefined): boolean {
  return !billing || billing.status === "legacy";
}

/** O que o admin precisa ver antes de confirmar. Nunca ids do provedor, documento, e-mail ou cartão. */
export type LiveSubscriptionInfo = {
  billingStatus: BillingDoc["status"] | "none";
  plan: NonNullable<BillingDoc["plan"]> | null;
  billingCycle: "monthly" | "quarterly" | "yearly" | null;
  chargeCents: number | null;
  paymentMethod: "card" | "invoice";
  currentPeriodEnd: number | null;
  cancelAt: number | null;
  /** Há troca/upgrade/checkout de cartão aguardando pagamento (também seria desligado do vínculo). */
  hasPendingPayment: boolean;
};

/**
 * Assinatura "viva" = a org ainda tem vínculo com cobrança recorrente no gateway
 * (`providerSubscriptionId`, ou assinatura/checkout pendentes). O cancelamento do app e o reembolso já
 * movem o id para `lastProviderSubscriptionId`, então id presente = em cobrança.
 */
export function liveSubscriptionOf(
  billing: BillingDoc | null | undefined,
  sub: SubDoc | null | undefined,
): LiveSubscriptionInfo | null {
  if (!sub) return null;
  const hasPendingPayment = sub.pendingUpgrade !== undefined || sub.pendingCheckout !== undefined || sub.pendingUpgradeSubscriptionId !== undefined;
  if (sub.providerSubscriptionId === undefined && !hasPendingPayment) return null;
  return {
    billingStatus: billing?.status ?? "none",
    plan: billing?.plan ?? null,
    billingCycle: sub.billingCycle ?? null,
    chargeCents: sub.chargeCents ?? null,
    paymentMethod: sub.paymentMethod ?? "invoice",
    currentPeriodEnd: sub.currentPeriodEnd ?? null,
    cancelAt: sub.cancelAt ?? null,
    hasPendingPayment,
  };
}

/** Estado que as telas leem (listas e detalhe): a mesma regra das mutations. */
export function vipSummary(billing: BillingDoc | null | undefined, sub: SubDoc | null | undefined) {
  const vip = isVipBilling(billing);
  return {
    vip,
    canSetVip: !vip,
    canUnsetVip: vip,
    liveSubscription: liveSubscriptionOf(billing, sub) !== null,
  };
}

/** `billing` do VIP: legacy + quiet, nada mais (ver o cabeçalho). */
export function vipBilling(): OrgBillingInput {
  return { status: "legacy", quiet: true };
}

/**
 * Campos de `orgSubscriptions` que desfazem o vínculo com o gateway sem chamar o provedor. Só o que
 * existe é tocado; se não há nada vivo, devolve `null` (a porta nem cria a linha).
 */
export function detachProviderPatch(sub: SubDoc | null | undefined): Partial<SubDoc> | null {
  if (!sub) return null;
  const hasLink =
    sub.providerSubscriptionId !== undefined ||
    sub.pendingUpgrade !== undefined ||
    sub.pendingUpgradeSubscriptionId !== undefined ||
    sub.pendingCheckout !== undefined ||
    sub.pendingCheckoutId !== undefined ||
    sub.pendingAdjustment !== undefined ||
    sub.pendingAdjustmentRef !== undefined ||
    sub.scheduledChange !== undefined;
  if (!hasLink) return null;
  return {
    providerSubscriptionId: undefined,
    lastProviderSubscriptionId: sub.providerSubscriptionId ?? sub.lastProviderSubscriptionId,
    pendingUpgrade: undefined,
    pendingUpgradeSubscriptionId: undefined,
    pendingCheckout: undefined,
    pendingCheckoutId: undefined,
    pendingAdjustment: undefined,
    pendingAdjustmentRef: undefined,
    scheduledChange: undefined,
    checkoutStartedAt: undefined,
  };
}

export type VipPlan = NonNullable<BillingDoc["plan"]>;

/**
 * `billing` do teste que substitui o VIP. Mesma forma do cadastro (`initialTrialBilling`); o
 * `periodStart`/baseline saem para a porta abrir o período (franquia de IA do teste). Preserva só
 * decisões comerciais explícitas (`priceLock`, `overrides`).
 */
export function trialAfterVip(
  before: BillingDoc | null | undefined,
  args: { plan: VipPlan; trialDays: number; now: number },
): OrgBillingInput {
  const trialEndsAt = args.now + args.trialDays * DAY_MS;
  const { updatedAt: _u, periodStart: _p, periodBaseline: _b, ...base } = initialTrialBilling(args.now, trialEndsAt);
  void _u;
  void _p;
  void _b;
  return {
    ...base,
    plan: args.plan,
    ...(args.plan === "empresa" ? { units: before?.units ?? 1 } : {}),
    ...(before?.priceLock ? { priceLock: before.priceLock } : {}),
    ...(before?.overrides ? { overrides: before.overrides } : {}),
    trialNotices: noticesAfterExtension(trialEndsAt, args.now),
  };
}

export function isValidTrialDays(days: number): boolean {
  return isValidExtensionDays(days);
}

/**
 * Retrato para `platformAdminAudit.details` (JSON, só números/strings de cobrança: sem ids do
 * provedor, documento, e-mail ou cartão). O retrato COMPLETO do `billing` também fica em
 * `auditLogs.changes.before` da org (escrito pela porta).
 */
export function billingAuditSnapshot(
  billing: BillingDoc | null | undefined,
  sub: SubDoc | null | undefined,
): Record<string, unknown> {
  const b = billing ?? null;
  return JSON.parse(
    JSON.stringify({
      billing: b
        ? {
            status: b.status,
            plan: b.plan,
            quiet: b.quiet,
            trialEndsAt: b.trialEndsAt,
            periodStart: b.periodStart,
            units: b.units,
            extraChannels: b.extraChannels,
            groupsAddon: b.addons?.groups,
            priceLock: b.priceLock,
            overrides: b.overrides,
            trialExtensions: b.trialExtensions,
            legacyNoticeAt: b.legacyNoticeAt,
            legacyUntil: b.legacyUntil,
          }
        : null,
      subscription: sub
        ? {
            provider: sub.billingProvider,
            cycle: sub.billingCycle,
            chargeCents: sub.chargeCents,
            paymentMethod: sub.paymentMethod,
            paymentStatus: sub.paymentStatus,
            currentPeriodEnd: sub.currentPeriodEnd,
            cancelAt: sub.cancelAt,
            hadProviderSubscription: sub.providerSubscriptionId !== undefined,
            hadLastProviderSubscription: sub.lastProviderSubscriptionId !== undefined,
            hadPendingPayment:
              sub.pendingUpgrade !== undefined || sub.pendingCheckout !== undefined || sub.pendingAdjustment !== undefined,
            hadScheduledChange: sub.scheduledChange !== undefined,
          }
        : null,
    }),
  ) as Record<string, unknown>;
}
