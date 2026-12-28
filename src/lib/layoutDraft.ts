/**
 * O rascunho do modo Personalizar: listas de cartões que só vão para o servidor no Salvar. Puro.
 *
 * O rascunho guarda TODOS os itens que `dashboardLayouts.get` entregou, inclusive os que a tela não desenha
 * (cartão de uma versão mais nova, cartão que não se aplica à conta): omitir um item no envio o apaga.
 */
import type { MissingRequirement } from "./reportsScreen";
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

/**
 * Sobe ou desce uma posição entre os cartões à vista (`shown`). Troca com o vizinho, e os que a tela não desenha
 * ficam onde estão: subir depois de descer devolve a ordem de antes, sem pedir para descartar mudança nenhuma.
 */
export function moveStep(items: Items, shown: Items, key: string, step: 1 | -1): LayoutItem[] {
  const at = shown.findIndex((i) => i.key === key);
  const neighbor = at < 0 ? undefined : shown[at + step];
  const next = [...items];
  const from = items.findIndex((i) => i.key === key);
  const to = items.findIndex((i) => i.key === neighbor?.key);
  if (from >= 0 && to >= 0) [next[from], next[to]] = [items[to], items[from]];
  return next;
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

/** Cartão que se perderia de vez fora do layout: o criado (leva a configuração) e o que esta versão não conhece. */
const irreplaceable = (item: LayoutItem) => item.widgetId === CUSTOM_CARD_ID || !isWidgetId(item.widgetId);
const sameCard = (a: LayoutItem) => (b: LayoutItem) => a.key === b.key && a.widgetId === b.widgetId;

/** O rascunho com o que ele não tem de `saved` e se perderia ao substituí-lo, escondido, no fim. */
export function keepIrreplaceable(items: Items, saved: Items): LayoutItem[] {
  const missing = saved.filter((item) => irreplaceable(item) && !items.some(sameCard(item)));
  return [...items, ...missing.map((item) => ({ ...item, hidden: true }))];
}

/**
 * Os cartões de uma página (`from`) no lugar dos de outra já salva (`saved`), sem perder os que só ela tem. O
 * desconhecido só vai para onde já existia: o servidor recusa o que ele não reconhece como gravado ali.
 */
export function copyLayout(from: Items, saved: Items): LayoutItem[] {
  const taken = new Set([...from, ...saved].map((i) => i.key));
  const copied = from.flatMap((item): LayoutItem[] => {
    if (!isWidgetId(item.widgetId)) return saved.some(sameCard(item)) ? [item] : [];
    // Mesma chave e outro cartão criado: os dois ficam, e o copiado ganha chave própria.
    const clash = saved.find((s) => s.key === item.key && irreplaceable(s));
    if (!clash || (sameCard(item)(clash) && stableStringify(item.config ?? null) === stableStringify(clash.config ?? null))) return [item];
    let key = item.key;
    for (let n = 2; taken.has(key); n++) key = `${item.key}~${n}`;
    taken.add(key);
    return [{ ...item, key }];
  });
  return keepIrreplaceable(copied, saved);
}

const signature = (items: Items) =>
  stableStringify(items.map((i) => ({ key: i.key, widgetId: i.widgetId, size: i.size, hidden: !!i.hidden, config: i.config ?? null })));

export const sameLayout = (a: Items, b: Items): boolean => signature(a) === signature(b);

// ── Modelos por ramo ────────────────────────────────────────────────────────

export interface TemplateChoice {
  segment: TemplateSegment;
  items: LayoutItem[];
  /** Os que se aplicam a esta conta e pessoa: só eles servem para descrever e comparar o modelo. */
  shown: LayoutItem[];
}

/**
 * Os modelos que mudam esta página. Vazio quando todos os ramos têm os mesmos cartões nela: não há o que escolher.
 * Modelos que para esta pessoa mostram o mesmo viram um só, com o nome do ramo da conta (`own`) quando ele está entre eles.
 */
export function templateChoices(
  page: { surface: DashboardSurface; pageKey?: string; role: TemplateRole },
  { own, applies = () => true }: { own?: TemplateSegment; applies?: (item: LayoutItem) => boolean } = {}
): TemplateChoice[] {
  const bySignature = new Map<string, TemplateChoice>();
  for (const segment of TEMPLATE_SEGMENTS) {
    const items = templateItems({ ...page, industry: segment });
    const shown = items.filter(applies);
    const key = signature(shown);
    if (!bySignature.has(key) || segment === own) bySignature.set(key, { segment, items, shown });
  }
  const choices = [...bySignature.values()];
  return choices.length > 1 ? choices : [];
}

/** O modelo que está no rascunho, sem ajustes, comparando só o que a pessoa vê. */
export function templateInUse(choices: readonly TemplateChoice[], draft: Items, applies: (item: LayoutItem) => boolean): TemplateSegment | null {
  const now = draft.filter(applies);
  return choices.find((c) => sameLayout(applyTemplate(draft, c.items).filter(applies), now))?.segment ?? null;
}

const idsOf = (choice: TemplateChoice): WidgetId[] => choice.shown.flatMap(({ widgetId }) => (isWidgetId(widgetId) ? [widgetId] : []));

/** O que distingue o modelo: os cartões que não estão em todos os outros ou, se só a ordem muda, os do ponto em que ela muda. */
export function templateHighlights(choice: TemplateChoice, all: readonly TemplateChoice[]): WidgetId[] {
  const ids = idsOf(choice);
  const twin = all.map(idsOf).find((other, i) => all[i] !== choice && other.length === ids.length && ids.every((id) => other.includes(id)));
  if (twin) return ids.slice(ids.findIndex((id, i) => id !== twin[i]));
  return ids.filter((id) => !all.every((c) => idsOf(c).includes(id)));
}

// ── Galeria ─────────────────────────────────────────────────────────────────

export const GALLERY_GROUPS = ["today", "summary", "result", "service", "team", "tasks", "source", "custom", "units"] as const satisfies readonly CardGroup[];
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

/** Por que a galeria não oferece um cartão: o que falta na conta, o módulo Relatórios ou o acesso de quem vai ver. */
export type GalleryBlock = MissingRequirement | "reports_off" | "team_only" | "permission";

/** O catálogo depende de liberação: quem não o tem não fica sabendo dele pela galeria. */
export type ListedBlock = Exclude<GalleryBlock, "catalog" | "shop">;

export interface BlockedCard {
  widgetId: WidgetId;
  reason: ListedBlock;
}

/** Os cartões desta tela que ficaram de fora da galeria, com o motivo. `reasonOf` = `null` não lista; os do catálogo nunca. */
export function blockedCards(surface: DashboardSurface, reasonOf: (widgetId: WidgetId) => GalleryBlock | null): BlockedCard[] {
  return GALLERY_GROUPS.flatMap((group) =>
    WIDGET_IDS.flatMap((widgetId) => {
      const def = WIDGET_CATALOG[widgetId];
      if (def.group !== group || widgetId === CUSTOM_CARD_ID || !def.surfaces.includes(surface) || def.requires?.module === "catalog") return [];
      const reason = reasonOf(widgetId);
      return reason === null || reason === "catalog" || reason === "shop" ? [] : [{ widgetId, reason }];
    })
  );
}
