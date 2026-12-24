/**
 * Vocabulário de perfil do catálogo (módulo `catalog`): as características que a
 * empresa define, livres por segmento. Leitura: `catalog: view`. Escrita:
 * `catalog: manage`. Os valores ficam nos `attributes` de cada produto
 * (`lib/catalogProfile.ts`); apagar uma característica não mexe nos produtos.
 */
import { ConvexError, v } from "convex/values";
import { internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getModules } from "./lib/orgModules";
import { assertCanManageCatalog, requireCatalogMember, requireCatalogReader, takeVisibleItems } from "./lib/catalogAccess";
import {
  mergeTemplate,
  normalizeTrait,
  PROFILE_LIMITS,
  PROFILE_TEMPLATES,
  ProfileValidationError,
  readProfile,
  traitKey,
  type Trait,
} from "./lib/catalogProfile";
import { asTrait, loadTraits } from "./lib/catalogProfileStore";
import { assertShopExtension } from "./lib/catalogSettings";

export const traitValidator = v.object({
  _id: v.id("catalogProfileTraits"),
  name: v.string(),
  key: v.string(),
  values: v.array(v.object({ value: v.string(), synonyms: v.array(v.string()) })),
  multi: v.boolean(),
  order: v.number(),
});

const SCAN = 2000;

const toRow = (doc: Doc<"catalogProfileTraits">) => ({
  _id: doc._id,
  name: doc.name,
  key: doc.key,
  values: doc.values,
  multi: doc.multi,
  order: doc.order,
});

async function requireWriter(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const viewer = await requireCatalogMember(ctx, organizationId);
  assertShopExtension(viewer.settings);
  assertCanManageCatalog(viewer);
  return viewer.member;
}

async function audit(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; actorId: Id<"teamMembers">; entityId: string; action: "create" | "update" | "delete"; description: string },
) {
  await ctx.db.insert("auditLogs", {
    organizationId: args.organizationId,
    entityType: "catalogProfileTrait",
    entityId: args.entityId,
    action: args.action,
    actorId: args.actorId,
    actorType: "human",
    description: args.description,
    severity: "low",
    createdAt: Date.now(),
  });
}

function validTrait(input: { name: string; values: { value: string; synonyms?: string[] }[]; multi?: boolean }): Trait {
  try {
    return normalizeTrait(input);
  } catch (e) {
    if (e instanceof ProfileValidationError) throw new ConvexError(e.message);
    throw e;
  }
}

export const listTraits = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(traitValidator),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer?.settings.extensions.shop) return [];
    return (await loadTraits(ctx, args.organizationId)).map(toRow);
  },
});

export const internalTraitsForAttendant = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.array(v.object({ name: v.string(), key: v.string(), values: traitValidator.fields.values, multi: v.boolean() })),
  handler: async (ctx, args) => {
    if (!(await getModules(ctx, args.organizationId)).catalog) return [];
    return (await loadTraits(ctx, args.organizationId)).map(asTrait);
  },
});

const valuesArg = v.array(v.object({ value: v.string(), synonyms: v.optional(v.array(v.string())) }));

/** Cria (sem `traitId`) ou altera uma característica. */
export const saveTrait = mutation({
  args: {
    organizationId: v.id("organizations"),
    traitId: v.optional(v.id("catalogProfileTraits")),
    name: v.string(),
    values: valuesArg,
    multi: v.boolean(),
  },
  returns: v.id("catalogProfileTraits"),
  handler: async (ctx, args) => {
    const member = await requireWriter(ctx, args.organizationId);
    const trait = validTrait(args);
    const traits = await loadTraits(ctx, args.organizationId);
    const clash = traits.find((t) => t.key === trait.key && t._id !== args.traitId);
    if (clash) throw new ConvexError(`Já existe a característica "${clash.name}"`);
    const now = Date.now();
    if (args.traitId) {
      const current = await ctx.db.get(args.traitId);
      if (!current || current.organizationId !== args.organizationId) throw new ConvexError("Característica não encontrada");
      await ctx.db.patch(current._id, { ...trait, updatedAt: now });
      await audit(ctx, {
        organizationId: args.organizationId,
        actorId: member._id,
        entityId: current._id,
        action: "update",
        description: `Perfil do catálogo: alterou a característica '${trait.name}'`,
      });
      return current._id;
    }
    if (traits.length >= PROFILE_LIMITS.traits) throw new ConvexError(`No máximo ${PROFILE_LIMITS.traits} características`);
    const order = traits.reduce((max, t) => Math.max(max, t.order), -1) + 1;
    const id = await ctx.db.insert("catalogProfileTraits", { organizationId: args.organizationId, ...trait, order, createdAt: now, updatedAt: now });
    await audit(ctx, {
      organizationId: args.organizationId,
      actorId: member._id,
      entityId: id,
      action: "create",
      description: `Perfil do catálogo: criou a característica '${trait.name}'`,
    });
    return id;
  },
});

/** Apaga a característica; os valores já gravados nos produtos ficam como atributos comuns. */
export const removeTrait = mutation({
  args: { traitId: v.id("catalogProfileTraits") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const current = await ctx.db.get(args.traitId);
    if (!current) return null;
    const member = await requireWriter(ctx, current.organizationId);
    await ctx.db.delete(current._id);
    await audit(ctx, {
      organizationId: current.organizationId,
      actorId: member._id,
      entityId: current._id,
      action: "delete",
      description: `Perfil do catálogo: apagou a característica '${current.name}'`,
    });
    return null;
  },
});

