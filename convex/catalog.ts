/**
 * Catálogo de produtos (módulo opcional `catalog`).
 *
 * Quem vê e quem edita cada item: `lib/catalogAccess.ts` (porta única). Com o
 * módulo desligado as leituras devolvem vazio e as escritas recusam.
 * Regras (validação, preço, busca) em `lib/catalog.ts` e `lib/catalogImport.ts`.
 */
import { ConvexError, v } from "convex/values";
import { paginationOptsValidator } from "convex/server";
import { internal } from "./_generated/api";
import { query, mutation, internalQuery, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getModules } from "./lib/orgModules";
import {
  aiCatalogViewer,
  assertCanEditItem,
  assertCanImportCatalog,
  assertCanWriteSomeItem,
  canEditItem,
  canSetAvailability,
  getVisibleItem,
  getVisibleItemByCode,
  ITEM_AVAILABILITY_DENIED,
  ITEM_EDIT_DENIED,
  listVisibleItems,
  MAX_SEARCH_RESULTS,
  PRIVATE_NOT_AVAILABLE,
  requireCatalogMember,
  requireCatalogReader,
  resolveItemScopeChange,
  searchVisibleItems,
  searchVisibleTerm,
  viewerCapabilities,
  visibleItemsBySortName,
  type CatalogView,
  type CatalogViewer,
  type ItemScope,
  type ItemSelection,
} from "./lib/catalogAccess";
import { AVAILABILITY_ORDER, CatalogValidationError, applyBulkChange, normalizeProduct, type CatalogProductData } from "./lib/catalog";
import { offerSignature } from "./lib/catalogAi";
import { availableFirst, isExcluded } from "./lib/catalogAlternatives";
import { attendantSelection } from "./lib/catalogAttendant";
import { readVisibleFacets } from "./lib/catalogFacets";
import { availabilityStateOf, planAvailabilityChange, stampAvailabilityChange, type AvailabilityAuditRow } from "./lib/catalogAvailabilityOps";
import { flagPeople, OPEN_FLAGS_ROW_CAP, openFlagCount, reassignItemFlags } from "./lib/catalogFlagOps";
import { getVisibleRun, recordChange, snapshotOf } from "./lib/catalogImportRunOps";
import { openItemWrites } from "./lib/catalogItemStore";
import {
  itemAccessFields,
  itemAccessReader,
  itemAttachments,
  itemAttachmentView,
  itemFields,
  itemFieldView,
  itemPricing,
  itemPricingFields,
} from "./lib/catalogItemView";
import {
  auditItem,
  createItemArgs,
  createItemCore,
  importItemsArgs,
  importItemsCore,
  importItemsResult,
  itemScopeArgs,
  MAX_IMPORT_BATCH,
  priceSnapshot,
  sameContent,
  scopeSnapshot,
  updateItemArgs,
  updateItemCore,
  withScope,
} from "./lib/catalogItemOps";
import { boundedPage, catalogItemFiltersValidator, resolveItemFilters } from "./lib/catalogListFilter";
import { matchProfile, PROFILE_LIMITS, readProfile, resolveWanted, writeProfile } from "./lib/catalogProfile";
import { assertPriceInstant } from "./lib/catalogPrice";
import { asTrait, loadTraits } from "./lib/catalogProfileStore";
import { assertShopExtension } from "./lib/catalogSettings";
import { carriedItemFields, scopeFields } from "./lib/catalogScope";
import { catalogFacetValueValidator, catalogFieldsValidator, catalogViewValidator, catalogVisibilityValidator, isSellable } from "./lib/catalogTypes";
import { CATALOG_ATTACHMENT_KIND, CATALOG_IMAGE_KIND, discardLooseUploads, registerCatalogUpload } from "./lib/catalogImageOps";
import { containsWords, PAIRING_LIMITS, suggestionsFor } from "./lib/catalogPairing";
import { resolvePairingGroups } from "./lib/catalogPairingOps";
import { MAX_ORDER_ITEMS } from "./lib/catalogOrder";
import { foldForSearch } from "./lib/searchFold";
import { catalogAvailabilityValidator, catalogItemTypeValidator, catalogPriceModeValidator } from "./schema";
import schema from "./schema";
import { catalogActor } from "./lib/catalogSideEffects";

export { AUTO_CODE_TYPED, CODE_IN_USE, MAX_IMPORT_BATCH, REPEATED_IN_FILE } from "./lib/catalogItemOps";
/** `limit` da busca: piso 1, padrão 10, teto 50. */
const DEFAULT_RESULTS = 10;
const MAX_RESULTS = 50;
export const ATTENDANT_RESULTS = 5;

const productDocFields = {
  ...schema.tables.catalogItems.validator.fields,
  _id: v.id("catalogItems"),
  _creationTime: v.number(),
};
const productDoc = v.object(productDocFields);
/** O item inteiro + responsável e o que a pessoa pode fazer nele. */
const productView = v.object({ ...productDocFields, ...itemAccessFields });

/**
 * O que a pessoa pode fazer no catálogo, pela porta (as telas leem daqui; não refaça a regra no navegador).
 * `null` = módulo desligado ou sem acesso. Por item: `canEdit` e `canSetAvailability` das listas e da ficha.
 */
