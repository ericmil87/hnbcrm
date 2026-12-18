/**
 * Regras puras do checkout de assinatura (painel "Uso e fatura"). A validação aqui só
 * evita ida e volta: o servidor valida tudo de novo e calcula o preço (a fonte é ele).
 */
import { isValidCpfCnpj, onlyDigits } from "../../convex/lib/brDocument";
import { hasEmailShape, normalizeEmail } from "../../convex/lib/emailAddress";
import { priceCheckout, CHECKOUT_PLANS, type CheckoutCycle, type CheckoutPlan } from "../../convex/lib/checkoutPricing";
import { phoneDigits, formatBrPhone } from "./billingPhone";
import { addressFromPrefill, isEmptyAddress, toBillingAddressArgs, type AddressFields, type PrefillAddress } from "./billingAddress";
import { ANNUAL_MONTHS_CHARGED } from "../../convex/lib/plans";
import type { PriceLock } from "../../convex/lib/billingMath";
import { t } from "@lingui/core/macro";

export { CHECKOUT_PLANS };
export type { CheckoutCycle, CheckoutPlan };

export interface CheckoutForm {
  plan: CheckoutPlan;
  cycle: CheckoutCycle;
  groupsAddon: boolean;
  billingName: string;
  document: string;
  billingEmail: string;
  /** Forma de pagamento (só com o modal do cartão ativo; ausente = cartão quando disponível). */
  method?: CheckoutMethod;
  /** Aceite do mensal por fatura ("Vou pagar a fatura todo mês"). */
  manualPaymentAck?: boolean;
  /** Canais extras escolhidos no stepper (só com o stepper ligado; o servidor valida contra o plano). */
  extraChannels?: number;
  /** A pessoa mexeu no stepper (Assinar: só então trocar de plano preserva o total de canais). */
  extraTouched?: boolean;
  /** Celular (WhatsApp) dos dados de cobrança (máscara BR; obrigatório no cartão quando o campo está ligado). */
  phone?: string;
  /** Endereço de cobrança (só no cartão; o servidor completa cidade, UF e código IBGE). */
  address?: AddressFields;
}

export type CheckoutMethod = "card" | "invoice";

export type CheckoutErrors = Partial<Record<"billingName" | "document" | "billingEmail" | "groupsAddon", string>>;

export const EMPTY_CHECKOUT_FORM: CheckoutForm = {
  plan: "profissional",
  cycle: "monthly",
  groupsAddon: false,
  billingName: "",
  document: "",
  billingEmail: "",
};

/** CPF "000.000.000-00" até 11 dígitos; acima disso CNPJ "00.000.000/0000-00" (máx. 14). */
export function formatCpfCnpj(raw: string): string {
  const d = onlyDigits(raw).slice(0, 14);
  if (d.length <= 11) {
    return d
      .replace(/^(\d{3})(\d)/, "$1.$2")
      .replace(/^(\d{3})\.(\d{3})(\d)/, "$1.$2.$3")
      .replace(/^(\d{3})\.(\d{3})\.(\d{3})(\d)/, "$1.$2.$3-$4");
  }
  return d
    .replace(/^(\d{2})(\d)/, "$1.$2")
    .replace(/^(\d{2})\.(\d{3})(\d)/, "$1.$2.$3")
    .replace(/^(\d{2})\.(\d{3})\.(\d{3})(\d)/, "$1.$2.$3/$4")
    .replace(/^(\d{2})\.(\d{3})\.(\d{3})\/(\d{4})(\d)/, "$1.$2.$3/$4-$5");
}

