/**
 * Conta VIP pelo painel /admin (regras puras). Quem grava é `platformAdmin.setVip` / `unsetVip`, e só
 * pela porta do plano (`applySubscriptionChange`, `source:"ops"`).
 *
 * Definições (a tela lê todas de `vipSummary`):
 *  - VIP = `billing.status === "legacy"` E `quiet === true` (o que `setVip` grava).
 *  - legacy "pura" (`legacyPlain`) = `legacy` sem `quiet`, ou org sem `billing` (conta antiga/recém-criada
 *    sem plano). Funciona como VIP (`gated:false`), mas ninguém a marcou: `setVip` só acrescenta `quiet`.
 *  - `canSetVip` = não é VIP. `canUnsetVip` = é legacy (VIP ou pura): é como o dono começa a cobrar uma
 *    conta antiga (vira `trial` do plano escolhido).
 *
 * Ligar VIP: `billing = {status:"legacy", quiet:true}` + o que é decisão comercial e deve sobreviver à
 * ida e volta (`priceLock`, `overrides`, `trialExtensions`; e as datas legadas se já era legacy). O
 * `quiet` espelha a convenção "VIP = legacy + quiet": silencia `notifyBillingAdmins`, recusa
 * self-checkout/reativação, tira a org das vigias do sentinela e da purga. O retrato anterior completo
 * fica em `auditLogs.changes.before` da org e o de cobrança + ids do provedor em `platformAdminAudit.details`.
 *
 * Assinatura viva no gateway: o app NÃO chama o Asaas daqui. "Viva" = assinatura recorrente
 * (`providerSubscriptionId`) OU qualquer item pendente que ainda pode gerar cobrança: assinatura nova de
 * upgrade/troca (`pendingUpgrade`), checkout de cartão aberto (`pendingCheckout`), cobrança avulsa do ajuste
 * (`pendingAdjustment`). Tudo isso exige `acknowledgeLiveSubscription` e vira a lista `items` do aviso
 * (com o id do provedor, só para o super-admin achar no Asaas). Ao confirmar, o vínculo LOCAL é desfeito:
 *  - o id da assinatura principal vai para `lastProviderSubscriptionId` (+ marcador `detachedByVipAt`): o
 *    webhook cai em `viaLast` (espelha a fatura; o estorno da 1ª fatura só fecha reembolso se a org NÃO tem assinatura viva; nenhum pagamento muda o status), inclusive cartão sem
 *    `externalReference` (índice `by_last_provider_subscription`). Se já havia um `lastProviderSubscriptionId`
 *    mais antigo (assinatura que o app apagou), ele é sobrescrito, mas o id vai para o audit da plataforma:
 *    um estorno tardio dessa antiga ainda atualiza a fatura pelo id do pagamento (o webhook acha a fatura
 *    antes de resolver a assinatura); só deixa de contar como "assinatura da org";
 *  - upgrade/checkout/ajuste pendentes são LIMPOS (senão o pagamento deles levaria a org de volta a
 *    `active`); os ids ficam só em `platformAdminAudit.details`. Cobranças dessas assinaturas segundas
 *    NÃO resolvem mais para a org (webhook "ignored"/órfão): o admin precisa cancelá-las no Asaas.
 * Também saem `paymentStatus`, `graceUntil`, `cardIssue` e `cancelAt` (senão a tela da conta, ao sair do
 * VIP, mostraria atraso/cancelamento de antes); `refundedAt` fica.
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

/** Conta legacy (VIP ou "pura"): sem plano, sem cobrança. Org sem `billing` conta como legacy. */
export function isLegacyBilling(billing: BillingDoc | null | undefined): boolean {
  return !billing || billing.status === "legacy";
}

/** VIP = legacy marcada (`quiet`). */
export function isVipBilling(billing: BillingDoc | null | undefined): boolean {
  return billing?.status === "legacy" && billing.quiet === true;
}

