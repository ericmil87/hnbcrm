/**
 * Catálogo pela API (`/api/v1/catalog/*`, `router.ts` → `lib/catalogRestHttp.ts`). Só `internal*`: a rota resolve a chave
 * e passa o ator (`actorMemberId`) e as permissões efetivas (`actorPermissions`).
 *
 * Quem pode o quê é da porta `lib/catalogAccess.ts` (`restCatalogViewer`); cadastrar, alterar e importar são os MESMOS
 * núcleos do app (`lib/catalogItemOps.ts`). Item que a chave não vê = `Produto não encontrado`, como se não existisse.
 * Disponibilidade por chave exige poder EDITAR o item: o atalho da equipe (`teamUpdatesAvailability`) é só do app.
 */
import { ConvexError, v, type Infer } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  assertCanEditItem,
  assertCanSetAvailability,
  assertCanWriteSomeItem,
  AUTO_CODE_UNKNOWN,
  canViewCatalog,
  getVisibleItem,
  getVisibleItemByCode,
  getVisibleItemByExternalCode,
  ITEM_NOT_FOUND,
  listVisibleItems,
  resolveNewItemScope,
  resolveTypedAutoCode,
  restCatalogViewer,
  searchVisibleItems,
  viewerCapabilities,
  type CatalogMemberViewer,
} from "./lib/catalogAccess";
import { CatalogValidationError, normalizeProduct, typedAutoCode } from "./lib/catalog";
import { setItemAvailabilityCore } from "./lib/catalogAvailabilityOps";
import { loadFieldDefs } from "./lib/catalogFieldOps";
import { flagItemCore } from "./lib/catalogFlagOps";
import { CATALOG_IMAGE_KIND, discardLooseUploads, registerCatalogUpload } from "./lib/catalogImageOps";
import { itemExtraArgs } from "./lib/catalogItemExtras";
import {
  createItemCore,
  importItemInput,
  importItemsCore,
  itemScopeArgs,
  MAX_IMPORT_BATCH,
  productInput,
  updateItemCore,
} from "./lib/catalogItemOps";
import { boundedPage, catalogItemFiltersValidator, resolveItemFilters } from "./lib/catalogListFilter";
import { assertPriceInstant } from "./lib/catalogPrice";
import { restItemDetail, restItemDetailOf, restItemReader, restItemSummary } from "./lib/catalogRestView";
import {
  catalogAvailabilityValidator,
  catalogFieldsInputValidator,
  catalogFieldTypeValidator,
  catalogFlagReasonValidator,
  catalogLabelsValidator,
  catalogVisibilityValidator,
} from "./lib/catalogTypes";
import { assertModule } from "./lib/orgModules";
import type { Permissions } from "./lib/permissions";
import { permissionsValidator } from "./schema";

const actorArgs = {
  organizationId: v.id("organizations"),
  actorMemberId: v.id("teamMembers"),
  actorPermissions: permissionsValidator,
  /** `actsAs` da chave: só muda a assinatura da auditoria. */
  actorActsAs: v.optional(v.union(v.literal("agent"), v.literal("person"))),
};
const actorValidator = v.object(actorArgs);

async function openRestCatalog(ctx: QueryCtx | MutationCtx, args: Infer<typeof actorValidator>): Promise<CatalogMemberViewer> {
  await assertModule(ctx, args.organizationId, "catalog");
  return await restCatalogViewer(ctx, args.organizationId, args.actorMemberId, args.actorPermissions as Permissions, args.actorActsAs);
}

/** Um dos três; a rota garante que veio exatamente um. */
const itemRef = v.object({ id: v.optional(v.id("catalogItems")), code: v.optional(v.string()), externalCode: v.optional(v.string()) });

/** O item que a chave vê, ou a recusa de item inexistente. */
async function requireVisibleItem(ctx: QueryCtx | MutationCtx, viewer: CatalogMemberViewer, ref: Infer<typeof itemRef>): Promise<Doc<"catalogItems">> {
  const code = ref.code?.trim();
  const externalCode = ref.externalCode?.trim();
  const item = ref.id
    ? await getVisibleItem(ctx, viewer, ref.id)
    : code
      ? await getVisibleItemByCode(ctx, viewer, code)
      : externalCode
        ? await getVisibleItemByExternalCode(ctx, viewer, externalCode)
        : null;
  if (!item) throw new ConvexError(ITEM_NOT_FOUND);
  return item;
}

// ── Leitura ───────────────────────────────────────────────────────────────

