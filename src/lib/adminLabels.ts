// PT-BR labels of the /admin panel. Plan/status wording comes from the billing UI and
// convex/lib/plans.ts (single sources); only what has no other home lives here.
import { PLANS, type BillingStatus, type PlanKey } from "../../convex/lib/plans";
import { PRESENCE_AREAS, type PresenceArea } from "../../convex/lib/platformPresence";
import { statusInfo, type StatusTone } from "./billingPanel";
import { ACTION_VERBS_PTBR, ENTITY_LABELS_PTBR } from "./auditUtils";
import { formatDate, formatRelative } from "./format";
import { invoiceStatusLabel, invoiceStatusTone, type InvoiceStatus } from "./checkoutForm";

export interface AdminBadge {
  label: string;
  tone: StatusTone;
}

/** Org billing status as a badge. `legacy` reads "Legado" here (the customer-facing label is "Sem plano"). */
export function adminOrgStatus(status: BillingStatus): AdminBadge {
  if (status === "legacy") return { label: "Legado", tone: "default" };
  const { label, tone } = statusInfo(status);
  return { label, tone };
}

export const ADMIN_ORG_STATUSES: ReadonlyArray<BillingStatus> = ["trial", "active", "past_due", "read_only", "canceled", "legacy"];

export function adminPlanLabel(plan: string | null | undefined): string {
  if (!plan) return "Sem plano";
  return PLANS[plan as PlanKey]?.label ?? plan;
}

export const ADMIN_INVOICE_STATUSES: ReadonlyArray<InvoiceStatus> = ["pending", "paid", "overdue", "canceled", "refunded"];

export function adminInvoiceStatus(status: InvoiceStatus): AdminBadge {
  return { label: invoiceStatusLabel(status), tone: invoiceStatusTone(status) };
}

const INVOICE_KIND_LABELS: Record<string, string> = {
  subscription: "Assinatura",
  overage: "Excedente",
  credit_pack: "Pacote de atendimentos",
  setup: "Implantação",
  addon_proration: "Ajuste de plano",
  other: "Outra cobrança",
};

export function adminInvoiceKind(kind: string): string {
  return INVOICE_KIND_LABELS[kind] ?? kind;
}

const PAYMENT_METHOD_LABELS: Record<string, string> = {
  card: "Cartão",
  invoice: "Boleto ou Pix",
  boleto: "Boleto",
  pix: "Pix",
  credit_card: "Cartão",
};

export function adminPaymentMethod(method: string | null | undefined): string {
  if (!method) return "—";
  return PAYMENT_METHOD_LABELS[method.toLowerCase()] ?? method;
}

export const PRESENCE_AREA_LABELS: Record<PresenceArea, string> = {
  painel: "Painel",
  pipeline: "Funil",
  contatos: "Contatos",
  entrada: "Conversas",
  tarefas: "Tarefas",
  calendario: "Agenda",
  agenda: "Agenda",
  repasses: "Requer atenção",
  equipe: "Equipe",
  auditoria: "Histórico de alterações",
  formularios: "Formulários",
  campanhas: "Campanhas",
  grupos: "Grupos",
  central: "Relatórios",
  "configuracao-inicial": "Configuração inicial",
  configuracoes: "Configurações",
  copiloto: "Copiloto",
  comecar: "Conversa de início",
  suporte: "Suporte",
  admin: "Administração",
  outro: "Outra tela",
};

export function presenceAreaLabel(area: string): string {
  return (PRESENCE_AREAS as readonly string[]).includes(area) ? PRESENCE_AREA_LABELS[area as PresenceArea] : "Outra tela";
}

const ACTOR_LABELS: Record<string, string> = { human: "Pessoa", ai: "IA", system: "Sistema", api: "API" };
export function adminActorType(t: string): string {
  return ACTOR_LABELS[t] ?? t;
}

const SEVERITY: Record<string, AdminBadge> = {
  low: { label: "Baixa", tone: "default" },
  medium: { label: "Média", tone: "info" },
  high: { label: "Alta", tone: "warning" },
  critical: { label: "Crítica", tone: "error" },
};
export function adminSeverity(s: string): AdminBadge {
  return SEVERITY[s] ?? { label: s, tone: "default" };
}

/** "Criou · lead": the audit row without its free-text description (that can carry customer names). */
export function adminActivityTitle(action: string, entityType: string): string {
  const verb = ACTION_VERBS_PTBR[action] ?? action;
  const entity = ENTITY_LABELS_PTBR[entityType]?.label ?? entityType;
  return `${verb} · ${entity}`;
}

const CYCLE_LABELS: Record<string, string> = { monthly: "Mensal", quarterly: "Trimestral", yearly: "Anual" };
export function adminCycleLabel(cycle: string | null | undefined): string {
  return cycle ? (CYCLE_LABELS[cycle] ?? cycle) : "—";
}

