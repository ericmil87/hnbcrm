/**
 * Painel e Relatórios: listas fechadas dos cartões (prontos e criados em 3 passos), os limites de
 * página e os modelos por ramo e papel.
 *
 * PURO e sem import de servidor nem de React: o front importa este arquivo direto (como
 * `metricsCatalog.ts`) e o servidor o usa para recusar layout fora do registro. Títulos, perguntas e
 * definições NÃO moram aqui: estão em `src/components/cards/cardCopy.ts`, com tradução.
 * Cartão novo = entrada aqui + texto lá + componente em `src/components/cards/registry.ts`.
 * Os ids são gravados em layouts: nunca renomeie nem reaproveite um id.
 */

export type CardSurface = "painel" | "relatorios" | "ficha";
export type CardSize = "P" | "M" | "G";
/** `team`: só gestor (dados da equipe). `self`: os próprios números. `both`: qualquer papel. */
export type CardAudience = "team" | "self" | "both";
/** A "pergunta" da galeria sob a qual o cartão aparece. */
export type CardGroup = "today" | "summary" | "result" | "service" | "team" | "source" | "custom" | "units" | "person" | "tasks";
export type CardModule = "units" | "departments" | "attribution" | "scheduling" | "catalog";
/** Permissão de quem olha, como `categoria:nível` (`lib/permissions.ts`). */
export type CardPermission = "agenda:view_own" | "auditLogs:view" | "reports:view" | "tasks:view_own";
export type VocabKey = "deal" | "contact" | "member";

export interface CardRequirements {
  /** Módulo da conta que precisa estar ligado. */
  module?: CardModule;
  /** Quem olha precisa ter: sem ela o servidor devolveria vazio, e o cartão pareceria dizer "nada". */
  permission?: CardPermission;
  /** Extensão Loja do catálogo ligada. */
  shop?: true;
  /** IA ligada. */
  ai?: true;
  minMembers?: number;
  /** Ao menos um negócio fechado com valor; sem isso, vira convite para anotar. */
  needsValue?: true;
  /** Ao menos um campo de seleção ou sim/não preenchido o bastante. */
  customField?: true;
  /** Gasto em anúncios registrado. */
  adSpend?: true;
  minSources?: number;
  minNumbers?: number;
  /** Meta cadastrada (o cadastro ainda não existe). */
  goal?: true;
}

export interface WidgetDef {
  group: CardGroup;
  surfaces: readonly CardSurface[];
  sizes: readonly CardSize[];
  defaultSize: CardSize;
  audience: CardAudience;
  requires?: CardRequirements;
  /** Palavras da conta que o título usa (vocabulário por ramo). */
  labelKeys?: readonly VocabKey[];
  /** Se subir é bom ou ruim (cor da variação). */
  goodDirection?: "up" | "down";
}

const PAINEL = ["painel"] as const;
const PERIOD = ["painel", "relatorios"] as const;
const REPORT = ["relatorios"] as const;
const FICHA = ["ficha"] as const;

const P = ["P"] as const;
const M = ["M"] as const;
const G = ["G"] as const;
const PM = ["P", "M"] as const;
const MG = ["M", "G"] as const;

