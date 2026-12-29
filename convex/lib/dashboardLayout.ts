/**
 * Layouts do Painel e de Relatórios (`dashboardLayouts`): ordem de resolução, o que cada pessoa recebe
 * para desenhar e o que pode ser salvo.
 *
 * PURO e sem import de servidor: o front pode importar direto (como `widgetCatalog.ts`).
 *
 * Regra que sustenta o resto: item JÁ SALVO que quem salva NÃO recebeu para desenhar (cartão desconhecido, cartão
 * de equipe para quem não vê a equipe, cartão criado com o módulo Relatórios desligado) nunca é apagado
 * pela ausência no envio; `validateLayoutItems` o recoloca. Ver docs/architecture/dashboard.md.
 */
import {
  CUSTOM_CARD_ID,
  LAYOUT_TEMPLATES,
  MAX_CARDS_PER_PAGE,
  MAX_FIELD_KEY_LENGTH,
  REPORT_PAGE_KEYS,
  WIDGET_CATALOG,
  isAllowedSize,
  isValidCardConfig,
  isWidgetId,
  templateSegmentFor,
  widgetNeedsTeamAccess,
  type CardConfig,
  type CardSize,
  type ReportPageKey,
  type TemplateRole,
} from "./widgetCatalog";

export type DashboardSurface = "painel" | "relatorios";
export type LayoutSource = "member" | "org" | "template";

export interface LayoutItemConfig {
  metric: string;
  splitBy?: string;
  period: string;
  view: string;
  fieldKey?: string;
  title?: string;
}

export interface LayoutItem {
  key: string;
  widgetId: string;
  size: CardSize;
  hidden?: boolean;
  config?: LayoutItemConfig;
}

/** O que quem pede pode ver. */
export interface LayoutAccess {
  canSeeTeam: boolean;
  reportsModuleOn: boolean;
}

export const LAYOUT_SCHEMA_VERSION = 1;
/** Teto do documento: visíveis (até `MAX_CARDS_PER_PAGE`), ocultos e preservados. */
export const MAX_STORED_ITEMS = MAX_CARDS_PER_PAGE * 2;
export const MAX_PAGE_TITLE = 30;
export const MAX_CARD_TITLE = 60;
export const MAX_ITEM_ID = 64;
export const MAX_BASE_TEMPLATE = 60;
/** Páginas "só eu" por pessoa. Não gastam a cota da conta (`MAX_PAGES_PER_ORG`). */
export const MAX_PERSONAL_PAGES = 5;

/** A página padrão de Relatórios é a "Visão geral": no documento ela é `pageKey` ausente. */
export function normalizePageKey(pageKey: string | undefined): string | undefined {
  return pageKey === "overview" ? undefined : pageKey;
}

export function isBuiltinPageKey(pageKey: string | undefined): boolean {
  return pageKey === undefined || (REPORT_PAGE_KEYS as readonly string[]).includes(pageKey);
}

/** Modelo do ramo para o papel. Página própria não tem modelo (lista vazia). */
export function templateItems(args: {
  industry: string | null | undefined;
  role: TemplateRole;
  surface: DashboardSurface;
  pageKey?: string;
}): LayoutItem[] {
  const template = LAYOUT_TEMPLATES[templateSegmentFor(args.industry)][args.role];
  if (!isBuiltinPageKey(args.pageKey)) return [];
  const items =
    args.surface === "painel" ? template.painel : template.relatorios[(args.pageKey ?? "overview") as ReportPageKey];
  // Nos modelos cada cartão aparece uma vez: o id serve de chave estável.
  return items.map(({ widgetId, size }) => ({ key: widgetId, widgetId, size }));
}

/**
 * Pessoa, senão conta, senão modelo do ramo (ramo desconhecido cai no modelo padrão). No Painel, `org` é o
 * padrão do PAPEL da pessoa. Com `access`, um layout (pessoal ou da conta) que tem itens mas nenhum que a
 * pessoa possa ver cede ao próximo (tela vazia não é padrão): acontece com quem era gestor e virou
 * atendente. O documento não é tocado; se o acesso voltar, o layout volta.
 */
