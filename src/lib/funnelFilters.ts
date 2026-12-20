
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import { NO_CONTACT_DAYS_MAX, NO_CONTACT_DAYS_MIN } from "@/lib/noContactDays";

export const getPriorityVariant = (priority: string): "error" | "warning" | "default" => {
  if (priority === "urgent") return "error";
  if (priority === "high") return "warning";
  return "default";
};

export const getTemperatureVariant = (temperature: string): "error" | "warning" | "info" => {
  if (temperature === "hot") return "error";
  if (temperature === "warm") return "warning";
  return "info";
};

export const getPriorityLabel = (priority: string): string => {
  const labels: Record<string, string> = {
    urgent: t`Urgente`,
    high: t`Alta`,
    medium: t`Média`,
    low: t`Baixa`,
  };
  return labels[priority] || priority;
};

export const getTemperatureLabel = (temperature: string): string => {
  const labels: Record<string, string> = {
    hot: t`Quente`,
    warm: t`Morno`,
    cold: t`Frio`,
  };
  return labels[temperature] || temperature;
};

export const PRIORITY_VALUES = ["urgent", "high", "medium", "low"] as const;
export const TEMPERATURE_VALUES = ["hot", "warm", "cold"] as const;
export type FunnelView = "board" | "list";

/** Filtros e modo do Funil, tal como moram na URL (`?view=&q=&owner=&temp=&priority=&unit=&numero=&semContato=`). */
export interface FunnelFilters {
  view: FunnelView;
  q: string;
  /** `"all"` | `"unassigned"` | id do membro. */
  owner: string;
  /** `"all"` | `hot|warm|cold`. */
  temp: string;
  /** `"all"` | `urgent|high|medium|low`. */
  priority: string;
  /** `"all"` | `"none"` | id da unidade. */
  unit: string;
  /** `"all"` | id do número (`channelConfigs`). Só vale para quem vê a org inteira com a Carteira ligada. */
  numero: string;
  /** `"all"` | número inteiro de dias (1..365) como texto: "sem mensagem nossa há pelo menos N dias". */
  semContato: string;
}

/** Atalhos do filtro "Sem contato nosso"; qualquer outro valor válido (1..365) é um prazo livre. */
export const NO_CONTACT_PRESET_DAYS = [3, 7, 15, 30] as const;