const SUBSCRIPTION_PAYMENT: Record<string, AdminBadge> = {
  ok: { label: "Em dia", tone: "success" },
  pending: { label: "Pendente", tone: "warning" },
  overdue: { label: "Em atraso", tone: "error" },
};
export function adminSubscriptionPayment(status: string | null | undefined): AdminBadge | null {
  return status ? (SUBSCRIPTION_PAYMENT[status] ?? { label: status, tone: "default" }) : null;
}

export function adminPriceLock(kind: "founder" | "frozen" | null): string {
  if (kind === "founder") return "Preço de fundador";
  if (kind === "frozen") return "Preço congelado";
  return "Sem trava";
}

export interface AdminAddons {
  groupsAddon: boolean;
  extraChannels: number;
  units: number;
}

/** Extras of the current subscription as short chips ("+2 canais", "3 unidades", "Grupos"). */
export function adminAddonChips(addons: AdminAddons | null | undefined): string[] {
  if (!addons) return [];
  const chips: string[] = [];
  if (addons.extraChannels > 0) chips.push(`+${addons.extraChannels} ${addons.extraChannels === 1 ? "canal" : "canais"}`);
  if (addons.units > 1) chips.push(`${addons.units} unidades`);
  if (addons.groupsAddon) chips.push("Grupos");
  return chips;
}

/** How the subscription is charged: card or invoice (absent = invoice, as the backend says). */
export function adminChargeMethod(method: "card" | "invoice" | null | undefined): string {
  return method === "card" ? "Cartão" : "Fatura";
}

export interface PersonLines {
  /** Main line: the name, or the e-mail when there is no (distinct) name. `null` = nothing to show. */
  primary: string | null;
  /** Second line: the e-mail under a name. Never the same text as `primary`. */
  secondary: string | null;
}

const norm = (s: string | null | undefined): string => (s ?? "").trim();

/**
 * Name + e-mail of a person without ever repeating the same string. The backend falls back to the e-mail when a
 * user has no name, so a name equal to the e-mail (case-insensitive, trimmed) counts as no name.
 */
export function personLines(person: { name?: string | null; email?: string | null } | null | undefined): PersonLines {
  const name = norm(person?.name);
  const email = norm(person?.email);
  const hasName = name !== "" && name.toLowerCase() !== email.toLowerCase();
  if (hasName) return { primary: name, secondary: email === "" ? null : email };
  if (email !== "") return { primary: email, secondary: null };
  if (name !== "") return { primary: name, secondary: null };
  return { primary: null, secondary: null };
}

/** One line for the owner of a company: "Bia · bia@x.com", or only the e-mail / name; `null` = unknown. */
export function ownerLine(owner: { name?: string | null; email?: string | null } | null | undefined): string | null {
  const { primary, secondary } = personLines(owner);
  return primary === null ? null : secondary === null ? primary : `${primary} · ${secondary}`;
}

/** Up to two initials for the decorative avatar: letters/digits only, first two words that start with one ("Clínica (Teste)" -> "CT"; "Clínica Maria (Tester)" -> "CM"). */
export function adminInitials(text: string | null | undefined): string {
  const words = norm(text)
    .split(/\s+/)
    .filter((w) => /^[\p{L}\p{N}]/u.test(w));
  if (words.length === 0) return "?";
  return words
    .slice(0, 2)
    .map((w) => w.charAt(0))
    .join("")
    .toUpperCase();
}

/** "10/12/26": compact date for narrow columns (the full date goes in the `title`). */
export function adminShortDate(ts: number, timeZone?: string): string {
  const full = formatDate(ts, { timeZone });
  return /^\d{2}\/\d{2}\/\d{4}$/.test(full) ? `${full.slice(0, 6)}${full.slice(8)}` : full;
}

/** "10/12": day and month only. */
export function adminDayMonth(ts: number, timeZone?: string): string {
  const full = formatDate(ts, { timeZone });
  return /^\d{2}\/\d{2}\/\d{4}$/.test(full) ? full.slice(0, 5) : full;
}

const WEEK_MS = 7 * 86_400_000;

/** Relative time that stays short: "há 5 min" up to a week, then the compact date (never "09 de mar. de 2025"). */
export function adminRelative(ts: number, now: number, timeZone?: string): string {
  return now - ts < WEEK_MS ? formatRelative(ts, now, { timeZone }) : adminShortDate(ts, timeZone);
}

/** "Essencial · Mensal"; no plan reads "Sem plano"; the cycle is left out when unknown. */
export function adminPlanCycle(plan: string | null | undefined, cycle: string | null | undefined): string {
  return cycle ? `${adminPlanLabel(plan)} · ${adminCycleLabel(cycle)}` : adminPlanLabel(plan);
}
