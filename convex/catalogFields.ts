/**
 * Campos do ramo do catálogo (`catalogFieldDefs`), valores em `catalogItems.fields` e modelos por ramo.
 *
 * Ver as definições: `catalog: view`. Criar, mudar, arquivar e aplicar modelo: `catalog: manage`. Valores de um item:
 * quem edita o item (porta `lib/catalogAccess.ts`). Regras de valor em `lib/catalogFieldValues.ts`.
 *
 * Chave e tipo de um campo não mudam (são o formato do que já está nos itens). Campo não se apaga: arquiva, e os
 * valores ficam. Opção retirada de uma lista continua valendo nos itens que já a tinham.
 */
import { ConvexError, v } from "convex/values";
import { mutation, query, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { assertCanEditItem, assertCanManageCatalog, requireCatalogMember, requireCatalogReader } from "./lib/catalogAccess";
import {
  assertLabelFree,
  assertRoomForFields,
  auditCatalog,
  cleanLabel,
  cleanOptions,
  cleanUnit,
  FIELD_NOT_FOUND,
  labelTaken,
  loadFieldDefs,
  resolveFieldKey,
  writeItemFields,
} from "./lib/catalogFieldOps";
import { catalogSettingsOf } from "./lib/catalogSettings";
import { patchCatalogSettings, type CatalogSettingsPatch } from "./lib/catalogSettingsStore";
import { CATALOG_TEMPLATES } from "./lib/catalogTemplates";
import {
  catalogFieldsInputValidator,
  catalogFieldTypeValidator,
  catalogLabelsValidator,
  catalogTemplateValidator,
  MAX_FIELD_DEFS,
} from "./lib/catalogTypes";
import schema from "./schema";

const fieldDefValidator = v.object({
  _id: v.id("catalogFieldDefs"),
  _creationTime: v.number(),
  ...schema.tables.catalogFieldDefs.validator.fields,
});

async function requireManager(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const viewer = await requireCatalogMember(ctx, organizationId);
  assertCanManageCatalog(viewer);
  return viewer;
}

async function loadTarget(ctx: MutationCtx, organizationId: Id<"organizations">, fieldId: Id<"catalogFieldDefs">) {
  const def = await ctx.db.get(fieldId);
  if (!def || def.organizationId !== organizationId) throw new ConvexError(FIELD_NOT_FOUND);
  return def;
}

// ── Definições ────────────────────────────────────────────────────────────

export const listFieldDefs = query({
  args: { organizationId: v.id("organizations"), includeArchived: v.optional(v.boolean()) },
  returns: v.array(fieldDefValidator),
  handler: async (ctx, args) => {
    if (!(await requireCatalogReader(ctx, args.organizationId))) return [];
    const defs = await loadFieldDefs(ctx, args.organizationId);
    return args.includeArchived ? defs : defs.filter((d) => d.archivedAt === undefined);
  },
});

export const createFieldDef = mutation({
  args: {
    organizationId: v.id("organizations"),
    label: v.string(),
    type: catalogFieldTypeValidator,
    key: v.optional(v.string()),
    options: v.optional(v.array(v.string())),
    unit: v.optional(v.string()),
    filterable: v.optional(v.boolean()),
    aiVisible: v.optional(v.boolean()),
    required: v.optional(v.boolean()),
  },
  returns: v.id("catalogFieldDefs"),
  handler: async (ctx, args) => {
    const viewer = await requireManager(ctx, args.organizationId);
    const defs = await loadFieldDefs(ctx, args.organizationId);
    assertRoomForFields(defs.length, 1);
    const label = cleanLabel(args.label);
    assertLabelFree(defs, label);
    const key = resolveFieldKey(defs, label, args.key);
    const options = cleanOptions(args.type, args.options);
    const unit = cleanUnit(args.type, args.unit);
    const now = Date.now();
    const data = {
      key,
      label,
      type: args.type,
      ...(options ? { options } : {}),
      ...(unit ? { unit } : {}),
      filterable: args.filterable ?? false,
      aiVisible: args.aiVisible ?? true,
      required: args.required ?? false,
      order: defs.reduce((max, d) => Math.max(max, d.order + 1), 0),
    };
    const id = await ctx.db.insert("catalogFieldDefs", {
      organizationId: args.organizationId,
      ...data,
      createdAt: now,
      updatedAt: now,
    });
    await auditCatalog(ctx, viewer, {
      entityType: "catalogFieldDef",
      entityId: id,
      action: "create",
      description: `Criou o campo '${label}' do catálogo`,
      changes: { after: data },
    });
    return id;
  },
});

/** Ausente = não muda. `unit: ""` apaga a unidade. Chave e tipo não entram: não mudam. */
export const updateFieldDef = mutation({
  args: {
    organizationId: v.id("organizations"),
    fieldId: v.id("catalogFieldDefs"),
    label: v.optional(v.string()),
    options: v.optional(v.array(v.string())),
    unit: v.optional(v.string()),
    filterable: v.optional(v.boolean()),
    aiVisible: v.optional(v.boolean()),
    required: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await requireManager(ctx, args.organizationId);
    const def = await loadTarget(ctx, args.organizationId, args.fieldId);
    const next: Partial<typeof def> = {};
    if (args.label !== undefined) {
      next.label = cleanLabel(args.label);
      if (def.archivedAt === undefined) {
        assertLabelFree(await loadFieldDefs(ctx, args.organizationId), next.label, def._id);
      }
    }
    if (args.options !== undefined) next.options = cleanOptions(def.type, args.options);
    if (args.unit !== undefined) next.unit = cleanUnit(def.type, args.unit);
    if (args.filterable !== undefined) next.filterable = args.filterable;
    if (args.aiVisible !== undefined) next.aiVisible = args.aiVisible;
    if (args.required !== undefined) next.required = args.required;

    const changed = (Object.keys(next) as (keyof typeof next)[]).filter(
      (k) => JSON.stringify(next[k]) !== JSON.stringify(def[k]),
    );
    if (changed.length === 0) return null;
    await ctx.db.patch(def._id, { ...next, updatedAt: Date.now() });
    await auditCatalog(ctx, viewer, {
      entityType: "catalogFieldDef",
      entityId: def._id,
      action: "update",
      description: `Alterou o campo '${next.label ?? def.label}' do catálogo`,
      changes: {
        before: Object.fromEntries(changed.map((k) => [k, def[k] ?? null])),
        after: Object.fromEntries(changed.map((k) => [k, next[k] ?? null])),
      },
    });
    return null;
  },
});

async function setArchived(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  fieldId: Id<"catalogFieldDefs">,
  archived: boolean,
) {
  const viewer = await requireManager(ctx, organizationId);
  const def = await loadTarget(ctx, organizationId, fieldId);
  if ((def.archivedAt !== undefined) === archived) return null;
  if (!archived) assertLabelFree(await loadFieldDefs(ctx, organizationId), def.label, def._id);
  const now = Date.now();
  await ctx.db.patch(def._id, { archivedAt: archived ? now : undefined, updatedAt: now });
  await auditCatalog(ctx, viewer, {
    entityType: "catalogFieldDef",
    entityId: def._id,
    action: "update",
    description: `${archived ? "Arquivou" : "Restaurou"} o campo '${def.label}' do catálogo`,
    changes: { before: { archived: !archived }, after: { archived } },
  });
  return null;
}

const archiveArgs = { organizationId: v.id("organizations"), fieldId: v.id("catalogFieldDefs") };

export const archiveFieldDef = mutation({
  args: archiveArgs,
  returns: v.null(),
  handler: (ctx, args) => setArchived(ctx, args.organizationId, args.fieldId, true),
});

export const restoreFieldDef = mutation({
  args: archiveArgs,
  returns: v.null(),
  handler: (ctx, args) => setArchived(ctx, args.organizationId, args.fieldId, false),
});

/** A lista recebida vem primeiro, nessa ordem; o que ficou de fora segue depois, na ordem atual. */
export const reorderFieldDefs = mutation({
  args: { organizationId: v.id("organizations"), fieldIds: v.array(v.id("catalogFieldDefs")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await requireManager(ctx, args.organizationId);
    if (args.fieldIds.length > MAX_FIELD_DEFS || new Set(args.fieldIds).size !== args.fieldIds.length) {
      throw new ConvexError("Lista de campos inválida");
    }
    const defs = await loadFieldDefs(ctx, args.organizationId);
    const byId = new Map(defs.map((d) => [d._id, d]));
    const first = args.fieldIds.map((id) => {
      const def = byId.get(id);
      if (!def) throw new ConvexError(FIELD_NOT_FOUND);
      return def;
    });
    const listed = new Set(args.fieldIds);
    const ordered = [...first, ...defs.filter((d) => !listed.has(d._id))];
    const now = Date.now();
    let moved = false;
    for (const [order, def] of ordered.entries()) {
      if (def.order === order) continue;
      moved = true;
      await ctx.db.patch(def._id, { order, updatedAt: now });
    }
    if (moved) {
      await auditCatalog(ctx, viewer, {
        entityType: "organization",
        entityId: args.organizationId,
        action: "update",
        description: "Reordenou os campos do catálogo",
        metadata: { keys: ordered.map((d) => d.key) },
      });
    }
    return null;
  },
});

// ── Valores do item ───────────────────────────────────────────────────────

/** Mescla com o que o item já tem; `null`, "" ou `[]` remove a chave. Não cobra obrigatório que já faltava; apagar um preenchido é recusado. */
export const setItemFields = mutation({
  args: {
    organizationId: v.id("organizations"),
    itemId: v.id("catalogItems"),
    fields: catalogFieldsInputValidator,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogMember(ctx, args.organizationId);
    const item = await ctx.db.get(args.itemId);
    assertCanEditItem(viewer, item);
    await writeItemFields(ctx, viewer, item, args.fields);
    return null;
  },
});

// ── Modelos por ramo ──────────────────────────────────────────────────────

const templateValidator = v.object({
  template: catalogTemplateValidator,
  name: v.string(),
  itemLabels: catalogLabelsValidator,
  availabilityLabels: v.object({
    available: v.string(),
    reserved: v.string(),
    unavailable: v.string(),
    on_request: v.string(),
  }),
  enablesShop: v.boolean(),
  fields: v.array(
    v.object({
      key: v.string(),
      label: v.string(),
      type: catalogFieldTypeValidator,
      options: v.optional(v.array(v.string())),
      unit: v.optional(v.string()),
      filterable: v.boolean(),
      aiVisible: v.boolean(),
      required: v.boolean(),
    }),
  ),
});

export const listTemplates = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(templateValidator),
  handler: async (ctx, args) => {
    if (!(await requireCatalogReader(ctx, args.organizationId))) return [];
    return Object.values(CATALOG_TEMPLATES);
  },
});