export const getViewerAccess = query({
  args: { organizationId: v.id("organizations") },
  returns: v.union(
    v.null(),
    v.object({
      /** Edita ao menos os próprios itens. */
      canWrite: v.boolean(),
      /** Alcança o item de qualquer pessoa, e pode cadastrar em nome dela. */
      canEditAll: v.boolean(),
      canManage: v.boolean(),
      /** Com `canEditAll: false`, a planilha só cria e altera itens em nome próprio. */
      canImport: v.boolean(),
      canExport: v.boolean(),
      seesManagement: v.boolean(),
      allowedNewItem: v.object({ own: v.array(catalogVisibilityValidator), company: v.array(catalogVisibilityValidator) }),
      memberItems: v.object({
        enabled: v.boolean(),
        allowAdmins: v.boolean(),
        allowTeam: v.boolean(),
        defaultVisibility: v.union(v.literal("team"), v.literal("admins")),
        teamUpdatesAvailability: v.boolean(),
      }),
      labels: v.object({ singular: v.string(), plural: v.string() }),
      /** `false` = nome padrão: a tela usa o texto traduzido dela. */
      customLabels: v.boolean(),
      extensions: v.object({ shop: v.boolean() }),
    }),
  ),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer) return null;
    const { memberItems, labels, customLabels, extensions } = viewer.settings;
    return { ...viewerCapabilities(viewer), memberItems, labels, customLabels, extensions };
  },
});

export const listProducts = query({
  args: { organizationId: v.id("organizations"), paginationOpts: paginationOptsValidator },
  returns: v.any(),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer) return { page: [], isDone: true, continueCursor: "" };
    return await listVisibleItems(ctx, viewer, { paginationOpts: boundedPage(args.paginationOpts) });
  },
});

const itemRowFields = {
  _id: v.id("catalogItems"),
  code: v.string(),
  externalCode: v.optional(v.string()),
  name: v.string(),
  brand: v.optional(v.string()),
  category: v.optional(v.string()),
  itemType: v.optional(catalogItemTypeValidator),
  priceMode: v.optional(catalogPriceModeValidator),
  /** Preço BASE: é o que a edição rápida grava de volta. O vigente a tela resolve com `effectivePrice(linha, agora)`. */
  priceCents: v.number(),
  compareAtPriceCents: v.optional(v.number()),
  scheduledPrices: schema.tables.catalogItems.validator.fields.scheduledPrices,
  availability: catalogAvailabilityValidator,
  visible: v.boolean(),
  image: v.optional(v.string()),
  variantCount: v.number(),
  ownVariantPrices: v.array(v.number()),
  /** Chaves das características do perfil que o produto já tem (filtro "Sem perfil"). */
  profileKeys: v.optional(v.array(v.string())),
  /** Etiquetas do produto (filtro "Etiqueta"); ausente = nenhuma. */
  tags: v.optional(v.array(v.string())),
};

/**
 * `openFlags` de uma linha de lista ou busca. Opcional no TIPO de propósito: o cliente deriva o tipo da linha daqui e
 * monta linhas por conta própria; o servidor sempre envia.
 */
async function rowFlags(ctx: QueryCtx, itemId: Id<"catalogItems">): Promise<{ openFlags?: number }> {
  return { openFlags: await openFlagCount(ctx, itemId, OPEN_FLAGS_ROW_CAP) };
}

function itemRow(p: Doc<"catalogItems">, traits: ReturnType<typeof asTrait>[]) {
  return {
    _id: p._id,
    code: p.code,
    ...(p.externalCode ? { externalCode: p.externalCode } : {}),
    name: p.name,
    ...(p.brand ? { brand: p.brand } : {}),
    ...(p.category ? { category: p.category } : {}),
    ...(p.itemType ? { itemType: p.itemType } : {}),
    ...(p.priceMode ? { priceMode: p.priceMode } : {}),
    priceCents: p.priceCents,
    ...(p.compareAtPriceCents !== undefined ? { compareAtPriceCents: p.compareAtPriceCents } : {}),
    availability: p.availability,
    visible: p.visible,
    ...(p.scheduledPrices?.length ? { scheduledPrices: p.scheduledPrices } : {}),
    ...(p.imageUrls[0] ? { image: p.imageUrls[0] } : {}),
    variantCount: p.variants.length,
    ownVariantPrices: p.variants.flatMap((variant) => (variant.priceCents === undefined ? [] : [variant.priceCents])),
    ...(traits.length > 0 ? { profileKeys: Object.keys(readProfile(p.attributes, traits).profile) } : {}),
    ...(p.tags.length > 0 ? { tags: p.tags } : {}),
  };
}

const pageResultFields = {
  isDone: v.boolean(),
  continueCursor: v.string(),
  splitCursor: v.optional(v.union(v.string(), v.null())),
  pageStatus: v.optional(v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())),
};

/** Tela que carrega a lista inteira e filtra no navegador; lista nova usa `listItems`. */
export const listProductRows = query({
  args: { organizationId: v.id("organizations"), paginationOpts: paginationOptsValidator },
  returns: v.object({ page: v.array(v.object({ ...itemRowFields, searchText: v.string() })), ...pageResultFields }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer) return { page: [], isDone: true, continueCursor: "" };
    const result = await listVisibleItems(ctx, viewer, { paginationOpts: boundedPage(args.paginationOpts) });
    const traits = (await loadTraits(ctx, args.organizationId)).map(asTrait);
    return {
      ...result,
      page: result.page.map((p) => ({
        ...itemRow(p, traits),
        // A busca da tela acha também pelo código externo (o atendente não: fica fora do `searchText` salvo).
        searchText: p.externalCode ? `${p.searchText} ${foldForSearch(p.externalCode)}` : p.searchText,
      })),
    };
  },
});

