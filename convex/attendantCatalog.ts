/**
 * Catálogo no atendente de IA 1 a 1: o lado de RUNTIME. `attendant.ts` só despacha.
 *
 *  1. `CatalogTurn`: um turno com o módulo ligado (pré-busca, ferramentas, trava de preço, fotos, pedido
 *     e registro). O MESMO objeto serve a produção e o simulador; o que grava fica atrás de `simulated`.
 *     Módulo desligado = `startCatalogTurn` devolve `null` sem ler nada e o atendente segue como sempre.
 *  2. Saída em balões (`openReplyParts`/`openDraftParts`): roda dentro das mutations de commit e de aprovação.
 *
 * A regra pura (marcadores, valores, soma) mora em `lib/catalogAi.ts`, `lib/catalogOrder.ts` e `lib/replyParts.ts`.
 * Este arquivo não importa de `attendant.ts` (ciclo).
 */
import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { createHandoffCore } from "./handoffs";
import schema, { catalogOrderStateValidator } from "./schema";
import { orgAiActive } from "./lib/agentSecurity";
import { projectToolResult, toolSpecByName, type AgentToolSpec } from "./lib/agentTools";
import {
  CATALOG_TOOL,
  catalogPromptBlock,
  catalogRetryHint,
  citedCodes,
  companyValues,
  createCatalogSession,
  findName,
  offerSignature,
  possibleItemValues,
  registerProducts,
  viewForModel,
  type CatalogAiProduct,
  type CatalogLabels,
  type CatalogPhoto,
  type CatalogRender,
  type CatalogSession,
  type CatalogUsage,
  type NamedCatalogItem,
  type ValuePositions,
  variantForModel,
  variantFromModel,
} from "./lib/catalogAi";
import { AVAILABILITY_ORDER } from "./lib/catalog";
import { aiCatalogViewer, listVisibleItems } from "./lib/catalogAccess";
import { ENOUGH_AVAILABLE, isExcluded, withoutDiscussed } from "./lib/catalogAlternatives";
import { attendantSelection, catalogToolSpec, categoriesAfterEmpty, loadToolCategories, parseSearchArgs, searchWithFallback, type CatalogSearchArgs, type ToolCategories } from "./lib/catalogAttendant";
import { renderReply } from "./lib/catalogFieldMarker";
import { loadFieldDefs } from "./lib/catalogFieldOps";
import type { FieldDef } from "./lib/catalogFieldValues";
import { boundedPage, catalogItemFiltersValidator, type CatalogItemFilters } from "./lib/catalogListFilter";
import { askWhichVariant, composeOrder, mergeOrder, offerOrigins, orderItemKey, ORDER_TOOL, parseOrderArgs, snapshotItems, type OrderLine } from "./lib/catalogOrder";
import {
  claimsOrderHandedOff,
  customerClosedOrder,
  customerHoldsOrder,
  onlyClosesOrder,
  ORDER_IN_DOUBT_HINT,
  ORDER_NOT_HANDED_OFF,
  ORDER_NOT_HANDED_OFF_HINT,
  serverJustAsked,
} from "./lib/catalogOrderClaim";
import { saveOrderCore, type OrderState } from "./lib/catalogOrderStore";
import {
  confirmedWrongValue,
  CONFIRMED_WRONG_VALUE,
  quotedValues,
  SAID_BY_CUSTOMER_HINT,
  saidByCustomer,
  wrongValueHint,
} from "./lib/catalogQuotedPrice";
import { askedAboutDoubt, askedToPass, orderTextIn, priceTextIn, replyLanguage, safeReply, withoutRepeatedTitle, type SafeText } from "./lib/catalogSafeReply";
import { detectProfile, recommendPromptBlock, RECOMMEND_TOOL, type Trait } from "./lib/catalogProfile";
import { asTrait, loadTraits } from "./lib/catalogProfileStore";
import { catalogSettingsOf } from "./lib/catalogSettings";
import { isSellable } from "./lib/catalogTypes";
import { aiBlockReason, effectiveRelation } from "./lib/contactRelation";
import { isAiPaused } from "./lib/conversationAiMode";
import type { AssistantMessage, ChatMessage, ChatToolCall } from "./lib/llm/types";
import { detectLeakedModelMarkup } from "./lib/llmOutputGuard";
import { withMessageSearch } from "./lib/messageSearch";
import { modulesOf } from "./lib/orgModules";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import { wrapUntrustedJsonText } from "./lib/promptEnvelope";
import { photoLine, replacePhotoLines, splitReply, type ReplyPhoto } from "./lib/replyParts";
import type { ClaimCatalog } from "./lib/schedClaimGuard";
import { customerTail } from "./lib/schedIntent";
import { foldForSearch } from "./lib/searchFold";
import { insertFileRow } from "./lib/storageUsage";
import { scheduleMessageTranslation } from "./lib/translationOps";

type OrderStatus = "open" | "sent";
type Notes = string[];
/** Os itens do pedido num texto só, para comparar sem olhar a ordem. */
const itemsOf = (order: OrderState) => order.items.map((item) => `${orderItemKey(item)}|${item.quantity}`).sort().join("\n");

// ── Módulo ligado? Contexto da run, prompt e ferramentas ────────────────────

/** Módulo `catalog` ligado: o que a organização configurou e o turno usa. */
export type CatalogRun = {
  /** Vocabulário de perfil (vazio = sem `recomendarProdutos`; sempre vazio sem a extensão Loja). */
  traits: Trait[];
  /** Extensão Loja: pedido, combinações e recomendação pelo perfil. */
  shop: boolean;
  labels: CatalogLabels;
  /** Campos do ramo ativos que a IA usa, na ordem da tela. */
  fields: FieldDef[];
  sharesQuantity: boolean;
  timeZone: string;
  /** `false` = este turno não envia foto. Posto por `startCatalogTurn`, que roda antes da montagem do prompt. */
  photos?: boolean;
};

/** Campo `catalog` do contexto da run. Módulo desligado = nenhum campo e nenhuma leitura. */
export async function catalogRunFields(ctx: QueryCtx, org: Doc<"organizations"> | null): Promise<{ catalog?: CatalogRun }> {
  if (!org || modulesOf(org).catalog !== true) return {};
  const settings = catalogSettingsOf(org);
  const shop = settings.extensions.shop;
  const defs = await loadFieldDefs(ctx, org._id);
  return {
    catalog: {
      traits: shop ? (await loadTraits(ctx, org._id)).map(asTrait) : [],
      shop,
      labels: settings.labels,
      fields: defs
        .filter((d) => d.archivedAt === undefined && d.aiVisible !== false)
        .map(({ key, label, type, options, unit, filterable, order }) => ({
          key, label, type, order,
          ...(options ? { options } : {}),
          ...(unit ? { unit } : {}),
          ...(filterable ? { filterable } : {}),
        })),
      sharesQuantity: settings.aiSharesQuantity,
      timeZone: org.settings.timezone,
    },
  };
}

export function catalogPromptBlocks(run: CatalogRun | undefined): string[] {
  if (!run) return [];
  const { labels, shop, fields, sharesQuantity, photos } = run;
  return [catalogPromptBlock({ labels, shop, fields: fields.length > 0, sharesQuantity, photos }), recommendPromptBlock(run.traits)];
}

/** No executor geral estas são desconhecidas: só `CatalogTurn` as executa. */
export const isCatalogTool = (name: string) => name === CATALOG_TOOL || name === ORDER_TOOL || name === RECOMMEND_TOOL;

/** A run oferece esta ferramenta do catálogo? As de pedido e recomendação são da extensão Loja; recomendar também exige vocabulário. */
function isOffered(name: string, run: CatalogRun | undefined): boolean {
  if (!run) return false;
  return name === CATALOG_TOOL || (run.shop && (name === ORDER_TOOL || (name === RECOMMEND_TOOL && run.traits.length > 0)));
}

/** Tira do registro as ferramentas do catálogo que esta run não tem; as que ficam ganham o nome do item e os filtros da organização. */
export function withCatalogTools(tools: AgentToolSpec[], run: CatalogRun | undefined): AgentToolSpec[] {
  const kept = tools.filter((t) => !isCatalogTool(t.name) || isOffered(t.name, run));
  return run ? kept.map((t) => (isCatalogTool(t.name) ? catalogToolSpec(t, run) : t)) : kept;
}

/** Chamadas do catálogo aceitas por um turno com o módulo ligado (`startRound`). */
const acceptedCalls = new WeakSet<object>();

/**
 * Chamadas da rodada, sem as do catálogo que ninguém ofereceu: com o módulo ou a Loja desligados, `montarPedido`
 * inventado pelo modelo é ferramenta desconhecida, não uma consulta.
 */
export function knownCalls<T extends { function: { name: string } }>(toolCalls: T[]): T[] {
  return toolCalls.filter((tc) => !isCatalogTool(tc.function.name) || acceptedCalls.has(tc));
}

// ── Consultas (pré-busca e ferramentas) ─────────────────────────────────────

/** Abaixo disto a pré-busca ignora o produto (casamento fraco com a conversa). */
const CATALOG_PREFETCH_MIN_SCORE = 120;

type CatalogSearchResult = {
  currency: string;
  products: Doc<"catalogItems">[];
  more: number;
  pairs: { label: string; products: Doc<"catalogItems">[] }[];
  problem?: string;
};

/** Itens lidos por página e páginas por consulta só com filtros (sem texto): até 2.000 itens, o resto é avisado ao modelo. */
const LIST_PAGE_SIZE = 200;
const MAX_LIST_PAGES = 10;
/** Achou isto, já dá para mostrar as melhores e dizer que há mais. */
const ENOUGH_FOUND = 50;
const SHOWN = 5;
/** Na consulta por categoria depois de uma busca vazia o modelo escolhe pelo nome: com cinco, em ordem alfabética, o item ficaria de fora. */
const SHOWN_IN_CATEGORY = 20;

const itemDoc = v.object({
  ...schema.tables.catalogItems.validator.fields,
  _id: v.id("catalogItems"),
  _creationTime: v.number(),
});

type ListPage = { currency: string; products: Doc<"catalogItems">[]; cursor: string | null; problem?: string };

/** Uma página dos itens que passam nos filtros do modelo (a consulta sem texto não tem índice de busca para usar). `cursor: null` = acabou. */
export const internalListForAttendant = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    filters: catalogItemFiltersValidator,
    now: v.number(),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({ currency: v.string(), products: v.array(itemDoc), cursor: v.union(v.string(), v.null()), problem: v.optional(v.string()) }),
  handler: async (ctx, args): Promise<ListPage> => {
    const org = await ctx.db.get(args.organizationId);
    const currency = org?.settings.currency ?? "BRL";
    if (modulesOf(org).catalog !== true) return { currency, products: [], cursor: null };
    const selection = await attendantSelection(ctx, args.organizationId, args.filters, args.now);
    if (selection.problem !== undefined) return { currency, products: [], cursor: null, problem: selection.problem };
    const result = await listVisibleItems(ctx, aiCatalogViewer(args.organizationId), {
      select: selection.select,
      paginationOpts: boundedPage({ numItems: LIST_PAGE_SIZE, cursor: args.cursor }),
    });
    return { currency, products: result.page, cursor: result.isDone ? null : result.continueCursor };
  },
});

/** Categorias em uso, para a busca que não achou o nome que o cliente disse. */
export const internalCategoriesForAttendant = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ values: v.array(v.string()), partial: v.boolean() }),
  handler: async (ctx, args): Promise<ToolCategories> => {
    const org = await ctx.db.get(args.organizationId);
    if (modulesOf(org).catalog !== true) return { values: [], partial: false };
    return categoriesAfterEmpty(await loadToolCategories(ctx, args.organizationId));
  },
});

/** Sem a lista a busca continua vazia, como sempre: falhar aqui não vira erro. */
async function categoriesInUse(ctx: ActionCtx, organizationId: Id<"organizations">): Promise<ToolCategories> {
  try {
    return await ctx.runQuery(internal.attendantCatalog.internalCategoriesForAttendant, { organizationId });
  } catch (e) {
    console.warn(JSON.stringify({ event: "catalogCategoriesFailed", error: e instanceof Error ? e.name : "erro" }));
    return { values: [], partial: false };
  }
}

