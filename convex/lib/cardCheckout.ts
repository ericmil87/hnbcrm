/**
 * Cartão recorrente (PR 2, atrás da flag `BILLING_CARD_CHECKOUT`): fluxos de ACTION do checkout
 * hospedado do Asaas. A API só é tocada por `lib/asaasApi.ts`; o banco só pelas mutations de
 * `billingAsaas.ts` (porta `applySubscriptionChange`). Regras puras em `lib/checkoutLink.ts`.
 *
 *  - `runAsaasCardCheckout`: cria o checkout (sem `customer`, ver o spike), grava `pendingCheckout`
 *    ANTES de devolver o link (falhou ao gravar: cancela o checkout) e agenda a conciliação.
 *  - `linkCheckoutSubscription`: acha a assinatura criada pelo checkout (pelo id que veio no evento ou
 *    pela lista do Asaas), relê e entrega à mutation de vínculo, que confere tudo de novo.
 */
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import {
  AsaasError,
  cancelCheckout,
  createRecurringCheckout,
  getSubscription,
  listSubscriptions,
  type AsaasSubscription,
  type AsaasCustomerData,
} from "./asaasApi";
import { ConvexError } from "convex/values";
import { PAYMENT_BEING_PROCESSED, assertPreviousNotPaid, checkoutErrorFor, logAsaasFailure } from "./asaasCheckout";
import { keepCheckoutLock } from "./checkoutLock";
import { appUrl } from "./appUrl";
import { onlyDigits } from "./brDocument";
import {
  CHECKOUT_MINUTES_TO_EXPIRE,
  checkoutExternalReference,
  last4Of,
  newCheckoutNonce,
  parseCardCheckoutFlag,
  pointsToCheckout,
  type CheckoutKind,
  type PendingCheckout,
} from "./checkoutLink";
import type { CheckoutCycle } from "./checkoutPricing";
import type { PlanKey } from "./plans";
import { checkoutItems } from "./checkoutItems";
import type { StoredBillingAddress } from "./cepLookup";

export const CARD_CHECKOUT_OFF = "O pagamento no cartão ainda não está disponível para a sua conta. Escolha Pix ou boleto, ou fale com a gente.";
export const CARD_QUIET_REFUSAL = "Para cadastrar o cartão nesta conta, fale com a gente: contato@hnbcrm.com";
export const MANUAL_PAYMENT_ACK_REQUIRED = "Confirme que você vai pagar a fatura todo mês para seguir com Pix ou boleto.";

/** Flag (D7) para esta org. Sem a env, nada muda. */
export function isCardCheckoutEnabled(organizationId: string): boolean {
  return parseCardCheckoutFlag(process.env.BILLING_CARD_CHECKOUT, organizationId);
}

/** Celular brasileiro (P1): só dígitos, DDD + número (10 ou 11 dígitos), aceitando o +55 na frente. */
export function normalizeBrMobile(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  let d = onlyDigits(raw);
  if ((d.length === 12 || d.length === 13) && d.startsWith("55")) d = d.slice(2);
  if (d.length !== 10 && d.length !== 11) return null;
  if (Number(d.slice(0, 2)) < 11) return null;
  return d;
}

export const BILLING_PHONE_REQUIRED = "Informe o celular (WhatsApp) com DDD para pagar no cartão.";
export const BILLING_PHONE_INVALID = "Celular inválido. Informe o DDD e o número (ex.: 11 91234-5678).";

/**
 * Campos que o `customerData` do checkout precisa ter juntos. Sonda no sandbox (09/12/2026): sem endereço
 * o Asaas recusa com `cpfCnpj, address, addressNumber, postalCode, province`; com o endereço completo só
 * faltava o `cpfCnpj`. `city` é OPCIONAL (aceito com IBGE, com o código do `GET /customers` ou ausente) e
 * `addressNumber` vai inteiro (string também passou). Incompleto = não manda (a página pede tudo).
 */
export const CHECKOUT_CUSTOMER_DATA_REQUIRED = [
  "name", "cpfCnpj", "email", "phone", "address", "addressNumber", "postalCode", "province",
] as const;

const validField = (v: unknown) => (typeof v === "number" ? Number.isSafeInteger(v) && v > 0 : typeof v === "string" && v.trim() !== "");

/** O bloco completo (com os inteiros válidos; `city` inválida sai) ou `undefined` (não manda nada). Puro. */
export function completeCheckoutCustomerData(d: AsaasCustomerData): AsaasCustomerData | undefined {
  for (const k of CHECKOUT_CUSTOMER_DATA_REQUIRED) if (!validField(d[k])) return undefined;
  if (d.city !== undefined && !validField(d.city)) {
    const { city: _c, ...rest } = d;
    void _c;
    return rest;
  }
  return d;
}

