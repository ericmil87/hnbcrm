/**
 * Catálogo — NÚCLEOS de cadastrar, alterar e importar itens. As mutations do app (`catalog.ts`) e as `internal*` da API
 * (`catalogRest.ts`) são cascas: carregam o visitante e chamam aqui, com a mesma regra, auditoria e eventos.
 *
 * Quem chama já conferiu o módulo ligado; a permissão sobre o item é conferida aqui, pela porta `catalogAccess.ts`.
 */
import { ConvexError, v, type ObjectType } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import {
  catalogAttributeValidator,
  catalogAvailabilityValidator,
  catalogItemTypeValidator,
  catalogPriceModeValidator,
  catalogVariantValidator,
} from "../schema";
import {
  assertPriceModeSent,
  autoCodeBase,
  CatalogValidationError,
  hasNoCode,
  isNumberedAutoCode,
  normalizeProduct,
  typedAutoCode,
  type CatalogProductData,
  type CatalogProductInput,
} from "./catalog";
import {
  assertCanEditItem,
  assertCanImportCatalog,
  canEditItem,
  canSeeItem,
  ITEM_EDIT_DENIED,
  resolveAutoCode,
  resolveItemScopeChange,
  resolveNewItemScope,
  resolveTypedAutoCode,
  type CatalogMemberViewer,
  type CatalogViewer,
  type ItemScope,
} from "./catalogAccess";
import { availabilityStateOf, checkQuantity, planAvailabilityChange, stampAvailabilityChange } from "./catalogAvailabilityOps";
import { fieldsDelta, loadFieldDefs, resolveItemFields, storedFields } from "./catalogFieldOps";
import { validateFieldValues, type FieldInput } from "./catalogFieldValues";
import { flagPeople, reassignItemFlags } from "./catalogFlagOps";
import { keepUploadedImages, reconcileProductImages } from "./catalogImageOps";
import type { CatalogClearField } from "./catalogImport";
import { applyClear, diffProducts, emptyDiff, restrictInput, type UpdateField } from "./catalogImportDiff";
import { importOwnerResolver } from "./catalogImportOwner";
import { getVisibleRun, recordChange, snapshotOf } from "./catalogImportRunOps";
import { extrasDelta, itemExtraArgs, presentExtras, resolveItemExtras, settleAttachments } from "./catalogItemExtras";
import { ITEM_LIMIT_REACHED, openItemWrites } from "./catalogItemStore";
import { carriedItemFields, scopeFields, visibilityOf } from "./catalogScope";
import { catalogActor } from "./catalogSideEffects";
import { catalogFieldsInputValidator, catalogVisibilityValidator, type CatalogFields, type CatalogVisibility } from "./catalogTypes";

// ── Entradas ──────────────────────────────────────────────────────────────

export const MAX_IMPORT_BATCH = 100;

const productFields = {
  code: v.optional(v.string()),
  externalCode: v.optional(v.string()),
  name: v.string(),
  aliases: v.optional(v.array(v.string())),
  brand: v.optional(v.string()),
  category: v.optional(v.string()),
  description: v.optional(v.string()),
  itemType: v.optional(catalogItemTypeValidator),
  priceMode: v.optional(catalogPriceModeValidator),
  priceCents: v.number(),
  compareAtPriceCents: v.optional(v.number()),
  availability: v.optional(catalogAvailabilityValidator),
  visible: v.optional(v.boolean()),
  imageUrls: v.optional(v.array(v.string())),
  tags: v.optional(v.array(v.string())),
  attributes: v.optional(v.array(catalogAttributeValidator)),
  variants: v.optional(v.array(catalogVariantValidator)),
};
export const productInput = v.object(productFields);