type SearchOutcome = CatalogSearchResult & { partial?: boolean };

/**
 * Sem texto: percorre a lista (com teto) e fica com os livres primeiro, por nome; havendo o bastante deles, só eles. Sem
 * filtro também ("o que vocês têm?") lê UMA página: é uma amostra, não uma procura.
 */
async function listByFilters(
  ctx: ActionCtx,
  organizationId: Id<"organizations">,
  filters: CatalogItemFilters | undefined,
  now: number,
  exclude: string[],
  shown = SHOWN,
): Promise<SearchOutcome> {
  const maxPages = filters ? MAX_LIST_PAGES : 1;
  const offers = new Map<string, Doc<"catalogItems">>();
  let cursor: string | null = null;
  let currency = "BRL";
  let partial = true;
  for (let page = 0; page < maxPages && offers.size < ENOUGH_FOUND; page++) {
    const result: ListPage = await ctx.runQuery(internal.attendantCatalog.internalListForAttendant, { organizationId, filters: filters ?? {}, now, cursor });
    if (result.problem !== undefined) return { currency: result.currency, products: [], more: 0, pairs: [], problem: result.problem };
    currency = result.currency;
    // Cadastros que o cliente não distinguiria entram uma vez só, como na busca.
    for (const product of result.products) {
      if (!isExcluded(product, exclude) && !offers.has(offerSignature(product))) offers.set(offerSignature(product), product);
    }
    cursor = result.cursor;
    if (cursor === null) {
      partial = false;
      break;
    }
  }
  const all = [...offers.values()];
  const free = all.filter((p) => isSellable(p.availability));
  const found = (free.length >= ENOUGH_AVAILABLE ? free : all).sort(
    (a, b) => AVAILABILITY_ORDER[a.availability] - AVAILABILITY_ORDER[b.availability] || a.sortName.localeCompare(b.sortName),
  );
  return { currency, products: found.slice(0, shown), more: Math.max(0, found.length - shown), pairs: [], partial };
}

/** `team`: a equipe está com o pedido enviado? (`catalogOrders.internalCurrentForAttendant`) */
type SavedOrder = OrderState & { status: string; names: string[]; team?: "holding" | "told" | "none" };

/** Pedido guardado na visão do modelo: itens e situação, nunca valores. */
function savedOrderForModel(order: SavedOrder, variantNames: (string | undefined)[]) {
  return {
    itens: order.items.map((item, i) => ({
      produto: order.names[i],
      ...(variantNames[i] ? { variacao: variantNames[i] } : {}),
      quantidade: item.quantity,
    })),
    // `false` é "não disse": enviado, o modelo escrevia "sem entrega" sem o cliente ter escolhido.
    ...(order.delivery ? { entrega: true } : {}),
    situacao: order.status !== "sent" ? "em montagem" : order.team === "none" ? "voltou da equipe sem conclusão: para fechar, chame requestHandoff de novo" : "enviado à equipe",
  };
}

/** Complementos na visão do modelo (sem valores), por tipo. */
function pairsForModel(session: CatalogSession, pairs: CatalogSearchResult["pairs"]): Record<string, unknown>[] {
  for (const group of pairs) for (const p of group.products) session.offered?.pairing.add(p.code);
  return pairs.map((group) => ({ tipo: group.label, produtos: viewForModel(session, group.products) }));
}

async function prefetchCatalog(
  ctx: ActionCtx,
  organizationId: Id<"organizations">,
  customerText: string,
  session: CatalogSession,
  shop: boolean
): Promise<{ currency: string; found: Record<string, unknown>[]; more: number; pairs: Record<string, unknown>[] }> {
  try {
    const result: CatalogSearchResult = await ctx.runQuery(
      internal.catalog.internalSearchForAttendant,
      { organizationId, query: customerText, minScore: CATALOG_PREFETCH_MIN_SCORE, withPairs: shop }
    );
    registerProducts(session, [...result.products, ...result.pairs.flatMap((group) => group.products)]);
    const found = viewForModel(session, result.products);
    return { currency: result.currency, found, more: result.more, pairs: pairsForModel(session, result.pairs) };
  } catch (e) {
    // Sem pré-busca a IA ainda pode consultar; o preço segue travado.
    console.warn(JSON.stringify({ event: "catalogPrefetchFailed", error: e instanceof Error ? e.message.slice(0, 120) : "erro" }));
    return { currency: "BRL", found: [], more: 0, pairs: [] };
  }
}

/** O marcador da variação escolhida, com o preço DELA: `{{pN.item}}` fala do registro inteiro. */
function variantMarker(session: CatalogSession, code: string, variant: string): { apresentar_com?: string } {
  const index = session.products.findIndex((p) => p.code === code);
  const position = session.products[index]?.variants.findIndex((v) => v.name === variant) ?? -1;
  return position >= 0 ? { apresentar_com: `{{p${index + 1}.v${position + 1}.item}}` } : {};
}

/** Pedido: o modelo manda nomes e quantidades; o servidor liga ao cadastro, soma e guarda o resumo na sessão. */
async function runOrderTool(
  ctx: ActionCtx,
  organizationId: Id<"organizations">,
  rawArgs: string,
  session: CatalogSession,
  onCurrency: (currency: string) => void,
  /** Conversa real (o simulador não tem): ofertas de turnos anteriores marcam a origem do item. */
  conversationId?: Id<"conversations">
): Promise<Record<string, unknown>> {
  // Um cálculo novo invalida o resumo anterior, mesmo que este falhe.
  delete session.order;
  const request = parseOrderArgs(rawArgs);
  if (!request) return { status: "erro", erro: "informe acao e, para adicionar, remover ou definir, os itens com o nome em produto" };
  const base = session.state ?? session.saved;
  const delivery = request.delivery ?? base?.delivery ?? false;
  try {
    // `p1` vale pelo registro já mostrado neste turno.
    const byRef = request.items.map((item) => {
      const ref = item.produto.match(/^\{*\s*p(\d+)(?:\.item)?\s*\}*$/i);
      return ref ? session.products[Number(ref[1]) - 1] : undefined;
    });
    const result: {
      currency: string;
      items: { matches: Doc<"catalogItems">[]; suggestions: Doc<"catalogItems">[] }[];
      saved: Doc<"catalogItems">[];
    } = await ctx.runQuery(internal.catalog.internalResolveOrderItems, {
      organizationId,
      names: request.items.map((item) => item.produto),
      savedCodes: (base?.items ?? []).map((item) => item.code),
    });
    onCurrency(result.currency);
    const assumed = request.items.flatMap((item) => (item.assumida ? [item.produto] : []));
    const lines: OrderLine[] = [];
    const problems: string[] = [];
    const options: Record<string, unknown>[] = [];
    const addLine = (product: CatalogAiProduct, item: (typeof request.items)[number]) => {
      const line = { product, quantity: item.quantidade };
      const variant = item.variacao ? variantFromModel(product, item.variacao) : undefined;
      if (variant !== null) return void lines.push({ ...line, variant });
      // Nome que serve a mais de uma variação. Para tirar, vale a que está no pedido, se for uma só.
      const bare = foldForSearch(item.variacao ?? "").trim();
      const inOrder = (base?.items ?? []).filter(
        (saved) => saved.code === product.code && saved.variant && foldForSearch(variantForModel(product, saved.variant)).startsWith(`${bare} (`),
      );
      if (request.action === "remover" && inOrder.length === 1) lines.push({ ...line, variant: inOrder[0].variant });
      else problems.push(askWhichVariant(product));
    };
    request.items.forEach((item, index) => {
      const found = result.items[index];
      const product = byRef[index] ?? (found.matches.length === 1 ? found.matches[0] : undefined);
      if (product) {
        viewForModel(session, [product]);
        addLine(product, item);
        return;
      }
      // Para tirar, vale o item que já está no pedido com esse nome.
      const kept = result.saved.filter((p) => foldForSearch(p.name) === foldForSearch(item.produto));
      if (request.action === "remover" && kept.length === 1) {
        addLine(kept[0], item);
        return;
      }
      const candidates = found.matches.length > 0 ? found.matches : found.suggestions;
      options.push(...viewForModel(session, candidates));
      problems.push(
        candidates.length > 0
          ? `"${item.produto}": não há um único registro com esse nome. Mostre as opções em produtos e pergunte qual é (ou chame de novo com o nome exato).`
          : `"${item.produto}": não encontrado no catálogo. Não invente; pergunte ou chame a equipe.`
      );
    });
    const unresolved = (extra: string[]) => ({
      status: "pendente",
      problemas: [...problems, ...extra],
      ...(options.length > 0 ? { produtos: options } : {}),
      orientacao: "O pedido não mudou: resolva as dúvidas com o cliente e chame montarPedido de novo.",
    });
    if (problems.length > 0) return unresolved([]);
    const merged = mergeOrder(base?.items ?? [], request.action, lines);
    if (!merged.ok) return unresolved(merged.problems);
    if (merged.items.length === 0) {
      if (request.action === "ver") return unresolved(["Não há pedido nesta conversa. Pergunte o que a pessoa quer."]);
      session.state = { items: [], delivery, summaryText: "", totalCents: 0 };
      return { status: "ok", pedido_atual: [], orientacao: "O pedido ficou vazio." };
    }
    // Preço e disponibilidade são sempre os de agora, também nos itens já guardados.
    const products = new Map<string, CatalogAiProduct>([...result.saved, ...lines.map((l) => l.product)].map((p) => [p.code, p]));
    const missing = merged.items.filter((item) => !products.has(item.code));
    const items = merged.items.filter((item) => products.has(item.code));
    const orderLines = items.map((item) => ({ product: products.get(item.code)!, variant: item.variant, quantity: item.quantity }));
    viewForModel(session, orderLines.map((line) => line.product));
    const composed = composeOrder(session, orderLines, { currency: result.currency, delivery });
    if (!composed.ok) return unresolved(composed.problems);
    session.order = { text: composed.order.text, used: composed.order.used };
    const persistedOffers: { code: string; origin: "recommendation" | "pairing" }[] = conversationId
      ? await ctx.runQuery(internal.catalogOrders.internalOffersForConversation, { conversationId, now: Date.now() })
      : [];
    session.state = {
      items: snapshotItems(items, composed.order.used, products, offerOrigins(persistedOffers)),
      delivery,
      summaryText: composed.order.text,
      totalCents: composed.order.totalCents,
    };
    return {
      status: "ok",
      pedido_atual: orderLines.map((l) => ({
        produto: l.product.name,
        ...(l.variant ? { variacao: variantForModel(l.product, l.variant), ...variantMarker(session, l.product.code, l.variant) } : {}),
        quantidade: l.quantity,
      })),
      ...(missing.length > 0 ? { problemas: ["Algo do pedido saiu do catálogo e foi retirado. Avise o cliente."] } : {}),
      orientacao:
        `${request.action === "ver" ? "Pedido calculado" : "Pedido atualizado"}. Confirme em poucas palavras e escreva {{pedido}} sozinho num bloco; não repita itens nem valores.` +
        (assumed.length > 0 ? ` Sem quantidade informada, considerei 1 de: ${assumed.join(", ")}. Se o cliente disse outra, corrija com definir.` : "") +
        " Se o cliente já confirmou o pedido, chame requestHandoff agora, antes de responder.",
    };
  } catch (e) {
    console.warn(JSON.stringify({ event: "catalogOrderFailed", error: e instanceof Error ? e.message.slice(0, 120) : "erro" }));
    return { status: "erro", erro: "catalogo_indisponivel" };
  }
}

async function prepareCatalogPhoto(
  ctx: ActionCtx,
  context: { organizationId: Id<"organizations">; agentMemberId: Id<"teamMembers"> },
  url: string
): Promise<Id<"files"> | null> {
  try {
    return await ctx.runAction(internal.catalogPhotos.internalPreparePhoto, {
      organizationId: context.organizationId,
      agentMemberId: context.agentMemberId,
      url,
    });
  } catch (e) {
    console.warn(JSON.stringify({ event: "catalogPhotoFailed", step: "action", error: e instanceof Error ? e.message.slice(0, 120) : "erro" }));
    return null;
  }
}