/** Quem paga, como gravado/digitado: nome, documento, e-mail, celular e endereço de cobrança (T3). */
export type CheckoutPayer = {
  billingName?: string | null;
  document?: string | null;
  billingEmail?: string | null;
  billingPhone?: string | null;
  billingAddress?: StoredBillingAddress | null;
};

/**
 * Rota A (T4): `customerData` a partir do formulário (novo checkout) ou do gravado (troca de cartão,
 * reativação). Cidade só com o código IBGE da busca de CEP; sem número (S/N) ou sem endereço = `undefined`.
 * Nunca vai a log. Puro.
 */
export function checkoutCustomerDataFrom(p: CheckoutPayer): AsaasCustomerData | undefined {
  const a = p.billingAddress;
  if (!a) return undefined;
  const number = a.addressNumber && /^\d{1,6}$/.test(a.addressNumber) ? Number(a.addressNumber) : undefined;
  return completeCheckoutCustomerData({
    ...(p.billingName ? { name: p.billingName } : {}),
    ...(p.document ? { cpfCnpj: onlyDigits(p.document) } : {}),
    ...(p.billingEmail ? { email: p.billingEmail } : {}),
    ...(p.billingPhone ? { phone: p.billingPhone } : {}),
    address: a.street,
    ...(number !== undefined ? { addressNumber: number } : {}),
    ...(a.complement ? { complement: a.complement } : {}),
    postalCode: a.postalCode,
    province: a.province,
    ...(a.cityCode && /^\d{7}$/.test(a.cityCode) ? { city: Number(a.cityCode) } : {}),
  });
}

/** Como a página do Asaas identifica quem paga. `null` = a página pede tudo. */
export type CheckoutPrefill = { customerData: AsaasCustomerData } | { customer: string } | null;

/**
 * Rota A quando há todos os dados; senão rota B (cliente que a org já tem no Asaas, só nos fluxos do ciclo
 * de vida); senão nada. Puro.
 */
export function checkoutPrefillFor(payer: CheckoutPayer, fallbackCustomerId?: string | null): CheckoutPrefill {
  const customerData = checkoutCustomerDataFrom(payer);
  if (customerData) return { customerData };
  if (fallbackCustomerId) return { customer: fallbackCustomerId };
  return null;
}

/** Recusa de validação do Asaas (400/422): nada foi criado, dá para tentar sem o pré-preenchimento. */
export function isPrefillRefusal(e: unknown): boolean {
  return e instanceof AsaasError && (e.status === 400 || e.status === 422);
}

export type CardCheckoutInput = {
  organizationId: Id<"organizations">;
  plan: PlanKey;
  cycle: CheckoutCycle;
  groupsAddon: boolean;
  extraChannels: number;
  /** Só no `new` (formulário do checkout). Os fluxos do ciclo de vida não mudam o tomador. */
  billingName?: string;
  document?: string;
  billingEmail?: string;
  /** Celular normalizado (P1): gravado no `new` e mandado no `customerData`. */
  billingPhone?: string;
  /** Endereço de cobrança completado pelo servidor (T3): gravado no `new` e mandado no `customerData`. */
  billingAddress?: StoredBillingAddress;
  /** Ciclo de vida (T4): dados gravados de quem paga. Ausente = os do formulário acima. */
  payer?: CheckoutPayer;
  /** Ciclo de vida (T4, rota B): cliente que a org já tem no Asaas, usado se o `customerData` não fica completo. */
  fallbackCustomerId?: string | null;
  /** Ausente = `new`. PR 3: `switch` (fatura -> cartão, trocar cartão), `upgrade`, `reactivate`. */
  kind?: CheckoutKind;
  /** Troca/upgrade pendente anterior (nunca paga) já apagada no Asaas. */
  canceledPendingUpgradeId?: string;
  monthlyBrl: number;
  chargeBrl: number;
  /** 1ª cobrança (AAAA-MM-DD): hoje (cobrança imediata, 08/12), com ou sem teste. */
  nextDueDate: string;
  previousSubscriptionId: string | null;
  /** Checkout de cartão ainda pendente (vai ser substituído): conferido antes, ver `assertPendingNotPaid`. */
  previousPending: PendingCheckout | null;
  now: number;
};