/** Item de importação: o produto da planilha + o que a planilha pediu para apagar (célula vazia). */
const clearFieldValidator = v.union(
  v.literal("externalCode"),
  v.literal("brand"),
  v.literal("category"),
  v.literal("description"),
  v.literal("compareAtPrice"),
  v.literal("aliases"),
  v.literal("tags"),
  v.literal("variants"),
  v.literal("attributes"),
);
export const importItemInput = v.object({
  ...productFields,
  clear: v.optional(v.array(clearFieldValidator)),
  /** `null` tira o controle; ausente = como está. */
  quantity: v.optional(v.union(v.number(), v.null())),
  /** Nome da pessoa ou "Empresa"; ausente = o padrão da chamada (item novo) ou como está. */
  owner: v.optional(v.string()),
  visibility: v.optional(catalogVisibilityValidator),
  fields: v.optional(catalogFieldsInputValidator),
});
const updateFieldValidator = v.union(
  v.literal("externalCode"), v.literal("name"), v.literal("brand"), v.literal("category"), v.literal("description"),
  v.literal("itemType"), v.literal("price"),
  v.literal("compareAtPrice"), v.literal("availability"), v.literal("visible"), v.literal("images"),
  v.literal("aliases"), v.literal("tags"), v.literal("attributes"), v.literal("variants"), v.literal("fields"),
  v.literal("quantity"), v.literal("visibility"), v.literal("owner"),
);
const priceChangeFields = { code: v.string(), name: v.string(), beforeCents: v.number(), afterCents: v.number() };
const diffValidator = v.object({
  fields: v.record(v.string(), v.number()),
  priceChanges: v.array(v.object(priceChangeFields)),
  priceChangeCount: v.number(),
  priceAlerts: v.array(v.object({ ...priceChangeFields, percent: v.number() })),
  priceAlertCount: v.number(),
});

/**
 * Campos do ramo do formulário completo: mescla com o que o item tem e cobra os obrigatórios. Ausente (tela antiga) =
 * nada muda e nada é cobrado.
 */
const formFieldsArg = v.optional(catalogFieldsInputValidator);

/** Dono (`null` = da empresa) e visibilidade; ausentes = o padrão de quem cadastra, ou como o item está. */
export const itemScopeArgs = {
  ownerMemberId: v.optional(v.union(v.id("teamMembers"), v.null())),
  visibility: v.optional(catalogVisibilityValidator),
};

export const createItemArgs = {
  product: productInput,
  fields: formFieldsArg,
  ...itemScopeArgs,
  ...itemExtraArgs,
  uploadedFileIds: v.optional(v.array(v.id("files"))),
};
export const updateItemArgs = createItemArgs;

export const importItemsArgs = {
  products: v.array(importItemInput),
  dryRun: v.optional(v.boolean()),
  /**
   * `duplicates: "skip"` só cria os produtos novos (o padrão atualiza os de mesmo código). `creation`: `create`
   * (padrão) cria como a planilha diz, `hidden` cria escondido do atendimento, `skip` não cria. `updateFields`:
   * só estes campos mudam nos produtos que já existem (ausente = todos). `priceAlertPercent`: reajustes acima
   * deste percentual entram em `diff.priceAlerts`.
   */
  options: v.optional(
    v.object({
      duplicates: v.optional(v.union(v.literal("update"), v.literal("skip"))),
      creation: v.optional(v.union(v.literal("create"), v.literal("hidden"), v.literal("skip"))),
      updateFields: v.optional(v.array(updateFieldValidator)),
      priceAlertPercent: v.optional(v.number()),
    }),
  ),
  /** Rodada de importação aberta por `catalogImportRuns.startRun`: guarda o "antes" para o desfazer. */
  runId: v.optional(v.id("catalogImportRuns")),
  /**
   * Dono e visibilidade dos itens CRIADOS cuja linha não diz (`owner`, `visibility`); os que já existem só mudam pela
   * linha. Ausentes = o padrão de quem importa (`resolveNewItemScope`).
   */
  ...itemScopeArgs,
};

export const importItemsResult = v.object({
  dryRun: v.boolean(),
  created: v.number(),
  updated: v.number(),
  unchanged: v.number(),
  skipped: v.number(),
  /** Produtos novos que a planilha trouxe e a opção "não criar" deixou de fora. */
  notCreated: v.number(),
  errors: v.array(v.object({ index: v.number(), name: v.string(), message: v.string() })),
  diff: diffValidator,
});

// ── Regras comuns ─────────────────────────────────────────────────────────

/** `current` = o item que recebe a alteração. */
function normalize(input: CatalogProductInput, current?: Doc<"catalogItems">): CatalogProductData {
  try {
    if (!current) return normalizeProduct(input);
    assertPriceModeSent(input, current);
    // Sem código informado, o atual é mantido (renomear não quebra a sincronização). Código externo,
    // tipo e forma de preço ausentes também mantêm o atual (tela antiga aberta); texto vazio apaga.
    const wanted = {
      ...input,
      code: input.code?.trim() || current.code,
      externalCode: input.externalCode ?? current.externalCode,
      itemType: input.itemType ?? current.itemType,
      priceMode: input.priceMode ?? current.priceMode,
    };
    return normalizeProduct(wanted, current);
  } catch (e) {
    if (e instanceof CatalogValidationError) throw new ConvexError(e.message);
    throw e;
  }
}