/** O andamento da procura no turno. */
type SearchProgress = {
  /** Consulta que não achou nada (`searchKey`) → orientação dada: repetida, não volta ao banco. */
  answered: Map<string, string>;
  /** A última notícia é "nada encontrado". Uma busca que acha algo zera. */
  empty: boolean;
  /** A correção de argumentos do turno já foi pedida. */
  corrected: boolean;
  /** Rodada do modelo em curso. */
  round: number;
  /** Categorias mostradas depois de uma busca vazia, e em que rodada: uma vez por turno. */
  categories?: ToolCategories & { round: number };
};

/** A mesma consulta, sem diferenciar caixa, acento nem ordem dos filtros. */
const searchKey = ({ query, filters = {}, exclude = [] }: CatalogSearchArgs) => {
  const { fieldFilters = [], ...rest } = filters;
  return foldForSearch(JSON.stringify([query, Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : 1)), fieldFilters.map((f) => JSON.stringify(f)).sort(), [...exclude].sort()]));
};

/** Vale procurar de novo com menos filtros? Só nome, só preço ou só categoria não têm o que afrouxar. */
const canLoosen = ({ query, filters = {} }: CatalogSearchArgs) => {
  const { fieldFilters = [], minPriceCents, maxPriceCents, ...rest } = filters;
  const priced = minPriceCents !== undefined || maxPriceCents !== undefined;
  return fieldFilters.length > 0 || (query ? 1 : 0) + (priced ? 1 : 0) + Object.keys(rest).length > 1;
};

/**
 * Encerra a procura: sem isto o modelo repete a consulta até acabar o turno, sem resposta. O texto só depende do que o
 * modelo pediu e do que a IA pode ver: item inexistente e item de gestão respondem igual.
 */
const NOTHING_FOUND =
  "Nada encontrado. Não consulte de novo por isto: responda agora ao cliente que não achou, pergunte mais detalhes ou ofereça chamar a equipe. Não invente e não escreva valor que ele tenha citado (diga \"esse valor\" ou \"essa faixa\").";
/**
 * A busca é por palavras: "jogo de talheres" não acha "Faqueiro". Antes de negar, UMA consulta pelas categorias em uso (só de
 * itens que a IA vê). O texto é o mesmo para o que não existe e para o item de gestão.
 */
const otherName = (partial: boolean) =>
  "Nada encontrado com esse nome, mas o cliente pode ter usado outro nome. Se alguma das categorias pode conter o que ele pediu, consulte UMA vez só por ela (categoria, sem busca) e ofereça o que achar perguntando se é isso. Só diga que não tem depois disso, ou se nenhuma categoria servir." +
  (partial ? " A lista de categorias não está completa." : "") +
  " Não invente e não escreva valor que ele tenha citado (diga \"esse valor\" ou \"essa faixa\").";
const FROM_CATEGORY =
  " O cliente usou outro nome: ofereça só o que pode ser o que ele pediu, perguntando se é isso; se nenhum puder, diga que não achou, sem consultar de novo por isto.";
const MORE_IN_CATEGORY = " Há mais registros nessa categoria do que os mostrados: em vez de dizer que não existe, peça um detalhe.";
const NOTHING_YET =
  "Nada encontrado até aqui. A procura não percorreu o catálogo inteiro: pode haver outras opções. Não repita esta consulta nem diga que não existe: peça mais um detalhe ao cliente, ou use busca se ele já disse um nome.";
const FIX_ARGUMENTS = "Corrija os argumentos e chame de novo, ou procure só com busca. Não diga ao cliente que houve erro.";
/** Argumento errado não é resultado: encerra sem negar o item, que pode existir. */
const STOP_FIXING =
  "Não consulte de novo: responda agora com o que já tem. O que ficou sem consulta não foi procurado: não diga que não existe; pergunte mais detalhes ao cliente ou ofereça chamar a equipe. Não diga que houve erro.";
const NOTHING_ELSE =
  "Nada encontrado além do que você excluiu. Não consulte de novo por isto: diga ao cliente que não há outras opções assim, e pergunte o que mais serviria ou ofereça chamar a equipe. Não invente.";
const LOOSEN_ONCE = "Nada encontrado com estes filtros. Consulte só MAIS UMA vez, com menos filtros e sem categoria, com os termos do cadastro em português, mantendo a finalidade que o cliente pediu; se não vier nada, diga ao cliente que não achou. Não invente.";

/** O filtro que não existe no cadastro saiu da consulta (`searchWithFallback`). */
const LOOSE = " Um dos filtros pedidos não achou nada e foi tirado: apresente só os que são do tipo que o cliente quer; se nenhum for, diga que não achou.";

const PRESENT = "Apresente com {{pN.item}}. Havendo mais de uma opção parecida, pergunte qual é.";
const SAMPLE =
  "É só uma amostra do catálogo: apresente com {{pN.item}}, diga que há outras se vier mais_opcoes, e pergunte o que o cliente procura. Para mostrar as próximas, chame de novo com as já mostradas em excluir.";
const NONE_FREE =
  "Nenhuma destas está livre. Se o cliente perguntou por ela, apresente com {{pN.item}} e diga a situação; não a ofereça como opção para quem procura outra: diga que não achou uma livre assim, pergunte o que mais serviria ou ofereça chamar a equipe.";

async function runCatalogTool(
  ctx: ActionCtx,
  organizationId: Id<"organizations">,
  rawArgs: string,
  session: CatalogSession,
  shop: boolean,
  progress: SearchProgress,
  talk: { earlier: string; now: string },
  onCurrency: (currency: string) => void
): Promise<Record<string, unknown>> {
  const parsed = parseSearchArgs(rawArgs, session.view.fields);
  const refused = (why: string) => {
    const orientacao = progress.corrected ? STOP_FIXING : FIX_ARGUMENTS;
    progress.corrected = true;
    return { status: "erro", erro: why, orientacao };
  };
  if (!parsed.ok) return refused(parsed.problems.join("; "));
  // `p1` vale pelo registro já mostrado neste turno.
  const exclude = (parsed.args.exclude ?? []).map((said) => {
    const ref = said.match(/^\{*\s*p(\d+)(?:\.item)?\s*\}*$/i);
    return (ref && session.products[Number(ref[1]) - 1]?.code) || said;
  });
  const key = searchKey({ ...parsed.args, exclude });
  const answered = progress.answered.get(key);
  if (answered !== undefined) return { status: "ok", total: 0, produtos: [], orientacao: `Esta consulta já foi feita. ${answered}` };
  // Consulta que segue a lista de categorias devolvida numa rodada anterior.
  const fromCategory = progress.categories !== undefined && progress.categories.round < progress.round && !parsed.args.query && Boolean(parsed.args.filters?.category);
  try {
    const search = async ({ query, filters }: CatalogSearchArgs): Promise<SearchOutcome> => query
      ? await ctx.runQuery(internal.catalog.internalSearchForAttendant, {
          organizationId, query, withPairs: shop, ...(filters ? { filters, now: session.now } : {}),
          ...(exclude.length > 0 ? { exclude } : {}),
          ...(filters?.availability ? {} : { availableFirst: true }),
        })
      : await listByFilters(ctx, organizationId, filters, session.now, exclude, fromCategory ? SHOWN_IN_CATEGORY : SHOWN);
    const { result, args: { query, filters }, loose } = await searchWithFallback(parsed, session.view.fields, progress.corrected, search);
    if (result.problem !== undefined) return refused(result.problem);
    onCurrency(result.currency);
    const products = filters?.availability ? result.products : withoutDiscussed(result.products, { ...talk, query });
    registerProducts(session, [...products, ...result.pairs.flatMap((group) => group.products)]);
    const produtos = viewForModel(session, products);
    if (produtos.length === 0) {
      const last = result.partial ? NOTHING_YET : exclude.length > 0 ? NOTHING_ELSE : NOTHING_FOUND;
      const loosen = !result.partial && !progress.empty && canLoosen(parsed.args);
      const orientacao = loosen ? LOOSEN_ONCE : last;
      progress.answered.set(key, last);
      progress.empty = true;
      // Procurou por um nome (categoria inexistente também foi procurada como texto) e já não há filtro para afrouxar.
      const named = Boolean(parsed.args.query || parsed.args.filters?.category);
      if (named && !loosen && last === NOTHING_FOUND && result.products.length === 0) {
        progress.categories ??= { ...(await categoriesInUse(ctx, organizationId)), round: progress.round };
        const { values, partial, round } = progress.categories;
        // Na mesma rodada o modelo ainda não viu a lista. Depois dela, a consulta a mais já foi gasta.
        if (values.length > 0 && round === progress.round) return { status: "ok", total: 0, produtos, categorias: values, orientacao: otherName(partial) };
      }
      return { status: "ok", total: 0, produtos, orientacao };
    }
    progress.empty = false;
    return {
      status: "ok",
      total: produtos.length,
      produtos,
      ...(result.more > 0 ? { mais_opcoes: result.more } : {}),
      ...(result.pairs.length > 0 ? { combina_com: pairsForModel(session, result.pairs) } : {}),
      orientacao:
        (!products.some((p) => isSellable(p.availability)) ? NONE_FREE : query || filters ? PRESENT : SAMPLE) +
        (loose ? LOOSE : "") +
        (fromCategory ? FROM_CATEGORY + (result.more > 0 ? MORE_IN_CATEGORY : "") : "") +
        (result.partial && !filters ? " Há outras além destas." : "") +
        (result.partial && filters ? " A procura não percorreu o catálogo inteiro: pode haver outras opções; peça mais um detalhe ou use busca." : ""),
    };
  } catch (e) {
    console.warn(JSON.stringify({ event: "catalogToolFailed", error: e instanceof Error ? e.message.slice(0, 120) : "erro" }));
    return { status: "erro", erro: "catalogo_indisponivel" };
  }
}

type RecommendResult = {
  currency: string;
  hasVocabulary: boolean;
  products: Doc<"catalogItems">[];
  reasons: string[][];
  ignored: string[];
  partial: boolean;
  typeIgnored: boolean;
};

/**
 * Recomendação pelo perfil: o modelo diz o que o cliente quer nas palavras do
 * vocabulário; o servidor escolhe os produtos e escreve o `motivo` de cada um.
 */
async function runRecommendTool(
  ctx: ActionCtx,
  organizationId: Id<"organizations">,
  rawArgs: string,
  session: CatalogSession,
  onCurrency: (currency: string) => void
): Promise<Record<string, unknown>> {
  let perfil: { caracteristica?: string; valores?: string[] }[] = [];
  let tipo: string | undefined;
  try {
    const parsed = JSON.parse(rawArgs || "{}") as { perfil?: unknown; tipo?: unknown };
    if (Array.isArray(parsed.perfil)) {
      perfil = parsed.perfil.slice(0, 15).map((entry) => {
        const e = (entry ?? {}) as { caracteristica?: unknown; valores?: unknown };
        return {
          ...(typeof e.caracteristica === "string" ? { caracteristica: e.caracteristica.slice(0, 80) } : {}),
          valores: Array.isArray(e.valores) ? e.valores.filter((x): x is string => typeof x === "string").slice(0, 30).map((x) => x.slice(0, 80)) : [],
        };
      });
    }
    if (typeof parsed.tipo === "string" && parsed.tipo.trim()) tipo = parsed.tipo.trim().slice(0, 80);
  } catch {
    perfil = [];
  }
  if (perfil.length === 0) return { status: "erro", erro: "informe o perfil com caracteristica e valores" };
  try {
    const result: RecommendResult = await ctx.runQuery(internal.catalog.internalRecommendForAttendant, {
      organizationId,
      profile: perfil,
      ...(tipo ? { tipo } : {}),
    });
    onCurrency(result.currency);
    const view = viewForModel(session, result.products);
    for (const p of result.products) session.offered?.recommendation.add(p.code);
    const produtos = view.map((p, i) => ({ ...p, motivo: result.reasons[i] ?? [] }));
    return {
      status: produtos.length > 0 ? "ok" : "vazio",
      produtos,
      ...(result.ignored.length > 0 ? { ignorados: result.ignored } : {}),
      ...(result.partial ? { parcial: true } : {}),
      orientacao:
        produtos.length === 0
          ? "Nada no catálogo com esse perfil. Não invente: pergunte mais detalhes, ofereça procurar pelo nome com consultarCatalogo ou chame a equipe."
          : `Apresente até 3 com {{pN.item}} e justifique só com o motivo de cada um.${result.partial ? " Nenhum atende tudo: diga que são as opções mais próximas." : ""}${result.typeIgnored ? " O tipo pedido não foi encontrado; estes atendem ao perfil." : ""}`,
    };
  } catch (e) {
    console.warn(JSON.stringify({ event: "catalogRecommendFailed", error: e instanceof Error ? e.message.slice(0, 120) : "erro" }));
    return { status: "erro", erro: "catalogo_indisponivel" };
  }
}

