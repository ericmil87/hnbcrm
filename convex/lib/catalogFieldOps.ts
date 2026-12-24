// Campos do ramo com `ctx`: leitura das definições, chave única, auditoria e gravação dos valores no item.
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import type { CatalogMemberViewer } from "./catalogAccess";
import { validateFieldValues, foldFieldText, type FieldInput } from "./catalogFieldValues";
import { catalogActor, emitItemChange } from "./catalogSideEffects";
import { CATALOG_FIELD_KEY, CATALOG_TEXT_LIMITS, MAX_FIELD_DEFS, MAX_FIELD_OPTIONS, type CatalogFields } from "./catalogTypes";
import { isSecretKey } from "./exportSanitize";
import { foldForSearch } from "./searchFold";

export const FIELD_NOT_FOUND = "Campo não encontrado";

type ReadCtx = { db: QueryCtx["db"] };
type FieldDefDoc = Doc<"catalogFieldDefs">;

/** Todas as definições da org, arquivadas inclusive, na ordem da tela. O teto garante que cabem. */
export async function loadFieldDefs(ctx: ReadCtx, organizationId: Id<"organizations">): Promise<FieldDefDoc[]> {
  return await ctx.db
    .query("catalogFieldDefs")
    .withIndex("by_organization_and_order", (q) => q.eq("organizationId", organizationId))
    .take(MAX_FIELD_DEFS);
}

export function assertRoomForFields(current: number, adding: number): void {
  if (current + adding > MAX_FIELD_DEFS) {
    throw new ConvexError(`Limite de ${MAX_FIELD_DEFS} campos por organização (os arquivados contam)`);
  }
}

// ── Definição ─────────────────────────────────────────────────────────────

export function cleanLabel(raw: string): string {
  const label = raw.replace(/\s+/g, " ").trim();
  if (!label || label.length > CATALOG_TEXT_LIMITS.fieldLabel) {
    throw new ConvexError(`O nome do campo deve ter de 1 a ${CATALOG_TEXT_LIMITS.fieldLabel} caracteres`);
  }
  return label;
}

/** Dois campos ativos com o mesmo nome se confundem na planilha e no que a IA recebe. */
export function labelTaken(defs: FieldDefDoc[], label: string, except?: Id<"catalogFieldDefs">): boolean {
  const wanted = foldFieldText(label);
  return defs.some((d) => d._id !== except && d.archivedAt === undefined && foldFieldText(d.label) === wanted);
}

export function assertLabelFree(defs: FieldDefDoc[], label: string, except?: Id<"catalogFieldDefs">): void {
  if (labelTaken(defs, label, except)) throw new ConvexError(`Já existe um campo chamado '${label}'`);
}

export function cleanOptions(type: FieldDefDoc["type"], raw: string[] | undefined): string[] | undefined {
  if (type !== "select" && type !== "multiselect") {
    if (raw?.length) throw new ConvexError("Só campo de lista tem opções");
    return undefined;
  }
  if (!raw?.length) throw new ConvexError("Informe as opções da lista");
  if (raw.length > MAX_FIELD_OPTIONS) throw new ConvexError(`Use no máximo ${MAX_FIELD_OPTIONS} opções`);
  const seen = new Set<string>();
  return raw.map((value) => {
    const option = value.replace(/\s+/g, " ").trim();
    if (!option || option.length > CATALOG_TEXT_LIMITS.fieldOption) {
      throw new ConvexError(`Cada opção deve ter de 1 a ${CATALOG_TEXT_LIMITS.fieldOption} caracteres`);
    }
    // Na planilha, "," e ";" separam os valores da lista múltipla.
    if (type === "multiselect" && /[;,]/.test(option)) {
      throw new ConvexError(`Opção '${option}': não use vírgula nem ponto e vírgula em lista múltipla`);
    }
    const folded = foldFieldText(option);
    if (seen.has(folded)) throw new ConvexError(`Opção repetida: '${option}'`);
    seen.add(folded);
    return option;
  });
}

/** `""` apaga a unidade. */
export function cleanUnit(type: FieldDefDoc["type"], raw: string | undefined): string | undefined {
  const unit = raw?.trim();
  if (!unit) return undefined;
  if (type !== "number") throw new ConvexError("Só campo de número tem unidade");
  if (unit.length > CATALOG_TEXT_LIMITS.fieldUnit) throw new ConvexError(`A unidade deve ter no máximo ${CATALOG_TEXT_LIMITS.fieldUnit} caracteres`);
  return unit;
}

