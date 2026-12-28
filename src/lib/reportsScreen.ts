/** Decisões puras da tela de Relatórios: qual tela abrir, que cartões cabem na conta e o nome das páginas. */
import { t } from "@lingui/core/macro";
import { ConvexError } from "convex/values";
import type { ReportsAccessResult } from "@/hooks/useReportsAccess";
import type { OrgModules } from "@/hooks/useOrgModules";
import {
  isWidgetId,
  REPORT_PAGE_KEYS,
  WIDGET_CATALOG,
  widgetNeedsTeamAccess,
  type CardConfig,
  type CardPermission,
  type CardSize,
  type ReportPageKey,
  type WidgetId,
} from "../../convex/lib/widgetCatalog";
import type { PermissionCategory } from "../../convex/lib/permissions";

/**
 * `current` = a tela de antes, exatamente como é. `not_yet` e `loading` = a tela de antes é de hotelaria e a conta não
 * é (`hotelReports: false`), então ela não aparece enquanto a nova não está ligada.
 */
export type ReportsScreen = "current" | "new" | "invite" | "plan" | "forbidden" | "unavailable" | "not_yet" | "loading";

/** Ponto único da decisão. Carregando (`undefined`), erro (`null`) e interruptor desligado ficam na tela de antes. */
export function reportsScreen(access: ReportsAccessResult | null | undefined, hotelReports = true): ReportsScreen {
  if (!access?.enabled) {
    if (hotelReports) return "current";
    return access === undefined ? "loading" : "not_yet";
  }
  if (access.access === "none") return "forbidden";
  switch (access.reports) {
    case "on":
      return "new";
    case "can_enable":
      return "invite";
    case "needs_plan":
      return "plan";
    default:
      return "unavailable";
  }
}

// eslint-disable-next-line lingui/no-unlocalized-strings -- comparadas com o erro do servidor, nunca exibidas
const FORBIDDEN = ["Permissão insuficiente", "Você não tem acesso aos relatórios.", "Só a gestão pode ver a equipe.", "Você só pode ver a sua própria ficha."];

/** O servidor recusou por permissão? Em produção só `ConvexError` chega com a frase; `Error` comum vem sem ela. */
export function isPermissionError(error: unknown): boolean {
  if (error instanceof ConvexError) return FORBIDDEN.includes(error.data as string);
  return error instanceof Error && FORBIDDEN.some((text) => error.message.includes(text));
}

/**
 * Item de menu: com o interruptor desligado vale o módulo, como antes, menos para quem não é de hotelaria
 * (`hotelReports: false`); ligado, vale o que o servidor disse.
 */
export function reportsNavVisible(
  access: ReportsAccessResult | null | undefined,
  moduleOn: boolean,
  hotelReports = true,
): boolean {
  if (!access?.enabled) return moduleOn && hotelReports;
  return access.reports !== "hidden";
}

// ── Cartões que cabem na conta ──────────────────────────────────────────────

/** O que a conta tem, para o `requires` do catálogo. */
export interface AccountFacts {
  modules: Pick<OrgModules, "units" | "departments" | "attribution" | "scheduling" | "catalog">;
  ai: boolean;
  members: number;
  sources: number;
  numbers: number;
  /** Há campo de seleção no lead. */
  selectField: boolean;
  /** Extensão Loja do catálogo; ausente = desligada. */
  shop?: boolean;
  /** Permissões de quem olha; ausente = não esconde (o servidor é a barreira). */
  can?: (category: PermissionCategory, level: string) => boolean;
}

/** Loja ligada nesta conta? A regra de `shopExtensionOn` do servidor; só vale com o módulo do catálogo ligado. */
export function shopOn(settings: { catalog?: { extensions?: { shop?: boolean }; released?: boolean } } | undefined): boolean {
  return settings?.catalog?.extensions?.shop ?? settings?.catalog?.released !== true;
}