const MAX_SEARCH_LIMIT = 50;
const viewValidator = v.union(v.literal("all"), v.literal("company"), v.literal("mine"), v.literal("management"));

/**
 * Sem `query`: lista paginada (contrato de `listVisibleItems`: a página pode vir curta ou vazia com `hasMore: true`).
 * Com `query`: os até 50 mais relevantes, sem cursor. Os dois incluem os arquivados; filtre por `visible`.
 */
export const internalListItems = internalQuery({
  args: {
    ...actorArgs,
    query: v.optional(v.string()),
    view: v.optional(viewValidator),
    filters: v.optional(catalogItemFiltersValidator),
    now: v.number(),
    limit: v.number(),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.object({ items: v.array(restItemSummary), hasMore: v.boolean(), nextCursor: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    const select = await resolveItemFilters(ctx, args.organizationId, args.filters, args.now);
    const rowOf = restItemReader(ctx, viewer, args.now);
    if (args.query !== undefined) {
      const limit = Math.min(args.limit, MAX_SEARCH_LIMIT);
      const found = await searchVisibleItems(ctx, viewer, { query: args.query, view: args.view, includeHidden: true, limit, select });
      return { items: await Promise.all(found.map(({ item }) => rowOf(item))), hasMore: false, nextCursor: null };
    }
    const paginationOpts = boundedPage({ numItems: args.limit, cursor: args.cursor });
    const result = await listVisibleItems(ctx, viewer, { view: args.view, select, paginationOpts });
    return {
      items: await Promise.all(result.page.map(rowOf)),
      hasMore: !result.isDone,
      nextCursor: result.isDone ? null : result.continueCursor,
    };
  },
});

export const internalGetItem = internalQuery({
  args: { ...actorArgs, ref: itemRef, now: v.number() },
  returns: restItemDetail,
  handler: async (ctx, args) => {
    assertPriceInstant(args.now);
    const viewer = await openRestCatalog(ctx, args);
    const item = await requireVisibleItem(ctx, viewer, args.ref);
    // `requireVisibleItem` só devolve o que `getVisibleItem*` devolveu.
    return await restItemDetailOf(ctx, viewer, item, args.now);
  },
});

/** Campos do ramo ativos, nome do item na organização e o que esta chave pode fazer. */
export const internalListFields = internalQuery({
  args: actorArgs,
  returns: v.object({
    fields: v.array(
      v.object({
        key: v.string(),
        label: v.string(),
        type: catalogFieldTypeValidator,
        options: v.optional(v.array(v.string())),
        unit: v.optional(v.string()),
        required: v.boolean(),
        filterable: v.boolean(),
        aiVisible: v.boolean(),
      }),
    ),
    itemLabels: catalogLabelsValidator,
    access: v.object({
      canWrite: v.boolean(),
      canEditAll: v.boolean(),
      canManage: v.boolean(),
      canImport: v.boolean(),
      canExport: v.boolean(),
      seesManagement: v.boolean(),
      allowedNewItem: v.object({ own: v.array(catalogVisibilityValidator), company: v.array(catalogVisibilityValidator) }),
    }),
  }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    const defs = canViewCatalog(viewer) ? await loadFieldDefs(ctx, args.organizationId) : [];
    return {
      fields: defs
        .filter((def) => def.archivedAt === undefined)
        .map((def) => ({
          key: def.key,
          label: def.label,
          type: def.type,
          ...(def.options ? { options: def.options } : {}),
          ...(def.unit ? { unit: def.unit } : {}),
          required: def.required ?? false,
          filterable: def.filterable ?? false,
          aiVisible: def.aiVisible ?? true,
        })),
      itemLabels: viewer.settings.labels,
      access: viewerCapabilities(viewer),
    };
  },
});

// ── Cadastrar e alterar ───────────────────────────────────────────────────

const { name: _name, priceCents: _priceCents, compareAtPriceCents: _compareAt, imageUrls: _imageUrls, ...optionalProductFields } = productInput.fields;
const { attachments: _attachments, ...extraArgs } = itemExtraArgs;
/** Tudo opcional. `null` em `compareAtPriceCents` e `quantity` apaga; texto vazio e lista vazia também apagam. */
const itemWrite = v.object({
  ...optionalProductFields,
  name: v.optional(v.string()),
  priceCents: v.optional(v.number()),
  compareAtPriceCents: v.optional(v.union(v.number(), v.null())),
  fields: v.optional(catalogFieldsInputValidator),
  ...itemScopeArgs,
  ...extraArgs,
});
type ItemWrite = Infer<typeof itemWrite>;

/** As fotos já baixadas (`catalogRestPhotos`): os endereços que ficam no item, na ordem, e os arquivos novos. */
const photoArgs = { imageUrls: v.optional(v.array(v.string())), uploadedFileIds: v.optional(v.array(v.id("files"))) };

/** Separa o que é do produto (`normalizeProduct`) do que vai em argumentos próprios do núcleo. */
function splitWrite({ fields, ownerMemberId, visibility, quantity, availabilityNote, link, compareAtPriceCents, ...product }: ItemWrite) {
  return { rest: { fields, ownerMemberId, visibility, quantity, availabilityNote, link }, compareAtPriceCents, product };
}

/** `priceCents` só pode faltar em item sob consulta. */
function requiredPrice(priceCents: number | undefined, priceMode: string | undefined): number {
  if (priceCents === undefined && priceMode !== "on_quote") throw new ConvexError("Preço é obrigatório (priceCents, em centavos)");
  return priceCents ?? 0;
}

/**
 * Antes de baixar fotos: confere se a chave poderá gravar e se o cadastro é válido, para não baixar nada por um pedido
 * que seria recusado. Quem decide de novo, na hora de gravar, é o núcleo. Devolve as fotos que o item já tem.
 */
export const internalPrepareWrite = internalQuery({
  args: { ...actorArgs, ref: v.optional(itemRef), item: itemWrite },
  returns: v.object({ currentImageUrls: v.array(v.string()) }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    if (args.ref) {
      const item = await requireVisibleItem(ctx, viewer, args.ref);
      assertCanEditItem(viewer, item);
      return { currentImageUrls: item.imageUrls };
    }
    await resolveNewItemScope(ctx, viewer, args.item);
    const { product } = splitWrite(args.item);
    try {
      normalizeProduct({ ...product, name: product.name ?? "", priceCents: requiredPrice(product.priceCents, product.priceMode) });
    } catch (e) {
      if (e instanceof CatalogValidationError) throw new ConvexError(e.message);
      throw e;
    }
    return { currentImageUrls: [] };
  },
});

export const internalCreateItem = internalMutation({
  args: { ...actorArgs, item: itemWrite, ...photoArgs },
  returns: v.object({ id: v.id("catalogItems"), code: v.string() }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    const { rest, compareAtPriceCents, product } = splitWrite(args.item);
    const id = await createItemCore(ctx, viewer, {
      ...rest,
      // Sem `fields` o núcleo não cobra os obrigatórios (tela antiga); a API é nova e sempre cobra.
      fields: rest.fields ?? {},
      product: {
        ...product,
        name: product.name ?? "",
        priceCents: requiredPrice(product.priceCents, product.priceMode),
        ...(typeof compareAtPriceCents === "number" ? { compareAtPriceCents } : {}),
        ...(args.imageUrls ? { imageUrls: args.imageUrls } : {}),
      },
      ...(args.uploadedFileIds ? { uploadedFileIds: args.uploadedFileIds } : {}),
    });
    return { id, code: (await ctx.db.get(id))!.code };
  },
});

/** O produto como está gravado, no formato que o núcleo recebe. Sem `priceMode`: ausente, o núcleo mantém o do item e recusa valor sem a forma. */
const productOf = (item: Doc<"catalogItems">) => ({
  code: item.code,
  externalCode: item.externalCode,
  name: item.name,
  aliases: item.aliases,
  brand: item.brand,
  category: item.category,
  description: item.description,
  itemType: item.itemType,
  priceCents: item.priceCents,
  compareAtPriceCents: item.compareAtPriceCents,
  availability: item.availability,
  visible: item.visible,
  imageUrls: item.imageUrls,
  tags: item.tags,
  attributes: item.attributes,
  variants: item.variants,
});

/** Só os campos enviados mudam. Campo do ramo obrigatório que já faltava não trava a alteração dos outros. */
export const internalUpdateItem = internalMutation({
  args: { ...actorArgs, ref: itemRef, item: itemWrite, ...photoArgs },
  returns: v.object({ id: v.id("catalogItems"), code: v.string() }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    const current = await requireVisibleItem(ctx, viewer, args.ref);
    assertCanEditItem(viewer, current);
    const { rest, compareAtPriceCents, product } = splitWrite(args.item);
    const sent = Object.fromEntries(Object.entries(product).filter(([, value]) => value !== undefined));
    await updateItemCore(
      ctx,
      viewer,
      {
        ...rest,
        productId: current._id,
        product: {
          ...productOf(current),
          ...sent,
          ...(compareAtPriceCents === undefined ? {} : { compareAtPriceCents: compareAtPriceCents ?? undefined }),
          ...(args.imageUrls ? { imageUrls: args.imageUrls } : {}),
        },
        ...(args.uploadedFileIds ? { uploadedFileIds: args.uploadedFileIds } : {}),
      },
      { partialFields: true },
    );
    return { id: current._id, code: (await ctx.db.get(current._id))!.code };
  },
});

/** "Arquivar" = `visible: false`: sai do atendente de IA e do envio, fica na lista e volta com `archived: false`. A API não exclui. */
export const internalArchiveItem = internalMutation({
  args: { ...actorArgs, ref: itemRef, archived: v.boolean() },
  returns: v.object({ id: v.id("catalogItems"), code: v.string(), archived: v.boolean(), changed: v.boolean() }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    const item = await requireVisibleItem(ctx, viewer, args.ref);
    assertCanEditItem(viewer, item);
    const changed = item.visible === args.archived;
    if (changed) await updateItemCore(ctx, viewer, { productId: item._id, product: { ...productOf(item), visible: !args.archived } }, { partialFields: true });
    return { id: item._id, code: changed ? (await ctx.db.get(item._id))!.code : item.code, archived: args.archived, changed };
  },
});

export const internalSetAvailability = internalMutation({
  args: {
    ...actorArgs,
    ref: itemRef,
    availability: v.optional(catalogAvailabilityValidator),
    quantity: v.optional(v.union(v.number(), v.null())),
    note: v.optional(v.string()),
    reopen: v.optional(v.boolean()),
    confirm: v.optional(v.boolean()),
  },
  returns: v.object({
    id: v.id("catalogItems"),
    code: v.string(),
    availability: catalogAvailabilityValidator,
    quantity: v.optional(v.number()),
    note: v.optional(v.string()),
    changed: v.boolean(),
    needsReopenConfirm: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    const item = await requireVisibleItem(ctx, viewer, args.ref);
    assertCanSetAvailability(viewer, item);
    const { availability, quantity, note, reopen, confirm } = args;
    const { availabilityNote, ...result } = await setItemAvailabilityCore(ctx, {
      item, by: viewer, patch: { availability, quantity, note, reopen, confirm }, now: Date.now(),
    });
    return { id: item._id, code: item.code, ...result, ...(availabilityNote ? { note: availabilityNote } : {}) };
  },
});

/** Quem vê o item sinaliza. Repetir o mesmo motivo com a sinalização aberta devolve a que já existe. */
export const internalFlagItem = internalMutation({
  args: { ...actorArgs, ref: itemRef, reason: catalogFlagReasonValidator, note: v.optional(v.string()) },
  returns: v.object({ id: v.id("catalogItems"), flagId: v.id("catalogItemFlags"), created: v.boolean() }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    const item = await requireVisibleItem(ctx, viewer, args.ref);
    return { id: item._id, ...(await flagItemCore(ctx, { viewer, item, reason: args.reason, note: args.note, now: Date.now() })) };
  },
});

// ── Lote ──────────────────────────────────────────────────────────────────

const { owner: _owner, ...lineFields } = importItemInput.fields;
/** `name` e `priceCents` só são cobrados de item novo: atualizar estoque manda só o código e a quantidade. */
const upsertLine = v.object({ ...lineFields, name: v.optional(v.string()), priceCents: v.optional(v.number()) });

/**
 * Cria ou atualiza até 100 itens, com as regras da planilha (`importItemsCore`). A linha acha o item pelo `externalCode` e,
 * sem ele, pelo `code`; um dos dois é obrigatório. Item novo só com `externalCode` recebe o mesmo texto como código.
 * Linha recusada vai em `errors` e não derruba as outras.
 */
export const internalUpsertItems = internalMutation({
  args: { ...actorArgs, items: v.array(upsertLine), dryRun: v.boolean(), ...itemScopeArgs },
  returns: v.object({
    dryRun: v.boolean(),
    created: v.number(),
    updated: v.number(),
    unchanged: v.number(),
    items: v.array(
      v.object({
        index: v.number(),
        outcome: v.union(v.literal("created"), v.literal("updated"), v.literal("unchanged")),
        id: v.optional(v.id("catalogItems")),
      }),
    ),
    errors: v.array(v.object({ index: v.number(), message: v.string() })),
  }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    assertCanWriteSomeItem(viewer);
    if (args.items.length === 0) throw new ConvexError("Envie ao menos um item em items");
    if (args.items.length > MAX_IMPORT_BATCH) throw new ConvexError(`Envie no máximo ${MAX_IMPORT_BATCH} itens por vez`);
    const errors: { index: number; message: string }[] = [];
    const products: Infer<typeof importItemInput>[] = [];
    /** Posição na lista aceita → posição no pedido. */
    const indexOf: number[] = [];
    for (const [index, line] of args.items.entries()) {
      const externalCode = line.externalCode?.trim();
      let code = line.code?.trim();
      if (!code && !externalCode) {
        errors.push({ index, message: "Informe code ou externalCode" });
        continue;
      }
      const linked = externalCode ? await getVisibleItemByExternalCode(ctx, viewer, externalCode) : null;
      if (linked && code && linked.code !== code) {
        errors.push({ index, message: `O código externo ${externalCode} já está no item de código ${linked.code}` });
        continue;
      }
      let target = linked ?? (code ? await getVisibleItemByCode(ctx, viewer, code) : null);
      if (!target && code && line.priceCents === undefined && typedAutoCode({ code })) {
        // Sem preço (só a quantidade, por exemplo), com um código automático que o item já não tem: acha o item como a planilha acha, ou diz o que houve.
        const match = await resolveTypedAutoCode(ctx, viewer, code);
        if (match.refusal === undefined && match.item) target = match.item;
        else if (line.priceMode !== "on_quote") {
          errors.push({ index, message: match.refusal ?? AUTO_CODE_UNKNOWN });
          continue;
        }
      }
      if (!code && !linked) {
        // Item novo identificado só pelo sistema externo: sem código, o derivado do nome casaria com um item homônimo.
        if (await getVisibleItemByCode(ctx, viewer, externalCode!)) {
          errors.push({ index, message: `O código ${externalCode} já é de outro item; informe também code` });
          continue;
        }
      }
      code = target?.code ?? code ?? externalCode!;
      const priceCents = line.priceCents ?? target?.priceCents ?? (line.priceMode === "on_quote" ? 0 : undefined);
      if (priceCents === undefined) {
        errors.push({ index, message: "Preço é obrigatório em item novo (priceCents, em centavos)" });
        continue;
      }
      // Sem valor novo, a forma guardada completa a linha; com valor novo e sem a forma, o núcleo recusa item sob consulta.
      const priceMode = line.priceMode ?? (line.priceCents ? undefined : target?.priceMode);
      indexOf.push(index);
      products.push({ ...line, code, name: line.name ?? target?.name ?? "", priceCents, ...(priceMode ? { priceMode } : {}) });
    }
    const items: { index: number; outcome: "created" | "updated" | "unchanged"; id?: Id<"catalogItems"> }[] = [];
    const { ownerMemberId, visibility } = args;
    const result = await importItemsCore(ctx, viewer, { products, dryRun: args.dryRun, ownerMemberId, visibility }, ({ index, outcome, itemId }) => {
      if (outcome === "skipped" || outcome === "not_created") return;
      items.push({ index: indexOf[index], outcome, ...(itemId ? { id: itemId } : {}) });
    });
    for (const { index, message } of result.errors) errors.push({ index: indexOf[index], message });
    return {
      dryRun: result.dryRun,
      created: result.created,
      updated: result.updated,
      unchanged: result.unchanged,
      items,
      errors: errors.sort((a, b) => a.index - b.index),
    };
  },
});

// ── Fotos por endereço (`catalogRestPhotos.ts`) ───────────────────────────

/** Registra a foto baixada pelo mesmo caminho da enviada pela tela: tipo, tamanho e cota conferidos no arquivo guardado. */
export const internalRegisterPhoto = internalMutation({
  args: { ...actorArgs, storageId: v.id("_storage"), name: v.string(), mimeType: v.string() },
  returns: v.object({ fileId: v.id("files"), url: v.string() }),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    assertCanWriteSomeItem(viewer);
    const { fileId, url } = await registerCatalogUpload(ctx, viewer, CATALOG_IMAGE_KIND, args);
    return { fileId, url };
  },
});

/** O item não foi gravado depois do download: apaga as fotos soltas desta chave. */
export const internalDiscardPhotos = internalMutation({
  args: { ...actorArgs, fileIds: v.array(v.id("files")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const viewer = await openRestCatalog(ctx, args);
    assertCanWriteSomeItem(viewer);
    await discardLooseUploads(ctx, viewer, args.fileIds.slice(0, 50));
    return null;
  },
});
