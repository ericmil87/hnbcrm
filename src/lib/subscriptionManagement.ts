/**
 * Regras puras da gestão da assinatura (painel "Uso e fatura"): próxima cobrança,
 * cancelamento, mudança agendada, troca de plano (upgrade/downgrade), reembolso e dados
 * de cobrança. Sem React e sem relógio (o `now` entra por argumento). O servidor é a fonte
 * do que acontece; aqui só se escolhe o texto e quando mostrar cada ação.
 */
import { annualMonthlyBrl, monthlyPriceBrl } from "../../convex/lib/billingMath";
import { PLANS, type PlanKey } from "../../convex/lib/plans";
import { formatDate, formatDayUtc, formatMoney } from "./format";
import { onlyDigits } from "../../convex/lib/brDocument";
import { t } from "@lingui/core/macro";

export type SubscriptionCycle = "monthly" | "yearly" | "quarterly";

export interface ScheduledChange {
  plan: PlanKey;
  cycle: SubscriptionCycle;
  effectiveAt: number;
  /** Canais extras e valor da cobrança que entram na data (o servidor passa a trazer; ausentes = só o plano). */
  extraChannels?: number;
  chargeBrl?: number;
}

/** Assinatura como o front a recebe (`subscription` de getMyEntitlements/getUsageSummary). */
export interface SubscriptionInfo {
  billingCycle: SubscriptionCycle | null;
  paymentStatus: "ok" | "pending" | "overdue" | null;
  hasSubscription: boolean;
  currentPeriodEnd?: number | null;
  nextChargeBrl?: number | null;
  nextChargeAt?: number | null;
  cancelAt?: number | null;
  scheduledChange?: ScheduledChange | null;
  refundEligibleUntil?: number | null;
  /** Total e lista do reembolso (só na janela de reembolso). */
  refundBreakdown?: RefundBreakdown | null;
  /** Cartão recorrente: ausente/`invoice` = fatura (Pix ou boleto). */
  paymentMethod?: "card" | "invoice" | null;
  pendingCheckout?: {
    plan: PlanKey;
    cycle: "monthly" | "yearly";
    createdAt: number;
    expiresAt: number;
    kind?: "new" | "switch" | "upgrade" | "reactivate";
  } | null;
  /** Assinatura nova aguardando o 1º pagamento (upgrade ou troca de forma de pagamento). */
  pendingChange?: { kind: "upgrade" | "switch"; plan: PlanKey; cycle: "monthly" | "yearly"; paymentMethod: "card" | "invoice" } | null;
  /** O cartão pode ser oferecido (flag, Asaas ligado, fora de `quiet`). */
  cardAvailable?: boolean;
  /** Cobrança recusada ainda não resolvida. */
  cardIssueAt?: number | null;
  card?: { brand: string | null; last4: string | null } | null;
  cardGraceUntil?: number | null;
}

const brl = (v: number) => formatMoney(v);

/** "Próxima cobrança: R$ 497,00 em 20/12/26" (ou `null` sem cobrança futura ou com cancelamento agendado). */
export function nextChargeText(sub: SubscriptionInfo | null | undefined): string | null {
  if (!sub?.hasSubscription || sub.cancelAt) return null;
  if (sub.nextChargeBrl == null || sub.nextChargeAt == null) return null;
  const amount = brl(sub.nextChargeBrl);
  const day = formatDayUtc(sub.nextChargeAt);
  return t`Próxima cobrança: ${amount} em ${day}`;
}

export function cancelScheduledText(sub: SubscriptionInfo | null | undefined): string | null {
  if (!sub?.cancelAt) return null;
  const day = formatDayUtc(sub.cancelAt);
  return t`Cancelamento agendado para ${day}. Você usa o plano até lá.`;
}