function hasCardPermission(permission: CardPermission, can: AccountFacts["can"]): boolean {
  const [category, level] = permission.split(":") as [PermissionCategory, string];
  return can === undefined || can(category, level);
}

/**
 * O cartão faz sentido nesta conta? `needsValue` e `adSpend` não escondem: dependem do período, e o
 * cartão vira convite para anotar.
 */
export type MissingRequirement = "goal" | "units" | "departments" | "attribution" | "scheduling" | "catalog" | "shop" | "own_permission" | "ai" | "members" | "sources" | "numbers" | "custom_field";

/** O primeiro que falta à conta para o cartão; `null` = nada falta. */
export function missingRequirement(widgetId: WidgetId, facts: AccountFacts): MissingRequirement | null {
  const needs = WIDGET_CATALOG[widgetId].requires;
  if (!needs) return null;
  if (needs.goal) return "goal";
  if (needs.module && !facts.modules[needs.module]) return needs.module;
  if (needs.shop && !facts.shop) return "shop";
  if (needs.permission && !hasCardPermission(needs.permission, facts.can)) return "own_permission";
  if (needs.ai && !facts.ai) return "ai";
  if (needs.minMembers && facts.members < needs.minMembers) return "members";
  // Com Origem e investimento ligado, a origem vem da atribuição, não do cadastro de origens.
  if (needs.minSources && facts.sources < needs.minSources && !facts.modules.attribution) return "sources";
  if (needs.minNumbers && facts.numbers < needs.minNumbers) return "numbers";
  if (needs.customField && !facts.selectField) return "custom_field";
  return null;
}

export function meetsRequirements(widgetId: WidgetId, facts: AccountFacts): boolean {
  return missingRequirement(widgetId, facts) === null;
}

export interface LayoutPageItem {
  key?: string;
  widgetId: string;
  size: CardSize;
  hidden?: boolean;
  config?: unknown;
}

/** Os itens que vão mesmo para a tela, na ordem do layout. `has` diz se esta versão tem o cartão. */
export function shownItems<T extends LayoutPageItem>(
  items: readonly T[],
  facts: AccountFacts,
  { canSeeTeam, has }: { canSeeTeam: boolean; has: (widgetId: string) => boolean }
): T[] {
  return items.filter((item) => {
    if (item.hidden || !isWidgetId(item.widgetId) || !has(item.widgetId)) return false;
    if (!canSeeTeam && widgetNeedsTeamAccess(item.widgetId, item.config as CardConfig | undefined)) return false;
    return meetsRequirements(item.widgetId, facts);
  });
}

// ── Páginas ─────────────────────────────────────────────────────────────────

/** Endereço da visão geral na URL (o servidor a devolve sem `pageKey`). */
export const OVERVIEW_PAGE = "overview";

export interface LayoutPage {
  pageKey?: string;
  kind: "builtin" | "org" | "member";
  title?: string;
}

export const pageId = (page: Pick<LayoutPage, "pageKey">): string => page.pageKey ?? OVERVIEW_PAGE;

export function pageTitle(page: LayoutPage): string {
  if (page.title) return page.title;
  const key = pageId(page);
  const titles: Record<ReportPageKey, string> = {
    overview: t`Visão geral`,
    team: t`Equipe`,
    service: t`Atendimento`,
    sources: t`Origem e anúncios`,
    units: t`Unidades`,
  };
  return (REPORT_PAGE_KEYS as readonly string[]).includes(key) ? titles[key as ReportPageKey] : t`Página sem nome`;
}

/** Abas da tela de antes (`?aba=`): link salvo continua abrindo o lugar certo. */
const OLD_TABS: Record<string, ReportPageKey> = {
  geral: "overview",
  hoteis: "units",
  marketing: "sources",
  atendimento: "service",
};

/** A página pedida na URL; `null` = nenhuma, ou a de antes que virou a visão geral. */
export function requestedPage(params: URLSearchParams): string | null {
  const page = params.get("pagina");
  if (page) return page;
  return OLD_TABS[params.get("aba") ?? ""] ?? null;
}