const DEFS = {
  // ── Painel do gestor ──
  day_summary: { group: "today", surfaces: PAINEL, sizes: MG, defaultSize: "G", audience: "team" },
  needs_you: { group: "today", surfaces: PAINEL, sizes: PM, defaultSize: "M", audience: "team", labelKeys: ["contact"] },
  today_so_far: { group: "today", surfaces: PAINEL, sizes: MG, defaultSize: "M", audience: "team", labelKeys: ["contact", "deal"] },
  agenda_today: { group: "today", surfaces: PAINEL, sizes: MG, defaultSize: "G", audience: "both", requires: { module: "scheduling", permission: "agenda:view_own" } },
  // Sem `module`: o calendário comum existe em toda conta; a Agenda por sala e profissional é que é módulo.
  agenda_upcoming: { group: "today", surfaces: PAINEL, sizes: MG, defaultSize: "M", audience: "both", requires: { permission: "agenda:view_own" } },
  catalog_sales: { group: "result", surfaces: PAINEL, sizes: ["P", "M", "G"], defaultSize: "G", audience: "team", requires: { module: "catalog", shop: true, permission: "reports:view" }, labelKeys: ["deal"] },
  recent_activity: { group: "today", surfaces: PAINEL, sizes: MG, defaultSize: "M", audience: "team", requires: { permission: "auditLogs:view" } },
  team_now: { group: "team", surfaces: PAINEL, sizes: MG, defaultSize: "G", audience: "team", requires: { minMembers: 2 }, labelKeys: ["member"] },
  team_response_time: { group: "team", surfaces: PERIOD, sizes: MG, defaultSize: "M", audience: "team", requires: { minMembers: 2 } },
  team_received_closed: { group: "team", surfaces: PERIOD, sizes: MG, defaultSize: "M", audience: "team", requires: { minMembers: 2 }, labelKeys: ["contact", "member"] },
  // ── Meu painel ──
  my_day_summary: { group: "today", surfaces: PAINEL, sizes: MG, defaultSize: "G", audience: "self" },
  my_waiting: { group: "today", surfaces: PAINEL, sizes: MG, defaultSize: "G", audience: "self" },
  my_also_pending: { group: "today", surfaces: PAINEL, sizes: PM, defaultSize: "M", audience: "self", labelKeys: ["contact"] },
  my_leads_by_stage: { group: "today", surfaces: PAINEL, sizes: M, defaultSize: "M", audience: "self", labelKeys: ["contact"] },
  my_month: { group: "today", surfaces: PAINEL, sizes: M, defaultSize: "M", audience: "self" },
  // ── Ficha da pessoa ──
  // `audience: "both"` porque cada um vê a própria ficha. Na ficha de OUTRA pessoa os `member_*`
  // exigem acesso de equipe: quem garante é o servidor (`team.getMemberSnapshot`), não este catálogo.
  member_in_service: { group: "person", surfaces: FICHA, sizes: MG, defaultSize: "M", audience: "both", labelKeys: ["contact", "deal"] },
  member_pending: { group: "person", surfaces: FICHA, sizes: M, defaultSize: "M", audience: "both", labelKeys: ["contact"] },
  member_response_time: { group: "person", surfaces: FICHA, sizes: G, defaultSize: "G", audience: "both", labelKeys: ["contact"] },
  member_received: { group: "person", surfaces: FICHA, sizes: M, defaultSize: "M", audience: "both", labelKeys: ["contact"] },
  member_results: { group: "person", surfaces: FICHA, sizes: M, defaultSize: "M", audience: "both", labelKeys: ["contact", "deal"] },
  member_custom_fields: { group: "person", surfaces: FICHA, sizes: MG, defaultSize: "G", audience: "both", requires: { customField: true }, labelKeys: ["contact"] },
  // ── Resumo e resultado ──
  what_changed: { group: "summary", surfaces: PERIOD, sizes: G, defaultSize: "G", audience: "both" },
  lead_outcome: { group: "result", surfaces: PERIOD, sizes: MG, defaultSize: "G", audience: "both", labelKeys: ["contact", "deal"] },
  new_leads: { group: "result", surfaces: PERIOD, sizes: PM, defaultSize: "P", audience: "both", labelKeys: ["contact"], goodDirection: "up" },
  sales: { group: "result", surfaces: PERIOD, sizes: PM, defaultSize: "P", audience: "both", labelKeys: ["deal"], goodDirection: "up" },
  sales_value: { group: "result", surfaces: PERIOD, sizes: PM, defaultSize: "P", audience: "both", requires: { needsValue: true }, labelKeys: ["deal"], goodDirection: "up" },
  avg_sale_value: { group: "result", surfaces: PERIOD, sizes: P, defaultSize: "P", audience: "both", requires: { needsValue: true }, labelKeys: ["deal"], goodDirection: "up" },
  daily_movement: { group: "result", surfaces: PERIOD, sizes: MG, defaultSize: "G", audience: "both", labelKeys: ["contact", "deal"] },
  daily_sales_value: { group: "result", surfaces: PERIOD, sizes: MG, defaultSize: "G", audience: "both", requires: { needsValue: true }, labelKeys: ["deal"] },
  loss_reasons: { group: "result", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "both", labelKeys: ["contact", "deal"] },
  funnel_now: { group: "result", surfaces: PERIOD, sizes: MG, defaultSize: "M", audience: "both", labelKeys: ["contact"] },
  monthly_goal: { group: "result", surfaces: PERIOD, sizes: PM, defaultSize: "M", audience: "both", requires: { goal: true }, labelKeys: ["deal"] },
  // ── Atendimento ──
  conversations: { group: "service", surfaces: PERIOD, sizes: P, defaultSize: "P", audience: "both" },
  open_conversations: { group: "service", surfaces: PERIOD, sizes: P, defaultSize: "P", audience: "both" },
  contact_kinds: { group: "service", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "both" },
  response_time: { group: "service", surfaces: PERIOD, sizes: P, defaultSize: "P", audience: "both" },
  waiting_time: { group: "service", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "both" },
  ai_only: { group: "service", surfaces: PERIOD, sizes: PM, defaultSize: "P", audience: "both", requires: { ai: true } },
  ai_team_split: { group: "service", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "both", requires: { ai: true } },
  ai_help_requests: { group: "service", surfaces: PERIOD, sizes: PM, defaultSize: "M", audience: "both", requires: { ai: true } },
  peak_hours: { group: "service", surfaces: PERIOD, sizes: MG, defaultSize: "M", audience: "both" },
  off_hours: { group: "service", surfaces: PERIOD, sizes: PM, defaultSize: "M", audience: "both", requires: { ai: true } },
  by_number: { group: "service", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "both", requires: { minNumbers: 2 } },
  by_department: { group: "service", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "both", requires: { module: "departments" } },
  attendance: { group: "service", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "both", requires: { module: "scheduling" } },
  // ── Equipe no período ──
  sales_by_member: { group: "team", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "team", requires: { minMembers: 2 }, labelKeys: ["deal", "member"] },
  lost_by_member: { group: "team", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "team", requires: { minMembers: 2 }, labelKeys: ["contact", "member"] },
  service_by_member: { group: "team", surfaces: PERIOD, sizes: MG, defaultSize: "G", audience: "team", requires: { minMembers: 2 }, labelKeys: ["deal", "member"] },
  waiting_by_member: { group: "team", surfaces: PAINEL, sizes: M, defaultSize: "M", audience: "team", requires: { minMembers: 2 }, labelKeys: ["member"] },
  // ── Origem e anúncios ──
  leads_by_source: { group: "source", surfaces: PERIOD, sizes: MG, defaultSize: "M", audience: "both", requires: { minSources: 2 }, labelKeys: ["contact"] },
  source_performance: { group: "source", surfaces: PERIOD, sizes: G, defaultSize: "G", audience: "both", requires: { minSources: 2 }, labelKeys: ["contact", "deal"] },
  ad_spend: { group: "source", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "both", requires: { module: "attribution", adSpend: true } },
  cost_per_sale: { group: "source", surfaces: PERIOD, sizes: PM, defaultSize: "P", audience: "both", requires: { module: "attribution", adSpend: true }, labelKeys: ["deal"], goodDirection: "down" },
  ad_return: { group: "source", surfaces: PERIOD, sizes: PM, defaultSize: "P", audience: "both", requires: { module: "attribution", adSpend: true }, goodDirection: "up", labelKeys: ["deal"] },
  // ── Campos da conta e unidades ──
  by_custom_field: { group: "custom", surfaces: PERIOD, sizes: M, defaultSize: "M", audience: "both", requires: { customField: true }, labelKeys: ["contact"] },
  unit_sales: { group: "units", surfaces: PERIOD, sizes: MG, defaultSize: "M", audience: "both", requires: { module: "units" }, labelKeys: ["deal"] },
  unit_performance: { group: "units", surfaces: REPORT, sizes: G, defaultSize: "G", audience: "both", requires: { module: "units" }, labelKeys: ["contact", "deal"] },
  // ── Tarefas ──
  // `tasks_mine` é de qualquer papel: o gestor também tem as dele, e numa conta de uma pessoa é o único dos dois.
  // Os três pedem ler tarefas (`tasks: view_own`), a mesma régua de `taskReports.ts`: sem ela o cartão só diria "sem permissão".
  tasks_mine: { group: "tasks", surfaces: PAINEL, sizes: MG, defaultSize: "M", audience: "both", requires: { permission: "tasks:view_own" } },
  tasks_team: { group: "tasks", surfaces: PAINEL, sizes: MG, defaultSize: "G", audience: "team", requires: { permission: "tasks:view_own", minMembers: 2 } },
  tasks_period: { group: "tasks", surfaces: PERIOD, sizes: MG, defaultSize: "M", audience: "both", requires: { permission: "tasks:view_own" } },
  // ── Criado em 3 passos (a configuração vai no item do layout) ──
  custom_card: { group: "custom", surfaces: PERIOD, sizes: ["P", "M", "G"], defaultSize: "M", audience: "both" },
} as const satisfies Record<string, WidgetDef>;