/** O que muda e quando: "Em 09/01/2027: Essencial, 2 canais, R$ 276/mês." (canais e valor entram quando o servidor os traz). */
export function scheduledChangeText(sub: SubscriptionInfo | null | undefined): string | null {
  const c = sub?.scheduledChange;
  if (!c) return null;
  const parts: string[] = [PLANS[c.plan].label];
  const included = PLANS[c.plan].channels;
  if (c.extraChannels !== undefined && typeof included === "number") {
    const total = included + c.extraChannels;
    // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições)
    parts.push(`${total} ${total === 1 ? "canal" : "canais"}`);
  }
  const amount = c.chargeBrl ?? sub?.nextChargeBrl;
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições)
  if (amount != null) parts.push(`${brl(amount)}/${c.cycle === "yearly" ? "ano" : "mês"}`);
  // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (frase com muitas condições)
  return `Em ${formatDayUtc(c.effectiveAt)}: ${parts.join(", ")}.`;
}

/** Cancelar: assinatura ativa ou em atraso, ainda não cancelada, e quem gerencia. */
export function canCancelSubscription(args: {
  mode: string;
  sub: SubscriptionInfo | null | undefined;
  canManage: boolean;
}): boolean {
  return (
    args.canManage &&
    args.sub?.hasSubscription === true &&
    !args.sub.cancelAt &&
    (args.mode === "active" || args.mode === "past_due")
  );
}

/** Reativar: há cancelamento agendado e o período ainda não acabou. */
export function canReactivateSubscription(args: {
  sub: SubscriptionInfo | null | undefined;
  canManage: boolean;
  now: number;
}): boolean {
  const end = args.sub?.cancelAt;
  // O backend devolve hasSubscription=true também com o cancelamento agendado.
  return args.canManage && args.sub?.hasSubscription === true && end != null && end > args.now;
}

/** Reembolso (7 dias do 1º pagamento) só enquanto a janela está aberta. */
export function canRequestRefund(args: {
  sub: SubscriptionInfo | null | undefined;
  canManage: boolean;
  now: number;
}): boolean {
  const until = args.sub?.refundEligibleUntil;
  return args.canManage && until != null && until > args.now;
}

export function cancelConfirmText(cancelAt: number | null | undefined, periodEnd: number | null | undefined): string {
  const end = cancelAt ?? periodEnd;
  if (end == null) {
    return t`A assinatura não será renovada. Você usa até o fim do período pago; depois a conta fica em modo leitura e você pode exportar tudo.`;
  }
  const day = formatDayUtc(end);
  return t`A assinatura não será renovada. Você usa até ${day}; depois a conta fica em modo leitura e você pode exportar tudo.`;
}

export function refundConfirmText(amountBrl: number | null | undefined): string {
  if (amountBrl == null) {
    return t`Reembolso integral em até alguns dias, no mesmo meio de pagamento. A conta passa para modo leitura agora.`;
  }
  const value = brl(amountBrl);
  return t`Reembolso integral de ${value} em até alguns dias, no mesmo meio de pagamento. A conta passa para modo leitura agora.`;
}

// ── Troca de plano ──────────────────────────────────────────────────────────

export type ChangeKind = "upgrade" | "downgrade" | "same";

function cycleRank(cycle: SubscriptionCycle): number {
  return cycle === "yearly" ? 2 : cycle === "quarterly" ? 1 : 0;
}

/**
 * Upgrade ou downgrade (orientação para o texto; o servidor decide e devolve o `kind`).
 * Plano mais caro = upgrade; mesmo plano, ciclo mais longo = upgrade.
 */
export function planChangeKind(
  current: { plan: PlanKey; cycle: SubscriptionCycle },
  target: { plan: PlanKey; cycle: SubscriptionCycle },
): ChangeKind {
  const a = PLANS[current.plan].monthlyBrl;
  const b = PLANS[target.plan].monthlyBrl;
  if (b !== a) return b > a ? "upgrade" : "downgrade";
  const ca = cycleRank(current.cycle);
  const cb = cycleRank(target.cycle);
  if (cb === ca) return "same";
  return cb > ca ? "upgrade" : "downgrade";
}

export function changeKindLabel(kind: ChangeKind): string {
  return kind === "upgrade" ? t`Upgrade` : kind === "downgrade" ? t`Downgrade` : t`Plano atual`;
}

