// Controls of the /admin lists (Empresas, Usuários, Pagamentos, Testes): what the UI may combine and the
// query args each choice maps to. The backend refuses unsupported combinations (`unsupported_combo`), so the
// UI makes them impossible: `normalize*` resolves stale/conflicting state (e.g. from the URL), `*Availability`
// says which controls are disabled and why, `*QueryArgs` builds the arguments. Contract: VIP-CONTRACT.md §3.
import type { BillingStatus } from "../../convex/lib/plans";
import { ADMIN_ORG_STATUSES } from "./adminLabels";
import type { TrialBucket } from "./adminTrials";

export const SEARCH_MIN = 2;
export const SEARCH_MAX = 80;

/** Trimmed search the backend accepts, or `null` (too short = not searching yet). */
export function effectiveSearch(raw: string | null | undefined): string | null {
  const t = (raw ?? "").replace(/\s+/g, " ").trim().slice(0, SEARCH_MAX);
  return t.length >= SEARCH_MIN ? t : null;
}

/** True while the user typed something that is still too short to search. */
export function searchTooShort(raw: string | null | undefined): boolean {
  const t = (raw ?? "").trim();
  return t.length > 0 && t.length < SEARCH_MIN;
}

export interface Availability {
  /** Option values that cannot be picked right now. */
  disabledOptions: ReadonlyArray<string>;
  /** The whole control is off. */
  disabled: boolean;
}
const ENABLED: Availability = { disabledOptions: [], disabled: false };

// ── Empresas ──────────────────────────────────────────────────────────────────

export const ORG_SHOW_VALUES = ["todos", ...ADMIN_ORG_STATUSES, "vip", "ativadas", "nao_ativadas"] as const;
export type OrgShow = (typeof ORG_SHOW_VALUES)[number];
export const ORG_SORT_VALUES = ["newest", "oldest", "activity"] as const;
export type OrgSort = (typeof ORG_SORT_VALUES)[number];

export interface OrgControls {
  show: OrgShow;
  sort: OrgSort;
  search: string;
}

export const ORG_SORT_LABELS: Record<OrgSort, string> = {
  newest: "Mais recentes",
  oldest: "Mais antigas",
  activity: "Atividade recente",
};

/** Resolves conflicts: a valid search wins over the cut and the sort; "activity" never combines with a cut. */
export function normalizeOrgControls(c: OrgControls): OrgControls {
  if (effectiveSearch(c.search) !== null) return { show: "todos", sort: "newest", search: c.search };
  if (c.show !== "todos" && c.sort === "activity") return { ...c, sort: "newest" };
  return c;
}

export function orgShowAvailability(c: OrgControls): Availability {
  return effectiveSearch(c.search) !== null ? { disabledOptions: [], disabled: true } : ENABLED;
}

export function orgSortAvailability(c: OrgControls): Availability {
  if (effectiveSearch(c.search) !== null) return { disabledOptions: [], disabled: true };
  return c.show !== "todos" ? { disabledOptions: ["activity"], disabled: false } : ENABLED;
}

export function orgQueryArgs(raw: OrgControls) {
  const c = normalizeOrgControls(raw);
  const search = effectiveSearch(c.search);
  if (search !== null) return { search };
  const args: { status?: BillingStatus; vip?: true; activated?: boolean; sort?: OrgSort } = {};
  if (c.show === "vip") args.vip = true;
  else if (c.show === "ativadas") args.activated = true;
  else if (c.show === "nao_ativadas") args.activated = false;
  else if (c.show !== "todos") args.status = c.show;
  if (c.sort !== "newest") args.sort = c.sort;
  return args;
}

export function orgHints(raw: OrgControls): string[] {
  const hints: string[] = [];
  if (searchTooShort(raw.search)) hints.push(`Digite pelo menos ${SEARCH_MIN} letras para buscar.`);
  if (effectiveSearch(raw.search) !== null) {
    hints.push("A busca procura pelo nome (palavras inteiras, sem acento) e ordena por relevância; ela desliga o filtro e a ordem.");
  } else {
    const c = normalizeOrgControls(raw);
    if (c.sort === "activity") hints.push("Esta ordem lista só empresas com atividade registrada (pelo primeiro acesso do último dia ativo) e não combina com filtros.");
    if (c.show === "ativadas" || c.show === "nao_ativadas") hints.push("Ativadas: da mais recente ativação para a mais antiga (ou o inverso, em Mais antigas).");
  }
  return hints;
}

export function orgControlsActive(c: OrgControls): boolean {
  return c.show !== "todos" || c.sort !== "newest" || c.search.trim() !== "";
}

// ── Usuários ──────────────────────────────────────────────────────────────────

export const USER_SORT_VALUES = ["newest", "oldest", "last_seen"] as const;
export type UserSort = (typeof USER_SORT_VALUES)[number];
export const USER_SORT_LABELS: Record<UserSort, string> = {
  newest: "Mais novos",
  oldest: "Mais antigos",
  last_seen: "Visto por último",
};

export interface UserControls {
  sort: UserSort;
  search: string;
}