/** Um item do gateway que ainda pode cobrar o cliente. `providerId` só para o super-admin achar no Asaas. */
export type LiveItem = {
  kind: "subscription" | "pending_upgrade" | "open_checkout" | "open_adjustment";
  providerId: string | null;
  plan: NonNullable<BillingDoc["plan"]> | null;
  billingCycle: "monthly" | "quarterly" | "yearly" | null;
  valueCents: number | null;
  /** Início/criação do item (ms) quando conhecido. */
  since: number | null;
};

/** O que o admin precisa ver antes de confirmar. */
export type LiveSubscriptionInfo = {
  billingStatus: BillingDoc["status"] | "none";
  plan: NonNullable<BillingDoc["plan"]> | null;
  billingCycle: "monthly" | "quarterly" | "yearly" | null;
  chargeCents: number | null;
  paymentMethod: "card" | "invoice";
  currentPeriodEnd: number | null;
  cancelAt: number | null;
  /** Há item além da assinatura principal (upgrade/checkout/ajuste). */
  hasPendingPayment: boolean;
  /** Plano da venda manual pendente (`pendingPlanChange`): é o plano que o 1º pagamento confirmado ativa. */
  pendingPlan: NonNullable<BillingDoc["plan"]> | null;
  /** Cada coisa que o admin terá de cancelar à mão no Asaas. */
  items: LiveItem[];
};

/**
 * Assinatura "viva" = a org ainda tem vínculo com cobrança no gateway: assinatura recorrente
 * (`providerSubscriptionId`; o cancelamento/reembolso do app já o move para `lastProviderSubscriptionId`),
 * assinatura nova de upgrade/troca, checkout de cartão aberto ou cobrança avulsa de ajuste.
 */
export function liveSubscriptionOf(
  billing: BillingDoc | null | undefined,
  sub: SubDoc | null | undefined,
): LiveSubscriptionInfo | null {
  if (!sub) return null;
  const items: LiveItem[] = [];
  if (sub.providerSubscriptionId !== undefined) {
    items.push({
      kind: "subscription",
      providerId: sub.providerSubscriptionId,
      plan: billing?.plan ?? null,
      billingCycle: sub.billingCycle ?? null,
      valueCents: sub.chargeCents ?? null,
      since: sub.currentPeriodStart ?? null,
    });
  }
  if (sub.pendingUpgrade !== undefined || sub.pendingUpgradeSubscriptionId !== undefined) {
    items.push({
      kind: "pending_upgrade",
      providerId: sub.pendingUpgrade?.subscriptionId ?? sub.pendingUpgradeSubscriptionId ?? null,
      plan: sub.pendingUpgrade?.plan ?? null,
      billingCycle: sub.pendingUpgrade?.cycle ?? null,
      valueCents: sub.pendingUpgrade?.chargeCents ?? null,
      since: sub.pendingUpgrade?.at ?? null,
    });
  }
  if (sub.pendingCheckout !== undefined || sub.pendingCheckoutId !== undefined) {
    items.push({
      kind: "open_checkout",
      providerId: sub.pendingCheckout?.checkoutId ?? sub.pendingCheckoutId ?? null,
      plan: sub.pendingCheckout?.plan ?? null,
      billingCycle: sub.pendingCheckout?.cycle ?? null,
      valueCents: sub.pendingCheckout?.valueCents ?? null,
      since: sub.pendingCheckout?.createdAt ?? null,
    });
  }
  if (sub.pendingAdjustment !== undefined || sub.pendingAdjustmentRef !== undefined) {
    items.push({
      kind: "open_adjustment",
      providerId: sub.pendingAdjustment?.paymentId ?? sub.pendingAdjustment?.ref ?? sub.pendingAdjustmentRef ?? null,
      plan: sub.pendingAdjustment?.plan ?? null,
      billingCycle: sub.pendingAdjustment?.cycle ?? null,
      valueCents: sub.pendingAdjustment?.amountCents ?? null,
      since: sub.pendingAdjustment?.createdAt ?? null,
    });
  }
  if (items.length === 0) return null;
  return {
    billingStatus: billing?.status ?? "none",
    plan: billing?.plan ?? null,
    billingCycle: sub.billingCycle ?? null,
    chargeCents: sub.chargeCents ?? null,
    paymentMethod: sub.paymentMethod ?? "invoice",
    currentPeriodEnd: sub.currentPeriodEnd ?? null,
    cancelAt: sub.cancelAt ?? null,
    hasPendingPayment: items.some((i) => i.kind !== "subscription"),
    pendingPlan: sub.pendingPlanChange?.plan ?? null,
    items,
  };
}

