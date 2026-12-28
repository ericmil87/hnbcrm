/**
 * O rascunho do modo Personalizar: listas de cartões que só vão para o servidor no Salvar. Puro.
 *
 * O rascunho guarda TODOS os itens que `dashboardLayouts.get` entregou, inclusive os que a tela não desenha
 * (cartão de uma versão mais nova, cartão que não se aplica à conta): omitir um item no envio o apaga.
 */
import {
  MAX_STORED_ITEMS,
  templateItems,
  type DashboardSurface,
  type LayoutItem,
  type LayoutItemConfig,
} from "../../convex/lib/dashboardLayout";
import {
  CARD_VIEWS,
  cardViewSizes,
  CUSTOM_CARD_ID,
  isWidgetId,
  MAX_CARDS_PER_PAGE,
  TEMPLATE_SEGMENTS,
  WIDGET_CATALOG,
  WIDGET_IDS,
  type CardGroup,
  type CardSize,
  type CardView,
  type TemplateRole,
  type TemplateSegment,
  type WidgetId,
} from "../../convex/lib/widgetCatalog";
import { stableStringify } from "./queryKey";

export type { DashboardSurface, LayoutItem, LayoutItemConfig };

type Items = readonly LayoutItem[];

/** O que um cartão lê: depende do id e, no cartão criado, da configuração de cada um. */
export const cardIdentity = (item: { key?: string; widgetId: string }): string => (item.widgetId === CUSTOM_CARD_ID && item.key ? item.key : item.widgetId);

/** Leva o cartão para o lugar do outro. */
export function moveTo(items: Items, key: string, overKey: string): LayoutItem[] {
  const from = items.findIndex((i) => i.key === key);
  const to = items.findIndex((i) => i.key === overKey);
  const next = [...items];
  if (from < 0 || to < 0 || from === to) return next;
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Sobe ou desce uma posição entre os cartões à vista (`shown`), pulando os que a tela não desenha. */
export function moveStep(items: Items, shown: Items, key: string, step: 1 | -1): LayoutItem[] {
  const neighbor = shown[shown.findIndex((i) => i.key === key) + step];
  return neighbor && shown.some((i) => i.key === key) ? moveTo(items, key, neighbor.key) : [...items];
}

export function setHidden(items: Items, key: string, hidden: boolean): LayoutItem[] {
  return items.map((item) => {
    if (item.key !== key) return item;
    const { hidden: _hidden, ...rest } = item;
    return hidden ? { ...rest, hidden: true } : rest;
  });
}

const isCardView = (view: string): view is CardView => (CARD_VIEWS as readonly string[]).includes(view);
const viewSizes = (view: string): readonly CardSize[] => (isCardView(view) ? cardViewSizes(view) : WIDGET_CATALOG[CUSTOM_CARD_ID].sizes);

/** Tamanhos que servem ao cartão; no criado em 3 passos dependem da forma de mostrar. */
export function sizesOf({ widgetId, config }: Pick<LayoutItem, "widgetId" | "config">): readonly CardSize[] {
  if (widgetId === CUSTOM_CARD_ID && config) return viewSizes(config.view);
  return isWidgetId(widgetId) ? WIDGET_CATALOG[widgetId].sizes : [];
}

/** Tamanho que não serve ao cartão é ignorado. */
export function setSize(items: Items, key: string, size: CardSize): LayoutItem[] {
  return items.map((item) => (item.key === key && sizesOf(item).includes(size) ? { ...item, size } : item));
}

/** Por que não cabe mais um cartão à vista. `adding` = item novo, e não um escondido que volta. */
export function pageFull(items: Items, adding: boolean): "visible" | "stored" | null {
  if (items.filter((i) => !i.hidden).length >= MAX_CARDS_PER_PAGE) return "visible";
  return adding && items.length >= MAX_STORED_ITEMS ? "stored" : null;
}

/** Cartão novo no fim da página, no tamanho padrão. Quem chama confere `pageFull` antes. */
export function addCard(items: Items, widgetId: WidgetId): { items: LayoutItem[]; key: string } {
  const used = new Set(items.map((i) => i.key));
  let key: string = widgetId;
  for (let n = 2; used.has(key); n++) key = `${widgetId}~${n}`;
  return { key, items: [...items, { key, widgetId, size: WIDGET_CATALOG[widgetId].defaultSize }] };
}

/** O cartão criado em 3 passos e a chave dele, que não se repete entre páginas nem entre pessoas. */
export interface CreatedCard {
  key: string;
  config: LayoutItemConfig;
}

/**
 * Chave sorteada, e não `custom_card~2`: a pessoa pode não ter recebido um cartão criado que está no documento (por
 * pessoa, para quem não vê a equipe), e repetir a chave dele o apagaria ao salvar.
 */
export const newCardKey = (): string => `c_${Math.random().toString(36).slice(2, 12)}`;

/** Põe o cartão criado no fim da página ou, se a chave já está nela, troca as escolhas no lugar. */
export function putCreatedCard(items: Items, { key, config }: CreatedCard): LayoutItem[] {
  const sizes = viewSizes(config.view);
  const fit = (size: CardSize) => (sizes.includes(size) ? size : sizes[0]);
  if (items.some((i) => i.key === key)) return items.map((i) => (i.key === key ? { ...i, config, size: fit(i.size) } : i));
  return [...items, { key, widgetId: CUSTOM_CARD_ID, size: sizes[0], config }];
}

export const removeCard = (items: Items, key: string): LayoutItem[] => items.filter((i) => i.key !== key);

/** Os cartões do modelo no lugar dos atuais. O cartão criado pela pessoa fica guardado, escondido, no fim. */
export function applyTemplate(items: Items, template: Items): LayoutItem[] {
  const kept = items.flatMap((item): LayoutItem[] => {
    if (!isWidgetId(item.widgetId)) return [item];
    return item.widgetId === CUSTOM_CARD_ID ? [{ ...item, hidden: true }] : [];
  });
  return [...template, ...kept];
}

const signature = (items: Items) =>
  stableStringify(items.map((i) => ({ key: i.key, widgetId: i.widgetId, size: i.size, hidden: !!i.hidden, config: i.config ?? null })));

export const sameLayout = (a: Items, b: Items): boolean => signature(a) === signature(b);

// ── Modelos por ramo ────────────────────────────────────────────────────────

export interface TemplateChoice {
  segment: TemplateSegment;
  items: LayoutItem[];
}

/** Os modelos que mudam esta página. Vazio quando todos os ramos têm os mesmos cartões nela: não há o que escolher. */
export function templateChoices(page: { surface: DashboardSurface; pageKey?: string; role: TemplateRole }): TemplateChoice[] {
  const seen = new Set<string>();
  const choices = TEMPLATE_SEGMENTS.flatMap((segment) => {
    const items = templateItems({ ...page, industry: segment });
    const key = signature(items);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ segment, items }];
  });
  return choices.length > 1 ? choices : [];
}