/** Características citadas pelo cliente (sem valores de preço), para lembrar a IA de recomendar. */
function mentionedProfile(text: string, traits: Trait[]): { caracteristica: string; valores: string[] }[] {
  if (traits.length === 0) return [];
  const names = new Map(traits.map((t) => [t.key, t.name]));
  return detectProfile(text, traits).map((w) => ({ caracteristica: names.get(w.key) ?? w.key, valores: w.values }));
}

// ── Turno do catálogo ───────────────────────────────────────────────────────

/** O que o turno lê do contexto da run (produção) ou da simulação (sem conversa nem lead). */
type TurnContext = {
  catalog?: CatalogRun;
  organizationId: Id<"organizations">;
  agentMemberId: Id<"teamMembers">;
  conversationId?: Id<"conversations"> | null;
  leadId?: Id<"leads"> | null;
  followUp: unknown;
  knowledge: string | null;
  systemPrompt: string | null;
  humanInstruction: string | null;
  teamNotes: { text: string }[];
  history: { de: string; texto: string }[];
  maxToolCalls?: number;
  /** Idioma do agente e o detectado da conversa: só escolhem o texto que sai no lugar da resposta barrada. */
  language?: string;
  conversationLang?: string | null;
  /** Começo do turno: resposta humana depois dele segura o repasse do servidor. */
  runStartedAt?: number;
  /** Só na produção: o que a resposta de reserva precisa para sair pelo mesmo commit. */
  agentRunId?: Id<"agentRuns">;
  mode?: string;
  /** O turno só pode virar rascunho (teto de gastos, franquia), mesmo com o perfil em autopilot. */
  forceSuggest?: boolean;
  needsDisclosure?: boolean;
  disclosure?: string;
};

/** Pedido que a simulação anterior devolveu: o simulador não grava nada, quem encadeia as falas reenvia. */
export const simulatedOrderValidator = v.object({
  ...catalogOrderStateValidator.fields,
  status: v.optional(v.union(v.literal("open"), v.literal("sent"))),
});
type SimulatedOrder = OrderState & { status?: OrderStatus };

/** Abre o turno do catálogo: pré-busca pela fala do cliente e pedido guardado. `null` = módulo desligado, nada é lido. */
export async function startCatalogTurn(
  ctx: ActionCtx,
  context: TurnContext,
  simulated?: { order: SimulatedOrder | undefined }
): Promise<CatalogTurn | null> {
  if (!context.catalog) return null;
  // Follow-up sai numa mensagem só, sem foto (`prepareOutput`): o prompt e os registros não a oferecem.
  if (context.followUp) context.catalog.photos = false;
  const turn = new CatalogTurn(ctx, context, context.catalog, simulated !== undefined);
  await turn.open(simulated?.order);
  return turn;
}

/** Rodadas do laço do simulador (`simulateAttendant`). */
const SIMULATOR_ROUNDS = 4;
/**
 * Chamadas do catálogo que não gastam o teto do turno (`maxToolCalls`, 6 por padrão). Um fechamento completo pede consulta (até
 * 2), `montarPedido` (2), repasse, cadastro (até 3: dados, qualificação, etapa) e resposta: 9, e uma resposta recusada refaz 2.
 */
const FREE_CATALOG_CALLS = 6;
const LEAK_REASON = "marcacao_tecnica";
/** Vêm do cadastro (nome, descrição, campos): voltam ao modelo como dado, no envelope da casa. */
const CATALOG_DATA_FIELDS = ["produtos", "combina_com", "categorias"] as const;
function sealed(result: Record<string, unknown>): Record<string, unknown> {
  const out = { ...result };
  for (const field of CATALOG_DATA_FIELDS) {
    const value = out[field];
    if (Array.isArray(value) && value.length > 0) out[field] = wrapUntrustedJsonText("registros do catálogo", JSON.stringify(value));
  }
  return out;
}

type Verdict = { ok: true; text: string } | { ok: false; reason: string };

/**
 * O servidor pode agir sozinho nesta conversa? A pausa ou a pessoa podem ter chegado enquanto o modelo respondia. Espelha
 * as condições de `evaluateEligibility` (`attendant.ts`, que este arquivo não importa) em que alguém ou o cliente tirou a IA.
 */
export async function aiOnHold(
  ctx: MutationCtx,
  args: { conversationId: Id<"conversations">; leadId: Id<"leads">; agentMemberId: Id<"teamMembers">; turnStartedAt?: number },
  now: number
): Promise<boolean> {
  const conversation = await ctx.db.get(args.conversationId);
  const lead = await ctx.db.get(args.leadId);
  if (!conversation || !lead || conversation.leadId !== lead._id) return true;
  if (isAiPaused(conversation.aiPausedUntil, now)) return true;
  if (lead.assignedTo !== undefined && lead.assignedTo !== args.agentMemberId) return true;
  if (conversation.botSuspicion && conversation.botSuspicion.clearedAt === undefined) return true;
  const org = await ctx.db.get(conversation.organizationId);
  if (!orgAiActive(org) || org?.settings.aiConfig?.attendantEnabled === false) return true;
  const contact = lead.contactId ? await ctx.db.get(lead.contactId) : null;
  if (contact?.aiOptOut === true || aiBlockReason(effectiveRelation(contact, conversation))) return true;
  const { turnStartedAt } = args;
  if (turnStartedAt === undefined) return false;
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id).gte("createdAt", turnStartedAt))
    .order("desc")
    .take(20);
  return recent.some((m) => m.direction === "outbound" && m.senderType === "human" && !m.metadata?.schedNotice);
}

/**
 * Repasse aberto pelo SERVIDOR (o modelo não o pediu): elegibilidade conferida na mesma transação que o cria, pela porta
 * `createHandoffCore`. `pending` = já havia um aberto; `held` = a IA saiu da conversa, nada é criado.
 */
export const internalServerHandoff = internalMutation({
  args: {
    leadId: v.id("leads"),
    conversationId: v.id("conversations"),
    agentMemberId: v.id("teamMembers"),
    turnStartedAt: v.optional(v.number()),
    reason: v.string(),
    summary: v.optional(v.string()),
    suggestedActions: v.array(v.string()),
  },
  returns: v.union(v.literal("created"), v.literal("pending"), v.literal("held")),
  handler: async (ctx, args) => {
    if (await aiOnHold(ctx, args, Date.now())) return "held" as const;
    const handoffId = await createHandoffCore(ctx, {
      leadId: args.leadId,
      conversationId: args.conversationId,
      fromMemberId: args.agentMemberId,
      reason: args.reason,
      ...(args.summary !== undefined ? { summary: args.summary } : {}),
      suggestedActions: args.suggestedActions,
      origin: "ai_tool",
      onDuplicate: "skip",
    });
    return handoffId ? ("created" as const) : ("pending" as const);
  },
});

const ANY_MARKER = /\(?\{\{[^{}]*\}?\}?\)?/g;
/** Texto do modelo que só a equipe lê: `{{p1.v2.item}}` vira o que `write` devolver, e o que não tem tradução sai. */
function withoutMarkers(text: string, write: (marker: string) => string): string {
  if (!text.includes("{{")) return text;
  return text
    .replace(ANY_MARKER, (found) => {
      const written = write(found.replace(/^\(|\)$/g, "")).trim();
      const [open, close] = [found.startsWith("("), found.endsWith(")")];
      return written ? `${open ? "(" : ""}${written}${close ? ")" : ""}` : open && !close ? "(" : close && !open ? ")" : "";
    })
    .replace(/[^\S\n]+([,.;:!?)])/g, "$1")
    .replace(/[^\S\n]{2,}/g, " ")
    .trim();
}

/** O que o cliente pediu e não entrou no pedido, para a equipe ler. Os nomes são os que o modelo escreveu. */
function doubtsOf(rawArgs: string, session: CatalogSession): string[] {
  const request = parseOrderArgs(rawArgs);
  if (!request || request.items.length === 0) return ["a última mudança pedida não pôde ser calculada"];
  const verb = { adicionar: "incluir", remover: "tirar", definir: "deixar com", ver: "", limpar: "" }[request.action];
  return request.items.map((item) => {
    const ref = item.produto.match(/^\{*\s*p(\d+)(?:\.item)?\s*\}*$/i);
    const name = (ref ? session.products[Number(ref[1]) - 1]?.name : undefined) ?? item.produto;
    const quantity = item.assumida || !Number.isFinite(item.quantidade) ? "" : `${item.quantidade}x `;
    return `${verb} ${quantity}${name.replace(/\s+/g, " ").slice(0, 80)}${item.variacao ? ` (${item.variacao.replace(/\s+/g, " ").slice(0, 40)})` : ""}`.trim();
  });
}

export class CatalogTurn {
  /** O `now` da sessão vale o turno todo (preço com vigência). */
  private readonly session = createCatalogSession(Date.now());
  private currency = "BRL";
  private envelopeFields: Record<string, unknown> = {};
  private photos: CatalogPhoto[] = [];
  /** Fala do cliente neste turno. */
  private customerText = "";
  /** Motivos já devolvidos ao modelo neste turno: um de valor ou marcador, um de confirmação errada. */
  private readonly retried = new Set<string>();
  private readonly searchProgress: SearchProgress = { answered: new Map(), empty: false, corrected: false, round: 0 };
  /** Pedido com dúvida em aberto nesta rodada: o repasse junto sairia sem total e antes da resposta do cliente. */
  private orderPending = false;
  /**
   * O que o cliente pediu neste turno e não entrou no pedido (`montarPedido` que não ficou ok). Só uma mudança que dá certo
   * numa rodada seguinte limpa: na mesma rodada o modelo ainda não viu a dúvida, e "ver" não a resolve.
   */
  private doubts: { text: string; round: number }[] = [];
  /** A última resposta que o modelo escreveu, sem os nomes dos itens: pista do idioma (`replyLanguage`). */
  private ownText = "";
  /** Situação do pedido guardado no começo do turno. */
  private savedStatus: OrderStatus = "open";
  /** A equipe está com o pedido enviado? Só com isto a resposta pode dizer que ele já foi passado. */
  private team: "holding" | "told" | "none" = "none";
  /** O servidor abriu o repasse no lugar de repetir a pergunta; o cliente não confirmou. */
  private passedUnconfirmed = false;
  private handoffSimulated = false;
  /** Nesta rodada o modelo chamou `requestHandoff` (a resposta da mesma rodada pode falar dele) e em alguma do turno. */
  private handoffInRound = false;
  private handoffAsked = false;
  /** O repasse deste turno foi criado. */
  private handoffCreated = false;
  /** Os itens que o repasse deste turno levou (`itemsOf`). */
  private passedItems: string | undefined;
  /** Rodadas e chamadas já gastas: perto do fim não há espaço para refazer com repasse. */
  private rounds = 0;
  private callsUsed = 0;
  private freeCalls = 0;
  /** O que `startRound` contou nesta rodada, a desfazer se o laço a descartar sem executar. */
  private counted: { calls: number; free: number; asked: boolean } | null = null;
  /** Registros que a resposta final apresenta (só estes contam como oferta). */
  private shown: ReadonlySet<string> = new Set();
  /** Itens citados com valor no conhecimento ou nas instruções: esses valores não liberam preço. */
  private citedItems: NamedCatalogItem[] = [];
  /** Valores desses textos que não deu para conferir: também não são liberados neste turno. */
  private standingUnchecked: ValuePositions = new Map();
  /** Registro do turno em `agentRuns`: valores escritos pelo servidor ou motivo do bloqueio. */
  runLog: { catalogUsed?: CatalogUsage[]; catalogBlocked?: string } = {};

