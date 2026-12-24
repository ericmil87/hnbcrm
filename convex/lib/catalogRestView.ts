/**
 * O que a API devolve de um item que a chave JÁ vê: nada aqui autoriza. `priceCents` é o preço do cadastro e
 * `currentPriceCents`, o que vale agora (preço agendado). Preço em centavos na moeda da organização.
 */
import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import {
  catalogAttributeValidator,
  catalogAvailabilityValidator,
  catalogItemTypeValidator,
  catalogPriceModeValidator,
  catalogVariantValidator,
} from "../schema";
import type { CatalogMemberViewer } from "./catalogAccess";
import { openFlagCount } from "./catalogFlagOps";
import {
  itemAccessFields,
  itemAccessReader,
  itemAttachments,
  itemAttachmentView,
  itemFields,
  itemFieldView,
  itemPricing,
  itemPricingFields,
} from "./catalogItemView";
import { catalogFieldsValidator } from "./catalogTypes";

const { ownerName: _ownerName, ...accessFields } = itemAccessFields;
const summaryFields = {
  id: v.id("catalogItems"),
  code: v.string(),
  externalCode: v.optional(v.string()),
  name: v.string(),
  brand: v.optional(v.string()),
  category: v.optional(v.string()),
  itemType: catalogItemTypeValidator,
  priceMode: catalogPriceModeValidator,
  priceCents: v.number(),
  compareAtPriceCents: v.optional(v.number()),
  currentPriceCents: v.number(),
  availability: catalogAvailabilityValidator,
  quantity: v.optional(v.number()),
  availabilityNote: v.optional(v.string()),
  availabilityUpdatedAt: v.optional(v.number()),
  /** `false` = arquivado: o atendente de IA e o envio não usam. */
  visible: v.boolean(),
  ...accessFields,
  /** Ausente = item da empresa. */
  owner: v.optional(v.object({ id: v.id("teamMembers"), name: v.optional(v.string()) })),
  tags: v.array(v.string()),
  fields: catalogFieldsValidator,
  imageUrl: v.optional(v.string()),
  variantCount: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
};
export const restItemSummary = v.object(summaryFields);

export const restItemDetail = v.object({
  ...summaryFields,
  aliases: v.array(v.string()),
  description: v.optional(v.string()),
  imageUrls: v.array(v.string()),
  attributes: v.array(catalogAttributeValidator),
  variants: v.array(catalogVariantValidator),
  link: v.optional(v.string()),
  scheduledPrices: itemPricingFields.scheduledPrices,
  nextPriceChangeAt: itemPricingFields.nextChangeAt,
  /** Os mesmos valores de `fields`, com nome, tipo e texto pronto; inclui os campos sem valor. */
  fieldDetails: v.array(itemFieldView),
  attachments: v.array(itemAttachmentView),
  openFlags: v.number(),
});

/** `(item) => linha da lista`; os responsáveis são lidos uma vez por chamada da função. */
export function restItemReader(ctx: { db: QueryCtx["db"] }, viewer: CatalogMemberViewer, now: number) {
  const accessOf = itemAccessReader(ctx, viewer);
  return async (item: Doc<"catalogItems">) => {
    const { ownerName: name, ...access } = await accessOf(item);
    const price = itemPricing(item, now);
    return {
      id: item._id,
      code: item.code,
      ...(item.externalCode ? { externalCode: item.externalCode } : {}),
      name: item.name,
      ...(item.brand ? { brand: item.brand } : {}),
      ...(item.category ? { category: item.category } : {}),
      itemType: item.itemType ?? ("product" as const),
      priceMode: item.priceMode ?? ("fixed" as const),
      priceCents: price.basePriceCents,
      ...(price.compareAtPriceCents !== undefined ? { compareAtPriceCents: price.compareAtPriceCents } : {}),
      currentPriceCents: price.current.priceCents,
      availability: item.availability,
      ...(item.quantity !== undefined ? { quantity: item.quantity } : {}),
      ...(item.availabilityNote ? { availabilityNote: item.availabilityNote } : {}),
      ...(item.availabilityUpdatedAt !== undefined ? { availabilityUpdatedAt: item.availabilityUpdatedAt } : {}),
      visible: item.visible,
      ...access,
      ...(item.ownerMemberId ? { owner: { id: item.ownerMemberId, ...(name ? { name } : {}) } } : {}),
      tags: item.tags,
      fields: item.fields ?? {},
      ...(item.imageUrls[0] ? { imageUrl: item.imageUrls[0] } : {}),
      variantCount: item.variants.length,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    };
  };
}

export async function restItemDetailOf(ctx: QueryCtx, viewer: CatalogMemberViewer, item: Doc<"catalogItems">, now: number) {
  const price = itemPricing(item, now);
  return {
    ...(await restItemReader(ctx, viewer, now)(item)),
    aliases: item.aliases,
    ...(item.description ? { description: item.description } : {}),
    imageUrls: item.imageUrls,
    attributes: item.attributes,
    variants: item.variants,
    ...(item.link ? { link: item.link } : {}),
    scheduledPrices: price.scheduledPrices,
    ...(price.nextChangeAt !== undefined ? { nextPriceChangeAt: price.nextChangeAt } : {}),
    fieldDetails: await itemFields(ctx, item),
    attachments: await itemAttachments(ctx, item),
    openFlags: await openFlagCount(ctx, item._id),
  };
}