/** Texto do que acontece ao trocar (`chargeBrl` = valor cheio do novo ciclo, do servidor). */
export function changeNotice(
  kind: ChangeKind,
  args: { chargeBrl: number | null; effectiveAt: number | null; paymentMethod?: "card" | "invoice" | null },
): string | null {
  if (kind === "upgrade") {
    if (args.chargeBrl == null) {
      return args.paymentMethod === "card"
        ? t`Você paga hoje no cartão e o novo ciclo começa hoje. Os dias restantes do plano atual não são devolvidos.`
        : t`Você paga hoje e o novo ciclo começa hoje. Os dias restantes do plano atual não são devolvidos.`;
    }
    const amount = brl(args.chargeBrl);
    return args.paymentMethod === "card"
      ? t`Você paga ${amount} hoje no cartão e o novo ciclo começa hoje. Os dias restantes do plano atual não são devolvidos.`
      : t`Você paga ${amount} hoje e o novo ciclo começa hoje. Os dias restantes do plano atual não são devolvidos.`;
  }
  if (kind === "downgrade") {
    if (args.effectiveAt == null) return t`Vale na próxima renovação; até lá você continua no plano atual.`;
    const day = formatDayUtc(args.effectiveAt);
    return t`Vale a partir de ${day}; até lá você continua no plano atual.`;
  }
  return null;
}

/** Mensalidade de tabela de um plano no ciclo (anual = equivalente mensal). */
export function planMonthlyForCycle(plan: PlanKey, cycle: SubscriptionCycle): number {
  return cycle === "yearly" ? (annualMonthlyBrl(plan) ?? monthlyPriceBrl(plan)) : monthlyPriceBrl(plan);
}

// ── Dados de cobrança ───────────────────────────────────────────────────────

/** "•••.•••.•••-25" (CPF) ou "••.•••.•••/••••-81" (CNPJ): só os 2 últimos dígitos à mostra. */
export function maskDocument(raw: string | null | undefined): string | null {
  const d = onlyDigits(raw ?? "");
  const last = d.slice(-2);
  if (d.length === 11) return `•••.•••.•••-${last}`;
  if (d.length === 14) return `••.•••.•••/••••-${last}`;
  return d.length >= 2 ? `•••${last}` : null;
}

/** Valor da 1ª fatura paga (a elegível ao reembolso): a de menor `paidAt`. */
export function firstPaidAmountBrl(
  invoices: ReadonlyArray<{ status: string; paidAt: number | null; amountCents: number }> | null | undefined,
): number | null {
  let first: { paidAt: number; amountCents: number } | null = null;
  for (const inv of invoices ?? []) {
    if (inv.status !== "paid" || inv.paidAt == null) continue;
    if (first === null || inv.paidAt < first.paidAt) first = { paidAt: inv.paidAt, amountCents: inv.amountCents };
  }
  return first ? first.amountCents / 100 : null;
}

// ── Cartão recorrente ───────────────────────────────────────────────────────

export function isCardSubscription(sub: SubscriptionInfo | null | undefined): boolean {
  return sub?.hasSubscription === true && sub.paymentMethod === "card";
}

/** "Cartão final 4242" / "Visa final 4242" / "Cartão" (sem dados). */
export function cardLabel(card: SubscriptionInfo["card"]): string {
  const brand = card?.brand ? card.brand.charAt(0).toUpperCase() + card.brand.slice(1).toLowerCase() : t`Cartão`;
  const last4 = card?.last4;
  return last4 ? t`${brand} final ${last4}` : brand;
}

/** Linha "Forma de pagamento" do painel; só para cartão (fatura segue como antes: sem linha). */
export function paymentMethodText(sub: SubscriptionInfo | null | undefined): string | null {
  if (!sub?.hasSubscription) return null;
  if (sub.paymentMethod !== "card") return null;
  const label = cardLabel(sub.card);
  return t`Cartão, cobrança automática (${label})`;
}