  constructor(
    private readonly ctx: ActionCtx,
    private readonly context: TurnContext,
    private readonly run: CatalogRun,
    private readonly simulated: boolean
  ) {
    const { labels, fields, timeZone, sharesQuantity, photos } = run;
    this.session.view = { labels, fields, timeZone, sharesQuantity, photos };
  }

  /** O SERVIDOR procura os produtos citados antes da IA (não depende de ela lembrar de consultar). */
  async open(simulatedOrder: SimulatedOrder | undefined): Promise<void> {
    const customerText = customerTail(this.context.history);
    this.customerText = customerText;
    this.session.quoted = quotedValues(customerText);
    const pre = await prefetchCatalog(this.ctx, this.context.organizationId, customerText, this.session, this.run.shop);
    this.currency = pre.currency;
    await this.loadCitedItems();
    const saved = await this.loadSavedOrder(simulatedOrder);
    if (saved) {
      const { status, names: _names, team, ...state } = saved;
      this.session.saved = state;
      this.savedStatus = status === "sent" ? "sent" : "open";
      this.team = team ?? "none";
    }
    const variantNames = saved ? await this.savedVariantNames(saved) : [];
    const lastSaid = this.context.history.map((m) => m.de !== "cliente").lastIndexOf(true);
    if (this.run.shop && lastSaid >= 0 && askedAboutDoubt(this.context.history[lastSaid].texto)) {
      this.doubts.push({ text: "o último pedido do cliente antes desta confirmação (veja a conversa)", round: 0 });
    }
    const mentioned = mentionedProfile(customerText, this.run.traits);
    this.envelopeFields = {
      ...(pre.found.length > 0 ? { catalogo_encontrado: pre.found } : {}),
      ...(pre.more > 0 ? { catalogo_mais_opcoes: pre.more } : {}),
      ...(pre.pairs.length > 0 ? { catalogo_combina_com: pre.pairs } : {}),
      ...(mentioned.length > 0 ? { perfil_mencionado: mentioned } : {}),
      ...(saved ? { pedido_atual: savedOrderForModel(saved, variantNames) } : {}),
    };
  }

  /** Sem valor nos textos permanentes, nada é lido. Conferência que falha segura todo valor que pode ser de item (o frete segue). */
  private async loadCitedItems(): Promise<void> {
    const texts = this.standingTexts().filter((text): text is string => Boolean(text));
    if (!texts.some((text) => companyValues(text).length > 0)) return;
    const unchecked = new Map(texts.map((text) => [text, new Set<number>()]));
    let problem: string | undefined;
    try {
      const found = await this.ctx.runQuery(internal.catalogKnowledge.internalCitedItems, { organizationId: this.context.organizationId, texts });
      this.citedItems = found.items;
      for (const { textIndex, start } of found.unchecked) unchecked.get(texts[textIndex])?.add(start);
      if (found.unchecked.length > 0) problem = "partial";
    } catch (e) {
      problem = e instanceof Error ? e.name : "erro";
      for (const text of texts) unchecked.set(text, new Set(possibleItemValues(text)));
    }
    if (problem === undefined) return;
    this.standingUnchecked = unchecked;
    const values = [...unchecked.values()].reduce((sum, starts) => sum + starts.size, 0);
    // Sem a mensagem do erro: ela pode citar o texto da empresa.
    console.warn(JSON.stringify({ event: "catalogKnowledgeFailed", where: "attendant", error: problem, values }));
  }

  private standingTexts() {
    return [this.context.knowledge, this.context.systemPrompt];
  }

  /** Pedido da conversa: do banco na produção, o que a fala anterior devolveu no simulador. Vazio = não há pedido. */
  private async loadSavedOrder(simulatedOrder: SimulatedOrder | undefined): Promise<SavedOrder | null> {
    if (!this.run.shop) return null;
    if (!this.simulated) {
      if (!this.context.conversationId) return null;
      return await this.ctx.runQuery(internal.catalogOrders.internalCurrentForAttendant, {
        conversationId: this.context.conversationId,
        now: Date.now(),
      });
    }
    if (!simulatedOrder || simulatedOrder.items.length === 0) return null;
    return {
      ...simulatedOrder,
      status: simulatedOrder.status ?? "open",
      // O repasse que o simulador contou segue aberto.
      team: "holding",
      names: simulatedOrder.items.map((item) => item.name ?? "item que saiu do catálogo"),
    };
  }

  private async savedVariantNames(saved: SavedOrder): Promise<(string | undefined)[]> {
    const items = saved.items.flatMap(({ code, variant }) => (variant ? [{ code, variant }] : []));
    if (items.length === 0) return [];
    const names = await this.ctx.runQuery(internal.catalogOrders.internalVariantNames, { organizationId: this.context.organizationId, items });
    return saved.items.map(({ variant }) => (variant ? names.shift() : undefined));
  }

  /** Trechos do envelope não confiável (produtos sem valores, perfil citado, pedido guardado). */
  envelope(): Record<string, unknown> {
    return this.envelopeFields;
  }

  /** Para o guard da agenda (`ClaimState.catalog`): os itens que o modelo já viu, sem leitura nova. */
  claimContext(): ClaimCatalog {
    const { products, saved, state, view } = this.session;
    const inOrder = [...(saved?.items ?? []), ...(state?.items ?? [])].flatMap((item) => item.name ?? []);
    return { itemNames: [...new Set([...products.map((p) => p.name), ...inOrder])], itemLabels: [view.labels.singular, view.labels.plural] };
  }

  /**
   * Começo da rodada: aceita as chamadas do catálogo e põe o pedido na frente (o repasse da mesma
   * rodada leva o total calculado).
   */
  startRound(message: AssistantMessage): void {
    this.undoDiscardedRound();
    this.orderPending = false;
    const calls = message.tool_calls;
    this.rounds += 1;
    const before = { calls: this.callsUsed, free: this.freeCalls, asked: this.handoffAsked };
    this.handoffInRound = calls?.some((tc) => tc.function.name === "requestHandoff") ?? false;
    this.handoffAsked ||= this.handoffInRound;
    if (!calls) return;
    for (const tc of calls) if (isOffered(tc.function.name, this.run)) acceptedCalls.add(tc);
    const isOrder = (tc: ChatToolCall) => tc.function.name === ORDER_TOOL && acceptedCalls.has(tc);
    if (calls.some(isOrder)) message.tool_calls = [...calls.filter(isOrder), ...calls.filter((tc) => !isOrder(tc))];
    for (const tc of calls) if (tc.function.name === "requestHandoff") this.nameItems(tc);
    this.fitBudget(message);
    this.counted = { calls: this.callsUsed - before.calls, free: this.freeCalls - before.free, asked: before.asked };
  }

  /**
   * A rodada pode ser descartada depois de `startRound` (vazamento, agenda, teto): o atendente não a conta, e aqui também não. Rodada
   * executada passa por `owns` ou `review` (`ran`).
   */
  private undoDiscardedRound(): void {
    if (!this.counted) return;
    this.callsUsed -= this.counted.calls;
    this.freeCalls -= this.counted.free;
    if (this.context.maxToolCalls !== undefined) this.context.maxToolCalls -= this.counted.free;
    this.handoffAsked = this.counted.asked;
    this.counted = null;
  }

  private ran(): void {
    this.counted = null;
  }

  /** A equipe leria `{{p1.v2.item}}` no motivo e nas ações. Só o nome: estes argumentos seguem no histórico do modelo, sem valor. */
  private nameItems(tc: ChatToolCall): void {
    const name = (marker: string) => {
      const found = marker.match(/^\{\{\s*p(\d+)(?:\.v(\d+))?\.item\s*\}\}$/);
      const product = found ? this.session.products[Number(found[1]) - 1] : undefined;
      const variant = found?.[2] ? product?.variants[Number(found[2]) - 1] : undefined;
      return product ? `${product.name}${variant ? ` - ${variantForModel(product, variant.name)}` : ""}` : "";
    };
    try {
      const args = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>;
      const clean = (value: unknown) => (typeof value === "string" ? withoutMarkers(value, name) : value);
      if (typeof args !== "object" || !args || !tc.function.arguments.includes("{{")) return;
      tc.function.arguments = JSON.stringify({
        ...args,
        reason: clean(args.reason),
        // No follow-up o resumo não passa por `handoffFields`.
        ...(this.context.followUp ? { summary: clean(args.summary) } : {}),
        ...(Array.isArray(args.suggestedActions) ? { suggestedActions: args.suggestedActions.map(clean) } : {}),
      });
    } catch {
      // argumentos malformados: o executor já trata
    }
  }

  /**
   * Orçamento de chamadas (`context.maxToolCalls`, que `attendant.ts` relê a cada rodada). As do catálogo não o gastam, até
   * `FREE_CATALOG_CALLS`. Depois do repasse criado, estourar deixaria o cliente sem resposta: fica só a resposta da rodada, ou a
   * do servidor.
   */
  private fitBudget(message: AssistantMessage): void {
    const calls = message.tool_calls;
    if (this.simulated || !calls || this.context.maxToolCalls === undefined) return;
    const mine = calls.filter((tc) => isCatalogTool(tc.function.name) && acceptedCalls.has(tc)).length;
    const free = Math.min(mine, FREE_CATALOG_CALLS - this.freeCalls);
    this.freeCalls += free;
    this.context.maxToolCalls += free;
    // Resposta escrita junto da consulta é descartada pelo laço e não conta.
    const counted = mine > 0 ? calls.filter((tc) => tc.function.name !== "replyToCustomer").length : calls.length;
    if (this.callsUsed + counted <= this.context.maxToolCalls) {
      this.callsUsed += counted;
      return;
    }
    if (!this.handoffCreated) return;
    console.warn(JSON.stringify({ event: "attendantCatalogGuard", path: "budget", reason: "repasse_criado" }));
    const reply = mine === 0 ? calls.find((tc) => tc.function.name === "replyToCustomer") : undefined;
    message.tool_calls = [
      reply ?? { id: calls[0].id, type: "function", function: { name: "replyToCustomer", arguments: JSON.stringify({ text: this.closingText() }) } },
    ];
    this.context.maxToolCalls = Math.max(this.context.maxToolCalls, this.callsUsed + 1);
    this.callsUsed += 1;
  }

  /** O que dizer quando o repasse foi criado e a resposta é do servidor. Sem pergunta: a IA fica retida. */
  private closingText(): string {
    if (this.doubts.length > 0) return this.orderedText("orderDoubtSent");
    return this.closesOrder() || this.changesSentOrder() ? this.orderedText("orderSent") : this.safeText("withTeam");
  }

  private orderedText(which: SafeText): string {
    const shown = this.session.order || this.sentSummary();
    return `${shown ? "{{pedido}}\n\n" : ""}${this.safeText(which)}`;
  }

  /** O pedido que a equipe tem, sem recalcular: `{{pedido}}` pode mostrá-lo. */
  private sentSummary(): OrderState | undefined {
    const saved = this.session.saved;
    return saved && !this.session.state && (this.alreadySent() || ((this.handoffCreated || this.handoffSimulated) && this.orderStatus(true) === "sent")) ? saved : undefined;
  }

  /**
   * As ferramentas do catálogo que esta run ofereceu (as outras são desconhecidas) e o repasse com pedido em dúvida, que é devolvido ao modelo. No
   * follow-up o pedido de equipe nunca é descartado: segue para o desfecho `needs_human`.
   */
  owns(name: string): boolean {
    this.ran();
    return isOffered(name, this.run) || (name === "requestHandoff" && !this.context.followUp && (this.orderPending || this.repeatedClose()));
  }

  async handleTool(name: string, rawArgs: string): Promise<Record<string, unknown>> {
    return sealed(await this.execute(name, rawArgs));
  }

