/**
 * Produtos que combinam (módulo `catalog`). Leitura: `catalog: view`. Escrita:
 * `catalog: manage`. Regras puras em `lib/catalogPairing.ts`.
 */
import { ConvexError, v } from "convex/values";
import { query, mutation, MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  aiCatalogViewer,
  assertCanManageCatalog,
  canManageCatalog,
  getVisibleItemByCode,
  requireCatalogMember,
  requireCatalogReader,
  takeVisibleItems,
  type CatalogMemberViewer,
} from "./lib/catalogAccess";
import { normalizePairing, PAIRING_LIMITS, PairingValidationError, ruleApplies, suggestionsFor } from "./lib/catalogPairing";
import { resolvePairingGroups } from "./lib/catalogPairingOps";
import { pricedAt } from "./lib/catalogPrice";
import { assertShopExtension } from "./lib/catalogSettings";
import { searchCatalog } from "./catalog";
import { catalogPairingSuggestionValidator, catalogPriceModeValidator } from "./schema";

/** Produtos olhados para a prévia "em quais produtos a regra vale". */
const PREVIEW_SCAN = 2000;
const PREVIEW_NAMES = 5;

const ruleValidator = v.object({
  _id: v.id("catalogPairings"),
  trigger: v.string(),
  suggestions: v.array(catalogPairingSuggestionValidator),
  active: v.boolean(),
  /** Nomes dos produtos escolhidos por código (`null` = não existe mais). */
  productNames: v.array(v.object({ code: v.string(), name: v.union(v.string(), v.null()) })),
  /** Ofertas de item que não existe mais ou que a pessoa não vê, sem código nem nome ("item indisponível para você"). */
  unavailable: v.optional(v.number()),
});

type Suggestion = Doc<"catalogPairings">["suggestions"][number];

/**
 * As ofertas de uma regra com o nome do item escolhido, separando as que não podem ser mostradas. Só a gestão recebe o
 * código de um item que não achou (para ela é item apagado): o código automático é o nome do item.
 */
async function splitSuggestions(ctx: QueryCtx, viewer: CatalogMemberViewer, suggestions: Suggestion[]) {
  const shown: { suggestion: Suggestion; name: string | null }[] = [];
  const withheld: Suggestion[] = [];
  for (const suggestion of suggestions) {
    const name = suggestion.kind === "product" ? ((await getVisibleItemByCode(ctx, viewer, suggestion.code))?.name ?? null) : null;
    if (suggestion.kind === "product" && name === null && !viewer.seesManagement) withheld.push(suggestion);
    else shown.push({ suggestion, name });
  }
  return { shown, withheld };
}

export const listPairings = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(ruleValidator),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer || !viewer.settings.extensions.shop) return [];
    const rules = await ctx.db
      .query("catalogPairings")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(PAIRING_LIMITS.rules);
    // Quem configura fica sabendo que a regra tem mais ofertas; os demais, não.
    const manages = canManageCatalog(viewer);
    return await Promise.all(
      rules.map(async (rule) => {
        const { shown, withheld } = await splitSuggestions(ctx, viewer, rule.suggestions);
        return {
          _id: rule._id,
          trigger: rule.trigger,
          suggestions: shown.map((row) => row.suggestion),
          active: rule.active,
          productNames: shown.flatMap(({ suggestion, name }) => (suggestion.kind === "product" ? [{ code: suggestion.code, name }] : [])),
          ...(manages && withheld.length > 0 ? { unavailable: withheld.length } : {}),
        };
      }),
    );
  },
});