/** Texto da URL -> dias (inteiro 1..365) ou `null` (ausente, "all", decimal, fora da faixa, lixo). */
export function parseSemContato(raw: string | null | undefined): number | null {
  const s = raw?.trim();
  if (!s || !/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= NO_CONTACT_DAYS_MIN && n <= NO_CONTACT_DAYS_MAX ? n : null;
}

/** Dias do filtro ativo, ou `null` sem filtro. */
export function noContactDaysOf(filters: Pick<FunnelFilters, "semContato">): number | null {
  return parseSemContato(filters.semContato);
}

const HOUR_MS = 3_600_000;

/**
 * Espelha `isValidAttentionNow` do servidor (hora cheia entre 2025 e 2100). Relógio errado no aparelho
 * vira "skip" em vez de a query lançar e derrubar a página.
 */
export function isValidFunnelNow(now: number): boolean {
  return (
    Number.isInteger(now) &&
    now % HOUR_MS === 0 &&
    now > Date.UTC(2025, 0, 1) &&
    now < Date.UTC(2100, 0, 1)
  );
}

export const DEFAULT_FUNNEL_FILTERS: FunnelFilters = {
  view: "board",
  q: "",
  owner: "all",
  temp: "all",
  priority: "all",
  unit: "all",
  numero: "all",
  semContato: "all",
};

const FILTER_KEYS = ["view", "q", "owner", "temp", "priority", "unit", "numero", "semContato"] as const;

/** Lê os filtros da URL; valor ausente ou inválido cai no padrão. */
export function parseFunnelFilters(search: string | URLSearchParams): FunnelFilters {
  const params = typeof search === "string" ? new URLSearchParams(search) : search;
  const pick = (key: "temp" | "priority", allowed: readonly string[]) => {
    const raw = params.get(key);
    return raw && allowed.includes(raw) ? raw : "all";
  };
  return {
    view: params.get("view") === "list" ? "list" : "board",
    q: params.get("q") ?? "",
    owner: params.get("owner")?.trim() || "all",
    temp: pick("temp", TEMPERATURE_VALUES),
    priority: pick("priority", PRIORITY_VALUES),
    unit: params.get("unit")?.trim() || "all",
    numero: params.get("numero")?.trim() || "all",
    semContato: String(parseSemContato(params.get("semContato")) ?? "all"),
  };
}

/** Aplica mudanças de filtro sobre os parâmetros atuais; valores padrão saem da URL. */
export function writeFunnelFilters(
  prev: URLSearchParams,
  changes: Partial<FunnelFilters>
): URLSearchParams {
  const next = new URLSearchParams(prev);
  for (const key of FILTER_KEYS) {
    if (!(key in changes)) continue;
    const value = changes[key];
    if (value === undefined || value === DEFAULT_FUNNEL_FILTERS[key]) next.delete(key);
    else next.set(key, value);
  }
  return next;
}

/**
 * `?owner=`/`?unit=` com id que não existe mais (membro removido, unidade
 * excluída, link antigo) valem como "todos", igual ao que o Select mostra.
 * Lista ainda não carregada (`undefined`) não invalida nada.
 */
export function normalizeFunnelFilters(
  filters: FunnelFilters,
  known: { memberIds?: readonly string[]; unitIds?: readonly string[]; numberIds?: readonly string[] }
): FunnelFilters {
  const owner =
    known.memberIds &&
    filters.owner !== "all" &&
    filters.owner !== "unassigned" &&
    !known.memberIds.includes(filters.owner)
      ? "all"
      : filters.owner;
  const unit =
    known.unitIds &&
    filters.unit !== "all" &&
    filters.unit !== "none" &&
    !known.unitIds.includes(filters.unit)
      ? "all"
      : filters.unit;
  const numero =
    known.numberIds && filters.numero !== "all" && !known.numberIds.includes(filters.numero)
      ? "all"
      : filters.numero;
  return owner === filters.owner && unit === filters.unit && numero === filters.numero
    ? filters
    : { ...filters, owner, unit, numero };
}

/** Quantos filtros (sem contar o modo) estão ativos. */
export function activeFilterCount(filters: FunnelFilters): number {
  return (
    (filters.q ? 1 : 0) +
    (filters.owner !== "all" ? 1 : 0) +
    (filters.temp !== "all" ? 1 : 0) +
    (filters.priority !== "all" ? 1 : 0) +
    (filters.unit !== "all" ? 1 : 0) +
    (filters.numero !== "all" ? 1 : 0) +
    (noContactDaysOf(filters) !== null ? 1 : 0)
  );
}

/** Filtros que moram na folha "Filtros" do celular; a busca fica sempre à vista, fora dela. */
export const SHEET_FILTER_KEYS = ["priority", "temp", "owner", "unit", "numero", "semContato"] as const;

/** Valores que o "Limpar filtros" da folha grava (a busca e o modo ficam como estão). */
export const CLEARED_SHEET_FILTERS: Pick<FunnelFilters, (typeof SHEET_FILTER_KEYS)[number]> = {
  priority: DEFAULT_FUNNEL_FILTERS.priority,
  temp: DEFAULT_FUNNEL_FILTERS.temp,
  owner: DEFAULT_FUNNEL_FILTERS.owner,
  unit: DEFAULT_FUNNEL_FILTERS.unit,
  numero: DEFAULT_FUNNEL_FILTERS.numero,
  semContato: DEFAULT_FUNNEL_FILTERS.semContato,
};

/**
 * Quantos filtros da folha estão ativos (o número no botão "Filtros").
 * `unit` só conta com o módulo de unidades ligado, igual ao `filterLeads`;
 * `numero` só conta quando o filtro por número está disponível.
 */
export function sheetFilterCount(filters: FunnelFilters, unitsEnabled: boolean, numberEnabled = false): number {
  return SHEET_FILTER_KEYS.filter(
    (key) =>
      (key !== "unit" || unitsEnabled) &&
      (key !== "numero" || numberEnabled) &&
      filters[key] !== DEFAULT_FUNNEL_FILTERS[key]
  ).length;
}

/** Nome acessível do botão "Filtros": o número ativo entra no nome, nunca só no visual. */
export function filtersButtonLabel(count: number): string {
  if (count <= 0) return t`Filtros`;
  return count === 1 ? t`Filtros, 1 ativo` : t`Filtros, ${count} ativos`;
}

export interface FilterableLead {
  title: string;
  priority: string;
  temperature: string;
  assignee?: { _id: string } | null;
  unitId?: string;
}

/** Filtro client-side. `unit` só vale com o módulo de unidades ligado. */
export function filterLeads<T extends FilterableLead>(
  leads: readonly T[] | undefined,
  filters: FunnelFilters,
  unitsEnabled: boolean
): T[] {
  if (!leads) return [];
  const query = filters.q.toLowerCase();
  const unit = unitsEnabled ? filters.unit : "all";
  return leads.filter((lead) => {
    if (query && !lead.title.toLowerCase().includes(query)) return false;
    if (filters.priority !== "all" && lead.priority !== filters.priority) return false;
    if (filters.temp !== "all" && lead.temperature !== filters.temp) return false;
    if (filters.owner !== "all") {
      if (filters.owner === "unassigned") {
        if (lead.assignee) return false;
      } else if (lead.assignee?._id !== filters.owner) {
        return false;
      }
    }
    if (unit !== "all") {
      if (unit === "none" ? !!lead.unitId : lead.unitId !== unit) return false;
    }
    return true;
  });
}

export type SortKey =
  | "title"
  | "value"
  | "stage"
  | "priority"
  | "temperature"
  | "assignee"
  | "updatedAt";
export type SortOrder = "asc" | "desc";

export interface SortableLead {
  title?: string;
  value?: number;
  stage?: { name?: string } | null;
  priority?: string;
  temperature?: string;
  assignee?: { name?: string } | null;
  updatedAt?: number;
  lastActivityAt?: number;
}

const PRIORITY_RANK: Record<string, number> = { urgent: 4, high: 3, medium: 2, low: 1 };
const TEMPERATURE_RANK: Record<string, number> = { hot: 3, warm: 2, cold: 1 };

/** Ordenação da lista (o quadro mantém a ordem por etapa). Não altera o array de entrada. */
export function sortLeads<T extends SortableLead>(
  leads: readonly T[],
  sortKey: SortKey,
  sortOrder: SortOrder
): T[] {
  const sortValue = (lead: T): string | number => {
    switch (sortKey) {
      case "title": return (lead.title ?? "").toLowerCase();
      case "value": return lead.value ?? 0;
      case "stage": return (lead.stage?.name ?? "").toLowerCase();
      case "priority": return PRIORITY_RANK[lead.priority ?? ""] ?? 0;
      case "temperature": return TEMPERATURE_RANK[lead.temperature ?? ""] ?? 0;
      case "assignee": return (lead.assignee?.name ?? "").toLowerCase();
      case "updatedAt":
      default: return lead.updatedAt ?? lead.lastActivityAt ?? 0;
    }
  };
  const dir = sortOrder === "asc" ? 1 : -1;
  return [...leads].sort((a, b) => {
    const av = sortValue(a);
    const bv = sortValue(b);
    if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
    return String(av).localeCompare(String(bv), "pt-BR") * dir;
  });
}

/** Padrão de direção ao trocar a coluna: texto cresce, número/recência desce. */
export function defaultSortOrder(key: SortKey): SortOrder {
  return key === "title" || key === "stage" || key === "assignee" ? "asc" : "desc";
}

export const PRIORITY_FILTER_OPTIONS = defineCopy(() => [
  { value: "all", label: t`Todas prioridades` },
  { value: "urgent", label: t`Urgente` },
  { value: "high", label: t`Alta` },
  { value: "medium", label: t`Média` },
  { value: "low", label: t`Baixa` },
]);

export const TEMPERATURE_FILTER_OPTIONS = defineCopy(() => [
  { value: "all", label: t`Todas temperaturas` },
  { value: "hot", label: t`Quente` },
  { value: "warm", label: t`Morno` },
  { value: "cold", label: t`Frio` },
]);

/** Chave do "último funil visto" por organização (preferência pessoal, fica no navegador). */
export function lastBoardStorageKey(organizationId: string): string {
  return `hnbcrm.lastBoard.${organizationId}`;
}

/** Funil inicial: `?board=` válido > último visto (localStorage) > primeiro da lista. */
export function pickInitialBoardId(
  boards: readonly { _id: string }[],
  boardParam: string | null,
  storedBoardId: string | null
): string | null {
  if (boards.length === 0) return null;
  const has = (id: string | null) => !!id && boards.some((b) => b._id === id);
  if (has(boardParam)) return boardParam;
  if (has(storedBoardId)) return storedBoardId;
  return boards[0]._id;
}