export function normalizeUserControls(c: UserControls): UserControls {
  return effectiveSearch(c.search) !== null ? { sort: "newest", search: c.search } : c;
}

export function userSortAvailability(c: UserControls): Availability {
  return effectiveSearch(c.search) !== null ? { disabledOptions: [], disabled: true } : ENABLED;
}

export function userQueryArgs(raw: UserControls) {
  const search = effectiveSearch(raw.search);
  if (search !== null) return { search };
  return raw.sort === "newest" ? {} : { sort: raw.sort };
}

export function userHints(raw: UserControls): string[] {
  const hints: string[] = [];
  if (searchTooShort(raw.search)) hints.push(`Digite pelo menos ${SEARCH_MIN} letras para buscar.`);
  if (effectiveSearch(raw.search) !== null) hints.push("A busca (nome ou e-mail) mostra só os primeiros resultados, sem \"Carregar mais\". Refine o texto para achar quem procura.");
  else if (raw.sort === "last_seen") hints.push("Esta ordem lista só quem já tem presença registrada.");
  return hints;
}

// ── Pagamentos ────────────────────────────────────────────────────────────────

export const PAYMENT_METHOD_VALUES = ["todos", "pix", "boleto", "card", "transfer"] as const;
export type PaymentMethodFilter = (typeof PAYMENT_METHOD_VALUES)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethodFilter, string> = {
  todos: "Todas",
  pix: "Pix",
  boleto: "Boleto",
  card: "Cartão",
  transfer: "Transferência",
};
export const PAYMENT_SORT_VALUES = ["created", "paid"] as const;
export type PaymentSort = (typeof PAYMENT_SORT_VALUES)[number];
export const PAYMENT_SORT_LABELS: Record<PaymentSort, string> = {
  created: "Mais recentes",
  paid: "Data do pagamento",
};

export interface PaymentControls<S extends string = string> {
  status: "todos" | S;
  method: PaymentMethodFilter;
  sort: PaymentSort;
}

/** `sort: "paid"` needs a status and refuses a method. Stale combinations fall back to the creation order. */
export function normalizePaymentControls<S extends string>(c: PaymentControls<S>): PaymentControls<S> {
  if (c.sort === "paid" && (c.status === "todos" || c.method !== "todos")) return { ...c, sort: "created" };
  return c;
}

export function paymentSortAvailability(c: PaymentControls): Availability {
  return c.status === "todos" || c.method !== "todos" ? { disabledOptions: ["paid"], disabled: false } : ENABLED;
}

export function paymentMethodAvailability(c: PaymentControls): Availability {
  return c.sort === "paid" ? { disabledOptions: [], disabled: true } : ENABLED;
}

export function paymentQueryArgs<S extends string>(raw: PaymentControls<S>) {
  const c = normalizePaymentControls(raw);
  const args: { status?: S; method?: Exclude<PaymentMethodFilter, "todos">; sort?: "paid" } = {};
  if (c.status !== "todos") args.status = c.status as S;
  if (c.method !== "todos") args.method = c.method;
  if (c.sort === "paid") args.sort = "paid";
  return args;
}

export function paymentHints(raw: PaymentControls): string[] {
  const c = normalizePaymentControls(raw);
  if (c.sort === "paid") return ["Ordenar pela data do pagamento mostra só faturas com o status escolhido e desliga o filtro de forma de pagamento."];
  if (raw.status === "todos" || raw.method !== "todos") return ["Para ordenar pela data do pagamento, escolha um status e deixe a forma de pagamento em Todas."];
  return [];
}

// ── Testes ────────────────────────────────────────────────────────────────────

export const TRIAL_SORT_VALUES = ["default", "end_asc", "end_desc"] as const;
export type TrialSort = (typeof TRIAL_SORT_VALUES)[number];
export const TRIAL_SORT_LABELS: Record<TrialSort, string> = {
  default: "Ordem padrão",
  end_asc: "Fim do teste: mais perto primeiro",
  end_desc: "Fim do teste: mais longe primeiro",
};

export function trialQueryArgs(bucket: TrialBucket, sort: TrialSort, now: number) {
  return sort === "default" ? { now, bucket } : { now, bucket, sort };
}

// ── "Estiveram online" ────────────────────────────────────────────────────────

export const RECENT_WINDOW_VALUES = ["24h", "7d", "30d"] as const;
export type RecentWindow = (typeof RECENT_WINDOW_VALUES)[number];
export const RECENT_WINDOW_LABELS: Record<RecentWindow, string> = { "24h": "24 horas", "7d": "7 dias", "30d": "30 dias" };
const HOUR = 3_600_000;
export const RECENT_WINDOW_MS: Record<RecentWindow, number> = { "24h": 24 * HOUR, "7d": 7 * 24 * HOUR, "30d": 30 * 24 * HOUR };

/**
 * Args of `recentlyOnline`. `before` is the "online agora" cutoff (the same `onlineSince` the live list uses), so
 * nobody is in both lists nor in neither; `since` is a minute boundary (stable query). Both come from `roundedNow`.
 */
export function recentlyOnlineArgs(window: RecentWindow, before: number) {
  return { before, since: before - RECENT_WINDOW_MS[window] };
}