/** Fim efetivo do teste: a carência do cartão estende o `trialEndsAt`. */
export function effectiveTrialEnd(trialEndsAt: number | undefined, cardGraceUntil: number | null | undefined): number | undefined {
  if (cardGraceUntil == null) return trialEndsAt;
  return trialEndsAt === undefined ? cardGraceUntil : Math.max(trialEndsAt, cardGraceUntil);
}

/**
 * Banner de recusa do cartão (`role="alert"`) enquanto houver `cardIssueAt`. A cópia segue a do
 * aviso do servidor: no teste a conta funciona até o fim do teste; org paga fala com a gente.
 */
export function cardRefusedText(
  sub: SubscriptionInfo | null | undefined,
  opts: { mode?: string; trialEndsAt?: number } = {},
): { title: string; body: string } | null {
  if (!sub || sub.cardIssueAt == null) return null;
  const value = sub.nextChargeBrl != null ? brl(sub.nextChargeBrl) : null;
  const worksUntil = opts.mode === "trial" ? opts.trialEndsAt : undefined;
  let body: string;
  if (worksUntil !== undefined) {
    const until = formatDate(worksUntil);
    body =
      value != null
        ? t`A cobrança de ${value} foi recusada pelo banco. Sua conta funciona até ${until} e depois fica em modo só leitura. Para cadastrar outro cartão, assine de novo em Configurações › Uso e fatura.`
        : t`A cobrança foi recusada pelo banco. Sua conta funciona até ${until} e depois fica em modo só leitura. Para cadastrar outro cartão, assine de novo em Configurações › Uso e fatura.`;
  } else {
    body =
      value != null
        ? t`A cobrança de ${value} foi recusada pelo banco. Sua conta continua funcionando. Para trocar o cartão, fale com a gente.`
        : t`A cobrança foi recusada pelo banco. Sua conta continua funcionando. Para trocar o cartão, fale com a gente.`;
  }
  return { title: t`Não conseguimos cobrar o seu cartão`, body };
}

export type PendingCheckoutState = "confirming" | "slow" | "expired" | null;

/** Checkout de cartão aberto: confirmando (`slow` depois de 2 min na página) ou vencido. */
export function pendingCheckoutState(
  sub: SubscriptionInfo | null | undefined,
  now: number,
  waitedMs = 0,
): PendingCheckoutState {
  const p = sub?.pendingCheckout;
  if (!p) return null;
  if (p.expiresAt <= now) return "expired";
  return waitedMs >= 2 * 60_000 ? "slow" : "confirming";
}

export interface CheckoutBannerView {
  kind: "confirming" | "slow" | "waiting" | "linked" | "canceled" | "expired";
  text: string;
  /** Rótulo da ação, se houver. */
  action: "Verificar de novo" | "Tentar de novo" | null;
}

/** Cobrança imediata: o plano pago começa quando o Asaas confirma o pagamento. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
const PAYMENT_RECEIVED_TEXT = "Pagamento recebido? Assim que o Asaas confirmar, o seu plano começa.";

function confirmingText(kind: "new" | "switch" | "upgrade" | "reactivate" | undefined): string {
  switch (kind) {
    case "switch":
      return t`Estamos confirmando o seu novo cartão com o Asaas… Pode levar alguns segundos.`;
    case "upgrade":
      return t`Estamos confirmando o pagamento do novo plano com o Asaas… Pode levar alguns segundos.`;
    case "reactivate":
      return t`Estamos confirmando o cartão da reativação com o Asaas… Pode levar alguns segundos.`;
    default:
      return PAYMENT_RECEIVED_TEXT;
  }
}

/** Assinatura nova aguardando o 1º pagamento (`pendingChange`). */
export function pendingChangeText(change: SubscriptionInfo["pendingChange"]): string | null {
  if (!change) return null;
  if (change.kind === "switch") {
    return t`Aguardando o 1º pagamento do novo cartão. Enquanto isso, a forma atual continua valendo.`;
  }
  const plan = PLANS[change.plan].label;
  return t`Aguardando o 1º pagamento do novo plano ${plan}. O plano muda assim que o pagamento for confirmado.`;
}