  /** O que já se disse na conversa e a fala de agora. */
  private talk(): { earlier: string; now: string } {
    const { history } = this.context;
    const last = history.map((m) => m.de !== "cliente").lastIndexOf(true);
    return { earlier: history.slice(0, last + 1).map((m) => m.texto).join("\n"), now: this.customerText };
  }

  private async execute(name: string, rawArgs: string): Promise<Record<string, unknown>> {
    const { ctx, session } = this;
    const organizationId = this.context.organizationId;
    const onCurrency = (currency: string) => (this.currency = currency);
    if (name === CATALOG_TOOL) {
      this.searchProgress.round = this.rounds;
      return projectToolResult(toolSpecByName(name)!, await runCatalogTool(ctx, organizationId, rawArgs, session, this.run.shop, this.searchProgress, this.talk(), onCurrency));
    }
    if (name === RECOMMEND_TOOL) {
      return projectToolResult(toolSpecByName(name)!, await runRecommendTool(ctx, organizationId, rawArgs, session, onCurrency));
    }
    if (name === ORDER_TOOL) {
      const order = await runOrderTool(ctx, organizationId, rawArgs, session, onCurrency, this.context.conversationId ?? undefined);
      if (order.status !== "ok") {
        this.orderPending = true;
        for (const text of doubtsOf(rawArgs, session)) this.doubts.push({ text, round: this.rounds });
      } else if (parseOrderArgs(rawArgs)?.action !== "ver") {
        this.doubts = this.doubts.filter((doubt) => doubt.round === this.rounds);
      }
      return projectToolResult(toolSpecByName(name)!, order);
    }
    if (!this.orderPending) {
      return { status: "descartado", motivo: "este pedido já foi passado para a equipe e não mudou: diga isso ao cliente, sem chamar requestHandoff de novo" };
    }
    return { status: "descartado", motivo: "o pedido ainda tem dúvidas: pergunte ao cliente antes de passar para a equipe" };
  }

  /**
   * Conferência na hora da resposta: valor digitado ou marcador inválido volta ao modelo UMA vez, e resposta que confirma
   * um valor errado do cliente ou dá o pedido por fechado sem repasse, também uma vez cada; a trava final decide o resto.
   */
  private refusal(text: string | null): { error: string } | null {
    if (!text) return null;
    this.noteOwnText(text);
    const check = this.render(text);
    let kind = "valor";
    let error: string;
    if (!check.ok) {
      const quoted = check.reason === "preco_digitado" && saidByCustomer(check.evidence, this.customerText);
      error = catalogRetryHint(check) + (quoted ? SAID_BY_CUSTOMER_HINT : "");
    } else if (this.confirmsWrongValue(text, check)) {
      kind = CONFIRMED_WRONG_VALUE;
      error = wrongValueHint(this.customerText, { session: this.session, rendered: check });
    } else if (this.claimsOpenOrder(text) && !this.teamKnows() && this.canRedoWithHandoff()) {
      kind = ORDER_NOT_HANDED_OFF;
      error = this.doubts.length > 0 ? ORDER_IN_DOUBT_HINT : ORDER_NOT_HANDED_OFF_HINT;
    } else return null;
    if (this.retried.has(kind)) return null;
    this.retried.add(kind);
    console.warn(JSON.stringify({ event: "attendantCatalogGuard", path: "retry", reason: check.ok ? kind : check.reason }));
    return { error };
  }

  private confirmsWrongValue(template: string, rendered: Extract<CatalogRender, { ok: true }>): boolean {
    return confirmedWrongValue(this.session, this.customerText, template, rendered, this.companyTexts()) !== null;
  }

  /** A resposta dá por fechado, ou por passado à equipe, um pedido que ainda está só na conversa? */
  private claimsOpenOrder(text: string): boolean {
    // O que ficou em dúvida ninguém sabe, mesmo sem pedido guardado ou com o anterior já entregue.
    if (this.doubts.length > 0) return claimsOrderHandedOff(text);
    const order = this.session.state ?? this.session.saved;
    if (!order || order.items.length === 0) return false;
    // "Já passei seu pedido" é verdade se a equipe está com ele. Já esteve, e o cliente fecha agora: ninguém está cuidando disso.
    if (this.alreadySent() && (this.team === "holding" || (this.team === "told" && !customerClosedOrder(this.context.history)))) return false;
    return claimsOrderHandedOff(text);
  }

  /** O pedido já estava com a equipe e os itens não mudaram neste turno (recalcular com "ver" não muda). */
  private alreadySent(): boolean {
    const { state, saved } = this.session;
    if (!saved || this.savedStatus !== "sent") return false;
    return itemsOf(state ?? saved) === itemsOf(saved);
  }

  /**
   * O cliente mudou neste turno um pedido que já tinha fechado: o repasse leva o pedido novo, sem pedir que ele feche de novo (a
   * próxima fala nem seria lida). Recuo ou desconto na mesma fala, item em dúvida ou pedido esvaziado: não.
   */
  private changesSentOrder(): boolean {
    const { state } = this.session;
    return this.savedStatus === "sent" && state !== undefined && state.items.length > 0 && !this.alreadySent() && this.doubts.length === 0 &&
      !this.passedUnconfirmed && !customerHoldsOrder(this.context.history);
  }

  /** Segundo "pode fechar" do mesmo pedido com a equipe ainda nele: não há o que passar de novo. Rejeitado ou devolvido, há. */
  private repeatedClose(): boolean {
    return this.doubts.length === 0 && this.team === "holding" && this.alreadySent() && onlyClosesOrder(this.context.history);
  }

  /**
   * Situação do pedido depois do turno. O enviado só reabre se os itens mudarem. O repasse só o envia quando é de fechamento:
   * uma dúvida sobre montagem também chama a equipe, e o cliente ainda não fechou nada. O que já estava fechado e mudou vai com o
   * repasse que levou esses itens.
   */
  private orderStatus(handoff: boolean): OrderStatus {
    if (this.alreadySent()) return "sent";
    if (handoff && this.changesSentOrder() && this.passedItems === itemsOf(this.session.state!)) return "sent";
    return handoff && customerClosedOrder(this.context.history) && this.doubts.length === 0 ? "sent" : "open";
  }

  /** O repasse deste turno é o fechamento do pedido? Consultar ("ver") não fecha: só a fala do cliente. */
  private closesOrder(): boolean {
    const order = this.session.state ?? this.session.saved;
    const involved = this.doubts.length > 0 || (order !== undefined && order.items.length > 0);
    return this.run.shop && involved && customerClosedOrder(this.context.history);
  }

  /** O repasse deste turno é por causa do pedido? Só este grava o pedido na hora e tem a rede de `armReply`. */
  private handoffTakesOrder(): boolean {
    return this.closesOrder() || this.changesSentOrder() || this.passedUnconfirmed;
  }

  private noteItemsPassed(): void {
    const order = this.session.state ?? this.session.saved;
    this.passedItems = order && itemsOf(order);
  }

  /** Repasse criado neste turno ou pedido na mesma rodada. No follow-up ele vira tarefa da equipe, sem passar por aqui. */
  private teamKnows(): boolean {
    return this.handoffInRound || this.handoffCreated || this.handoffSimulated || (Boolean(this.context.followUp) && this.handoffAsked);
  }

  /** Refazer custa o repasse e a resposta. Sem espaço para os dois, o servidor abre o repasse direto (`finish`). */
  private canRedoWithHandoff(): boolean {
    return this.simulated ? this.rounds + 2 <= SIMULATOR_ROUNDS : this.callsUsed + 2 <= (this.context.maxToolCalls ?? Infinity);
  }

  /** `refusal` aplicada ao estado do turno: recusada, a resposta some e a ferramenta devolve o motivo. */
  review(turn: { replyText: string; replyImageUrl: string | null; result: Record<string, unknown> }): {
    replyText: string | null;
    replyImageUrl: string | null;
    result: Record<string, unknown>;
  } {
    this.ran();
    const refused = this.refusal(turn.replyText);
    return refused ? { replyText: null, replyImageUrl: null, result: refused } : turn;
  }

  /** Textos da própria empresa: valores escritos neles (frete, pedido mínimo) podem ser repetidos. */
  private companyTexts() {
    const { knowledge, systemPrompt, humanInstruction, teamNotes } = this.context;
    return [knowledge, systemPrompt, humanInstruction, ...(teamNotes ?? []).map((n) => n.text)];
  }

  private render(text: string): CatalogRender {
    const rendered = renderReply(this.sessionForReply(text), text, {
      currency: this.currency,
      allowedTexts: this.companyTexts(),
      standingTexts: this.standingTexts(),
      catalogItems: this.citedItems,
      standingUnchecked: this.standingUnchecked,
    });
    if (!rendered.ok) return rendered;
    const language = replyLanguage(this.speech());
    return {
      ...rendered,
      text: priceTextIn(language, withoutRepeatedTitle(rendered.text)),
      photos: rendered.photos.map((photo) => ({ ...photo, caption: priceTextIn(language, photo.caption) })),
    };
  }

  /**
   * O resumo como o cliente o lê: no idioma dele. Pedido já enviado também tem `{{pedido}}` sem recalcular (é o que a equipe
   * recebeu); o que está em montagem precisa do preço de agora, e o marcador segue recusado até `montarPedido`.
   */
  private sessionForReply(text: string): CatalogSession {
    const { session } = this;
    const sent = !session.order && /\{\{\s*pedido\s*\}\}/.test(text) ? this.sentSummary() : undefined;
    const order = session.order ?? (sent ? { text: sent.summaryText, used: [] } : undefined);
    return order ? { ...session, order: { ...order, text: orderTextIn(replyLanguage(this.speech()), order.text) } } : session;
  }

  // ── Repasse ──

  private orderSummary(): string | undefined {
    return this.session.order?.text ?? this.session.state?.summaryText ?? this.session.saved?.summaryText;
  }

  /** O pedido e, à parte, o que ficou de fora dele: sem isto a equipe separaria um pedido incompleto como se fosse o final. */
  private teamSummary(): string | undefined {
    const doubts = [...new Set(this.doubts.map((doubt) => doubt.text))].slice(0, 10);
    const doubt = doubts.length > 0 ? `Ficou em dúvida e NÃO entrou no pedido: ${doubts.join("; ")}. Confira com o cliente antes de fechar.` : "";
    return [this.orderSummary(), doubt].filter(Boolean).join("\n\n") || undefined;
  }