const listedItem = v.object({
  ...itemRowFields,
  ...itemAccessFields,
  ownerMemberId: v.optional(v.id("teamMembers")),
  fields: v.optional(catalogFieldsValidator),
  quantity: v.optional(v.number()),
  availabilityNote: v.optional(v.string()),
  availabilityUpdatedAt: v.optional(v.number()),
  /** Sinalizações abertas do item, contadas até 10 (10 = "9+"). Sempre vem; opcional no tipo porque a tela monta linhas. */
  openFlags: v.optional(v.number()),
});

/**
 * Lista paginada com filtros no servidor, só do que a pessoa vê (inclusive ocultos para a IA; filtre por `visible`).
 *
 * Contrato da página: no máximo `numItems` (teto 200), e pode vir CURTA OU VAZIA com `isDone: false`. Categoria,
 * disponibilidade e `visible` têm índice; marca, etiqueta, `missing`, preço, tipo e campos do ramo (e o segundo filtro de
 * índice) se conferem na página lida. Siga o cursor até `isDone`; com filtro sem índice, peça páginas grandes. Mudou a visão, um filtro ou o
 * `now`: recomece do início.
 *
 * Ordem: por nome dentro de cada faixa, os da equipe antes dos de gestão (gestão sem filtro de índice em "all": tudo por
 * nome). `now` é obrigatório com faixa de preço, que compara o preço vigente.
 */
export const listItems = query({
  args: {
    organizationId: v.id("organizations"),
    view: v.optional(catalogViewValidator),
    filters: v.optional(catalogItemFiltersValidator),
    now: v.optional(v.number()),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({ page: v.array(listedItem), ...pageResultFields }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer) return { page: [], isDone: true, continueCursor: "" };
    const select = await resolveItemFilters(ctx, args.organizationId, args.filters, args.now);
    const result = await listVisibleItems(ctx, viewer, { view: args.view, select, paginationOpts: boundedPage(args.paginationOpts) });
    const traits = (await loadTraits(ctx, args.organizationId)).map(asTrait);
    const accessOf = itemAccessReader(ctx, viewer);
    const page = await Promise.all(
      result.page.map(async (p) => ({
        ...itemRow(p, traits),
        ...(await accessOf(p)),
        ...(p.ownerMemberId ? { ownerMemberId: p.ownerMemberId } : {}),
        ...(p.fields ? { fields: p.fields } : {}),
        ...(p.quantity !== undefined ? { quantity: p.quantity } : {}),
        ...(p.availabilityNote ? { availabilityNote: p.availabilityNote } : {}),
        ...(p.availabilityUpdatedAt !== undefined ? { availabilityUpdatedAt: p.availabilityUpdatedAt } : {}),
        ...(await rowFlags(ctx, p._id)),
      })),
    );
    return { ...result, page };
  },
});

/**
 * Categorias, marcas e etiquetas em uso, com a contagem, para montar os filtros sem baixar o catálogo. Só do que a pessoa
 * vê na `view` (as mesmas faixas de `listItems`): valor que só existe em item de gestão de outra pessoa não aparece nem
 * conta. `value` serve direto em `filters`. `partial` = há valores fora da lista. Item anterior ao backfill
 * (`opsCatalog:internalBackfillCatalogWords`) e ainda não regravado não entra.
 */
export const listFilterOptions = query({
  args: { organizationId: v.id("organizations"), view: v.optional(catalogViewValidator) },
  returns: v.object({
    categories: v.array(catalogFacetValueValidator),
    brands: v.array(catalogFacetValueValidator),
    tags: v.array(catalogFacetValueValidator),
    partial: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer) return { categories: [], brands: [], tags: [], partial: false };
    return await readVisibleFacets(ctx, viewer, args.view);
  },
});

export const getProduct = query({
  args: { organizationId: v.id("organizations"), productId: v.id("catalogItems") },
  /** `openFlags`: como nas linhas de `listItems`. */
  returns: v.union(v.null(), v.object({ ...productView.fields, openFlags: v.number() })),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    const item = viewer && (await getVisibleItem(ctx, viewer, args.productId));
    if (!viewer || !item) return null;
    return { ...item, ...(await itemAccessReader(ctx, viewer)(item)), openFlags: await openFlagCount(ctx, item._id, OPEN_FLAGS_ROW_CAP) };
  },
});

/**
 * Ficha do item numa leitura só. `null` = não existe, é de outra organização ou a pessoa não vê. `now` vem do cliente (o
 * preço vigente depende dele); os endereços dos anexos valem enquanto o arquivo existir. Histórico e sinalizações têm
 * queries próprias (`catalogAvailability.listAvailabilityHistory`, `catalogFlags`).
 */