export function validateCheckoutForm(form: CheckoutForm): CheckoutErrors {
  const errors: CheckoutErrors = {};
  const name = form.billingName.trim();
  if (name.length < 2 || name.length > 120) errors.billingName = t`Informe o nome ou a razão social (2 a 120 caracteres).`;
  if (!isValidCpfCnpj(form.document)) errors.document = t`CPF ou CNPJ inválido. Confira os números.`;
  if (!hasEmailShape(form.billingEmail)) errors.billingEmail = t`Informe um e-mail financeiro válido.`;
  if (form.groupsAddon && form.plan !== "essencial") errors.groupsAddon = t`O add-on Grupos existe só no plano Essencial.`;
  return errors;
}

export function isCheckoutReady(form: CheckoutForm): boolean {
  return Object.keys(validateCheckoutForm(form)).length === 0;
}

/** Dados prontos para `startCheckout` (documento só com dígitos, e-mail normalizado). */
export function toCheckoutArgs(form: CheckoutForm, opts?: { cardUi?: boolean }) {
  const base = {
    plan: form.plan,
    cycle: form.cycle,
    groupsAddon: form.plan === "essencial" && form.groupsAddon ? true : undefined,
    billingName: form.billingName.trim(),
    document: onlyDigits(form.document),
    billingEmail: normalizeEmail(form.billingEmail),
  };
  // Canais extras (número de EXTRAS) e celular do tomador (obrigatório no cartão; o servidor valida).
  const withChannels = (form.extraChannels ?? 0) > 0 ? { extraChannels: form.extraChannels } : {};
  const phone = phoneDigits(form.phone ?? "");
  const withPhone = phone ? { billingPhone: phone } : {};
  if (!opts?.cardUi) return { ...base, ...withChannels, ...withPhone };
  // Modal do cartão ativo: sempre manda `method`; o aceite só vai no mensal por fatura.
  const method = effectiveMethod(form);
  return {
    ...base,
    ...withChannels,
    ...withPhone,
    ...(method === "card" && form.address ? { billingAddress: toBillingAddressArgs(form.address) } : {}),
    method,
    ...(method === "invoice" && form.cycle === "monthly" ? { manualPaymentAck: form.manualPaymentAck === true } : {}),
  };
}

/** Forma escolhida (cartão é o padrão). */
export function effectiveMethod(form: Pick<CheckoutForm, "method">): CheckoutMethod {
  return form.method === "invoice" ? "invoice" : "card";
}

/** Mensal por Pix/boleto pede o aceite antes de enviar (D9). */
export function needsManualAck(form: Pick<CheckoutForm, "method" | "cycle">): boolean {
  return effectiveMethod(form) === "invoice" && form.cycle === "monthly";
}

/** Pode enviar com o modal do cartão: no mensal por fatura, só com o aceite. */
export function cardUiCanSubmit(form: Pick<CheckoutForm, "method" | "cycle" | "manualPaymentAck">): boolean {
  return !needsManualAck(form) || form.manualPaymentAck === true;
}

export function submitLabel(form: Pick<CheckoutForm, "method">): string {
  return effectiveMethod(form) === "card" ? t`Pagar no cartão` : t`Gerar fatura`;
}

/** "2026-12-14" -> "14/12/2026" (sem passar por Date: a data já é de Brasília). */
export function formatChargeDay(day: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : null;
}

/** Só a página do Asaas (https, `asaas.com` ou subdomínio) vira destino de navegação. */
export function safeAsaasUrl(url: string | null | undefined): string | null {
  const safe = safeHttpsUrl(url);
  if (!safe) return null;
  try {
    const host = new URL(safe).hostname.toLowerCase();
    return host === "asaas.com" || host.endsWith(".asaas.com") ? safe : null;
  } catch {
    return null;
  }
}

export type CheckoutReturn = "ok" | "cancelado" | "expirado";

/** `?checkout=` -> valor conhecido; qualquer outro vira `null`. */
export function parseCheckoutReturn(raw: string | null | undefined): CheckoutReturn | null {
  return raw === "ok" || raw === "cancelado" || raw === "expirado" ? raw : null;
}