/** Chave do aceite: `"<kind>:<providerId>"` exatamente como a tela vê em `items`. */
export function liveItemKey(i: Pick<LiveItem, "kind" | "providerId">): string {
  return `${i.kind}:${i.providerId ?? ""}`;
}

/** O aceite (`acknowledgedItems`) cobre exatamente o conjunto atual (nem falta, nem sobra)? */
export function acceptanceMatches(current: LiveItem[], acknowledged: string[]): boolean {
  const a = [...current.map(liveItemKey)].sort();
  const b = [...acknowledged].sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/** Junta listas de itens sem repetir `kind:providerId` (ordem de chegada). */
export function mergeLiveItems(lists: LiveItem[][]): LiveItem[] {
  const seen = new Set<string>();
  const out: LiveItem[] = [];
  for (const list of lists) {
    for (const item of list) {
      const key = liveItemKey(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/** Estado que as telas leem (listas e detalhe): a mesma regra das mutations. */
export function vipSummary(billing: BillingDoc | null | undefined, sub: SubDoc | null | undefined) {
  const vip = isVipBilling(billing);
  return {
    vip,
    /** Legacy sem `quiet` (ou sem `billing`): funciona como VIP mas ninguém a marcou. */
    legacyPlain: isLegacyBilling(billing) && !vip,
    canSetVip: !vip,
    /** Legacy (VIP ou pura) pode começar um teste de plano. */
    canUnsetVip: isLegacyBilling(billing),
    liveSubscription: liveSubscriptionOf(billing, sub) !== null,
    /** `setVip` desvinculou cobrança viva e o admin ainda não declarou o cancelamento no Asaas (`confirmProviderCancelled`). */
    pendingProviderCancel: sub?.detachedByVipAt !== undefined,
  };
}

/**
 * `billing` do VIP: legacy + quiet, mais o que é decisão comercial e sobrevive à ida e volta
 * (`priceLock`, `overrides`, `trialExtensions` — sem isso o teto de 60 dias de prorrogação seria
 * burlável) e as datas legadas quando a org já era legacy.
 */
export function vipBilling(before?: BillingDoc | null): OrgBillingInput {
  return {
    status: "legacy",
    quiet: true,
    ...(before?.priceLock ? { priceLock: before.priceLock } : {}),
    ...(before?.overrides ? { overrides: before.overrides } : {}),
    ...(before?.trialExtensions ? { trialExtensions: before.trialExtensions } : {}),
    ...(before?.status === "legacy" && before.legacyNoticeAt !== undefined ? { legacyNoticeAt: before.legacyNoticeAt } : {}),
    ...(before?.status === "legacy" && before.legacyUntil !== undefined ? { legacyUntil: before.legacyUntil } : {}),
  };
}

/** Ids do provedor de TUDO que o VIP desvincula: só para `platformAdminAudit.details` (nunca na org). */
export function detachedProviderIds(sub: SubDoc | null | undefined): Record<string, string> {
  if (!sub) return {};
  const out: Record<string, string | undefined> = {
    subscription: sub.providerSubscriptionId,
    previousLastSubscription: sub.providerSubscriptionId !== undefined ? sub.lastProviderSubscriptionId : undefined,
    pendingUpgradeSubscription: sub.pendingUpgrade?.subscriptionId ?? sub.pendingUpgradeSubscriptionId,
    checkout: sub.pendingCheckout?.checkoutId ?? sub.pendingCheckoutId,
    adjustmentRef: sub.pendingAdjustment?.ref ?? sub.pendingAdjustmentRef,
    adjustmentPayment: sub.pendingAdjustment?.paymentId,
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as Record<string, string>;
}

/**
 * Campos de `orgSubscriptions` que o VIP desfaz, sem chamar o provedor. Só o que existe é tocado;
 * `null` quando não há nada a mudar (a porta nem cria a linha). `detachedByVipAt` marca o vínculo
 * desfeito POR VIP (a purga recusa; o `lastProviderSubscriptionId` sozinho também é o que o app grava ao
 * cancelar de verdade).
 */
export function detachProviderPatch(sub: SubDoc | null | undefined, now: number): Partial<SubDoc> | null {
  if (!sub) return null;
  const patch: Record<string, unknown> = {};
  const clear = (k: keyof SubDoc) => {
    if (sub[k] !== undefined) patch[k as string] = undefined;
  };
  if (sub.providerSubscriptionId !== undefined) {
    patch.providerSubscriptionId = undefined;
    patch.lastProviderSubscriptionId = sub.providerSubscriptionId;
    if (sub.detachedByVipAt === undefined) patch.detachedByVipAt = now; // nunca sobrescreve: o lembrete vale desde o 1º
  }
  for (const k of [
    "pendingUpgrade",
    "pendingUpgradeSubscriptionId",
    "pendingCheckout",
    "pendingCheckoutId",
    "pendingAdjustment",
    "pendingAdjustmentRef",
    "pendingPlanChange",
    "scheduledChange",
    "checkoutStartedAt",
    // O que o cliente veria ao sair do VIP: atraso, carência, recusa de cartão, cancelamento agendado.
    "paymentStatus",
    "graceUntil",
    "cardIssue",
    "cancelAt",
  ] as const) {
    clear(k);
  }
  const anyLink = Object.keys(patch).length > 0;
  if (!anyLink) return null;
  if (patch.detachedByVipAt === undefined && sub.detachedByVipAt === undefined && liveSubscriptionOf(undefined, sub) !== null) patch.detachedByVipAt = now;
  return patch as Partial<SubDoc>;
}

export const PROVIDER_CANCEL_ORG_REASON = "Cancelamento no provedor declarado como concluído pela equipe da plataforma";

/**
 * Itens a cancelar à mão lidos do `details` do `vip.set` mais recente (JSON do audit da plataforma).
 * Defensivo: JSON inválido/cortado devolve `null` (o chamador cai no id da assinatura principal).
 */
export function liveItemsFromAuditDetails(details: string | undefined | null): LiveItem[] | null {
  if (!details) return null;
  try {
    const parsed = JSON.parse(details) as { liveItems?: unknown };
    if (!Array.isArray(parsed.liveItems)) return null;
    const kinds = new Set(["subscription", "pending_upgrade", "open_checkout", "open_adjustment"]);
    const cycles = new Set(["monthly", "quarterly", "yearly"]);
    const plans = new Set(["essencial", "profissional", "escala", "empresa"]);
    const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
    const out: LiveItem[] = [];
    for (const raw of parsed.liveItems as Array<Record<string, unknown>>) {
      if (!raw || typeof raw.kind !== "string" || !kinds.has(raw.kind)) continue;
      out.push({
        kind: raw.kind as LiveItem["kind"],
        providerId: typeof raw.providerId === "string" ? raw.providerId : null,
        plan: typeof raw.plan === "string" && plans.has(raw.plan) ? (raw.plan as LiveItem["plan"]) : null,
        billingCycle: typeof raw.billingCycle === "string" && cycles.has(raw.billingCycle) ? (raw.billingCycle as LiveItem["billingCycle"]) : null,
        valueCents: num(raw.valueCents),
        since: num(raw.since),
      });
    }
    return out;
  } catch {
    return null;
  }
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
    ...(before?.trialExtensions ? { trialExtensions: before.trialExtensions } : {}),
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