export const getItemDetail = query({
  args: { organizationId: v.id("organizations"), itemId: v.string(), now: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      item: productView,
      fields: v.array(itemFieldView),
      pricing: v.object(itemPricingFields),
      attachments: v.array(itemAttachmentView),
      openFlags: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    // O id vem da URL (`?item=`): malformado responde o mesmo `null` de inexistente e de invisível.
    const itemId = ctx.db.normalizeId("catalogItems", args.itemId);
    const item = viewer && itemId && (await getVisibleItem(ctx, viewer, itemId));
    if (!viewer || !item) return null;
    assertPriceInstant(args.now);
    return {
      item: { ...item, ...(await itemAccessReader(ctx, viewer)(item)) },
      fields: await itemFields(ctx, item),
      pricing: itemPricing(item, args.now),
      attachments: await itemAttachments(ctx, item),
      openFlags: await openFlagCount(ctx, item._id),
    };
  },
});

/** Busca da tela, do envio e da API: `searchVisibleItems` com o teto de resultados. */
export async function searchCatalog(
  ctx: QueryCtx,
  viewer: CatalogViewer,
  args: { query: string; includeHidden?: boolean; limit?: number; view?: CatalogView; select?: ItemSelection; externalCode?: boolean },
): Promise<{ product: Doc<"catalogItems">; score: number }[]> {
  const asked = args.limit !== undefined && Number.isFinite(args.limit) ? args.limit : DEFAULT_RESULTS;
  const limit = Math.min(Math.max(Math.floor(asked), 1), MAX_RESULTS);
  const found = await searchVisibleItems(ctx, viewer, { ...args, limit });
  return found.map(({ item, score }) => ({ product: item, score }));
}

/**
 * `view` e `filters` (com `now` para a faixa de preço) valem como em `listItems`, sobre os candidatos da busca.
 * `filters.visible: false` busca nos ocultos sem precisar de `includeHidden`.
 *
 * Cada resultado traz `openFlags`, como as linhas de `listItems`.
 *
 * Acha também pelo código externo EXATO. Devolve os `limit` mais relevantes (1 a 50, padrão 10) e NÃO pagina: não há
 * cursor nem "carregar mais"; para a lista inteira use `listItems`.
 */
export const searchProducts = query({
  args: {
    organizationId: v.id("organizations"),
    query: v.string(),
    includeHidden: v.optional(v.boolean()),
    limit: v.optional(v.number()),
    view: v.optional(catalogViewValidator),
    filters: v.optional(catalogItemFiltersValidator),
    now: v.optional(v.number()),
  },
  returns: v.array(v.object({ product: v.object({ ...productView.fields, openFlags: v.optional(v.number()) }), score: v.number() })),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer) return [];
    const found = await searchCatalog(ctx, viewer, {
      query: args.query,
      limit: args.limit,
      externalCode: true,
      view: args.view,
      includeHidden: args.includeHidden || args.filters?.visible === false,
      select: await resolveItemFilters(ctx, args.organizationId, args.filters, args.now),
    });
    const accessOf = itemAccessReader(ctx, viewer);
    return await Promise.all(
      found.map(async ({ product, score }) => ({
        product: { ...product, ...(await accessOf(product)), ...(await rowFlags(ctx, product._id)) },
        score,
      })),
    );
  },
});

/**
 * Busca do Atendente IA (só produtos visíveis, só com o módulo ligado). Com
 * `minScore`, serve à pré-busca sobre a mensagem do cliente, onde um casamento
 * fraco só faria ruído. `more` = quantos produtos tão parecidos quanto o
 * primeiro ficaram de fora (contagem limitada aos candidatos da busca).
 */
export const internalSearchForAttendant = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    query: v.string(),
    minScore: v.optional(v.number()),
    /** Filtros pedidos pelo modelo (faixa de preço exige `now`): recusados voltam em `problem`, sem lançar. */
    filters: v.optional(catalogItemFiltersValidator),
    now: v.optional(v.number()),
    /** `false` = sem a extensão Loja: não procura combinações. */
    withPairs: v.optional(v.boolean()),
    /** Consulta do modelo: nomes ou códigos que não devem voltar, e opções livres na frente. A pré-busca não os usa. */
    exclude: v.optional(v.array(v.string())),
    availableFirst: v.optional(v.boolean()),
  },
  returns: v.object({
    currency: v.string(),
    products: v.array(productDoc),
    more: v.number(),
    /** Complementos das regras que valem para os produtos devolvidos. */
    pairs: v.array(v.object({ label: v.string(), products: v.array(productDoc) })),
    problem: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    const currency = org?.settings.currency ?? "BRL";
    const text = args.query.slice(0, 800).trim();
    if (!text || !(await getModules(ctx, args.organizationId)).catalog) return { currency, products: [], more: 0, pairs: [] };
    const viewer = aiCatalogViewer(args.organizationId);
    const selection = args.filters ? await attendantSelection(ctx, args.organizationId, args.filters, args.now) : undefined;
    if (selection?.problem !== undefined) return { currency, products: [], more: 0, pairs: [], problem: selection.problem };
    const ranked = await searchVisibleItems(ctx, viewer, { query: text, limit: MAX_SEARCH_RESULTS, select: selection?.select });
    // Cadastros que o cliente não distinguiria entram uma vez só.
    const offers = new Set<string>();
    const matching = ranked.filter((r) => {
      if (r.score < (args.minScore ?? 1) || isExcluded(r.item, args.exclude ?? [])) return false;
      const signature = offerSignature(r.item);
      if (offers.has(signature)) return false;
      offers.add(signature);
      return true;
    });
    const relevant = args.availableFirst ? availableFirst(matching) : matching;
    const shown = relevant.slice(0, ATTENDANT_RESULTS);
    let more = 0;
    if (shown.length > 0) {
      more = relevant.slice(ATTENDANT_RESULTS).filter((r) => r.matched >= shown[0].matched).length;
    }
    const products = shown.map((r) => r.item);
    const rules = products.length && args.withPairs !== false
      ? await ctx.db
          .query("catalogPairings")
          .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
          .take(PAIRING_LIMITS.rules)
      : [];
    const pairs = await resolvePairingGroups(
      ctx,
      viewer,
      suggestionsFor(rules, products).map((s) => s.suggestion),
      {
        search: async (term) => (await searchVisibleItems(ctx, viewer, { query: term, limit: 20 })).map((r) => r.item),
        exclude: new Set(products.map((p) => p._id)),
      },
    );
    return { currency, products, more, pairs };
  },
});