/** O que distingue o modelo: os cartões que não estão em todos os outros. */
export function templateHighlights(choice: TemplateChoice, all: readonly TemplateChoice[]): WidgetId[] {
  return choice.items.flatMap(({ widgetId }) =>
    isWidgetId(widgetId) && !all.every((c) => c.items.some((i) => i.widgetId === widgetId)) ? [widgetId] : []
  );
}

// ── Galeria ─────────────────────────────────────────────────────────────────

export const GALLERY_GROUPS = ["today", "summary", "result", "service", "team", "source", "custom", "units"] as const satisfies readonly CardGroup[];
export type GalleryGroupId = (typeof GALLERY_GROUPS)[number];

export interface GalleryCard {
  widgetId: WidgetId;
  /** `hidden` = está na página, escondido: a galeria o mostra de novo no lugar dele. */
  state: "absent" | "hidden" | "present";
  /** O item da página, quando há. */
  key?: string;
}

export interface GalleryGroup {
  group: GalleryGroupId;
  cards: GalleryCard[];
}

/** Os cartões prontos que esta tela aceita e `offers` libera, por pergunta. O cartão criado em 3 passos não entra. */
export function galleryGroups(items: Items, surface: DashboardSurface, offers: (widgetId: WidgetId) => boolean): GalleryGroup[] {
  const cardOf = (widgetId: WidgetId): GalleryCard => {
    const found = items.filter((i) => i.widgetId === widgetId);
    const item = found.find((i) => !i.hidden) ?? found[0];
    return item ? { widgetId, key: item.key, state: item.hidden ? "hidden" : "present" } : { widgetId, state: "absent" };
  };
  return GALLERY_GROUPS.map((group) => ({
    group,
    cards: WIDGET_IDS.filter((id) => {
      const def = WIDGET_CATALOG[id];
      return def.group === group && id !== CUSTOM_CARD_ID && def.surfaces.includes(surface) && offers(id);
    }).map(cardOf),
  })).filter((g) => g.cards.length > 0);
}