/** Cria o checkout recorrente e devolve o link do Asaas (o link não é gravado nem logado). */
export async function runAsaasCardCheckout(ctx: ActionCtx, input: CardCheckoutInput): Promise<{ checkoutUrl: string }> {
  // Assinatura anterior (fatura) já paga e ainda não processada: trocar cobraria em duplicidade.
  await assertPreviousNotPaid(input.previousSubscriptionId);
  // Checkout de cartão anterior já pago (assinatura criada, webhook ainda não processado): idem.
  await assertPendingNotPaid(ctx, input.organizationId, input.previousPending);
  const nonce = newCheckoutNonce();
  const base = `${appUrl()}/app/configuracoes?secao=billing&checkout=`;
  const payer: CheckoutPayer = input.payer ?? {
    billingName: input.billingName,
    document: input.document,
    billingEmail: input.billingEmail,
    billingPhone: input.billingPhone,
    billingAddress: input.billingAddress,
  };
  const prefill = checkoutPrefillFor(payer, input.fallbackCustomerId);
  const items = checkoutItems({
    plan: input.plan,
    cycle: input.cycle,
    groupsAddon: input.groupsAddon,
    extraChannels: input.extraChannels,
    chargeBrl: input.chargeBrl,
  });
  const attempt = (withPrefill: boolean) =>
    createRecurringCheckout({
      ...(withPrefill && prefill ? prefill : {}),
      cycle: input.cycle === "yearly" ? "YEARLY" : "MONTHLY",
      nextDueDate: input.nextDueDate,
      items,
      externalReference: checkoutExternalReference(input.organizationId, nonce),
      successUrl: `${base}ok`,
      cancelUrl: `${base}cancelado`,
      expiredUrl: `${base}expirado`,
      minutesToExpire: CHECKOUT_MINUTES_TO_EXPIRE,
    });
  let created: { id: string; link: string };
  try {
    created = await attempt(true);
  } catch (e) {
    // D-C (09/12): o pré-preenchimento nunca derruba a venda. 400/422 = nada foi criado; tenta UMA vez sem
    // os dados do pagador nem o cliente (a página pede). O log diz quais campos o Asaas recusou (só os nomes).
    if (!prefill || !isPrefillRefusal(e)) throw checkoutErrorFor(e);
    logAsaasFailure(e, `; nova tentativa sem ${"customer" in prefill ? "o cliente" : "os dados do pagador"}`);
    try {
      created = await attempt(false);
    } catch (e2) {
      throw checkoutErrorFor(e2);
    }
  }
  try {
    await ctx.runMutation(internal.billingAsaas.internalSaveCardCheckout, {
      organizationId: input.organizationId,
      checkout: {
        checkoutId: created.id,
        plan: input.plan,
        cycle: input.cycle === "yearly" ? "yearly" : "monthly",
        groupsAddon: input.groupsAddon,
        monthlyCents: Math.round(input.monthlyBrl * 100),
        valueCents: Math.round(input.chargeBrl * 100),
        nextDueDate: input.nextDueDate,
        nonce,
        expiresAt: input.now + CHECKOUT_MINUTES_TO_EXPIRE * 60_000,
        ...(input.kind && input.kind !== "new" ? { kind: input.kind } : {}),
      },
      ...(input.billingName !== undefined ? { billingName: input.billingName } : {}),
      ...(input.document !== undefined ? { billingDocument: onlyDigits(input.document) } : {}),
      ...(input.billingEmail !== undefined ? { billingEmail: input.billingEmail } : {}),
      ...(input.billingPhone !== undefined ? { billingPhone: input.billingPhone } : {}),
      ...(input.billingAddress !== undefined ? { billingAddress: input.billingAddress } : {}),
      extraChannels: input.extraChannels,
      ...(input.canceledPendingUpgradeId ? { canceledPendingUpgradeId: input.canceledPendingUpgradeId } : {}),
    });
  } catch (e) {
    // Checkout criado mas não gravado: ninguém conseguiria vinculá-lo. Cancela (melhor esforço); se nem isso
    // deu, o checkout segue aberto no Asaas e a trava de 60 s fica.
    let cleanupFailed = false;
    try {
      await cancelCheckout(created.id);
    } catch {
      cleanupFailed = true;
    }
    const err = checkoutErrorFor(e);
    throw cleanupFailed ? keepCheckoutLock(err) : err;
  }
  // Checkout anterior ainda aberto (o pendente foi substituído): cancela para não ser pago (melhor esforço).
  const previousCheckoutId = input.previousPending?.checkoutId;
  if (previousCheckoutId && previousCheckoutId !== created.id) {
    try {
      await cancelCheckout(previousCheckoutId);
    } catch {
      // segue: se for pago mesmo assim, vira órfão (audit high + relatório)
    }
  }
  return { checkoutUrl: created.link };
}

export type LinkOutcome = "linked" | "already" | "stale" | "not_found" | "mismatch" | "ambiguous";

/**
 * Antes de SUBSTITUIR um checkout pendente (novo checkout ou fatura): tenta vinculá-lo. Se o Asaas já tem
 * uma assinatura dele (vinculou, já estava, divergente ou ambígua), recusa: criar outra cobraria em
 * duplicidade. Só `not_found`/`stale` seguem. Falha de API = falha fechado (não dá para provar que nada foi pago).
 */
