// Pure rules of the VIP actions of the /admin panel (setVip / unsetVip) and of the admin action history.
// Contract: temp/super-admin/VIP-CONTRACT.md. The backend decides (canSetVip/canUnsetVip, live subscription);
// this file only reads its verdict, builds the warning text and maps every error code to friendly PT-BR.
import { ConvexError } from "convex/values";
import { TRIAL_EXTENSION_DAYS, type TrialExtensionDays } from "../../convex/lib/trialExtension";
import { PLAN_KEYS, type BillingStatus, type PlanKey } from "../../convex/lib/plans";
import { formatDayUtc, formatMoney } from "./format";
import { adminCycleLabel, adminPlanLabel } from "./adminLabels";

export const VIP_REASON_MIN = 3;
export const VIP_REASON_MAX = 200;
export const VIP_TRIAL_DAYS = TRIAL_EXTENSION_DAYS;
export type VipTrialDays = TrialExtensionDays;
export const VIP_PLANS: readonly PlanKey[] = PLAN_KEYS;
export const DEFAULT_UNSET_PLAN: PlanKey = "profissional";
export const DEFAULT_UNSET_DAYS: VipTrialDays = 14;

export type LiveItemKind = "subscription" | "pending_upgrade" | "open_checkout" | "open_adjustment";

/** One thing at the provider that can still charge the customer. `providerId` is for the platform admin only. */
export interface LiveItem {
  kind: LiveItemKind;
  providerId: string | null;
  plan: string | null;
  billingCycle: string | null;
  valueCents: number | null;
  since: number | null;
}

const LIVE_ITEM_LABELS: Record<LiveItemKind, string> = {
  subscription: "Assinatura recorrente",
  pending_upgrade: "Assinatura nova de upgrade (ainda não paga)",
  open_checkout: "Checkout de cartão em aberto",
  open_adjustment: "Cobrança avulsa de ajuste em aberto",
};

export function liveItemLabel(kind: string): string {
  return LIVE_ITEM_LABELS[kind as LiveItemKind] ?? kind;
}

/** "Profissional · Mensal · R$ 199,00" (only what is known). */
export function liveItemSummary(item: LiveItem): string {
  const parts: string[] = [];
  if (item.plan) parts.push(adminPlanLabel(item.plan));
  if (item.billingCycle) parts.push(adminCycleLabel(item.billingCycle));
  if (item.valueCents !== null) parts.push(formatMoney(item.valueCents / 100));
  return parts.join(" · ");
}

/** Shape of `billing.liveSubscriptionInfo` and of the `live` field of the `live_subscription` error. */
export interface LiveSubscriptionInfo {
  billingStatus: string;
  plan: string | null;
  billingCycle: string | null;
  chargeCents: number | null;
  paymentMethod: "card" | "invoice";
  currentPeriodEnd: number | null;
  cancelAt: number | null;
  hasPendingPayment: boolean;
  /** Every item the admin has to cancel by hand at the provider. */
  items: LiveItem[];
}

export interface VipState {
  status: BillingStatus;
  /** Legacy + `quiet`: marked as VIP here. */
  vip: boolean;
  /** Legacy without `quiet` (or no billing): works like VIP but nobody marked it. */
  legacyPlain: boolean;
  canSetVip: boolean;
  canUnsetVip: boolean;
  liveSubscription: boolean;
}

export type VipAction = "set" | "unset";

/** The actions to offer, strictly from the server verdict: plain legacy gets both, a marked VIP only "unset". */
export function vipActionsFor(s: Pick<VipState, "canSetVip" | "canUnsetVip">): VipAction[] {
  const out: VipAction[] = [];
  if (s.canSetVip) out.push("set");
  if (s.canUnsetVip) out.push("unset");
  return out;
}

/** `vip` = marked VIP: "Retirar VIP". Plain legacy is "started" as a trial. */
export function vipActionLabel(action: VipAction, vip: boolean): string {
  if (action === "set") return "Tornar VIP";
  return vip ? "Retirar VIP" : "Iniciar teste (sair do legado)";
}

export interface OrgBadgeSpec {
  label: string;
  variant: "brand" | "default";
}

/** Marked VIP = "VIP"; plain legacy = the quieter "Legado" (never also "VIP"). */
export function vipBadge(s: Pick<VipState, "vip" | "legacyPlain">): OrgBadgeSpec | null {
  if (s.vip) return { label: "VIP", variant: "brand" };
  if (s.legacyPlain) return { label: "Legado", variant: "default" };
  return null;
}