  /** Com pedido, o resumo do sistema abre o do repasse (mesmo sem cálculo neste turno). Sem pedido, nada muda. */
  handoffFields(summary: unknown): { summary?: string } {
    const order = this.teamSummary();
    const marked = typeof summary === "string" && summary.includes("{{");
    if (!order && !marked) return {};
    // O pedido já abre o resumo; foto não existe aqui. O resto sai como o cliente veria, em português.
    const session: CatalogSession = { ...this.session };
    delete session.order;
    const written = (marker: string) => {
      const found = /\.foto\s*\}/.test(marker) ? null : renderReply(session, marker, { currency: this.currency });
      return found?.ok ? found.text : "";
    };
    const own = typeof summary === "string" ? (marked ? withoutMarkers(summary, written) : summary).slice(0, 1000) : "";
    return { summary: [order, own].filter(Boolean).join("\n\n") };
  }

  /**
   * O repasse foi criado: num fechamento ou na mudança de um pedido enviado, o pedido passa a "com a equipe" (com dúvida, é gravado aberto). Nunca lança: o repasse já
   * existe, e a falha aqui faria a nova tentativa parar nele e deixar o cliente sem resposta.
   */
  async saveForHandoff(): Promise<void> {
    this.handoffCreated = true;
    this.noteItemsPassed();
    const rendered = this.render(this.closingText());
    const safe = rendered.ok && !detectLeakedModelMarkup(rendered.text);
    await this.armReply(safe ? rendered.text : this.safeText("withTeam"));
    const state = this.session.state ?? this.session.saved;
    if (!state || state.items.length === 0 || !this.context.conversationId || !this.handoffTakesOrder()) return;
    try {
      await this.ctx.runMutation(internal.catalogOrders.internalSaveForHandoff, { conversationId: this.context.conversationId, state, status: this.orderStatus(true) });
    } catch (e) {
      console.warn(JSON.stringify({ event: "catalogOrderSaveFailed", error: e instanceof Error ? e.name : "erro" }));
    }
  }

  /**
   * Rede para o turno que morre depois do repasse (modelo fora do ar, resposta vazia, processo encerrado): só no repasse que leva o
   * pedido. `text` é o final, já conferido contra vazamento. Nunca lança.
   */
  private async armReply(text: string): Promise<void> {
    const { conversationId, agentMemberId, agentRunId, runStartedAt, mode, forceSuggest, needsDisclosure, disclosure } = this.context;
    if (!conversationId || !agentRunId || runStartedAt === undefined || this.context.followUp) return;
    if (!this.handoffTakesOrder()) return;
    try {
      await this.ctx.runMutation(internal.catalogHandoffReply.internalArm, {
        conversationId,
        agentMemberId,
        agentRunId,
        runStartedAt,
        suggest: forceSuggest === true || mode !== "autopilot",
        text,
        needsDisclosure: needsDisclosure ?? false,
        disclosure: disclosure ?? "",
      });
    } catch (e) {
      console.warn(JSON.stringify({ event: "catalogHandoffReplyFailed", error: e instanceof Error ? e.name : "erro" }));
    }
  }

  // ── Trava final e saída ──

  /**
   * Os preços entram AQUI, do cadastro. Nome, marca e variação vêm de planilha e o guard de vazamento da
   * rodada não os viu: ele roda de novo sobre o texto pronto e sobre cada legenda.
   */
  private decide(text: string): Verdict {
    const rendered = this.render(text);
    if (!rendered.ok) return this.block(rendered.reason);
    if (this.confirmsWrongValue(text, rendered)) return this.block(CONFIRMED_WRONG_VALUE);
    const leak = [rendered.text, ...rendered.photos.map((p) => p.caption)].map((t) => detectLeakedModelMarkup(t)).find(Boolean);
    if (leak) return this.block(LEAK_REASON);
    this.photos = rendered.photos;
    this.shown = citedCodes(this.session, text);
    this.runLog = rendered.used.length > 0 ? { catalogUsed: rendered.used } : {};
    return { ok: true, text: rendered.text };
  }

  private speech() {
    const { language, conversationLang, history } = this.context;
    return { language, conversationLang, customerText: this.customerText, ownText: this.ownText, history };
  }

  private noteOwnText(text: string): void {
    this.ownText = text;
    for (const { name } of this.session.products) {
      for (const { start, length } of findName(this.ownText, name)) this.ownText = this.ownText.slice(0, start) + " ".repeat(length) + this.ownText.slice(start + length);
    }
  }

  private safeText(which: SafeText): string {
    return safeReply(this.speech(), which);
  }

  /** Repasse por conta do servidor. `failed` = a mutation caiu, ou a conversa não tem lead: ninguém foi avisado. */
  private async serverHandoff(fields: { reason: string; summary?: string; suggestedActions: string[] }): Promise<"created" | "pending" | "held" | "failed"> {
    const { leadId, conversationId, agentMemberId, runStartedAt } = this.context;
    if (!leadId || !conversationId) return "failed";
    try {
      return await this.ctx.runMutation(internal.attendantCatalog.internalServerHandoff, {
        leadId,
        conversationId,
        agentMemberId,
        ...(runStartedAt !== undefined ? { turnStartedAt: runStartedAt } : {}),
        ...fields,
      });
    } catch (e) {
      console.warn(JSON.stringify({ event: "catalogHandoffFailed", error: e instanceof Error ? e.name : "erro" }));
      return "failed";
    }
  }

  private block(reason: string): Verdict {
    this.photos = [];
    this.runLog = { catalogBlocked: reason };
    console.warn(JSON.stringify({ event: "attendantCatalogGuard", path: "final", reason }));
    return { ok: false, reason };
  }

  /** Trava final. O que não passa vira texto seguro com repasse; follow-up não manda texto de reserva: falha o turno. */
  async finish(turn: {
    replyText: string;
    replyImageUrl: string | null;
    handoffRequestedThisRun: boolean;
  }): Promise<{ replyText: string; replyImageUrl: string | null; handoffRequestedThisRun: boolean }> {
    this.noteOwnText(turn.replyText);
    const verdict = this.decide(turn.replyText);
    if (verdict.ok) {
      const unbacked = !turn.handoffRequestedThisRun && (this.claimsOpenOrder(turn.replyText) || this.repeatsQuestion(turn.replyText));
      if (!unbacked || (this.context.followUp && this.handoffAsked)) return { ...turn, replyText: verdict.text };
      if (this.context.followUp) throw new Error(`Catálogo: resposta recusada (${ORDER_NOT_HANDED_OFF})`);
      return await this.handOffOrder(turn, verdict.text);
    }
    if (this.context.followUp) throw new Error(`Catálogo: resposta recusada (${verdict.reason})`);
    let teamTold = turn.handoffRequestedThisRun;
    if (!teamTold) {
      const leaked = verdict.reason === LEAK_REASON;
      const outcome = await this.serverHandoff({
        reason: leaked ? "O catálogo tem um cadastro com texto que não pode ir ao cliente" : "A IA não conseguiu informar um preço com segurança",
        summary: "O cliente perguntou sobre o catálogo ou um preço e a resposta foi barrada pela conferência do catálogo.",
        suggestedActions: [
          leaked
            ? "Conferir nome, marca, link e variações do cadastro no catálogo e responder o cliente"
            : "Conferir o cadastro no catálogo e responder o valor",
        ],
      });
      teamTold = outcome === "created" || outcome === "pending";
      if (outcome === "created") {
        this.handoffCreated = true;
        await this.armReply(this.safeText("value"));
      }
    }
    return { replyText: this.safeText(teamTold ? "value" : "valueAlone"), replyImageUrl: null, handoffRequestedThisRun: teamTold };
  }

  /**
   * O modelo insistiu em dizer que o pedido foi fechado sem chamar o repasse. A frase dele não basta: o servidor só abre o
   * repasse se o CLIENTE pediu para fechar. Sem isso, ou se a criação falhar, sai um texto que diz o que há e pergunta (o
   * "sim" fecha no próximo turno). Com dúvida em aberto o repasse a leva escrita, e a resposta não diz que está fechado.
   * A pergunta não sai duas vezes seguidas: na segunda o repasse é aberto mesmo sem a confirmação, e o pedido segue aberto.
   */
  private async handOffOrder<T extends { replyText: string; handoffRequestedThisRun: boolean }>(turn: T, text: string): Promise<T> {
    const doubt = this.doubts.length > 0;
    const closed = customerClosedOrder(this.context.history);
    const askedBefore = serverJustAsked(this.context.history);
    this.passedUnconfirmed = !closed && askedBefore;
    const outcome = closed || askedBefore
      ? await this.serverHandoff({
          reason: !closed ? "Pedido anotado, sem confirmação clara do cliente" : doubt ? "Pedido com dúvida para a equipe concluir" : "Pedido para a equipe concluir",
          ...this.handoffFields(
            closed
              ? "O cliente pediu para fechar na conversa. Confira com ele e combine pagamento e entrega."
              : "A IA perguntou se podia passar o pedido e não entendeu a resposta do cliente. Leia a conversa e confirme com ele antes de separar.",
          ),
          suggestedActions: [
            ...(doubt ? ["Resolver com o cliente o que ficou em dúvida no pedido"] : []),
            closed ? "Conferir o pedido e combinar pagamento e entrega com o cliente" : "Confirmar com o cliente se o pedido é para fechar",
          ],
        })
      : "unasked";
    console.warn(JSON.stringify({ event: "attendantCatalogGuard", path: "handoff", reason: ORDER_NOT_HANDED_OFF, outcome }));
    if (outcome === "created" || outcome === "pending") {
      if (outcome === "created") await this.saveForHandoff();
      // Repasse que já estava aberto: a equipe foi avisada, mas não desta dúvida.
      const replyText = doubt && outcome === "pending" ? this.safeOrderText("withTeam") : this.textAfterHandoff(turn.replyText, text);
      return { ...turn, replyText, ...(outcome === "created" ? { handoffRequestedThisRun: true } : {}) };
    }
    return { ...turn, replyText: this.safeOrderText(doubt ? "orderDoubt" : "orderOpen") };
  }

  /** Repasse aberto pelo servidor: a frase do modelo vale, salvo dúvida em aberto, pedido sem confirmação ou a pergunta repetida. */
  private textAfterHandoff(said: string, rendered: string): string {
    if (this.passedUnconfirmed) return this.safeOrderText("withTeam");
    if (this.doubts.length > 0) return this.safeOrderText("orderDoubtSent");
    return askedToPass(said) ? this.safeOrderText("orderSent") : rendered;
  }

  /** O modelo copiou do histórico a pergunta do servidor, que o cliente acabou de responder? */
  private repeatsQuestion(text: string): boolean {
    const order = this.session.state ?? this.session.saved;
    return askedToPass(text) && serverJustAsked(this.context.history) && (this.doubts.length > 0 || (order?.items.length ?? 0) > 0);
  }

  /** O texto fixo passa pela trava, que tira as fotos da resposta recusada e mostra o pedido que mudou neste turno. */
  private safeOrderText(which: SafeText): string {
    const text = this.safeText(which);
    const verdict = this.decide(this.orderedText(which));
    return verdict.ok ? verdict.text : text;
  }

  /** Foto do catálogo na resposta impede a resposta em áudio, como o flyer. */
  voiceFields(): { hasImage?: true } {
    return this.photos.length > 0 ? { hasImage: true } : {};
  }

  /**
   * Último passo antes do commit: fotos preparadas, balões e pedido. Sem balões (follow-up, áudio, flyer,
   * pergunta de presença ou cancelamento da agenda: a marca e a pergunta ficam na mesma mensagem)
   * ou com foto que não deu para preparar, a linha da foto vira a legenda; o marcador nunca vai ao cliente.
   * `text` só vem quando mudou. O pedido é gravado quando a resposta sai (ou o rascunho é aprovado).
   */
  async prepareOutput(input: { text: string; bubbles: boolean; handoff: boolean }) {
    const bubbles = input.bubbles && !this.context.followUp;
    const photos: ReplyPhoto<Id<"files">>[] = [];
    const lines: string[] = [];
    for (const photo of this.photos) {
      const fileId = bubbles ? await prepareCatalogPhoto(this.ctx, this.context, photo.imageUrl) : null;
      if (fileId) photos.push({ fileId, caption: photo.caption });
      lines.push(fileId ? photoLine(photos.length, photo.caption) : photo.caption);
    }
    if (!this.runLog.catalogBlocked) await this.recordOffers();
    return {
      fileIds: photos.map((p) => p.fileId),
      commitArgs: {
        ...(lines.length > 0 ? { text: replacePhotoLines(input.text, (n) => lines[n - 1] ?? "") } : {}),
        ...(bubbles ? { bubbles: true, ...(photos.length > 0 ? { photos } : {}) } : {}),
        ...(this.session.state && !this.runLog.catalogBlocked
          ? { order: { ...this.session.state, status: this.orderStatus(input.handoff) } }
          : {}),
      },
    };
  }

  /** Medição: da recomendação e das combinações, só o que a resposta apresentou (o pedido pode vir no próximo turno). Falhar aqui não derruba a resposta. */
  private async recordOffers(): Promise<void> {
    const { recommendation = new Set<string>(), pairing = new Set<string>() } = this.session.offered ?? {};
    const all = [
      ...[...recommendation].map((code) => ({ code, origin: "recommendation" as const })),
      ...[...pairing].filter((code) => !recommendation.has(code)).map((code) => ({ code, origin: "pairing" as const })),
    ];
    const offers = all.filter((offer) => this.shown.has(offer.code));
    if (offers.length === 0 || !this.context.conversationId) return;
    try {
      await this.ctx.runMutation(internal.catalogOrders.internalRecordOffers, { conversationId: this.context.conversationId, offers });
    } catch (e) {
      console.warn(JSON.stringify({ event: "catalogOffersFailed", error: e instanceof Error ? e.message.slice(0, 120) : "erro" }));
    }
  }

  // ── Simulador: as mesmas decisões, contadas em `actions` em vez de gravadas ──

  async simulateTool(tc: ChatToolCall, actions: Notes): Promise<ChatMessage> {
    const name = tc.function.name;
    const result = await this.execute(name, tc.function.arguments);
    if (name === ORDER_TOOL) {
      actions.push(
        result.status === "ok"
          ? "Calculou o pedido pelo catálogo"
          : `Pedido sem total: ${((result.problemas as string[] | undefined) ?? [String(result.erro)]).join(" | ")}`
      );
    } else if (name === CATALOG_TOOL) {
      actions.push(result.status === "ok" ? `Consultou o catálogo (${String(result.total)} resultado(s))` : `Consultou o catálogo: ${String(result.erro)}`);
    } else if (name === RECOMMEND_TOOL) {
      actions.push(
        result.status === "ok"
          ? `Recomendou pelo perfil (${String((result.produtos as unknown[] | undefined)?.length ?? 0)} resultado(s))`
          : `Recomendação: ${String(result.erro ?? result.orientacao)}`
      );
    }
    // O laço do simulador é mais curto que o da produção: sem este aviso ele acabava no meio das consultas, sem resposta.
    const last = this.rounds >= SIMULATOR_ROUNDS - 1 ? { ultima_rodada: "responda agora com replyToCustomer, sem chamar outra ferramenta" } : {};
    return { role: "tool", tool_call_id: tc.id, content: JSON.stringify({ ...sealed(result), ...last }) };
  }

  /** `refusal` no simulador: recusada, o motivo já volta ao modelo como resultado da ferramenta. */
  simulateRefusal(reply: string | null, tc: ChatToolCall, messages: ChatMessage[]): boolean {
    const refused = this.refusal(reply);
    if (refused) messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(refused) });
    return refused !== null;
  }

  /** Repasse simulado: conta o pedido que iria junto (no follow-up a equipe é avisada por tarefa, sem o pedido). */
  noteHandoff(name: string, actions: Notes): void {
    if (name !== "requestHandoff" || this.context.followUp) return;
    this.handoffSimulated = true;
    this.noteItemsPassed();
    const summary = this.teamSummary();
    if (summary) actions.push(`O repasse levaria o pedido calculado:\n${summary}`);
  }

  simulateFinish(
    turn: { reply: string; replyImageUrl: string | null },
    actions: Notes
  ): { reply: string | null; replyImageUrl: string | null } {
    this.noteOwnText(turn.reply);
    const verdict = this.decide(turn.reply);
    if (verdict.ok) {
      if ((this.claimsOpenOrder(turn.reply) || this.repeatsQuestion(turn.reply)) && !this.teamKnows()) {
        if (this.context.followUp) {
          actions.push(`A resposta dá o pedido por fechado sem avisar a equipe (${ORDER_NOT_HANDED_OFF}): em produção o follow-up falha e nada é enviado`);
          return { reply: null, replyImageUrl: null };
        }
        const doubt = this.doubts.length > 0;
        const closed = customerClosedOrder(this.context.history);
        this.passedUnconfirmed = !closed && serverJustAsked(this.context.history);
        if (!closed && !this.passedUnconfirmed) {
          actions.push("A resposta dá o pedido por fechado sem o cliente ter fechado: em produção sai um texto padrão que pergunta, sem repasse");
          return { ...turn, reply: this.safeOrderText(doubt ? "orderDoubt" : "orderOpen") };
        }
        actions.push("A resposta dá o pedido por fechado sem repasse: em produção o sistema cria o repasse");
        this.noteHandoff("requestHandoff", actions);
        const reply = this.textAfterHandoff(turn.reply, verdict.text);
        if (reply !== verdict.text) return { ...turn, reply };
      }
      if (this.photos.length > 0 && !turn.replyImageUrl && !this.context.followUp) {
        actions.push(`Enviaria ${this.photos.length} foto(s) do catálogo, com nome e preço na legenda`);
      }
      return { ...turn, reply: verdict.text };
    }
    const effect = this.context.followUp ? "o follow-up falha e nada é enviado" : "sai o texto padrão com repasse";
    actions.push(`A conferência do catálogo barrou a resposta (${verdict.reason}): em produção ${effect}`);
    return { reply: this.context.followUp ? null : this.safeText("value"), replyImageUrl: null };
  }

  /** Resposta e pedido devolvidos pelo simulador. Com balões as linhas `[foto N: …]` ficam: é onde a foto sairia. */
  simulatedResult(reply: string | null, hasFlyer: boolean): { reply: string | null; order?: SimulatedOrder } {
    // Acabaram as rodadas do simulador depois do repasse: em produção o cliente recebe o fechamento.
    if (reply === null && this.handoffSimulated && !this.context.followUp && this.rounds >= SIMULATOR_ROUNDS) {
      const rendered = this.render(this.closingText());
      reply = rendered.ok ? rendered.text : this.safeText("withTeam");
    }
    const captionsOnly = hasFlyer || Boolean(this.context.followUp);
    const changed = this.runLog.catalogBlocked ? undefined : this.session.state;
    const state = changed ?? this.session.saved;
    const status = this.runLog.catalogBlocked && !this.handoffSimulated ? this.savedStatus : this.orderStatus(this.handoffSimulated);
    return {
      reply: reply !== null && captionsOnly ? replacePhotoLines(reply, (n) => this.photos[n - 1]?.caption ?? "") : reply,
      ...(state ? { order: { ...state, status } } : {}),
    };
  }
}

