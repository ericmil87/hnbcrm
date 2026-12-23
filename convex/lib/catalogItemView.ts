/**
 * O que as telas recebem de um item que o visitante JÁ vê (`getVisibleItem`, `listVisibleItems`): nada aqui autoriza.
 * Preço vigente, campos do ramo com texto pronto, anexos com endereço e o que a pessoa pode fazer nele.
 */
import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { catalogPriceModeValidator } from "../schema";
import { itemAccessFor, type CatalogMemberViewer } from "./catalogAccess";
import { loadFieldDefs } from "./catalogFieldOps";
import { formatFieldValue } from "./catalogFieldValues";
import { effectivePrice, nextPriceChange, withEffectivePrice } from "./catalogPrice";
import { visibilityOf } from "./catalogScope";
import {
  catalogAttachmentValidator,
  catalogFieldTypeValidator,
  catalogFieldValueValidator,
  catalogScheduledPriceValidator,
  catalogVisibilityValidator,
} from "./catalogTypes";

// ── Acesso e responsável ──────────────────────────────────────────────────

/** Vai em cada linha de lista, busca e ficha. */
export const itemAccessFields = {
  /** Resolvida: item antigo, sem o campo, volta como `team`. */
  visibility: catalogVisibilityValidator,
  /** Ausente = item da empresa. Só o nome, nunca o e-mail. */
  ownerName: v.optional(v.string()),
  canEdit: v.boolean(),
  canSetAvailability: v.boolean(),
};

/** `(item) => campos de itemAccessFields`; cada responsável é lido uma vez por chamada da função. */
export function itemAccessReader(ctx: { db: QueryCtx["db"] }, viewer: CatalogMemberViewer) {
  const names = new Map<Id<"teamMembers">, Promise<string | undefined>>();
  const nameOf = (memberId: Id<"teamMembers">) => {
    const name =
      names.get(memberId) ??
      ctx.db.get(memberId).then((member) => (member?.organizationId === viewer.organizationId ? member.name : undefined));
    names.set(memberId, name);
    return name;
  };
  return async (item: Doc<"catalogItems">) => {
    const ownerName = item.ownerMemberId ? await nameOf(item.ownerMemberId) : undefined;
    return { visibility: visibilityOf(item), ...(ownerName ? { ownerName } : {}), ...itemAccessFor(viewer, item) };
  };
}

// ── Preço ─────────────────────────────────────────────────────────────────

export const itemPricingFields = {
  priceMode: v.optional(catalogPriceModeValidator),
  basePriceCents: v.number(),
  /** O "de" gravado no cadastro (o de `current` já considera a faixa vigente). */
  compareAtPriceCents: v.optional(v.number()),
  scheduledPrices: v.array(
    v.object({
      ...catalogScheduledPriceValidator.fields,
      status: v.union(v.literal("ended"), v.literal("active"), v.literal("upcoming")),
    }),
  ),
  current: v.object({
    priceCents: v.number(),
    compareAtPriceCents: v.optional(v.number()),
    source: v.union(v.literal("base"), v.literal("scheduled")),
    label: v.optional(v.string()),
    endsAt: v.optional(v.number()),
  }),
  nextChangeAt: v.optional(v.number()),
};

/** Preço base, faixas, o que vale em `now` e a próxima mudança. Confira `now` antes (`assertPriceInstant`). */
export function itemPricing(item: Doc<"catalogItems">, now: number) {
  const { basePriceCents, ...current } = effectivePrice(item, now);
  const shown = withEffectivePrice(item, now).compareAtPriceCents;
  const next = nextPriceChange(item, now);
  return {
    ...(item.priceMode ? { priceMode: item.priceMode } : {}),
    basePriceCents,
    ...(item.compareAtPriceCents !== undefined ? { compareAtPriceCents: item.compareAtPriceCents } : {}),
    scheduledPrices: (item.scheduledPrices ?? []).map((range) => ({
      ...range,
      status:
        range.endsAt !== undefined && range.endsAt <= now
          ? ("ended" as const)
          : range.startsAt > now
            ? ("upcoming" as const)
            : ("active" as const),
    })),
    current: { ...current, ...(shown !== undefined ? { compareAtPriceCents: shown } : {}) },
    ...(next !== null ? { nextChangeAt: next } : {}),
  };
}

// ── Campos do ramo e anexos ───────────────────────────────────────────────

export const itemFieldView = v.object({
  key: v.string(),
  label: v.string(),
  type: catalogFieldTypeValidator,
  unit: v.optional(v.string()),
  /** Ausentes = o item não tem valor neste campo. */
  value: v.optional(catalogFieldValueValidator),
  text: v.optional(v.string()),
});

/** Todos os campos ativos, na ordem da tela, com ou sem valor. Valor de campo arquivado não aparece. */
export async function itemFields(ctx: { db: QueryCtx["db"] }, item: Doc<"catalogItems">) {
  const defs = await loadFieldDefs(ctx, item.organizationId);
  return defs
    .filter((def) => def.archivedAt === undefined)
    .map((def) => {
      const value = item.fields?.[def.key];
      return {
        key: def.key,
        label: def.label,
        type: def.type,
        ...(def.unit ? { unit: def.unit } : {}),
        ...(value !== undefined ? { value, text: formatFieldValue(def, value) } : {}),
      };
    });
}

/** `url: null` = o arquivo não existe mais. */
export const itemAttachmentView = v.object({ ...catalogAttachmentValidator.fields, url: v.union(v.string(), v.null()) });

export async function itemAttachments(ctx: QueryCtx, item: Doc<"catalogItems">) {
  return await Promise.all(
    (item.attachments ?? []).map(async (attachment) => {
      const file = await ctx.db.get(attachment.fileId);
      const mine = file?.organizationId === item.organizationId;
      return { ...attachment, url: mine ? await ctx.storage.getUrl(file.storageId) : null };
    }),
  );
}