/**
 * Chave informada: conferida e recusada se inválida. Sem chave: sai do rótulo. Chave com `secret`, `token` etc. nunca:
 * a limpeza de segredos do backup apagaria os valores gravados em `item.fields`.
 */
export function resolveFieldKey(defs: FieldDefDoc[], label: string, requested?: string): string {
  const taken = new Set(defs.map((d) => d.key));
  if (requested !== undefined) {
    if (!CATALOG_FIELD_KEY.test(requested)) {
      throw new ConvexError("Chave inválida: comece com letra minúscula e use só letras, números e _ (até 40)");
    }
    if (isSecretKey(requested)) {
      throw new ConvexError(`Chave '${requested}' é reservada (nome de segredo): escolha outra`);
    }
    if (taken.has(requested)) throw new ConvexError(`Já existe um campo com a chave '${requested}'`);
    return requested;
  }
  let slug = foldForSearch(label)
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (slug && !/^[a-z]/.test(slug)) slug = `c_${slug}`;
  slug = slug.slice(0, 40).replace(/_+$/, "");
  if (!slug || isSecretKey(slug)) slug = "campo";
  let key = slug;
  for (let n = 2; taken.has(key); n++) key = `${slug.slice(0, 36)}_${n}`;
  return key;
}

export async function auditCatalog(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  args: {
    entityType: "catalogFieldDef" | "catalogItem" | "organization";
    entityId: string;
    action: "create" | "update";
    description: string;
    changes?: { before?: Record<string, unknown>; after?: Record<string, unknown> };
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  const { memberId, actorType, via } = catalogActor(viewer);
  await ctx.db.insert("auditLogs", {
    organizationId: viewer.organizationId,
    actorId: memberId,
    actorType,
    severity: "low",
    createdAt: Date.now(),
    ...args,
    ...(args.metadata || via ? { metadata: { ...args.metadata, ...via } } : {}),
  });
}

// ── Valores no item ───────────────────────────────────────────────────────

/**
 * Valida `input` contra os campos da org e devolve o `fields` completo a gravar (mesclado com `existing`), ou lança
 * `ConvexError` com todas as mensagens. Não confere permissão: é de quem chama.
 */
export async function resolveItemFields(
  ctx: ReadCtx,
  organizationId: Id<"organizations">,
  input: FieldInput,
  opts: { existing?: CatalogFields; enforceRequired?: boolean } = {},
): Promise<CatalogFields> {
  const result = validateFieldValues(await loadFieldDefs(ctx, organizationId), input, opts);
  if (!result.ok) throw new ConvexError(result.errors.map((e) => e.message).join("; "));
  return result.fields;
}

/** O que gravar em `item.fields` (`undefined` = o campo sai: item sem valor nenhum não guarda `{}`). */
export const storedFields = (fields: CatalogFields): CatalogFields | undefined =>
  Object.keys(fields).length > 0 ? fields : undefined;

/** Só as chaves que mudaram (`null` = sem valor), ou `null` se nada mudou. Para comparar e auditar. */
export function fieldsDelta(before: CatalogFields = {}, after: CatalogFields = {}) {
  const delta = { before: {} as Record<string, unknown>, after: {} as Record<string, unknown> };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    delta.before[key] = before[key] ?? null;
    delta.after[key] = after[key] ?? null;
  }
  return Object.keys(delta.after).length > 0 ? delta : null;
}

/** Grava os campos num item que quem chama já autorizou. Sem mudança, não toca no item (nem em `updatedAt`). */
export async function writeItemFields(
  ctx: MutationCtx,
  viewer: CatalogMemberViewer,
  item: Doc<"catalogItems">,
  input: FieldInput,
): Promise<void> {
  // Escrita parcial: não cobra obrigatório que já faltava (item antigo não fica travado), mas não deixa apagar o que há.
  const fields = await resolveItemFields(ctx, item.organizationId, input, {
    existing: item.fields,
    enforceRequired: false,
  });
  const changes = fieldsDelta(item.fields, fields);
  if (!changes) return;
  await ctx.db.patch(item._id, { fields: storedFields(fields), updatedAt: Date.now() });
  await emitItemChange(ctx, { organizationId: item.organizationId, itemId: item._id, before: item, after: { ...item, fields } });
  await auditCatalog(ctx, viewer, {
    entityType: "catalogItem",
    entityId: item._id,
    action: "update",
    description: `Atualizou os campos de '${item.name}'`,
    changes,
  });
}