/** Cleaned reason as the backend sees it (collapsed spaces); `null` = valid. */
export function vipReasonError(reason: string): string | null {
  const t = reason.replace(/\s+/g, " ").trim();
  if (t.length < VIP_REASON_MIN) return `Informe o motivo (mínimo ${VIP_REASON_MIN} caracteres).`;
  if (t.length > VIP_REASON_MAX) return `O motivo passa de ${VIP_REASON_MAX} caracteres.`;
  return null;
}

/** Summary figure lines of the live-subscription warning (the per-item ids, for the platform admin only, come from `items`). */
export function liveSubscriptionLines(live: LiveSubscriptionInfo): Array<{ label: string; value: string }> {
  const lines: Array<{ label: string; value: string }> = [];
  if (live.chargeCents !== null) lines.push({ label: "Valor cobrado", value: formatMoney(live.chargeCents / 100) });
  if (live.billingCycle) lines.push({ label: "Ciclo", value: adminCycleLabel(live.billingCycle) });
  lines.push({ label: "Forma de pagamento", value: live.paymentMethod === "card" ? "Cartão" : "Fatura" });
  if (live.currentPeriodEnd) lines.push({ label: "Próxima cobrança / fim do ciclo", value: formatDayUtc(live.currentPeriodEnd) });
  if (live.cancelAt) lines.push({ label: "Cancelamento já agendado para", value: formatDayUtc(live.cancelAt) });
  if (live.hasPendingPayment) lines.push({ label: "Pagamento pendente", value: "Há um pagamento aguardando confirmação" });
  return lines;
}

export const LIVE_SUBSCRIPTION_WARNING =
  "Esta empresa tem cobrança viva no Asaas. Ao virar VIP ela deixa de ser cobrada pelo app, mas o que está no Asaas continua cobrando o cliente até você cancelar cada item, à mão.";
export const LIVE_SUBSCRIPTION_ACCEPT = "Entendi: vou cancelar cada item no Asaas à mão (e estornar cobranças, se for o caso).";

/** `"<kind>:<providerId>"` of each item shown, exactly as the server compares them (`setVip.acknowledgedItems`). */
export function acknowledgedItemKeys(items: ReadonlyArray<Pick<LiveItem, "kind" | "providerId">>): string[] {
  return items.map((i) => `${i.kind}:${i.providerId ?? ""}`);
}

/** "Iniciar teste" on a legacy account with a pending manual sale: the sale link stays and its first payment activates a plan. */
export function liveSaleWarning(activatesPlan: string | null): string {
  const which = activatesPlan ? `o plano ${adminPlanLabel(activatesPlan)}` : "o plano da venda (ou o plano que você escolher, se a venda não definiu um)";
  return `Esta empresa tem uma venda ou cobrança pendente no Asaas. O vínculo continua: o primeiro pagamento confirmado ativa ${which} como assinante, sem passar pelo teste.`;
}
export const LIVE_SALE_ACCEPT = "Entendi: se o cliente pagar, o plano é ativado como assinante e o teste deixa de valer.";

/** `data.activatesPlan` of the `live_subscription` error of `unsetVip`. */
export function activatesPlanOf(err: unknown): string | null {
  const v = parseAdminError(err).data?.activatesPlan;
  return typeof v === "string" ? v : null;
}

export const LIVE_CHANGED_NOTICE = "A cobrança desta empresa mudou enquanto você lia. Confira de novo.";

/** The server refused the acknowledgement because the items it knows differ from the ones the admin accepted. */
export function isLiveChangedError(err: unknown): boolean {
  const p = parseAdminError(err);
  return p.code === "live_subscription" && p.data?.changed === true;
}

export interface ParsedAdminError {
  code: string | null;
  message: string | null;
  data: Record<string, unknown> | null;
}

/** Defensive parse of a ConvexError (`data` may be an object, a JSON string or plain text) or of a plain Error. */
export function parseAdminError(err: unknown): ParsedAdminError {
  let data: unknown = err instanceof ConvexError ? err.data : (err as { data?: unknown } | null)?.data;
  if (data === undefined && err instanceof Error) data = err.message;
  if (typeof data === "string") {
    const t = data.trim();
    const i = t.indexOf("{");
    if (i >= 0) {
      try {
        data = JSON.parse(t.slice(i));
      } catch {
        /* plain text */
      }
    }
  }
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    return { code: typeof o.code === "string" ? o.code : null, message: typeof o.message === "string" ? o.message : null, data: o };
  }
  return { code: null, message: typeof data === "string" && data.trim() ? data.trim() : null, data: null };
}

export function liveInfoOf(err: unknown): LiveSubscriptionInfo | null {
  const live = parseAdminError(err).data?.live;
  return live && typeof live === "object" ? (live as LiveSubscriptionInfo) : null;
}

