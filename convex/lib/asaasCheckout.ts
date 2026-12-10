/**
 * Orquestra a criação da assinatura no Asaas (compartilhada por `billing.startCheckout` e pela
 * op de venda manual): cliente -> notificações -> (cancela assinatura anterior não paga) ->
 * assinatura -> 1ª cobrança -> grava pela porta. O status/plano da org NÃO muda aqui: só o
 * pagamento confirmado (webhook) libera o plano.
 */
import { ConvexError } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import {
  AsaasError,
  cancelSubscription,
  configureCustomerNotifications,
  createSubscription,
  listSubscriptionPayments,
  upsertCustomer,
} from "./asaasApi";
import { onlyDigits } from "./brDocument";
import { isOutcomeUnknown, keepCheckoutLock, PAYMENT_BEING_PROCESSED } from "./checkoutLock";
import { earliestByDueDate, isPaidStatus } from "./billingInvoices";
import type { CheckoutCycle } from "./checkoutPricing";
import { type PlanKey } from "./plans";
import { subscriptionDescription } from "./subscriptionDescription";

export type CheckoutFlowInput = {
  organizationId: Id<"organizations">;
  /** Empresa só entra por op (venda manual com preço negociado). */
  plan: PlanKey;
  cycle: CheckoutCycle;
  groupsAddon: boolean;
  extraChannels: number;
  billingName: string;
  document: string;
  billingEmail: string;
  /** Celular normalizado (P1), opcional na fatura. */
  billingPhone?: string;
  /** Mensalidade efetiva (R$) e valor de cada cobrança (R$), já calculados no servidor. */
  monthlyBrl: number;
  chargeBrl: number;
  nextDueDate: string;
  quiet: boolean;
  previousSubscriptionId?: string | null;
  viaOps?: boolean;
};

export const CHECKOUT_UNAVAILABLE =
  "Não foi possível iniciar a cobrança agora. Tente de novo em instantes ou fale com a gente.";
// Mora na porta da trava (que não pode importar este arquivo): "em processamento" não solta a trava.
export { PAYMENT_BEING_PROCESSED } from "./checkoutLock";
export const CHECKOUT_BAD_DATA = "Confira os dados de cobrança (documento e e-mail) e tente de novo.";
/**
 * 400/422 que não aponta documento nem e-mail (E2E 09/12: "documento e e-mail" mandava conferir o que estava
 * certo). Não pede para conferir dados: o cliente não tem o que corrigir.
 */
export const CHECKOUT_BAD_REQUEST = "Não conseguimos abrir o pagamento agora. Tente de novo em instantes; se continuar, fale com a gente.";

/** Código do Asaas que aponta claramente documento ou e-mail (ex.: `invalid_cpfCnpj`, `invalid_email`). */
export function isDocumentOrEmailCode(code: string): boolean {
  return /cpf|cnpj|email/i.test(code);
}

/** O 4xx recusou documento ou e-mail (pelo código ou pelo campo extraído da descrição). */
export function pointsToDocumentOrEmail(e: AsaasError): boolean {
  return e.codes.some(isDocumentOrEmailCode) || e.fields.includes("cpfCnpj") || e.fields.includes("email");
}

/**
 * Loga a causa de uma falha do Asaas para o operador: a mensagem do `AsaasError` (método, 1º segmento do
 * caminho e status, montada no adaptador), os `errors[].code` e os NOMES dos campos recusados (lista fixa,
 * `AsaasError.fields`). Nunca corpo, `description`, link, documento, e-mail ou id. Erro inesperado: só o nome.
 */
export function logAsaasFailure(e: unknown, suffix = ""): void {
  if (e instanceof AsaasError) {
    const codes = e.codes.length > 0 ? ` códigos: ${e.codes.join(",")}` : "";
    const fields = e.fields.length > 0 ? ` campos: ${e.fields.join(",")}` : "";
    console.error(`[billing] checkout: ${e.message} (status ${e.status === 0 ? "sem resposta" : e.status})${codes}${fields}${suffix}`);
  } else {
    console.error(`[billing] checkout: erro inesperado (${e instanceof Error ? e.name : typeof e})${suffix}`);
  }
}

/** Erro do Asaas -> mensagem PT-BR segura (sem corpo, sem dados do cliente). Loga antes (`logAsaasFailure`). */
export function checkoutErrorFor(e: unknown): ConvexError<string> {
  if (e instanceof ConvexError) return e as ConvexError<string>;
  logAsaasFailure(e);
  if (e instanceof AsaasError && (e.status === 400 || e.status === 422)) {
    return new ConvexError(pointsToDocumentOrEmail(e) ? CHECKOUT_BAD_DATA : CHECKOUT_BAD_REQUEST);
  }
  // Rede/tempo esgotado: o Asaas pode ter criado. A trava de 60 s fica (`withCheckoutLock`).
  const out = new ConvexError(CHECKOUT_UNAVAILABLE);
  return isOutcomeUnknown(e) ? keepCheckoutLock(out) : out;
}