/** "Testar": em quais produtos a regra vale e o que o atendente ofereceria (por isso, com os olhos da IA). `now` = preço vigente; sem ele, o base. */
export const previewPairing = query({
  args: {
    organizationId: v.id("organizations"),
    trigger: v.string(),
    suggestions: v.array(catalogPairingSuggestionValidator),
    now: v.optional(v.number()),
  },
  returns: v.object({
    matching: v.number(),
    examples: v.array(v.string()),
    groups: v.array(
      v.object({
        label: v.string(),
        products: v.array(v.object({ name: v.string(), priceCents: v.number(), priceMode: v.optional(catalogPriceModeValidator) })),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const reader = await requireCatalogReader(ctx, args.organizationId);
    if (!reader || !reader.settings.extensions.shop || !args.trigger.trim()) return { matching: 0, examples: [], groups: [] };
    const priced = pricedAt(args.now);
    const attendant = aiCatalogViewer(args.organizationId);
    const products = await takeVisibleItems(ctx, attendant, { limit: PREVIEW_SCAN });
    const matching = products.filter((p) => ruleApplies(args.trigger, p));
    const offers = suggestionsFor(
      [{ trigger: args.trigger, suggestions: args.suggestions.slice(0, PAIRING_LIMITS.suggestions), active: true }],
      matching,
    );
    const groups = await resolvePairingGroups(ctx, attendant, offers.map((o) => o.suggestion), {
      search: async (term) =>
        (await searchCatalog(ctx, attendant, { query: term, limit: 20 })).map((r) => r.product),
      limit: PAIRING_LIMITS.suggestions,
    });
    return {
      matching: matching.length,
      examples: matching.slice(0, PREVIEW_NAMES).map((p) => p.name),
      groups: groups.map((g) => ({
        label: g.label,
        products: g.products.map(priced).map((p) => ({ name: p.name, priceCents: p.priceCents, ...(p.priceMode ? { priceMode: p.priceMode } : {}) })),
      })),
    };
  },
});

async function requireWriter(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const viewer = await requireCatalogMember(ctx, organizationId);
  assertShopExtension(viewer.settings);
  assertCanManageCatalog(viewer);
  return viewer;
}

async function audit(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; actorId: Id<"teamMembers">; entityId: string; action: "create" | "update" | "delete"; description: string },
) {
  await ctx.db.insert("auditLogs", {
    ...args,
    entityType: "catalogItem",
    actorType: "human",
    severity: "low",
    createdAt: Date.now(),
  });
}

export const savePairing = mutation({
  args: {
    organizationId: v.id("organizations"),
    pairingId: v.optional(v.id("catalogPairings")),
    trigger: v.string(),
    suggestions: v.array(catalogPairingSuggestionValidator),
    active: v.optional(v.boolean()),
  },
  returns: v.id("catalogPairings"),
  handler: async (ctx, args) => {
    const viewer = await requireWriter(ctx, args.organizationId);
    const { member } = viewer;
    const existing = args.pairingId ? await ctx.db.get(args.pairingId) : null;
    if (args.pairingId && existing?.organizationId !== args.organizationId) throw new ConvexError("Regra não encontrada");
    // A tela regrava a lista que recebeu: as ofertas que a pessoa não pôde ver continuam na regra.
    const kept = existing ? (await splitSuggestions(ctx, viewer, existing.suggestions)).withheld : [];
    let data;
    try {
      data = normalizePairing({ ...args, suggestions: [...args.suggestions, ...kept] });
    } catch (e) {
      if (e instanceof PairingValidationError) throw new ConvexError(e.message);
      throw e;
    }
    const now = Date.now();
    let id = args.pairingId;
    if (id) {
      await ctx.db.patch(id, { ...data, updatedAt: now });
    } else {
      const rules = await ctx.db
        .query("catalogPairings")
        .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
        .take(PAIRING_LIMITS.rules);
      if (rules.length >= PAIRING_LIMITS.rules) throw new ConvexError(`Máximo de ${PAIRING_LIMITS.rules} regras`);
      id = await ctx.db.insert("catalogPairings", { organizationId: args.organizationId, ...data, createdAt: now, updatedAt: now });
    }
    await audit(ctx, {
      organizationId: args.organizationId,
      actorId: member._id,
      entityId: id,
      action: args.pairingId ? "update" : "create",
      description: `${args.pairingId ? "Alterou" : "Criou"} a combinação de produtos '${data.trigger}'`,
    });
    return id;
  },
});

export const removePairing = mutation({
  args: { organizationId: v.id("organizations"), pairingId: v.id("catalogPairings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { member } = await requireWriter(ctx, args.organizationId);
    const current = await ctx.db.get(args.pairingId);
    if (!current || current.organizationId !== args.organizationId) throw new ConvexError("Regra não encontrada");
    await ctx.db.delete(current._id);
    await audit(ctx, {
      organizationId: args.organizationId,
      actorId: member._id,
      entityId: current._id,
      action: "delete",
      description: `Excluiu a combinação de produtos '${current.trigger}'`,
    });
    return null;
  },
});