/**
 * Código e código externo são únicos na organização INTEIRA, então as duas buscas abaixo enxergam também o item que a
 * pessoa não vê. O resultado nunca volta para ela: sem visão do item, a recusa não diz o nome dele.
 */
async function findByCode(ctx: QueryCtx, organizationId: Id<"organizations">, code: string) {
  return await ctx.db
    .query("catalogItems")
    .withIndex("by_organization_and_code", (q) => q.eq("organizationId", organizationId).eq("code", code))
    .first();
}

/**
 * O item que já usa o código de um cadastro novo. Código digitado que colide é recusado mesmo com item invisível (quem
 * digita escolhe outro). Sem código, ou com um automático digitado, `data.code` passa a ser o do item que a pessoa vê ou
 * um livre (`resolveAutoCode`, `resolveTypedAutoCode`): o código automático contém o nome, e recusá-lo o denunciaria.
 */
async function itemOfInput(
  ctx: QueryCtx,
  viewer: CatalogViewer,
  input: CatalogProductInput,
  data: CatalogProductData,
): Promise<{ item: Doc<"catalogItems"> | null; refusal?: undefined } | { refusal: string }> {
  const typed = typedAutoCode(input);
  if (!typed && !hasNoCode(input)) return { item: await findByCode(ctx, viewer.organizationId, data.code) };
  const match = await (typed ? resolveTypedAutoCode : resolveAutoCode)(ctx, viewer, data.code);
  if (match.refusal !== undefined) return match;
  data.code = match.code;
  return { item: match.item };
}

/** Outro produto da organização com este código externo (o próprio produto não conta). */
async function externalCodeOwner(
  ctx: QueryCtx,
  organizationId: Id<"organizations">,
  externalCode: string | undefined,
  selfId?: Id<"catalogItems">,
) {
  if (!externalCode) return null;
  const owners = await ctx.db
    .query("catalogItems")
    .withIndex("by_organization_and_external_code", (q) => q.eq("organizationId", organizationId).eq("externalCode", externalCode))
    .take(2);
  return owners.find((p) => p._id !== selfId) ?? null;
}

export const CODE_IN_USE = "Este código já está em uso. Informe outro código.";
export const AUTO_CODE_TYPED = "Código que começa com auto: é gerado pelo sistema. Deixe em branco ou informe outro código.";
export const REPEATED_IN_FILE = "Nome e marca repetidos no arquivo; informe um código";

const codeTaken = (viewer: CatalogViewer, owner: Doc<"catalogItems">) =>
  canSeeItem(viewer, owner) ? `Já existe um produto com o código ${owner.code}` : CODE_IN_USE;

/** `ownerName` ausente = quem pede não vê o item que usa o código. */
const externalCodeTaken = (externalCode: string, ownerName: string | undefined) =>
  ownerName === undefined
    ? `O código externo ${externalCode} já está em uso`
    : `O código externo ${externalCode} já está no produto '${ownerName}'`;

const nameFor = (viewer: CatalogViewer, owner: Doc<"catalogItems">) => (canSeeItem(viewer, owner) ? owner.name : undefined);

/** Dono e visibilidade no histórico, só quando saem do comum (item da empresa, da equipe). */
export const scopeSnapshot = (scope: { ownerMemberId?: Id<"teamMembers">; visibility?: ItemScope["visibility"] }) => ({
  visibility: visibilityOf(scope),
  ownerMemberId: scope.ownerMemberId ?? null,
});

export async function auditItem(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  args: {
    entityId: string;
    action: "create" | "update" | "delete";
    description: string;
    metadata?: Record<string, unknown>;
    changes?: { before?: Record<string, unknown>; after?: Record<string, unknown> };
  },
) {
  const { memberId, actorType, via } = catalogActor(viewer);
  await ctx.db.insert("auditLogs", {
    organizationId: viewer.organizationId,
    entityType: "catalogItem",
    entityId: args.entityId,
    action: args.action,
    actorId: memberId,
    actorType,
    ...(args.changes ? { changes: args.changes } : {}),
    ...(args.metadata || via ? { metadata: { ...args.metadata, ...via } } : {}),
    description: args.description,
    severity: args.action === "delete" ? "medium" : "low",
    createdAt: Date.now(),
  });
}