// ── Saída em balões (dentro das mutations) ──────────────────────────────────

/** Campos do catálogo nos commits do atendente (envio direto e rascunho). */
export const catalogCommitArgs = {
  // A resposta sai em balões (`lib/replyParts`), com as fotos preparadas pela action.
  bubbles: v.optional(v.boolean()),
  photos: v.optional(v.array(v.object({ fileId: v.id("files"), caption: v.string() }))),
  order: v.optional(v.object({ ...catalogOrderStateValidator.fields, status: v.union(v.literal("open"), v.literal("sent")) })),
};

type CommitFields = {
  bubbles?: boolean;
  photos?: ReplyPhoto<Id<"files">>[];
  order?: OrderState & { status: OrderStatus };
};

/** O que o rascunho guarda para a aprovação dividir e gravar. */
export function catalogDraftFields(args: CommitFields): CommitFields {
  return {
    ...(args.bubbles ? { bubbles: true } : {}),
    ...(args.order ? { order: args.order } : {}),
    ...(args.photos && args.photos.length > 0 ? { photos: args.photos } : {}),
  };
}

/** Resposta aberta em partes: `firstMessage` sobrepõe os campos da mensagem principal; `sendRest` manda o resto. */
export type ReplyParts = {
  firstMessage: { content?: string; contentType?: "text" | "image"; attachments?: Id<"files">[] };
  count: number;
  sendRest: (firstMessageId: Id<"messages">, member: Doc<"teamMembers">) => Promise<void>;
};

/** Grava o pedido e divide a resposta. Sem campos do catálogo não lê nem grava nada. */
export async function openReplyParts(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  fields: CommitFields,
  text: string,
  now: number
): Promise<ReplyParts> {
  if (fields.order) await saveOrderCore(ctx, conversation, fields.order, now);
  const parts = fields.bubbles ? splitReply(text, fields.photos) : [];
  const first = parts[0];
  if (!first) return { firstMessage: {}, count: 1, sendRest: async () => {} };
  return {
    firstMessage: {
      content: first.text,
      ...(first.fileId ? { contentType: "image" as const, attachments: [first.fileId] } : {}),
    },
    count: parts.length,
    sendRest: async (firstMessageId, member) => {
      if (first.fileId) await linkPhoto(ctx, first.fileId, firstMessageId, conversation.organizationId);
      if (parts.length > 1) await insertReplyParts(ctx, { conversation, member, firstMessageId, parts, now });
    },
  };
}

/** Rascunho aprovado: cada mensagem ganha a SUA linha de `files` (o vínculo é 1:1), sobre o mesmo blob. */
export async function openDraftParts(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  aiDraft: object,
  text: string,
  now: number
): Promise<ReplyParts> {
  const draft = aiDraft as CommitFields;
  if (!draft.bubbles) return await openReplyParts(ctx, conversation, { order: draft.order }, text, now);
  // Só sobrou linha de foto que não existe: não há o que enviar, e a linha não pode sair como texto.
  const kept = splitReply(text, draft.photos).map((part) => part.fileId);
  if (kept.length === 0) throw new ConvexError("A resposta ficou vazia: escreva um texto ou mantenha uma das fotos do rascunho.");
  const photos: ReplyPhoto<Id<"files">>[] = [];
  const lines: string[] = [];
  for (const photo of draft.photos ?? []) {
    const fileId = kept.includes(photo.fileId) ? await copyFile(ctx, conversation, photo.fileId, now) : null;
    if (fileId) photos.push({ fileId, caption: photo.caption });
    lines.push(fileId ? photoLine(photos.length, photo.caption) : photo.caption);
  }
  const finalText = replacePhotoLines(text, (n) => lines[n - 1] ?? "");
  return await openReplyParts(ctx, conversation, { ...draft, photos }, finalText, now);
}

async function copyFile(ctx: MutationCtx, conversation: Doc<"conversations">, fileId: Id<"files">, now: number): Promise<Id<"files"> | null> {
  const file = await ctx.db.get(fileId);
  if (!file || file.organizationId !== conversation.organizationId) return null;
  return await insertFileRow(ctx, {
    organizationId: file.organizationId,
    storageId: file.storageId,
    name: file.name,
    mimeType: file.mimeType,
    size: file.size,
    fileType: "message_attachment",
    ...(file.uploadedBy ? { uploadedBy: file.uploadedBy } : {}),
    ...(file.sourceUrl ? { sourceUrl: file.sourceUrl } : {}),
    createdAt: now,
  });
}

async function linkPhoto(ctx: MutationCtx, fileId: Id<"files">, messageId: Id<"messages">, organizationId: Id<"organizations">): Promise<void> {
  const file = await ctx.db.get(fileId);
  if (file && file.organizationId === organizationId) await ctx.db.patch(fileId, { messageId });
}

/**
 * Balões 2 em diante: cada um é uma mensagem própria, criada logo depois da primeira (o intervalo por
 * conversa mantém a ordem no envio). Para atividade, `message.sent`, métricas e teto a resposta é UMA só,
 * a primeira mensagem. Remetente e origem (run ou rascunho aprovado) vêm dela.
 */
async function insertReplyParts(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    member: Doc<"teamMembers">;
    firstMessageId: Id<"messages">;
    parts: { text: string; fileId?: Id<"files"> }[];
    now: number;
  }
): Promise<void> {
  const firstMessage = await ctx.db.get(args.firstMessageId);
  const { agentRunId, aiDraft, via } = (firstMessage?.metadata ?? {}) as Record<string, unknown>;
  for (let index = 1; index < args.parts.length; index++) {
    const part = args.parts[index];
    const fresh = (await ctx.db.get(args.conversation._id)) ?? args.conversation;
    const createdAt = args.now + index;
    // leadContact: via-applyOutbound (ai: balão seguinte da resposta)
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: fresh.organizationId,
      conversationId: fresh._id,
      leadId: fresh.leadId,
      direction: "outbound",
      senderId: firstMessage?.senderId,
      senderType: "ai",
      content: part.text,
      contentType: part.fileId ? "image" : "text",
      ...(part.fileId ? { attachments: [part.fileId] } : {}),
      isInternal: false,
      metadata: {
        ...(agentRunId ? { agentRunId } : {}),
        ...(aiDraft ? { aiDraft } : {}),
        ...(via ? { via } : {}),
        replyPart: index,
      },
      createdAt,
    }));
    if (part.fileId) await linkPhoto(ctx, part.fileId, messageId, fresh.organizationId);
    await applyOutboundMessageSideEffects(ctx, { conversation: fresh, member: args.member, messageId, contact: "ai", now: createdAt, continuation: true });
    await scheduleMessageTranslation(ctx, { messageId, role: "display", conversation: fresh });
  }
}