/** Candidatos por termo do perfil e produtos devolvidos pela recomendação. */
const RECOMMEND_PER_TERM = 60;
const RECOMMEND_CANDIDATES = 200;
const RECOMMEND_RESULTS = 5;

/**
 * Recomendação pelo perfil (`recomendarProdutos`): valida o pedido do modelo
 * contra o vocabulário, junta candidatos pelo índice de busca (valor e
 * sinônimos, sem a lista de palavras descartadas: "noite" funciona) e ordena por
 * características atendidas. O MOTIVO é escrito aqui, nunca pelo modelo.
 */
export const internalRecommendForAttendant = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    profile: v.array(v.object({ caracteristica: v.optional(v.string()), valores: v.optional(v.array(v.string())) })),
    tipo: v.optional(v.string()),
  },
  returns: v.object({
    currency: v.string(),
    hasVocabulary: v.boolean(),
    products: v.array(productDoc),
    reasons: v.array(v.array(v.string())),
    ignored: v.array(v.string()),
    partial: v.boolean(),
    typeIgnored: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    const currency = org?.settings.currency ?? "BRL";
    const empty = { currency, hasVocabulary: false, products: [], reasons: [], ignored: [], partial: false, typeIgnored: false };
    if (!(await getModules(ctx, args.organizationId)).catalog) return empty;
    const traits = (await loadTraits(ctx, args.organizationId)).map(asTrait);
    if (traits.length === 0) return empty;
    const viewer = aiCatalogViewer(args.organizationId);
    const { wanted, ignored } = resolveWanted(args.profile.slice(0, PROFILE_LIMITS.traits), traits);
    if (wanted.length === 0) return { ...empty, hasVocabulary: true, ignored };

    const candidates = new Map<Id<"catalogItems">, Doc<"catalogItems">>();
    const terms = new Set<string>();
    for (const want of wanted) {
      const trait = traits.find((t) => t.key === want.key)!;
      for (const value of want.values) {
        terms.add(value);
        for (const synonym of trait.values.find((x) => x.value === value)?.synonyms ?? []) terms.add(synonym);
      }
    }
    for (const term of [...terms].slice(0, 40)) {
      if (candidates.size >= RECOMMEND_CANDIDATES) break;
      const rows = await searchVisibleTerm(ctx, viewer, { term, limit: RECOMMEND_PER_TERM });
      for (const row of rows) candidates.set(row._id, row);
    }

    // Tipo pedido ("perfume"): restringe aos produtos daquele tipo; sem nenhum, vale o perfil sozinho.
    const tipo = args.tipo?.slice(0, 80).trim() ?? "";
    let ofType: Set<Id<"catalogItems">> | null = null;
    if (tipo) {
      const ranked = await searchVisibleItems(ctx, viewer, { query: tipo, limit: MAX_SEARCH_RESULTS });
      const typed = ranked.filter((r) => containsWords([r.item.name, r.item.category ?? "", ...r.item.tags].join(" "), tipo));
      if (typed.length > 0) ofType = new Set(typed.map((r) => r.item._id));
    }

    const scored = [...candidates.values()]
      .filter((p) => isSellable(p.availability) && (!ofType || ofType.has(p._id)))
      .map((p) => ({ product: p, ...matchProfile(readProfile(p.attributes, traits).profile, wanted, traits) }))
      .filter((s) => s.matched > 0)
      .sort(
        (a, b) =>
          b.matched - a.matched ||
          AVAILABILITY_ORDER[a.product.availability] - AVAILABILITY_ORDER[b.product.availability] ||
          a.product.sortName.localeCompare(b.product.sortName),
      );
    // Cadastros que o cliente não distinguiria entram uma vez (mesma regra da busca do atendente).
    const seen = new Set<string>();
    const top = scored
      .filter((s) => {
        const signature = offerSignature(s.product);
        if (seen.has(signature)) return false;
        seen.add(signature);
        return true;
      })
      .slice(0, RECOMMEND_RESULTS);
    return {
      currency,
      hasVocabulary: true,
      products: top.map((s) => s.product),
      reasons: top.map((s) => s.reasons),
      ignored,
      partial: top.length > 0 && top[0].matched < wanted.length,
      typeIgnored: Boolean(tipo) && ofType === null,
    };
  },
});

/**
 * Liga cada nome de um pedido ao cadastro (só visíveis, só com o módulo ligado).
 * `matches` = produtos com esse nome ou código exato (cadastros iguais entram uma
 * vez); sem nenhum, `suggestions` traz os parecidos para a IA perguntar.
 */