export type WidgetId = keyof typeof DEFS;
export const WIDGET_IDS = Object.keys(DEFS) as WidgetId[];
export const WIDGET_CATALOG: Record<WidgetId, WidgetDef> = DEFS;
export const CUSTOM_CARD_ID = "custom_card" satisfies WidgetId;

export function isWidgetId(value: unknown): value is WidgetId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(DEFS, value);
}

export function isAllowedSize(widgetId: WidgetId, size: unknown): size is CardSize {
  return (WIDGET_CATALOG[widgetId].sizes as readonly unknown[]).includes(size);
}

// ── Limites ─────────────────────────────────────────────────────────────────

export const MAX_CARDS_PER_PAGE = 30;
export const MAX_PAGES_PER_ORG = 10;

// ── Cartão criado em 3 passos ───────────────────────────────────────────────

export const CARD_METRICS = [
  "new_leads",
  "sales",
  "sales_value",
  "sales_conversion",
  "lost_leads",
  "response_time",
  "inbound_messages",
  "ai_help_requests",
] as const;
export const CARD_SPLITS = ["total", "day", "member", "source", "custom_field"] as const;
/** `ratio` = "x de y"; `band` = faixa de tempo; `stacked` = partes de um total (barra de 100%). */
export const CARD_VIEWS = ["number", "ratio", "band", "columns", "line", "bars", "stacked", "table"] as const;
/** O período é da página, nunca do cartão: dois períodos na mesma tela dariam números que não batem. */
export const CARD_PERIODS = ["page"] as const;
/** Parte do total só com até este número de partes (depende do dado: conferir ao desenhar). */
export const MAX_STACKED_PARTS = 3;