export async function assertPendingNotPaid(ctx: ActionCtx, organizationId: Id<"organizations">, pending: PendingCheckout | null): Promise<void> {
  if (!pending) return;
  let outcome: LinkOutcome;
  try {
    outcome = await linkCheckoutSubscription(ctx, { organizationId, pending, subscriptionId: null });
  } catch (e) {
    throw checkoutErrorFor(e);
  }
  if (outcome === "linked" || outcome === "already" || outcome === "mismatch" || outcome === "ambiguous") {
    throw new ConvexError(PAYMENT_BEING_PROCESSED);
  }
}

/** Assinatura relida -> argumento da mutation de vínculo (sem token do cartão). */
export function toLinkCandidate(s: AsaasSubscription) {
  const last4 = last4Of(s.creditCard?.creditCardNumber);
  const brand = s.creditCard?.creditCardBrand ?? undefined;
  return {
    id: s.id,
    customer: s.customer ?? null,
    ...(s.value !== undefined ? { value: s.value } : {}),
    ...(s.cycle !== undefined ? { cycle: s.cycle } : {}),
    ...(s.billingType !== undefined ? { billingType: s.billingType } : {}),
    checkoutSession: s.checkoutSession ?? null,
    externalReference: s.externalReference ?? null,
    ...(s.status !== undefined ? { status: s.status } : {}),
    deleted: s.deleted === true,
    ...(s.dateCreated ? { dateCreated: s.dateCreated.slice(0, 10) } : {}),
    ...(brand ? { cardBrand: brand.slice(0, 20) } : {}),
    ...(last4 ? { cardLast4: last4 } : {}),
  };
}

/**
 * Procura a assinatura criada pelo checkout quando o evento não trouxe o id dela (CHECKOUT_PAID,
 * conciliação): as 100 assinaturas de cartão mais recentes (`order=desc`, o padrão confirmado no E2E de
 * 08/12) filtradas pelo `checkoutSession`. Não depende da posição na lista (o `dateCreated` só tem o dia):
 * o filtro é exato. O `externalReference` do checkout não é copiado pelo Asaas, então não serve de busca.
 * Erro de API propaga.
 */
async function findCheckoutSubscriptions(pending: PendingCheckout): Promise<AsaasSubscription[]> {
  const recent = await listSubscriptions({ billingType: "CREDIT_CARD", limit: 100, order: "desc" });
  return recent.filter((s) => pointsToCheckout(pending, s));
}

/**
 * Vínculo pelo caminho da action. `subscriptionId` vem do evento (PAYMENT_* ou SUBSCRIPTION_CREATED);
 * sem ele, procura na lista. Lança `AsaasError` se a API falhar (quem chama decide o retry).
 */
export async function linkCheckoutSubscription(
  ctx: ActionCtx,
  args: { organizationId: Id<"organizations">; pending: PendingCheckout; subscriptionId: string | null; triggerEventDocId?: Id<"billingWebhookEvents"> }
): Promise<LinkOutcome> {
  let candidates: AsaasSubscription[];
  if (args.subscriptionId) {
    try {
      candidates = [await getSubscription(args.subscriptionId)];
    } catch (e) {
      if (e instanceof AsaasError && e.status === 404) return "not_found";
      throw e;
    }
  } else {
    candidates = await findCheckoutSubscriptions(args.pending);
  }
  if (candidates.length === 0) return "not_found";
  if (candidates.length > 1) {
    await ctx.runMutation(internal.billingAsaas.internalRecordCheckoutAmbiguous, {
      organizationId: args.organizationId,
      checkoutId: args.pending.checkoutId,
      count: candidates.length,
    });
    return "ambiguous";
  }
  const res: { outcome: "linked" | "already" | "stale" | "mismatch" } = await ctx.runMutation(
    internal.billingAsaas.internalLinkCheckoutSubscription,
    {
      organizationId: args.organizationId,
      checkoutId: args.pending.checkoutId,
      subscription: toLinkCandidate(candidates[0]),
      ...(args.triggerEventDocId ? { triggerEventDocId: args.triggerEventDocId } : {}),
    }
  );
  return res.outcome;
}

/** Recusa padrão quando a org não pode usar o cartão (flag, `quiet`). `null` = pode. */
export function cardRefusalFor(args: { organizationId: string; quiet: boolean; asaasEnabled: boolean }): string | null {
  if (!args.asaasEnabled || !isCardCheckoutEnabled(args.organizationId)) return CARD_CHECKOUT_OFF;
  // D11: VIP/`quiet` nunca assina cartão sozinho (nenhuma notificação do Asaas pode sair para eles).
  if (args.quiet) return CARD_QUIET_REFUSAL;
  return null;
}