/**
 * O que o `PendingCheckoutBanner` mostra (puro). `returned` vem do `?checkout=`; cancelado/expirado
 * vencem sobre "confirmando", que só aparece depois de `ok` ou de "Verificar de novo" (`checking`).
 */
export function checkoutBannerView(args: {
  returned: "ok" | "cancelado" | "expirado" | null;
  sub: SubscriptionInfo | null | undefined;
  now: number;
  waitedMs?: number;
  /** Voltou com `ok` ou o usuário pediu para verificar de novo. */
  checking?: boolean;
  /** Estado da org: com o plano pago já ativo, o aviso de "recebido, aguardando" não vale mais. */
  mode?: string;
}): CheckoutBannerView | null {
  if (args.returned === "cancelado") {
    // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (usado em lógica)
    return { kind: "canceled", text: t`Você não concluiu o cadastro do cartão. Nada foi cobrado.`, action: "Tentar de novo" };
  }
  if (args.returned === "expirado") {
    // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (usado em lógica)
    return { kind: "expired", text: t`O link de pagamento expirou. Gere um novo para continuar.`, action: "Tentar de novo" };
  }
  const checking = args.checking ?? args.returned === "ok";
  const pending = pendingCheckoutState(args.sub, args.now, args.waitedMs ?? 0);
  if (checking && pending === "confirming") {
    return { kind: "confirming", text: confirmingText(args.sub?.pendingCheckout?.kind), action: null };
  }
  if (checking && pending === "slow") {
    return {
      kind: "slow",
      text: t`Ainda estamos confirmando. Pode sair desta página: avisamos quando terminar.`,
      // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (usado em lógica)
      action: "Verificar de novo",
    };
  }
  if (pending === "expired") {
    // eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (usado em lógica)
    return { kind: "expired", text: t`O link de pagamento expirou. Gere um novo para continuar.`, action: "Tentar de novo" };
  }
  // Upgrade por fatura pendente fica como antes (sem banner novo): só cartão ou troca de forma de pagamento.
  const change = args.sub?.pendingChange;
  const waiting = change && (change.paymentMethod === "card" || change.kind === "switch") ? pendingChangeText(change) : null;
  if (waiting) return { kind: "waiting", text: waiting, action: null };
  const paidActive = args.mode === "active" || args.mode === "past_due";
  if (args.returned === "ok" && isCardSubscription(args.sub) && !paidActive) {
    return { kind: "linked", text: PAYMENT_RECEIVED_TEXT, action: null };
  }
  return null;
}

/** Org encerrada (`canceled`): só o estado final, sem agendamentos nem "Reativar". */
export function endedSubscriptionText(refunded: boolean): string {
  return refunded ? t`Assinatura encerrada e reembolsada.` : t`Assinatura encerrada.`;
}

// ── Trocar a forma de pagamento (PR 3) ──────────────────────────────────────

const ACTIVE_MODES = ["active", "past_due"];

function noOpenChange(sub: SubscriptionInfo): boolean {
  // Uma troca de cartão já aberta pode ser refeita (o servidor a substitui); upgrade aguardando pagamento não.
  return !sub.cancelAt && !sub.scheduledChange && (!sub.pendingChange || sub.pendingChange.kind === "switch");
}

/** "Passar para cartão automático": paga por fatura, cartão disponível, sem troca em curso. */
export function canSwitchToCard(args: { mode: string; sub: SubscriptionInfo | null | undefined; canManage: boolean }): boolean {
  const sub = args.sub;
  return (
    args.canManage &&
    ACTIVE_MODES.includes(args.mode) &&
    sub?.hasSubscription === true &&
    sub.paymentMethod !== "card" &&
    sub.cardAvailable === true &&
    noOpenChange(sub)
  );
}

/** "Trocar cartão": paga no cartão, assinatura ativa, sem troca em curso (o servidor decide o resto). */
export function canChangeCard(args: { mode: string; sub: SubscriptionInfo | null | undefined; canManage: boolean }): boolean {
  const sub = args.sub;
  return args.canManage && ACTIVE_MODES.includes(args.mode) && sub?.hasSubscription === true && sub.paymentMethod === "card" && noOpenChange(sub);
}