/** O que muda de preço e disponibilidade fica registrado no histórico. */
export function priceSnapshot(p: Pick<Doc<"catalogItems">, "name" | "priceCents" | "availability" | "visible" | "itemType" | "priceMode">) {
  return {
    name: p.name,
    priceCents: p.priceCents,
    ...(p.priceMode ? { priceMode: p.priceMode } : {}),
    ...(p.itemType ? { itemType: p.itemType } : {}),
    availability: p.availability,
    visible: p.visible,
  };
}

/** O item com o dono e a visibilidade novos (`null` = sem mudança), para `carriedItemFields` recalcular o escopo. */
export const withScope = (item: Doc<"catalogItems">, scope: ItemScope | null): Doc<"catalogItems"> =>
  scope ? { ...item, ownerMemberId: scope.ownerMemberId, visibility: scope.visibility } : item;

// ── Cadastrar ─────────────────────────────────────────────────────────────

export async function createItemCore(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  args: ObjectType<typeof createItemArgs>,
): Promise<Id<"catalogItems">> {
  const { organizationId } = viewer;
  const scope = await resolveNewItemScope(ctx, viewer, args);
  const data = normalize(args.product);
  const match = await itemOfInput(ctx, viewer, args.product, data);
  if (match.refusal !== undefined) throw new ConvexError(match.refusal);
  if (match.item) throw new ConvexError(codeTaken(viewer, match.item));
  const externalOwner = await externalCodeOwner(ctx, organizationId, data.externalCode);
  if (externalOwner && data.externalCode) throw new ConvexError(externalCodeTaken(data.externalCode, nameFor(viewer, externalOwner)));
  const fields = args.fields && storedFields(await resolveItemFields(ctx, organizationId, args.fields, { enforceRequired: true }));
  const extras = presentExtras(await resolveItemExtras(ctx, viewer, args, null));
  const now = Date.now();
  const stamped = stampAvailabilityChange({
    organizationId, itemName: data.name, before: null, after: { ...extras, availability: data.availability }, ...catalogActor(viewer), now,
  });
  data.availability = stamped.availability;
  const items = openItemWrites(ctx, organizationId);
  const id = await items.insert({
    organizationId,
    ...data,
    ...extras,
    ...stamped.stamps,
    ...(fields ? { fields } : {}),
    ...(scope.ownerMemberId ? { ownerMemberId: scope.ownerMemberId } : {}),
    ...scopeFields(scope),
    createdAt: now,
    updatedAt: now,
  });
  await items.flush();
  const imageFiles = await reconcileProductImages(ctx, viewer, {
    productId: id,
    imageUrls: data.imageUrls,
    uploadedFileIds: args.uploadedFileIds,
  });
  if (imageFiles.length > 0) await ctx.db.patch(id, { imageFiles });
  await settleAttachments(ctx, organizationId, id, extras.attachments);
  await auditItem(ctx, viewer, {
    entityId: id,
    action: "create",
    description: `Criou o produto '${data.name}'`,
    changes: {
      after: {
        ...priceSnapshot(data),
        ...availabilityStateOf({ ...extras, availability: data.availability }),
        ...extrasDelta({}, extras).after,
        ...(scope.ownerMemberId || scope.visibility !== "team" ? scopeSnapshot(scope) : {}),
        ...(fields ? { fields } : {}),
      },
    },
  });
  return id;
}

// ── Alterar ───────────────────────────────────────────────────────────────