/** Grava a ordem mostrada (a lista que chega é a ordem nova; ids de fora são ignorados). */
export const reorderTraits = mutation({
  args: { organizationId: v.id("organizations"), traitIds: v.array(v.id("catalogProfileTraits")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireWriter(ctx, args.organizationId);
    const own = new Set((await loadTraits(ctx, args.organizationId)).map((t) => t._id));
    let order = 0;
    for (const id of args.traitIds.slice(0, PROFILE_LIMITS.traits * 2)) {
      if (!own.has(id)) continue;
      await ctx.db.patch(id, { order: order++ });
    }
    return null;
  },
});

export const listTemplates = query({
  args: {},
  returns: v.array(v.object({ id: v.string(), label: v.string(), traits: v.array(v.string()) })),
  handler: async () => PROFILE_TEMPLATES.map((t) => ({ id: t.id, label: t.label, traits: t.traits.map((x) => x.name) })),
});

/** Soma um modelo pronto ao vocabulário (nunca apaga nada). */
export const applyTemplate = mutation({
  args: { organizationId: v.id("organizations"), templateId: v.string() },
  returns: v.object({ added: v.number(), extended: v.number() }),
  handler: async (ctx, args) => {
    const member = await requireWriter(ctx, args.organizationId);
    const template = PROFILE_TEMPLATES.find((t) => t.id === args.templateId);
    if (!template) throw new ConvexError("Modelo não encontrado");
    const docs = await loadTraits(ctx, args.organizationId);
    const merged = mergeTemplate(docs.map(asTrait), template);
    if (merged.traits.length > PROFILE_LIMITS.traits) {
      throw new ConvexError(`O modelo passaria de ${PROFILE_LIMITS.traits} características. Apague alguma antes.`);
    }
    const now = Date.now();
    let order = docs.reduce((max, t) => Math.max(max, t.order), -1) + 1;
    for (const trait of merged.traits) {
      const existing = docs.find((d) => d.key === trait.key);
      if (existing) {
        if (existing.values.length !== trait.values.length) await ctx.db.patch(existing._id, { values: trait.values, updatedAt: now });
      } else {
        await ctx.db.insert("catalogProfileTraits", { organizationId: args.organizationId, ...trait, order: order++, createdAt: now, updatedAt: now });
      }
    }
    if (merged.added + merged.extended > 0) {
      await audit(ctx, {
        organizationId: args.organizationId,
        actorId: member._id,
        entityId: args.organizationId,
        action: "update",
        description: `Perfil do catálogo: aplicou o modelo '${template.label}'`,
      });
    }
    return { added: merged.added, extended: merged.extended };
  },
});

/**
 * Sugestões a partir do catálogo atual: nomes de atributo já usados nos produtos,
 * com os valores mais comuns, para a empresa escolher o que vira característica.
 */
export const suggestTraitsFromCatalog = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({
    scanned: v.number(),
    partial: v.boolean(),
    suggestions: v.array(
      v.object({
        name: v.string(),
        products: v.number(),
        exists: v.boolean(),
        values: v.array(v.object({ value: v.string(), count: v.number() })),
      }),
    ),
  }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer?.settings.extensions.shop) return { scanned: 0, partial: false, suggestions: [] };
    const products = await takeVisibleItems(ctx, viewer, { limit: SCAN + 1 });
    const existing = new Set((await loadTraits(ctx, args.organizationId)).map((t) => t.key));
    const byName = new Map<string, { name: string; products: number; values: Map<string, { value: string; count: number }> }>();
    for (const product of products.slice(0, SCAN)) {
      for (const attribute of product.attributes) {
        const key = traitKey(attribute.name);
        const entry = byName.get(key) ?? { name: attribute.name, products: 0, values: new Map() };
        entry.products++;
        for (const raw of attribute.value.split(";")) {
          const value = raw.trim();
          if (!value || value.length > PROFILE_LIMITS.text) continue;
          const vKey = traitKey(value);
          const current = entry.values.get(vKey) ?? { value, count: 0 };
          current.count++;
          entry.values.set(vKey, current);
        }
        byName.set(key, entry);
      }
    }
    const suggestions = [...byName.entries()]
      .map(([key, entry]) => ({
        name: entry.name,
        products: entry.products,
        exists: existing.has(key),
        values: [...entry.values.values()].sort((a, b) => b.count - a.count).slice(0, PROFILE_LIMITS.values),
      }))
      // Atributo com muitos valores diferentes (ex.: código, medida) não é característica.
      .filter((s) => s.values.length > 0 && s.values.length <= PROFILE_LIMITS.values)
      .sort((a, b) => b.products - a.products)
      .slice(0, PROFILE_LIMITS.traits * 2);
    return { scanned: Math.min(products.length, SCAN), partial: products.length > SCAN, suggestions };
  },
});

/** Quantos produtos já têm perfil (ao menos um valor conhecido). */
export const profileCoverage = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ withProfile: v.number(), total: v.number(), partial: v.boolean() }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    if (!viewer?.settings.extensions.shop) return { withProfile: 0, total: 0, partial: false };
    const traits = (await loadTraits(ctx, args.organizationId)).map(asTrait);
    const products = await takeVisibleItems(ctx, viewer, { limit: SCAN + 1 });
    const scanned = products.slice(0, SCAN);
    const withProfile = traits.length === 0 ? 0 : scanned.filter((p) => Object.keys(readProfile(p.attributes, traits).profile).length > 0).length;
    return { withProfile, total: scanned.length, partial: products.length > SCAN };
  },
});