function chargeTimingText(sub: SubscriptionInfo | null | undefined, mode: string | undefined): string {
  const open = mode === "past_due" || sub?.cardIssueAt != null || sub?.paymentStatus === "overdue";
  return open
    ? t`A cobrança em aberto é feita hoje no cartão novo.`
    : t`A 1ª cobrança no cartão é perto do fim do ciclo atual.`;
}

export function switchToCardConfirmText(sub?: SubscriptionInfo | null, mode?: string): string {
  const timing = chargeTimingText(sub, mode);
  return t`Você vai informar o cartão na página segura do Asaas. ${timing} Depois que o cartão for confirmado, a cobrança por fatura é encerrada. Se a fatura antiga também for paga, devolvemos o valor duplicado.`;
}

export function changeCardConfirmText(sub?: SubscriptionInfo | null, mode?: string): string {
  const timing = chargeTimingText(sub, mode);
  return t`Você vai informar um novo cartão na página segura do Asaas. ${timing} Se a fatura antiga também for paga, devolvemos o valor duplicado.`;
}

/** Troca da forma de pagamento em curso (aguardando o 1º pagamento ou checkout aberto): bloqueia trocar de plano. */
export function methodChangeInFlight(sub: SubscriptionInfo | null | undefined, now: number): boolean {
  if (!sub) return false;
  return sub.pendingChange?.kind === "switch" || (sub.pendingCheckout != null && sub.pendingCheckout.expiresAt > now);
}

// eslint-disable-next-line lingui/no-unlocalized-strings -- i18n: revisar (constante de módulo)
export const METHOD_CHANGE_HINT = "Conclua ou cancele a troca da forma de pagamento antes de trocar de plano.";

/** Reativar no cartão: o cartão é informado de novo e a 1ª cobrança é no fim do período pago. */
export function reactivateCardText(cancelAt: number | null | undefined): string {
  if (cancelAt == null) {
    return t`Para reativar no cartão, você informa o cartão de novo na página segura do Asaas.`;
  }
  const day = formatDayUtc(cancelAt);
  return t`Para reativar no cartão, você informa o cartão de novo na página segura do Asaas. A primeira cobrança é em ${day}.`;
}

/** Reembolso com o que o servidor devolve: total e a lista das cobranças (assinatura, ajustes, canais). */
export interface RefundBreakdown {
  totalBrl: number;
  lines: { label: string; amountBrl: number }[];
}

/** Aviso de que o cancelamento descartou a mudança de plano que estava agendada. */
export function discardedChangeText(d: { plan: PlanKey; effectiveAt: number; extraChannels?: number }): string {
  const plan = PLANS[d.plan].label;
  const day = formatDayUtc(d.effectiveAt);
  const included = PLANS[d.plan].channels;
  if (d.extraChannels === undefined || typeof included !== "number") {
    return t`A mudança agendada (${plan} em ${day}) foi descartada.`;
  }
  const total = included + d.extraChannels;
  return total === 1
    ? t`A mudança agendada (${plan}, 1 canal em ${day}) foi descartada.`
    : t`A mudança agendada (${plan}, ${total} canais em ${day}) foi descartada.`;
}

/** Reativação sem página do Asaas (cartão salvo): a próxima cobrança segue o ciclo. */
export function reactivatedText(nextChargeAt: number | null | undefined): string {
  if (nextChargeAt == null) return t`Assinatura reativada.`;
  const day = formatDayUtc(nextChargeAt);
  return t`Assinatura reativada; próxima cobrança em ${day}.`;
}

/**
 * Teste com a 1ª cobrança no CARTÃO aguardando confirmação: o painel não oferece trocar plano (só o aviso).
 * Quem paga por fatura segue como na main (pode refazer o checkout; o servidor cancela a anterior não paga).
 */
export function awaitingCardPayment(mode: string, sub: SubscriptionInfo | null | undefined): boolean {
  return mode === "trial" && sub?.paymentStatus === "pending" && sub.paymentMethod === "card";
}