export type CardMetric = (typeof CARD_METRICS)[number];
export type CardSplit = (typeof CARD_SPLITS)[number];
export type CardView = (typeof CARD_VIEWS)[number];
export type CardPeriod = (typeof CARD_PERIODS)[number];

export interface CardConfig {
  metric: CardMetric;
  splitBy: CardSplit;
  period: CardPeriod;
  view: CardView;
  /** Chave do campo personalizado; obrigatória com `splitBy: "custom_field"`, proibida fora disso. */
  fieldKey?: string;
}

type Matrix = Record<CardMetric, Partial<Record<CardSplit, readonly CardView[]>>>;

const NUMBER = ["number"] as const;
const BY_DAY = ["columns", "line", "table"] as const;
const BY_PERSON = ["bars", "table"] as const;
const BY_GROUP = ["bars", "stacked", "table"] as const;

const MATRIX: Matrix = {
  new_leads: { total: NUMBER, day: BY_DAY, member: BY_PERSON, source: BY_GROUP, custom_field: BY_GROUP },
  sales: { total: NUMBER, day: BY_DAY, member: BY_PERSON, source: BY_GROUP, custom_field: BY_GROUP },
  sales_value: { total: NUMBER, day: BY_DAY, member: BY_PERSON, source: BY_PERSON, custom_field: BY_PERSON },
  sales_conversion: { total: ["ratio"], member: BY_PERSON, source: BY_PERSON, custom_field: BY_PERSON },
  lost_leads: { total: NUMBER, day: ["columns", "table"], member: BY_PERSON, source: BY_PERSON, custom_field: BY_PERSON },
  response_time: { total: ["band", "bars", "table"] },
  inbound_messages: { total: NUMBER, day: BY_DAY },
  ai_help_requests: { total: NUMBER, day: BY_DAY },
};

const includes = <T extends string>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value);

/** Passo 2: divisões que servem à medida (a opção que não serve não aparece). */
export function cardSplits(metric: CardMetric): CardSplit[] {
  return CARD_SPLITS.filter((split) => MATRIX[metric][split] !== undefined);
}