export function resolveLayout(args: {
  personal?: { items: LayoutItem[] } | null;
  org?: { items: LayoutItem[] } | null;
  industry: string | null | undefined;
  role: TemplateRole;
  surface: DashboardSurface;
  pageKey?: string;
  access?: LayoutAccess;
}): { items: LayoutItem[]; source: LayoutSource } {
  const { personal, org, access } = args;
  const template = templateItems(args);
  const blank = (items: LayoutItem[]) =>
    access !== undefined && items.length > 0 && !items.some((item) => isRenderableItem(item, access));
  const usableOrg = org && !(blank(org.items) && template.length > 0) ? org : undefined;
  // Página própria não tem modelo: sem para onde ceder, o documento fica.
  if (personal && !(blank(personal.items) && (usableOrg || template.length > 0))) {
    return { items: personal.items, source: "member" };
  }
  if (usableOrg) return { items: usableOrg.items, source: "org" };
  return { items: template, source: "template" };
}

/** `splitBy` é opcional no documento; a validação e a tela trabalham com ele preenchido. */
function normalizeConfig(config: LayoutItemConfig): LayoutItemConfig {
  const title = config.title?.trim();
  return {
    metric: config.metric,
    splitBy: config.splitBy ?? "total",
    period: config.period,
    view: config.view,
    ...(config.fieldKey !== undefined ? { fieldKey: config.fieldKey } : {}),
    ...(title ? { title } : {}),
  };
}

function sameConfig(a: LayoutItemConfig, b: LayoutItemConfig): boolean {
  const x = normalizeConfig(a);
  const y = normalizeConfig(b);
  return (["metric", "splitBy", "period", "view", "fieldKey", "title"] as const).every((k) => x[k] === y[k]);
}

/** O título é do item, não da combinação: o catálogo recusa chave que não seja da regra. */
function isAllowedCombination(config: LayoutItemConfig): boolean {
  const { title: _title, ...rule } = config;
  return isValidCardConfig(rule);
}

/** Este item pode ser entregue para desenhar a quem tem este acesso? */
export function isRenderableItem(item: LayoutItem, access: LayoutAccess): boolean {
  if (!isWidgetId(item.widgetId)) return false;
  const config = item.config ? normalizeConfig(item.config) : undefined;
  if (!access.canSeeTeam && widgetNeedsTeamAccess(item.widgetId, config as CardConfig | undefined)) return false;
  if (item.widgetId !== CUSTOM_CARD_ID) return true;
  return access.reportsModuleOn && config !== undefined && isAllowedCombination(config);
}

/** Itens para a tela: só o que o acesso permite, com tamanho que o catálogo ainda aceita. */
export function renderableItems(items: LayoutItem[], access: LayoutAccess): LayoutItem[] {
  return items.filter((item) => isRenderableItem(item, access)).map((item) => {
    const def = WIDGET_CATALOG[item.widgetId as keyof typeof WIDGET_CATALOG];
    return {
      ...item,
      size: def.sizes.includes(item.size) ? item.size : def.defaultSize,
      ...(item.config ? { config: normalizeConfig(item.config) } : {}),
    };
  });
}

export type LayoutValidation = { ok: true; items: LayoutItem[] } | { ok: false; error: string };

const fail = (error: string): LayoutValidation => ({ ok: false, error });

/**
 * Confere o que o cliente mandou e devolve o que vai para o documento.
 *
 * - Item igual ao já salvo (mesma `key` e `widgetId`): o desconhecido fica como estava (só posição, tamanho
 *   e `hidden` vêm do envio); o cartão criado com a mesma configuração mantém a salva, sem exigir o módulo.
 * - Desconhecido NOVO é recusado: o servidor não sabe validar, e aceitá-lo encheria o documento de itens
 *   que ninguém consegue ver nem remover.
 * - Os `MAX_CARDS_PER_PAGE` contam só os visíveis; o documento inteiro vai até `MAX_STORED_ITEMS`.
 * - Item salvo que quem envia não recebeu para desenhar volta para a posição que tinha.
 */