/**
 * Só acrescenta: cria os campos cuja chave ainda não existe. `skipped` = já existia (mesmo arquivado ou editado, fica
 * como está); `conflicts` = a chave existe com outro tipo, ou o nome já é de outro campo ativo (não toca). O nome do
 * item só é gravado se a organização ainda não escolheu um.
 */
export const applyTemplate = mutation({
  args: { organizationId: v.id("organizations"), template: catalogTemplateValidator },
  returns: v.object({
    created: v.array(v.string()),
    skipped: v.array(v.string()),
    conflicts: v.array(v.string()),
    labelsApplied: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const viewer = await requireManager(ctx, args.organizationId);
    const model = CATALOG_TEMPLATES[args.template];
    const defs = await loadFieldDefs(ctx, args.organizationId);
    const byKey = new Map(defs.map((d) => [d.key, d]));
    const skipped: string[] = [];
    const conflicts: string[] = [];
    const missing = model.fields.filter((field) => {
      const existing = byKey.get(field.key);
      if (existing) {
        (existing.type === field.type ? skipped : conflicts).push(field.key);
        return false;
      }
      if (labelTaken(defs, field.label)) {
        conflicts.push(field.key);
        return false;
      }
      return true;
    });
    assertRoomForFields(defs.length, missing.length);

    const now = Date.now();
    let order = defs.reduce((max, d) => Math.max(max, d.order + 1), 0);
    for (const field of missing) {
      await ctx.db.insert("catalogFieldDefs", {
        organizationId: args.organizationId,
        ...field,
        order: order++,
        template: args.template,
        createdAt: now,
        updatedAt: now,
      });
    }

    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const current = catalogSettingsOf(org);
    const labelsApplied = !current.customLabels && args.template !== "outro";
    const patch: CatalogSettingsPatch = {
      ...(current.template !== args.template ? { template: args.template } : {}),
      ...(labelsApplied ? { labels: model.itemLabels } : {}),
      // A escolha GRAVADA, não a resolvida: quem só está ligado por ser anterior à liberação precisa da chave, ou a perde ao ser liberado.
      ...(model.enablesShop && org.settings.catalog?.extensions?.shop !== true ? { extensions: { shop: true } } : {}),
    };
    const settingsChanged = Object.keys(patch).length > 0;
    if (settingsChanged) await patchCatalogSettings(ctx, org, patch);

    const created = missing.map((f) => f.key);
    if (created.length > 0 || settingsChanged) {
      await auditCatalog(ctx, viewer, {
        entityType: "organization",
        entityId: args.organizationId,
        action: "update",
        description: `Aplicou o modelo '${model.name}' ao catálogo`,
        metadata: { template: args.template, created, skipped, conflicts, settings: patch },
      });
    }
    return { created, skipped, conflicts, labelsApplied };
  },
});