/**
 * Antes de cancelar/substituir a assinatura anterior: se ela JÁ recebeu pagamento (o webhook ainda não
 * processou), cancelar e recriar cobraria em duplicidade. Recusa e pede para aguardar. Falha fechado.
 */
export async function assertPreviousNotPaid(previousSubscriptionId: string | null | undefined): Promise<void> {
  if (!previousSubscriptionId) return;
  let previous: Awaited<ReturnType<typeof listSubscriptionPayments>>;
  try {
    previous = await listSubscriptionPayments(previousSubscriptionId);
  } catch (e) {
    // Não dá para provar que nada foi pago: falha fechado.
    if (e instanceof AsaasError && e.status === 404) previous = [];
    else throw checkoutErrorFor(e);
  }
  if (previous.some((p) => isPaidStatus(p.status))) throw new ConvexError(PAYMENT_BEING_PROCESSED);
}

export async function runAsaasCheckout(
  ctx: ActionCtx,
  input: CheckoutFlowInput
): Promise<{ invoiceUrl: string | null; providerSubscriptionId: string; providerCustomerId: string }> {
  const document = onlyDigits(input.document);
  let createdSubscriptionId: string | null = null;
  await assertPreviousNotPaid(input.previousSubscriptionId);
  try {
    const customer = await upsertCustomer({
      name: input.billingName,
      cpfCnpj: document,
      email: input.billingEmail,
      externalReference: input.organizationId,
    });
    // Notificações do Asaas são cortesia: falhar aqui não pode bloquear a venda.
    try {
      await configureCustomerNotifications(customer.id, { quiet: input.quiet });
    } catch {
      // segue
    }
    // Assinatura anterior que nunca foi paga: cancela para não deixar duas cobrando.
    let canceledSubscriptionId: string | undefined;
    if (input.previousSubscriptionId) {
      try {
        await cancelSubscription(input.previousSubscriptionId);
      } catch {
        // já removida ou inexistente
      }
      canceledSubscriptionId = input.previousSubscriptionId;
    }
    const subscription = await createSubscription({
      customer: customer.id,
      value: input.chargeBrl,
      cycle: input.cycle === "yearly" ? "YEARLY" : "MONTHLY",
      nextDueDate: input.nextDueDate,
      description: subscriptionDescription({
        plan: input.plan,
        cycle: input.cycle === "yearly" ? "yearly" : "monthly",
        groupsAddon: input.groupsAddon,
        extraChannels: input.extraChannels,
      }),
      externalReference: input.organizationId,
    });
    createdSubscriptionId = subscription.id;
    let payments: Awaited<ReturnType<typeof listSubscriptionPayments>> = [];
    try {
      payments = await listSubscriptionPayments(subscription.id);
    } catch {
      // o link também chega pelo webhook PAYMENT_CREATED
    }
    const first = earliestByDueDate(payments);
    await ctx.runMutation(internal.billingAsaas.internalSaveCheckout, {
      organizationId: input.organizationId,
      plan: input.plan,
      providerCustomerId: customer.id,
      providerSubscriptionId: subscription.id,
      billingCycle: input.cycle,
      billingEmail: input.billingEmail,
      billingDocument: document,
      billingName: input.billingName,
      groupsAddon: input.groupsAddon,
      extraChannels: input.extraChannels,
      monthlyCents: Math.round(input.monthlyBrl * 100),
      ...(input.billingPhone ? { billingPhone: input.billingPhone } : {}),
      ...(canceledSubscriptionId ? { canceledSubscriptionId } : {}),
      ...(first
        ? {
            firstPayment: {
              id: first.id,
              subscription: subscription.id,
              status: first.status,
              value: first.value,
              dueDate: first.dueDate,
              invoiceUrl: first.invoiceUrl ?? null,
              billingType: first.billingType,
              description: first.description ?? null,
            },
          }
        : {}),
      ...(input.viaOps ? { viaOps: true } : {}),
    });
    return {
      invoiceUrl: first?.invoiceUrl ?? null,
      providerSubscriptionId: subscription.id,
      providerCustomerId: customer.id,
    };
  } catch (e) {
    // Assinatura criada mas não gravada: remove para não sobrar cobrança órfã.
    // Limpeza falhou: sobrou assinatura no Asaas; a trava de 60 s fica (um novo clique criaria outra).
    let cleanupFailed = false;
    if (createdSubscriptionId) {
      try {
        await cancelSubscription(createdSubscriptionId);
      } catch {
        cleanupFailed = true;
      }
    }
    const err = checkoutErrorFor(e);
    throw cleanupFailed ? keepCheckoutLock(err) : err;
  }
}