export function isLiveSubscriptionError(err: unknown): boolean {
  return parseAdminError(err).code === "live_subscription";
}

const VIP_ERROR_COPY: Record<string, string> = {
  reason_required: `Informe o motivo (de ${VIP_REASON_MIN} a ${VIP_REASON_MAX} caracteres).`,
  not_found: "Não encontramos esta empresa. Ela pode ter sido removida; volte para a lista.",
  already_vip: "Esta empresa já é VIP (conta sem cobrança). A tela foi atualizada.",
  not_legacy: "Esta empresa já tem plano, teste ou assinatura, então não está mais sem plano. A tela foi atualizada.",
  no_pending_cancel: "Não há cancelamento pendente nesta empresa (talvez já tenha sido confirmado). A tela foi atualizada.",
  bad_days: `Escolha um prazo de teste válido: ${VIP_TRIAL_DAYS.join(", ")} dias.`,
  live_subscription: LIVE_SUBSCRIPTION_WARNING,
  unsupported_combo: "Essa combinação de filtros não é suportada.",
  bad_search: "A busca precisa ter de 2 a 80 caracteres.",
};

/** Friendly PT-BR message for every code of the contract; unknown errors keep the server text, then the fallback. */
export function vipErrorMessage(err: unknown, fallback: string): string {
  const p = parseAdminError(err);
  if (p.code && VIP_ERROR_COPY[p.code]) return VIP_ERROR_COPY[p.code];
  if (p.message && !/^\[?CONVEX|Server Error|Uncaught/i.test(p.message)) return p.message;
  return fallback;
}

/** Codes after which the screen data is stale: the dialog should say so and close on the next click. */
export function isStaleVipError(err: unknown): boolean {
  const c = parseAdminError(err).code;
  return c === "already_vip" || c === "not_legacy" || c === "no_pending_cancel" || c === "not_found";
}

// ── Admin action history (listAdminActions) ───────────────────────────────────

const ADMIN_ACTION_LABELS: Record<string, string> = {
  "vip.set": "Conta marcada como VIP",
  "vip.unset": "Conta tirada do VIP",
  "trial.extend": "Teste estendido",
  "vip.provider_cancel_confirmed": "Cancelamento no Asaas declarado",
  "module.release_mode": "Modo geral de um módulo alterado",
  "module.org_release": "Liberação de módulo alterada",
};

export function adminActionLabel(action: string): string {
  return ADMIN_ACTION_LABELS[action] ?? action;
}

const PROVIDER_ID_LABELS: Record<string, string> = {
  subscription: "Assinatura",
  previousLastSubscription: "Assinatura anterior",
  pendingUpgradeSubscription: "Assinatura de upgrade pendente",
  checkout: "Checkout",
  adjustmentRef: "Referência do ajuste",
  adjustmentPayment: "Cobrança de ajuste",
};

export interface ActionDetailLine {
  label: string;
  value: string;
  /** Provider id: shown in monospace and copyable. */
  mono?: boolean;
}

function asItems(v: unknown): LiveItem[] {
  return Array.isArray(v) ? (v.filter((x) => x && typeof x === "object" && typeof (x as LiveItem).kind === "string") as LiveItem[]) : [];
}

/**
 * Readable lines of an admin action `details` (JSON string) for the history: the items that were left charging
 * (`vip.set`, `vip.provider_cancel_confirmed`) and the provider ids. Never throws; unknown shapes give no lines.
 */
export function adminActionDetailLines(action: string, details: string | null): ActionDetailLine[] {
  if (!details) return [];
  let parsed: Record<string, unknown>;
  try {
    const p = JSON.parse(details);
    if (!p || typeof p !== "object") return [];
    parsed = p as Record<string, unknown>;
  } catch {
    return [];
  }
  const lines: ActionDetailLine[] = [];
  const items = asItems(action === "vip.set" ? parsed.liveItems : parsed.items);
  for (const it of items) {
    const summary = liveItemSummary(it);
    lines.push({ label: liveItemLabel(it.kind), value: summary || "—" });
    if (it.providerId) lines.push({ label: "Id no Asaas", value: it.providerId, mono: true });
  }
  if (action === "vip.set" && parsed.providerIds && typeof parsed.providerIds === "object") {
    for (const [k, val] of Object.entries(parsed.providerIds as Record<string, unknown>)) {
      if (typeof val === "string" && val) lines.push({ label: PROVIDER_ID_LABELS[k] ?? k, value: val, mono: true });
    }
  }
  return lines;
}