/** Passo 3: formas de mostrar; a primeira é a sugestão. */
export function cardViews(metric: CardMetric, splitBy: CardSplit): readonly CardView[] {
  return MATRIX[metric][splitBy] ?? [];
}

/** Tamanhos oferecidos conforme a forma de mostrar. */
export function cardViewSizes(view: CardView): readonly CardSize[] {
  return view === "number" || view === "ratio" || view === "band" ? PM : MG;
}

/** Recorte por pessoa é só do gestor: o servidor confere o papel além da combinação. */
export function cardNeedsTeamAccess(config: Pick<CardConfig, "splitBy">): boolean {
  return config.splitBy === "member";
}

/**
 * O cartão só existe para quem vê a equipe: cartões de equipe e o criado pelo cliente com divisão
 * por pessoa. Os `member_*` ficam de fora: a própria ficha é de qualquer um (ver a nota em `DEFS`).
 */
export function widgetNeedsTeamAccess(widgetId: WidgetId, config?: Pick<CardConfig, "splitBy">): boolean {
  if (WIDGET_CATALOG[widgetId].audience === "team") return true;
  return widgetId === CUSTOM_CARD_ID && config !== undefined && cardNeedsTeamAccess(config);
}

export const MAX_FIELD_KEY_LENGTH = 64;
const CARD_CONFIG_KEYS: readonly string[] = ["metric", "splitBy", "period", "view", "fieldKey"];

export function isValidCardConfig(value: unknown): value is CardConfig {
  if (typeof value !== "object" || value === null) return false;
  if (!Object.keys(value).every((key) => CARD_CONFIG_KEYS.includes(key))) return false;
  const { metric, splitBy, period, view, fieldKey } = value as Record<string, unknown>;
  if (!includes(CARD_METRICS, metric) || !includes(CARD_SPLITS, splitBy)) return false;
  if (!includes(CARD_PERIODS, period) || !includes(CARD_VIEWS, view)) return false;
  if (splitBy === "custom_field") {
    if (typeof fieldKey !== "string" || fieldKey.trim() === "" || fieldKey.length > MAX_FIELD_KEY_LENGTH) return false;
  } else if (fieldKey !== undefined) {
    return false;
  }
  return cardViews(metric, splitBy).includes(view);
}

// ── Modelos por ramo e papel ────────────────────────────────────────────────

export const TEMPLATE_SEGMENTS = ["imobiliaria", "clinica", "hotelaria", "servicos", "loja", "educacao"] as const;
export const TEMPLATE_ROLES = ["gestor", "atendente"] as const;
export const REPORT_PAGE_KEYS = ["overview", "team", "service", "sources", "units"] as const;

export type TemplateSegment = (typeof TEMPLATE_SEGMENTS)[number];
export type TemplateRole = (typeof TEMPLATE_ROLES)[number];
export type ReportPageKey = (typeof REPORT_PAGE_KEYS)[number];

export interface TemplateItem {
  widgetId: WidgetId;
  size: CardSize;
}

export interface LayoutTemplate {
  painel: readonly TemplateItem[];
  relatorios: Record<ReportPageKey, readonly TemplateItem[]>;
}

/** Ramo do cadastro (`onboardingTemplates.SegmentKey`) para o modelo. Hotelaria ainda não é ramo do cadastro. */
export function templateSegmentFor(segment: string | null | undefined): TemplateSegment {
  if (segment === "imobiliaria" || segment === "hotelaria" || segment === "educacao") return segment;
  if (segment === "saude" || segment === "clinica") return "clinica";
  if (segment === "ecommerce" || segment === "loja") return "loja";
  return "servicos";
}

const item = (widgetId: WidgetId, size: CardSize = DEFS[widgetId].defaultSize): TemplateItem => ({ widgetId, size });

/** Os dois primeiros blocos, os quatro números e o movimento: iguais em todo ramo. */
const OVERVIEW_HEAD: TemplateItem[] = [
  item("what_changed"),
  item("lead_outcome"),
  item("new_leads"),
  item("sales"),
  item("sales_value"),
  item("response_time"),
  item("daily_movement"),
];
const overview = (...ids: WidgetId[]) => [...OVERVIEW_HEAD, ...ids.map((id) => item(id))];