export const internalResolveOrderItems = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    names: v.array(v.string()),
    /** Códigos dos itens já guardados no pedido. */
    savedCodes: v.optional(v.array(v.string())),
  },
  returns: v.object({
    currency: v.string(),
    items: v.array(v.object({ matches: v.array(productDoc), suggestions: v.array(productDoc) })),
    saved: v.array(productDoc),
  }),
  handler: async (ctx, args) => {
    const org = await ctx.db.get(args.organizationId);
    const currency = org?.settings.currency ?? "BRL";
    const enabled = (await getModules(ctx, args.organizationId)).catalog;
    const viewer = aiCatalogViewer(args.organizationId);
    const items: { matches: Doc<"catalogItems">[]; suggestions: Doc<"catalogItems">[] }[] = [];
    for (const raw of args.names.slice(0, MAX_ORDER_ITEMS)) {
      const name = raw.slice(0, 300).trim();
      if (!enabled || !name) {
        items.push({ matches: [], suggestions: [] });
        continue;
      }
      const byCode = await getVisibleItemByCode(ctx, viewer, name);
      const named = byCode ? [byCode] : await visibleItemsBySortName(ctx, viewer, foldForSearch(name), ATTENDANT_RESULTS * 2);
      const offers = new Map<string, Doc<"catalogItems">>();
      for (const product of named) offers.set(offerSignature(product), product);
      const matches = [...offers.values()].slice(0, ATTENDANT_RESULTS);
      const suggestions =
        matches.length > 0
          ? []
          : (await searchVisibleItems(ctx, viewer, { query: name, limit: ATTENDANT_RESULTS })).map((r) => r.item);
      items.push({ matches, suggestions });
    }
    const saved: Doc<"catalogItems">[] = [];
    for (const code of enabled ? new Set((args.savedCodes ?? []).slice(0, MAX_ORDER_ITEMS)) : []) {
      const product = await getVisibleItemByCode(ctx, viewer, code);
      if (product) saved.push(product);
    }
    return { currency, items, saved };
  },
});

export const generateImageUploadUrl = mutation({
  args: { organizationId: v.id("organizations") },
  returns: v.string(),
  handler: async (ctx, args) => {
    assertCanWriteSomeItem(await requireCatalogMember(ctx, args.organizationId));
    return await ctx.storage.generateUploadUrl();
  },
});

const uploadArgs = { organizationId: v.id("organizations"), storageId: v.id("_storage"), name: v.string(), mimeType: v.string() };

/** Registra a foto enviada; ela só passa a ser do produto quando ele é salvo. */
export const saveProductImage = mutation({
  args: uploadArgs,
  returns: v.object({ fileId: v.id("files"), url: v.string() }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogMember(ctx, args.organizationId);
    assertCanWriteSomeItem(viewer);
    const { fileId, url } = await registerCatalogUpload(ctx, viewer, CATALOG_IMAGE_KIND, args);
    await ctx.scheduler.runAfter(0, internal.catalogPhotos.internalCheckUpload, { fileId, storageId: args.storageId });
    return { fileId, url };
  },
});

/**
 * Registra o anexo enviado (mesmo endereço de envio das fotos, `generateImageUploadUrl`): PDF, imagem, Word, planilha ou
 * texto, até 10 MB. Só passa a ser do item quando ele é salvo com este `fileId` em `attachments`, por quem enviou.
 */
export const saveItemAttachment = mutation({
  args: uploadArgs,
  returns: v.object({ fileId: v.id("files"), url: v.string(), name: v.string(), mimeType: v.string(), size: v.number() }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogMember(ctx, args.organizationId);
    assertCanWriteSomeItem(viewer);
    return await registerCatalogUpload(ctx, viewer, CATALOG_ATTACHMENT_KIND, args);
  },
});