export function validateLayoutItems(
  items: LayoutItem[],
  options: LayoutAccess & { surface: DashboardSurface; existingItems: LayoutItem[] }
): LayoutValidation {
  const { surface, existingItems, canSeeTeam, reportsModuleOn } = options;
  if (items.filter((item) => !item.hidden).length > MAX_CARDS_PER_PAGE) {
    return fail(`Cada página aceita até ${MAX_CARDS_PER_PAGE} cartões visíveis`);
  }
  const full = `Cada página guarda até ${MAX_STORED_ITEMS} cartões, contando os ocultos`;
  if (items.length > MAX_STORED_ITEMS) return fail(full);

  const existing = new Map(existingItems.map((item) => [item.key, item]));
  const used = new Set<string>();
  const out: LayoutItem[] = [];

  for (const input of items) {
    const { key, widgetId, size } = input;
    if (!key || key.length > MAX_ITEM_ID || !widgetId || widgetId.length > MAX_ITEM_ID) {
      return fail("Cartão com identificador inválido");
    }
    if (used.has(key)) return fail("Há cartões repetidos nesta página");
    used.add(key);

    const found = existing.get(key);
    const stored = found?.widgetId === widgetId ? found : undefined;
    const base: LayoutItem = { key, widgetId, size, ...(input.hidden ? { hidden: true } : {}) };

    if (!isWidgetId(widgetId)) {
      if (!stored) return fail("Cartão desconhecido. Atualize a página e tente de novo.");
      out.push(stored.config ? { ...base, config: stored.config } : base);
      continue;
    }

    const def = WIDGET_CATALOG[widgetId];
    if (!stored && !def.surfaces.includes(surface)) return fail("Cartão não disponível nesta tela");
    if (!isAllowedSize(widgetId, size)) return fail("Tamanho não permitido para este cartão");
    const config = input.config ? normalizeConfig(input.config) : undefined;
    if (!canSeeTeam && widgetNeedsTeamAccess(widgetId, config as CardConfig | undefined)) {
      return fail("Este cartão é só para quem vê a equipe");
    }

    if (widgetId !== CUSTOM_CARD_ID) {
      if (config) return fail("Este cartão não aceita configuração");
      out.push(base);
      continue;
    }

    if (!config) return fail("O cartão criado precisa de configuração");
    if (stored?.config && sameConfig(stored.config, config)) {
      out.push({ ...base, config: stored.config });
      continue;
    }
    if (!reportsModuleOn) return fail("Cartão criado exige o módulo Relatórios ligado");
    if ((config.fieldKey?.length ?? 0) > MAX_FIELD_KEY_LENGTH) return fail("Campo personalizado inválido");
    if ((config.title?.length ?? 0) > MAX_CARD_TITLE) {
      return fail(`O título do cartão aceita até ${MAX_CARD_TITLE} caracteres`);
    }
    if (!isAllowedCombination(config)) return fail("Combinação de cartão não permitida");
    out.push({ ...base, config });
  }

  // Preservados: em ordem de posição original, para cada um voltar perto de onde estava.
  existingItems.forEach((item, index) => {
    if (isRenderableItem(item, options)) return;
    if (out.some((o) => o.key === item.key && o.widgetId === item.widgetId)) return;
    let key = item.key;
    for (let n = 2; used.has(key); n++) key = `${item.key}~${n}`;
    used.add(key);
    out.splice(Math.min(index, out.length), 0, { ...item, key });
  });

  if (out.length > MAX_STORED_ITEMS) return fail(full);
  return { ok: true, items: out };
}