const OVERVIEW: Record<TemplateSegment, TemplateItem[]> = {
  imobiliaria: overview("sales_by_member", "by_custom_field", "waiting_time", "loss_reasons", "funnel_now"),
  clinica: overview("sales_by_member", "by_custom_field", "attendance", "waiting_time", "loss_reasons", "funnel_now"),
  // Depois do modelo, os blocos que a Central atual mostra e o modelo geral não tem.
  hotelaria: overview(
    "unit_sales",
    "sales_by_member",
    "by_custom_field",
    "waiting_time",
    "loss_reasons",
    "funnel_now",
    "conversations",
    "avg_sale_value",
    "ai_only",
    "ai_help_requests",
    "open_conversations",
    "daily_sales_value",
    "contact_kinds"
  ),
  servicos: overview("by_custom_field", "sales_by_member", "waiting_time", "loss_reasons", "funnel_now"),
  loja: overview("leads_by_source", "peak_hours", "sales_by_member", "waiting_time", "loss_reasons"),
  educacao: overview("by_custom_field", "leads_by_source", "sales_by_member", "waiting_time", "loss_reasons", "funnel_now"),
};

const TEAM_PAGE: TemplateItem[] = [
  item("team_received_closed"),
  item("team_response_time"),
  item("sales_by_member"),
  item("lost_by_member"),
  item("service_by_member"),
];
const SERVICE_PAGE: TemplateItem[] = [
  item("waiting_time"),
  item("ai_team_split"),
  item("ai_help_requests"),
  item("peak_hours"),
  item("off_hours"),
  item("by_number"),
  item("by_department"),
  item("tasks_period"),
];
const SOURCES_PAGE: TemplateItem[] = [
  item("leads_by_source", "G"),
  item("source_performance"),
  item("ad_spend"),
  item("loss_reasons"),
  item("cost_per_sale"),
  item("ad_return"),
];
const UNITS_PAGE: TemplateItem[] = [item("unit_sales", "G"), item("unit_performance")];

const MANAGER_PANEL: TemplateItem[] = [
  item("day_summary"),
  item("today_so_far"),
  item("needs_you"),
  item("agenda_today"),
  item("tasks_mine"),
  item("agenda_upcoming"),
  // Linha inteira: os M acima fecham pares, com ou sem Agenda e catálogo.
  item("funnel_now", "G"),
  item("catalog_sales"),
  item("team_now"),
  item("tasks_team"),
  item("team_response_time"),
  item("team_received_closed"),
  item("tasks_period"),
];
const SELF_PANEL: TemplateItem[] = [
  item("my_day_summary"),
  item("my_waiting"),
  item("agenda_today"),
  item("my_also_pending"),
  item("tasks_mine"),
  item("agenda_upcoming"),
  item("my_leads_by_stage"),
  item("my_month"),
];

/** Atendente vê o mesmo modelo sem os cartões que comparam pessoas. */
const withoutTeam = (items: readonly TemplateItem[]) => items.filter((i) => WIDGET_CATALOG[i.widgetId].audience !== "team");

function template(segment: TemplateSegment, role: TemplateRole): LayoutTemplate {
  const relatorios: LayoutTemplate["relatorios"] = {
    overview: OVERVIEW[segment],
    team: TEAM_PAGE,
    service: SERVICE_PAGE,
    sources: SOURCES_PAGE,
    units: UNITS_PAGE,
  };
  if (role === "gestor") return { painel: MANAGER_PANEL, relatorios };
  return {
    painel: SELF_PANEL,
    relatorios: {
      overview: withoutTeam(relatorios.overview),
      team: withoutTeam(relatorios.team),
      service: withoutTeam(relatorios.service),
      sources: withoutTeam(relatorios.sources),
      units: withoutTeam(relatorios.units),
    },
  };
}

/**
 * Modelo de partida de cada ramo e papel. Quem resolve a página ainda pula o cartão cujo `requires`
 * a conta não atende (módulo desligado, sem IA, poucas pessoas, sem dado).
 */
export const LAYOUT_TEMPLATES = Object.fromEntries(
  TEMPLATE_SEGMENTS.map((segment) => [
    segment,
    { gestor: template(segment, "gestor"), atendente: template(segment, "atendente") },
  ])
) as Record<TemplateSegment, Record<TemplateRole, LayoutTemplate>>;