export interface CheckoutSummary {
  /** Mensalidade (com preço combinado, se houver). */
  monthlyBrl: number;
  listMonthlyBrl: number;
  /** Valor de cada cobrança: a mensalidade, ou 10 mensalidades no anual. */
  chargeBrl: number;
  /** Anual: meses pagos e meses de graça, para o texto "2 meses grátis". */
  yearly: { paidMonths: number; freeMonths: number } | null;
  lockApplied: boolean;
}

/** Estimativa pelo catálogo (o servidor recalcula; canais extra gravados na org não entram aqui). */
export function checkoutSummary(args: {
  plan: CheckoutPlan;
  cycle: CheckoutCycle;
  groupsAddon: boolean;
  priceLock?: PriceLock | null;
  now: number;
}): CheckoutSummary | null {
  const r = priceCheckout({
    plan: args.plan,
    cycle: args.cycle,
    groupsAddon: args.groupsAddon && args.plan === "essencial",
    billing: { extraChannels: undefined, priceLock: args.priceLock ?? undefined },
    now: args.now,
  });
  if (!r.ok) return null;
  return {
    monthlyBrl: r.price.monthlyBrl,
    listMonthlyBrl: r.price.listMonthlyBrl,
    chargeBrl: r.price.chargeBrl,
    yearly:
      args.cycle === "yearly"
        ? { paidMonths: ANNUAL_MONTHS_CHARGED, freeMonths: 12 - ANNUAL_MONTHS_CHARGED }
        : null,
    lockApplied: r.price.lockApplied,
  };
}

export interface SummaryLine {
  id: string;
  label: string;
  /** Valor mensal da linha (a cobrança do ciclo é a soma × meses cobrados). */
  amountBrl: number;
}

/** Forma do retorno de `api.billing.previewCheckout`. */
export interface PreviewLike {
  chargeBrl: number | null;
  listBrl: number | null;
  monthlyBrl: number | null;
  priceSource: "price_lock" | "table" | null;
  lines: SummaryLine[];
  cycleMonths: number;
  refusal?: string;
}

export interface ServerSummary {
  summary: CheckoutSummary | null;
  lines: SummaryLine[];
  refusal: string | null;
}

/** Prévia do servidor -> o que o modal mostra (o servidor é a fonte do valor). */
export function summaryFromPreview(p: PreviewLike): ServerSummary {
  if (p.refusal !== undefined || p.chargeBrl === null || p.monthlyBrl === null || p.listBrl === null) {
    return { summary: null, lines: [], refusal: p.refusal ?? null };
  }
  const months = p.cycleMonths > 0 ? p.cycleMonths : 1;
  const listMonthlyBrl = Math.round((p.listBrl / months) * 100) / 100;
  return {
    summary: {
      monthlyBrl: p.monthlyBrl,
      listMonthlyBrl,
      chargeBrl: p.chargeBrl,
      yearly: months > 1 ? { paidMonths: months, freeMonths: 12 - months } : null,
      lockApplied: p.priceSource === "price_lock",
    },
    lines: p.lines,
    refusal: null,
  };
}

/** Dados de cobrança já informados pela org; cada campo pode faltar. */
export interface CheckoutPrefill {
  billingName: string | null;
  billingEmail: string | null;
  document: string | null;
  /** Celular salvo (só dígitos). */
  billingPhone?: string | null;
  /** Endereço de cobrança salvo. */
  billingAddress?: PrefillAddress | null;
}

/** Pré-preenche só os campos vazios (o que o usuário já digitou fica); documento com máscara. */
export function applyPrefill(form: CheckoutForm, prefill: CheckoutPrefill | null | undefined): CheckoutForm {
  if (!prefill) return form;
  return {
    ...form,
    billingName: form.billingName.trim() === "" ? (prefill.billingName ?? form.billingName) : form.billingName,
    document: onlyDigits(form.document) === "" && prefill.document ? formatCpfCnpj(prefill.document) : form.document,
    billingEmail: form.billingEmail.trim() === "" ? (prefill.billingEmail ?? form.billingEmail) : form.billingEmail,
    phone: (form.phone ?? "").trim() === "" && prefill.billingPhone ? formatBrPhone(prefill.billingPhone) : form.phone,
    address: isEmptyAddress(form.address) && prefill.billingAddress ? addressFromPrefill(prefill.billingAddress) : form.address,
  };
}