/** Fotos e anexos enviados num formulário fechado sem salvar. Só apaga o que a própria pessoa enviou e nenhum item usa. */
export const discardProductImages = mutation({
  args: { organizationId: v.id("organizations"), fileIds: v.array(v.id("files")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogMember(ctx, args.organizationId);
    assertCanWriteSomeItem(viewer);
    await discardLooseUploads(ctx, viewer, args.fileIds.slice(0, 50));
    return null;
  },
});

export const createProduct = mutation({
  args: { organizationId: v.id("organizations"), ...createItemArgs },
  returns: v.id("catalogItems"),
  handler: async (ctx, args) => {
    return await createItemCore(ctx, await requireCatalogMember(ctx, args.organizationId), args);
  },
});

/** Substitui o produto inteiro (a tela envia o formulário completo). */
export const updateProduct = mutation({
  args: { organizationId: v.id("organizations"), productId: v.id("catalogItems"), ...updateItemArgs },
  returns: v.null(),
  handler: async (ctx, args) => {
    await updateItemCore(ctx, await requireCatalogMember(ctx, args.organizationId), args);
    return null;
  },
});

export const removeProduct = mutation({
  args: { organizationId: v.id("organizations"), productId: v.id("catalogItems") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogMember(ctx, args.organizationId);
    const current = await ctx.db.get(args.productId);
    assertCanEditItem(viewer, current);
    const items = openItemWrites(ctx, args.organizationId);
    await items.remove(current);
    await items.flush();
    await auditItem(ctx, viewer, {
      entityId: current._id,
      action: "delete",
      description: `Excluiu o produto '${current.name}'`,
      changes: { before: priceSnapshot(current) },
    });
    return null;
  },
});

const bulkChangeValidator = v.union(
  v.object({ kind: v.literal("availability"), availability: catalogAvailabilityValidator }),
  v.object({ kind: v.literal("visible"), visible: v.boolean() }),
  v.object({ kind: v.literal("category"), category: v.string() }),
  v.object({ kind: v.literal("brand"), brand: v.string() }),
  v.object({ kind: v.literal("priceAdjust"), percent: v.number() }),
  v.object({ kind: v.literal("price"), priceCents: v.number(), compareAtPriceCents: v.optional(v.number()) }),
  /** Dono (`null` = da empresa) e/ou visibilidade; o que não vier fica como está. */
  v.object({ kind: v.literal("scope"), ...itemScopeArgs }),
  v.object({ kind: v.literal("delete") }),
);

const BULK_LABELS = {
  availability: "disponibilidade",
  visible: "visibilidade",
  category: "categoria",
  brand: "marca",
  priceAdjust: "reajuste de preço",
  price: "preço",
  scope: "responsável e quem vê",
  delete: "exclusão",
} as const;

/**
 * Mesma alteração em vários produtos (a tela envia em lotes). Produto de outra
 * organização, inexistente ou que a pessoa não vê é ignorado; um inválido, ou
 * que ela vê mas não edita, vira erro da linha e não derruba o lote.
 */
export const bulkUpdateProducts = mutation({
  args: {
    organizationId: v.id("organizations"),
    productIds: v.array(v.id("catalogItems")),
    change: bulkChangeValidator,
    /** Rodada de importação aberta: guarda o "antes" (só para alterações que não excluem). */
    runId: v.optional(v.id("catalogImportRuns")),
  },
  returns: v.object({
    updated: v.number(),
    unchanged: v.number(),
    /** `itemId` é sempre de item que a pessoa vê; o invisível é ignorado, sem linha de erro. */
    errors: v.array(v.object({ itemId: v.id("catalogItems"), name: v.string(), message: v.string() })),
  }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogMember(ctx, args.organizationId);
    const change = args.change;
    // Disponibilidade: quem não edita também pode, com `teamUpdatesAvailability` (conferido item a item).
    const setsAvailability = change.kind === "availability";
    if (!setsAvailability || !viewer.settings.memberItems.teamUpdatesAvailability) assertCanWriteSomeItem(viewer);
    if (args.runId) assertCanImportCatalog(viewer);
    if (change.kind === "scope" && change.visibility === "private") throw new ConvexError(PRIVATE_NOT_AVAILABLE);
    if (args.productIds.length > MAX_IMPORT_BATCH) {
      throw new ConvexError(`Altere no máximo ${MAX_IMPORT_BATCH} produtos por vez`);
    }
    if (change.kind === "price" && args.productIds.length > 1) {
      throw new ConvexError("O preço fixo é alterado em um produto por vez");
    }
    const result = { updated: 0, unchanged: 0, errors: [] as { itemId: Id<"catalogItems">; name: string; message: string }[] };
    const now = Date.now();
    const items = openItemWrites(ctx, args.organizationId);
    const people = flagPeople(ctx, args.organizationId);
    const availabilityLogs: AvailabilityAuditRow[] = [];
    let single: { before: Doc<"catalogItems">; after?: CatalogProductData; scope?: ItemScope | null } | undefined;
    for (const productId of new Set(args.productIds)) {
      const current = await getVisibleItem(ctx, viewer, productId);
      if (!current) continue;
      if (!(setsAvailability ? canSetAvailability(viewer, current) : canEditItem(viewer, current))) {
        result.errors.push({ itemId: current._id, name: current.name, message: setsAvailability ? ITEM_AVAILABILITY_DENIED : ITEM_EDIT_DENIED });
        continue;
      }
      if (change.kind === "delete") {
        await items.remove(current);
        result.updated++;
        single = { before: current };
        continue;
      }
      const { _id, _creationTime, organizationId, createdAt, updatedAt, sortName, searchText, imageFiles, ...kept } = current;
      let data: CatalogProductData;
      let scope: ItemScope | null = null;
      try {
        // "Disponível" com a quantidade em 0 é recusado aqui, como no toque único; nos outros caminhos ele só se corrige.
        if (change.kind === "availability") planAvailabilityChange(current, { availability: change.availability });
        if (change.kind === "scope") scope = await resolveItemScopeChange(ctx, viewer, current, change);
        data = normalizeProduct(change.kind === "scope" ? kept : applyBulkChange(kept, change), current);
      } catch (e) {
        if (!(e instanceof CatalogValidationError || e instanceof ConvexError)) throw e;
        result.errors.push({ itemId: current._id, name: current.name, message: e instanceof ConvexError ? String(e.data) : e.message });
        continue;
      }
      const stamped = stampAvailabilityChange({
        organizationId,
        itemId: current._id,
        itemName: data.name,
        before: current,
        after: { ...availabilityStateOf(current), availability: data.availability },
        ...catalogActor(viewer),
        now,
      });
      data.availability = stamped.availability;
      if (!scope && (change.kind === "scope" || sameContent(current, data))) {
        result.unchanged++;
        continue;
      }
      if (args.runId) {
        const run = await getVisibleRun(ctx, viewer, args.runId);
        if (run?.status !== "running") {
          throw new ConvexError("Importação não encontrada ou já encerrada");
        }
        await recordChange(ctx, {
          organizationId,
          runId: args.runId,
          productId: current._id,
          kind: "updated",
          before: snapshotOf(current),
          afterUpdatedAt: now,
        });
      }
      await items.replace(current, {
        organizationId,
        ...data,
        ...carriedItemFields(withScope(current, scope)),
        ...stamped.stamps,
        ...(imageFiles ? { imageFiles } : {}),
        createdAt,
        updatedAt: now,
      });
      if (scope) await reassignItemFlags(ctx, current._id, people);
      if (stamped.auditLog) availabilityLogs.push(stamped.auditLog);
      result.updated++;
      single = { before: current, after: data, scope };
    }
    await items.flush();
    // Um registro por lote, nunca um por linha. Exceção: a disponibilidade, que é o histórico da ficha de cada item (com
    // um item só, o registro do lote já traz o antes e o depois).
    if (result.updated > 1) for (const log of availabilityLogs) await ctx.db.insert("auditLogs", log);
    if (result.updated > 0) {
      const one = result.updated === 1 ? single : undefined;
      await auditItem(ctx, viewer, {
        entityId: one ? one.before._id : args.organizationId,
        action: change.kind === "delete" ? "delete" : "update",
        description: one
          ? `Catálogo: ${BULK_LABELS[change.kind]} de '${one.before.name}'`
          : `Catálogo: ${BULK_LABELS[change.kind]} em ${result.updated} produtos`,
        metadata: { change: change.kind, count: result.updated },
        ...(one
          ? {
              changes: {
                before: { ...priceSnapshot(one.before), ...(one.scope ? scopeSnapshot(one.before) : {}) },
                ...(one.after ? { after: { ...priceSnapshot(one.after), ...(one.scope ? scopeSnapshot(one.scope) : {}) } } : {}),
              },
            }
          : {}),
      });
    }
    return result;
  },
});

const profileEntryValidator = v.object({ key: v.string(), values: v.array(v.string()) });

/**
 * Grava o perfil (características do vocabulário) em vários produtos: aceitar a
 * sugestão da IA, marcar em massa ou editar um só. `replace` troca as
 * características citadas; `add` soma valores. Os demais atributos não mudam.
 * Perfil é da extensão Loja (`writeProfile` só toca as características dele): desligada, recusa como `catalogProfile.ts`.
 */
export const applyProfiles = mutation({
  args: {
    organizationId: v.id("organizations"),
    items: v.array(v.object({ productId: v.id("catalogItems"), profile: v.array(profileEntryValidator) })),
    mode: v.union(v.literal("replace"), v.literal("add")),
  },
  returns: v.object({
    updated: v.number(),
    unchanged: v.number(),
    errors: v.array(v.object({ name: v.string(), message: v.string() })),
  }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogMember(ctx, args.organizationId);
    assertShopExtension(viewer.settings);
    assertCanWriteSomeItem(viewer);
    if (args.items.length > MAX_IMPORT_BATCH) throw new ConvexError(`Altere no máximo ${MAX_IMPORT_BATCH} produtos por vez`);
    const traits = (await loadTraits(ctx, args.organizationId)).map(asTrait);
    if (traits.length === 0) throw new ConvexError("Crie as características do perfil primeiro");
    const result = { updated: 0, unchanged: 0, errors: [] as { name: string; message: string }[] };
    const now = Date.now();
    const items = openItemWrites(ctx, args.organizationId);
    let single: Doc<"catalogItems"> | undefined;
    const seen = new Set<string>();
    for (const item of args.items) {
      if (seen.has(item.productId)) continue;
      seen.add(item.productId);
      const current = await getVisibleItem(ctx, viewer, item.productId);
      if (!current) continue;
      if (!canEditItem(viewer, current)) {
        result.errors.push({ name: current.name, message: ITEM_EDIT_DENIED });
        continue;
      }
      const profile = Object.fromEntries(item.profile.map((e) => [e.key, e.values.slice(0, 30)]));
      let data: CatalogProductData;
      try {
        data = normalizeProduct({ ...current, attributes: writeProfile(current.attributes, profile, traits, args.mode) }, current);
      } catch (e) {
        if (!(e instanceof CatalogValidationError)) throw e;
        result.errors.push({ name: current.name, message: e.message });
        continue;
      }
      if (sameContent(current, data)) {
        result.unchanged++;
        continue;
      }
      await items.patch(current, {
        attributes: data.attributes,
        searchText: data.searchText,
        ...scopeFields(current),
        updatedAt: now,
      });
      result.updated++;
      single = current;
    }
    await items.flush();
    if (result.updated > 0) {
      await auditItem(ctx, viewer, {
        entityId: result.updated === 1 && single ? single._id : args.organizationId,
        action: "update",
        description:
          result.updated === 1 && single
            ? `Catálogo: perfil de '${single.name}'`
            : `Catálogo: perfil em ${result.updated} produtos`,
        metadata: { change: "profile", mode: args.mode, count: result.updated },
      });
    }
    return result;
  },
});

/** Regras em `importItemsCore`. Webhook: um `catalog.items.imported` por lote gravado, não um por item. */
export const importProducts = mutation({
  args: { organizationId: v.id("organizations"), ...importItemsArgs },
  returns: importItemsResult,
  handler: async (ctx, args) => {
    const viewer = await requireCatalogMember(ctx, args.organizationId);
    return await importItemsCore(ctx, viewer, args, undefined, { summarizeEvents: true });
  },
});