/** Substitui o produto inteiro. `partialFields`: escrita parcial não cobra campo do ramo obrigatório que já faltava. */
export async function updateItemCore(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  args: ObjectType<typeof updateItemArgs> & { productId: Id<"catalogItems"> },
  opts: { partialFields?: boolean } = {},
): Promise<void> {
  const { organizationId } = viewer;
  const current = await ctx.db.get(args.productId);
  assertCanEditItem(viewer, current);
  const scope = await resolveItemScopeChange(ctx, viewer, current, args);
  const data = normalize(args.product, current);
  // O código que o item tinha antes de ganhar o sufixo aleatório (tela aberta, planilha): é o mesmo item, com o código de hoje.
  const base = autoCodeBase(current.code);
  const recoded = typedAutoCode(current) && current.code !== base && !isNumberedAutoCode(current.code);
  if (data.code === base && typedAutoCode(current)) data.code = current.code;
  else if (recoded && isNumberedAutoCode(data.code) && autoCodeBase(data.code) === base) data.code = current.code;
  // Livre ou de item invisível, a mesma recusa: o código automático contém o nome do item.
  if (data.code !== current.code && typedAutoCode(data)) throw new ConvexError(AUTO_CODE_TYPED);
  const sameCode = await findByCode(ctx, organizationId, data.code);
  if (sameCode && sameCode._id !== current._id) throw new ConvexError(codeTaken(viewer, sameCode));
  const externalOwner = await externalCodeOwner(ctx, organizationId, data.externalCode, current._id);
  if (externalOwner && data.externalCode) throw new ConvexError(externalCodeTaken(data.externalCode, nameFor(viewer, externalOwner)));
  const fields = args.fields
    ? await resolveItemFields(ctx, organizationId, args.fields, { existing: current.fields, enforceRequired: opts.partialFields !== true })
    : current.fields;
  const fieldChanges = fieldsDelta(current.fields, fields);
  const extras = await resolveItemExtras(ctx, viewer, args, current);
  const extraChanges = extrasDelta(current, extras);
  const imageFiles = await reconcileProductImages(ctx, viewer, {
    productId: current._id,
    imageUrls: data.imageUrls,
    current: current.imageFiles,
    storedUrls: current.imageUrls,
    uploadedFileIds: args.uploadedFileIds,
  });
  const now = Date.now();
  const stamped = stampAvailabilityChange({
    organizationId: current.organizationId,
    itemId: current._id,
    itemName: data.name,
    before: availabilityStateOf(current),
    after: availabilityStateOf({ ...extras, availability: data.availability }),
    ...catalogActor(viewer),
    now,
  });
  data.availability = stamped.availability;
  const items = openItemWrites(ctx, current.organizationId);
  await items.replace(current, {
    organizationId: current.organizationId,
    ...data,
    ...carriedItemFields({ ...withScope(current, scope), ...extras }),
    ...stamped.stamps,
    ...(fieldChanges ? { fields: storedFields(fields ?? {}) } : {}),
    ...(imageFiles.length > 0 ? { imageFiles } : {}),
    createdAt: current.createdAt,
    updatedAt: now,
  });
  await items.flush();
  await settleAttachments(ctx, organizationId, current._id, extras.attachments, current.attachments);
  if (scope) await reassignItemFlags(ctx, current._id);
  // O antes e o depois da disponibilidade já vão aqui: `stamped.auditLog` repetiria a mudança no histórico.
  await auditItem(ctx, viewer, {
    entityId: current._id,
    action: "update",
    description: `Alterou o produto '${data.name}'`,
    changes: {
      before: { ...priceSnapshot(current), ...availabilityStateOf(current), ...extraChanges.before, ...(scope ? scopeSnapshot(current) : {}), ...(fieldChanges ? { fields: fieldChanges.before } : {}) },
      after: {
        ...priceSnapshot(data), ...availabilityStateOf({ ...extras, availability: data.availability }), ...extraChanges.after, ...(scope ? scopeSnapshot(scope) : {}), ...(fieldChanges ? { fields: fieldChanges.after } : {}),
      },
    },
  });
}

// ── Importar ──────────────────────────────────────────────────────────────

/** Campos que definem se um produto mudou numa reimportação. */
const COMPARED = [
  "externalCode", "name", "aliases", "brand", "category", "description", "itemType", "priceMode", "priceCents",
  "compareAtPriceCents", "availability", "visible", "imageUrls", "tags", "attributes", "variants",
] as const;

export function sameContent(a: Doc<"catalogItems">, b: CatalogProductData): boolean {
  const stable = (value: unknown) =>
    JSON.stringify(value ?? null, (_k, val) =>
      val && typeof val === "object" && !Array.isArray(val)
        ? Object.fromEntries(Object.entries(val).sort(([x], [y]) => x.localeCompare(y)))
        : val,
    );
  return COMPARED.every((key) => stable(a[key]) === stable(b[key]));
}

type ImportLine = CatalogProductInput & {
  clear?: CatalogClearField[];
  fields?: FieldInput;
  quantity?: number | null;
  owner?: string;
  visibility?: CatalogVisibility;
};

