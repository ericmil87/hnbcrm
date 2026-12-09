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
  getCustomer,
  type AsaasCustomerData,
} from "./asaasApi";
import { ConvexError } from "convex/values";
import { PAYMENT_BEING_PROCESSED, assertPreviousNotPaid, checkoutErrorFor, logAsaasFailure } from "./asaasCheckout";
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
import { PLANS, type PlanKey } from "./plans";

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
 * Campos que o `customerData` do checkout precisa ter juntos (E2E 09/12: org nova mandando só nome,
 * documento, e-mail e celular levou 400 no `POST /checkouts`; antes do P1, sem `customerData`, o mesmo
 * fluxo abria a página). A doc lista todos como opcionais, mas o Asaas recusa o bloco sem endereço:
 * só mandamos com tudo, senão omitimos e quem paga preenche na página.
 */
export const CHECKOUT_CUSTOMER_DATA_REQUIRED = [
  "name", "cpfCnpj", "email", "phone", "address", "addressNumber", "postalCode", "province", "city",
] as const;

/** O bloco completo (com os inteiros válidos) ou `undefined` (não manda nada). Puro. */
export function completeCheckoutCustomerData(d: AsaasCustomerData): AsaasCustomerData | undefined {
  for (const k of CHECKOUT_CUSTOMER_DATA_REQUIRED) {
    const v = d[k];
    if (typeof v === "number" ? !(Number.isSafeInteger(v) && v > 0) : !(typeof v === "string" && v.trim())) return undefined;
  }
  return d;
}

/**
 * `customerData` do checkout (P1): o endereço do cliente que a org já tem no Asaas (melhor esforço) e, por
 * cima, o que o formulário mandou (nome, documento, e-mail, celular). Só sai completo; incompleto (org
 * nova, cliente sem endereço, GET falhou) = `undefined` e a página pede os dados. Nunca vai a log.
 */
export async function checkoutCustomerData(input: {
  existingCustomerId?: string | null;
  billingName?: string;
  document?: string;
  billingEmail?: string;
  billingPhone?: string;
}): Promise<AsaasCustomerData | undefined> {
  // Sem cliente no Asaas não há endereço: o bloco nunca fica completo.
  if (!input.existingCustomerId) return undefined;
  let base: AsaasCustomerData;
  try {
    base = await getCustomer(input.existingCustomerId);
  } catch {
    return undefined; // sem o endereço o cliente só digita mais campos
  }
  return completeCheckoutCustomerData({
    ...base,
    ...(input.billingName ? { name: input.billingName } : {}),
    ...(input.document ? { cpfCnpj: onlyDigits(input.document) } : {}),
    ...(input.billingEmail ? { email: input.billingEmail } : {}),
    ...(input.billingPhone ? { phone: input.billingPhone } : {}),
  });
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
  /** Cliente que a org já tem no Asaas: o endereço dele pré-preenche a página (P1). */
  existingCustomerId?: string | null;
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
  const customerData = await checkoutCustomerData(input);
  const attempt = (withPrefill: boolean) =>
    createRecurringCheckout({
      ...(withPrefill && customerData ? { customerData } : {}),
      value: input.chargeBrl,
      cycle: input.cycle === "yearly" ? "YEARLY" : "MONTHLY",
      nextDueDate: input.nextDueDate,
      itemName: `HNBCRM plano ${PLANS[input.plan].label}${input.cycle === "yearly" ? " (anual)" : ""}`,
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
    // os dados do pagador (a página pede). O log diz quais campos o Asaas recusou (só os nomes).
    if (!customerData || !isPrefillRefusal(e)) throw checkoutErrorFor(e);
    logAsaasFailure(e, "; nova tentativa sem os dados do pagador");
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
      extraChannels: input.extraChannels,
      ...(input.canceledPendingUpgradeId ? { canceledPendingUpgradeId: input.canceledPendingUpgradeId } : {}),
    });
  } catch (e) {
    // Checkout criado mas não gravado: ninguém conseguiria vinculá-lo. Cancela (melhor esforço).
    try {
      await cancelCheckout(created.id);
    } catch {
      // segue
    }
    throw checkoutErrorFor(e);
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