export interface OpenableInvoice {
  status: InvoiceStatus;
  dueDate: number;
  invoiceUrl: string | null;
}

/** Link da fatura pendente ou vencida mais recente (por vencimento) que tenha link; senão `null`. */
/** Só links https viram `href` (defesa contra `javascript:` em dado corrompido). */
export function safeHttpsUrl(url: string | null | undefined): string | null {
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}

export function openInvoiceUrl(invoices: readonly OpenableInvoice[] | null | undefined): string | null {
  if (!invoices) return null;
  let best: OpenableInvoice | null = null;
  for (const inv of invoices) {
    if ((inv.status !== "pending" && inv.status !== "overdue") || !safeHttpsUrl(inv.invoiceUrl)) continue;
    if (best === null || inv.dueDate > best.dueDate) best = inv;
  }
  return best?.invoiceUrl ?? null;
}

/** Esta conta pode abrir o checkout? (Ativo/atrasado: trocar de plano é com a gente, o servidor recusa.) */
export function canStartCheckout(mode: string): boolean {
  return mode === "trial" || mode === "read_only" || mode === "canceled";
}

export function checkoutButtonLabel(hasSubscription: boolean): string {
  return hasSubscription ? t`Trocar plano` : t`Assinar plano`;
}

export type InvoiceStatus = "pending" | "paid" | "overdue" | "canceled" | "refunded";

export function invoiceStatusLabel(s: InvoiceStatus): string {
  switch (s) {
    case "paid":
      return t`Paga`;
    case "overdue":
      return t`Em atraso`;
    case "canceled":
      return t`Cancelada`;
    case "refunded":
      return t`Reembolsada`;
    default:
      return t`Aguardando pagamento`;
  }
}

export function invoiceStatusTone(s: InvoiceStatus): "success" | "warning" | "error" | "default" {
  if (s === "paid") return "success";
  if (s === "overdue") return "error";
  if (s === "pending") return "warning";
  return "default";
}

/** A recusa "Recebemos um pagamento e ele está sendo processado…" é aviso, não erro. */
export function isPaymentProcessingMessage(message: string): boolean {
  return message.startsWith("Recebemos um pagamento");
}

export type PriceSource = "price_lock" | "table";

/** Nota sobre a origem do preço da fatura criada (só quando não é a tabela). */
export function priceSourceNote(source: PriceSource | null | undefined): string | null {
  return source === "price_lock" ? t`Preço especial da sua conta aplicado nesta fatura.` : null;
}

export interface SubscriptionLike {
  paymentStatus: "ok" | "pending" | "overdue" | null;
  hasSubscription: boolean;
}

/** Aviso do estado do pagamento da assinatura (ou `null` quando está tudo certo). */
export function paymentNotice(
  sub: SubscriptionLike | null | undefined,
  mode?: string,
): { tone: "warning" | "error"; text: string } | null {
  if (!sub) return null;
  // Assinatura encerrada: não há 1ª fatura a aguardar nem fatura em atraso a pagar.
  if (mode === "canceled") return null;
  if (sub.paymentStatus === "pending") {
    return {
      tone: "warning",
      text: t`Aguardando o pagamento da 1ª fatura. O plano é liberado assim que o pagamento for confirmado.`,
    };
  }
  if (sub.paymentStatus === "overdue") {
    return {
      tone: "error",
      text: t`Há uma fatura em atraso. Pague pelo link da fatura para evitar que a conta passe para modo leitura.`,
    };
  }
  return null;
}