/** Texto da recusa de UMA linha; erro que não é de validação sobe e derruba o lote. */
function lineMessage(e: unknown): string {
  if (e instanceof CatalogValidationError) return e.message;
  if (e instanceof ConvexError) return String(e.data);
  throw e;
}

/** O que aconteceu com cada linha que não virou erro (na prévia, sem `itemId` de item novo). */
export type ImportLineOutcome = {
  index: number;
  outcome: "created" | "updated" | "unchanged" | "skipped" | "not_created";
  itemId?: Id<"catalogItems">;
};

/**
 * Importação em lote, idempotente pelo código: cria, atualiza ou deixa como
 * está. `dryRun` (padrão true) só conta. Um item inválido não derruba o lote.
 * Campo ausente na entrada mantém o valor atual do produto.
 *
 * Quem não tem `edit_all` importa só os PRÓPRIOS itens: cria em nome próprio, e a linha que casa com item de outra pessoa
 * ou da empresa (mesmo visível) é erro da linha. `owner` com outro nome também é erro, igual exista ou não a pessoa.
 */
export async function importItemsCore(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  args: ObjectType<typeof importItemsArgs>,
  report?: (line: ImportLineOutcome) => void,
  /** Planilha: um evento resumido por lote no lugar de um por item. A REST não passa (lote ≤ 100, um por item). */
  opts: { summarizeEvents?: boolean } = {},
) {
  const { organizationId } = viewer;
  assertCanImportCatalog(viewer);
  await resolveNewItemScope(ctx, viewer, args);
  if (args.products.length > MAX_IMPORT_BATCH) {
    throw new ConvexError(`Envie no máximo ${MAX_IMPORT_BATCH} produtos por vez`);
  }
  const dryRun = args.dryRun !== false;
  const skipDuplicates = args.options?.duplicates === "skip";
  const creation = args.options?.creation ?? "create";
  const allowed = args.options?.updateFields ? new Set<UpdateField>(args.options.updateFields) : undefined;
  const alertPercent = args.options?.priceAlertPercent;
  if (alertPercent !== undefined && (!Number.isFinite(alertPercent) || alertPercent < 0 || alertPercent > 100_000)) {
    throw new ConvexError("O limite de reajuste precisa ser um percentual entre 0 e 100000");
  }
  // Gravar com `runId`: a rodada precisa ser de quem grava (ou ele ser da gestão) e estar aberta.
  if (!dryRun && args.runId) {
    const run = await getVisibleRun(ctx, viewer, args.runId);
    if (run?.status !== "running") {
      throw new ConvexError("Importação não encontrada ou já encerrada");
    }
  }
  const result = {
    dryRun,
    created: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    notCreated: 0,
    errors: [] as { index: number; name: string; message: string }[],
    diff: emptyDiff(),
  };
  const seen = new Set<string>();
  /** Nome e marca (código sem sufixo) dos itens novos do lote. */
  const newAutoBases = new Set<string>();
  /** Código externo → produto do lote que o usa (dois produtos não ficam com o mesmo). */
  const externalInBatch = new Map<string, string>();
  /** Recusa o código externo já usado por outro produto (no lote ou gravado). `true` = pode seguir. */
  const externalCodeFree = async (
    index: number,
    name: string,
    externalCode: string | undefined,
    selfId?: Id<"catalogItems">,
    unchanged = false,
  ) => {
    if (!externalCode) return true;
    const inBatch = externalInBatch.get(externalCode);
    const owner = unchanged ? null : await externalCodeOwner(ctx, organizationId, externalCode, selfId);
    if (inBatch !== undefined || owner) {
      const ownerName = inBatch ?? (owner ? nameFor(viewer, owner) : undefined);
      result.errors.push({ index, name: name.slice(0, 200), message: externalCodeTaken(externalCode, ownerName) });
      return false;
    }
    externalInBatch.set(externalCode, name);
    return true;
  };
  const now = Date.now();
  const items = openItemWrites(ctx, organizationId, opts.summarizeEvents ? { importSummary: { runId: args.runId } } : {});
  const people = flagPeople(ctx, organizationId);
  const ownerOf = importOwnerResolver(ctx, viewer);
  let scopeChanges = 0;
  const fieldDefs = args.products.some((p) => p.fields) ? await loadFieldDefs(ctx, organizationId) : [];
  for (let index = 0; index < args.products.length; index++) {
    const { clear, fields: fieldInput, quantity: quantityInput, owner, visibility, ...input }: ImportLine = args.products[index];
    const reject = (message: string) => result.errors.push({ index, name: input.name.slice(0, 200), message });
    /** Campos do ramo mesclados com os do item; `null` = linha recusada. Não cobra obrigatório que já faltava. */
    const mergeFields = (existing?: CatalogFields): CatalogFields | null => {
      if (!fieldInput) return existing ?? {};
      const checked = validateFieldValues(fieldDefs, fieldInput, { existing });
      if (checked.ok) return checked.fields;
      reject(checked.errors.map((e) => e.message).join("; "));
      return null;
    };
    let data: CatalogProductData;
    try {
      // Preço 0 só se decide sabendo se o item existe: quem já está a 0 passa, item novo é recusado abaixo.
      data = normalizeProduct(input, input);
      if (typeof quantityInput === "number") checkQuantity(quantityInput);
    } catch (e) {
      reject(lineMessage(e));
      continue;
    }
    if (seen.has(data.code)) {
      reject(data.code.startsWith("auto:") ? REPEATED_IN_FILE : `Código repetido no arquivo: ${data.code}`);
      continue;
    }
    const derived = data.code;
    seen.add(derived);
    const auto = hasNoCode(input) || typedAutoCode(input);
    // Fora da gestão, um item novo por nome e marca: o código que o primeiro recebeu pode depender de itens que a pessoa
    // não vê, e uma segunda linha com sufixo diria qual foi.
    if (auto && !viewer.seesManagement && newAutoBases.has(autoCodeBase(derived))) {
      reject(REPEATED_IN_FILE);
      continue;
    }
    const match = await itemOfInput(ctx, viewer, input, data);
    if (match.refusal !== undefined) {
      reject(match.refusal);
      continue;
    }
    const current = match.item;
    if (auto && !current) newAutoBases.add(autoCodeBase(derived));
    // Uma linha com o código completo (`auto:…~k3x9pa`) e outra sem código apontando para o mesmo item.
    if (data.code !== derived && seen.has(data.code)) {
      reject(REPEATED_IN_FILE);
      continue;
    }
    seen.add(data.code);
    if (!current) {
      try {
        normalizeProduct(input);
      } catch (e) {
        reject(lineMessage(e));
        continue;
      }
      if (creation === "skip") {
        result.notCreated++;
        report?.({ index, outcome: "not_created" });
        continue;
      }
      const fields = mergeFields();
      if (!fields) continue;
      let scope: ItemScope;
      try {
        scope = await resolveNewItemScope(ctx, viewer, {
          ownerMemberId: owner === undefined ? args.ownerMemberId : await ownerOf(owner),
          visibility: visibility ?? args.visibility,
        });
      } catch (e) {
        reject(lineMessage(e));
        continue;
      }
      if (!(await externalCodeFree(index, data.name, data.externalCode))) continue;
      if (!(await items.hasRoom(dryRun ? result.created : 0))) {
        reject(ITEM_LIMIT_REACHED);
        continue;
      }
      result.created++;
      if (dryRun) {
        report?.({ index, outcome: "created" });
      } else {
        const quantity = quantityInput ?? undefined;
        const stamped = stampAvailabilityChange({
          organizationId, itemName: data.name, before: null, after: { availability: data.availability, quantity }, ...catalogActor(viewer), now,
        });
        data.availability = stamped.availability;
        // "Escondido" = só aparece para o atendente depois de revisado (o resto vem da planilha).
        const id = await items.insert({
          organizationId,
          ...data,
          ...(quantity !== undefined ? { quantity } : {}),
          ...stamped.stamps,
          fields: storedFields(fields),
          ...(creation === "hidden" ? { visible: false } : {}),
          ...(scope.ownerMemberId ? { ownerMemberId: scope.ownerMemberId } : {}),
          ...scopeFields(scope),
          createdAt: now,
          updatedAt: now,
        });
        report?.({ index, outcome: "created", itemId: id });
        if (args.runId) {
          await recordChange(ctx, { organizationId, runId: args.runId, productId: id, kind: "created", afterUpdatedAt: now });
        }
      }
      continue;
    }
    // Código de um item que a pessoa não vê, ou vê e não edita: recusa a linha, sem dizer de quem é.
    if (!canEditItem(viewer, current)) {
      reject(canSeeItem(viewer, current) ? ITEM_EDIT_DENIED : CODE_IN_USE);
      continue;
    }
    if (skipDuplicates) {
      result.skipped++;
      report?.({ index, outcome: "skipped", itemId: current._id });
      continue;
    }
    // Mescla: o que a entrada não traz continua como está; o que a planilha pediu para apagar (célula vazia) sai.
    const { _id, _creationTime, organizationId: _organizationId, createdAt, updatedAt, sortName, searchText, imageFiles, ...kept } = current;
    const restricted = restrictInput(input, clear, allowed);
    let merged: CatalogProductData;
    try {
      assertPriceModeSent(restricted.input, current);
      merged = normalizeProduct(
        applyClear(
          {
            ...kept,
            ...restricted.input,
            ...(restricted.input.imageUrls ? { imageUrls: keepUploadedImages(restricted.input.imageUrls, imageFiles) } : {}),
            code: data.code,
          },
          restricted.clear,
        ),
        current,
      );
    } catch (e) {
      reject(lineMessage(e));
      continue;
    }
    const fields = allowed && !allowed.has("fields") ? (current.fields ?? {}) : mergeFields(current.fields);
    if (!fields) continue;
    const may = (field: UpdateField) => !allowed || allowed.has(field);
    const quantity = quantityInput === undefined || !may("quantity") ? current.quantity : (quantityInput ?? undefined);
    let scope: ItemScope | null;
    try {
      scope = await resolveItemScopeChange(ctx, viewer, current, {
        ownerMemberId: owner === undefined || !may("owner") ? undefined : await ownerOf(owner, current),
        visibility: may("visibility") ? visibility : undefined,
      });
    } catch (e) {
      reject(lineMessage(e));
      continue;
    }
    // A planilha que não diz a disponibilidade segue a regra da quantidade: chegou a 0, indisponível; voltou, não reabre.
    if (restricted.input.availability === undefined && quantity !== current.quantity) {
      merged.availability = planAvailabilityChange(current, { quantity: quantity ?? null }).next.availability;
    }
    const sameExternal = merged.externalCode === current.externalCode;
    if (!(await externalCodeFree(index, merged.name, merged.externalCode, current._id, sameExternal))) continue;
    const stamped = stampAvailabilityChange({
      organizationId,
      itemId: current._id,
      itemName: merged.name,
      before: current,
      after: availabilityStateOf({ availability: merged.availability, quantity, availabilityNote: current.availabilityNote }),
      ...catalogActor(viewer),
      now,
    });
    merged.availability = stamped.availability;
    const next = withScope(current, scope);
    if (sameContent(current, merged) && !fieldsDelta(current.fields, fields) && !scope && quantity === current.quantity) {
      result.unchanged++;
      report?.({ index, outcome: "unchanged", itemId: current._id });
      continue;
    }
    result.updated++;
    report?.({ index, outcome: "updated", itemId: current._id });
    if (scope) scopeChanges++;
    diffProducts(
      result.diff,
      { ...current, visibility: visibilityOf(current) },
      { ...merged, fields: storedFields(fields), quantity, visibility: visibilityOf(next), ownerMemberId: next.ownerMemberId },
      alertPercent,
    );
    if (!dryRun) {
      if (args.runId) {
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
        ...merged,
        ...carriedItemFields({ ...next, quantity }),
        ...stamped.stamps,
        fields: storedFields(fields),
        ...(imageFiles ? { imageFiles } : {}),
        createdAt,
        updatedAt: now,
      });
      if (scope) await reassignItemFlags(ctx, current._id, people);
      if (stamped.auditLog) await ctx.db.insert("auditLogs", stamped.auditLog);
    }
  }
  await items.flush();
  // Um registro por lote, nunca um por linha (exceto a disponibilidade, acima: é o histórico da ficha).
  if (!dryRun && result.created + result.updated > 0) {
    await auditItem(ctx, viewer, {
      entityId: organizationId,
      action: "update",
      description: `Importou produtos: ${result.created} criados, ${result.updated} atualizados`,
      metadata: { created: result.created, updated: result.updated, unchanged: result.unchanged, errors: result.errors.length, ...(scopeChanges ? { scopeChanged: scopeChanges } : {}) },
    });
  }
  return result;
}
