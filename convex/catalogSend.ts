/**
 * Envio de produtos do catálogo pela equipe no chat ("Enviar produtos").
 *
 * A pessoa escolhe até 10 produtos; o servidor converte as fotos (a mesma
 * conversão do atendente IA, `catalogPhotos.internalPreparePhoto`) e grava, numa
 * transação só, a sequência: abertura, uma foto por produto com a legenda do
 * cadastro, e os sem foto juntos num texto (`lib/catalogSend.ts`). Cada produto
 * enviado vira um registro em `catalogProductSends`, que a conclusão do pedido
 * usa para contar a venda como "envio da equipe".
 */
import { ConvexError, v } from "convex/values";
import { action, internalMutation, internalQuery, query, type QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { requirePermission } from "./lib/auth";
import { assertModule } from "./lib/orgModules";
import {
  canSetAvailability,
  getVisibleItem,
  getVisibleItemByExternalCode,
  ITEM_NOT_FOUND,
  loadCatalogViewer,
  requireCatalogReader,
  takeVisibleItems,
  type CatalogViewer,
} from "./lib/catalogAccess";
import { assertConversationAccess } from "./lib/memberScopeDb";
import { searchCatalog } from "./catalog";
import {
  buildProductSendParts,
  dedupeSendItems,
  resolveSendItem,
  sendSelectionError,
  type SendItem,
  type SendableProduct,
} from "./lib/catalogSend";
import { pricedAt } from "./lib/catalogPrice";
import { assertConversationSendAllowed } from "./lib/readOnly";
import { assertGroupConversationSendable } from "./lib/groupGuard";
import { assertManualSendAllowed, recordNotOnWhatsappAck } from "./lib/whatsappCheck";
import { withMessageSearch } from "./lib/messageSearch";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import { resolveRepliedNotifications } from "./lib/notificationResolve";
import { maybeScheduleClassifyOnTeamMessage } from "./lib/teamMessageClassify";
import { catalogAvailabilityValidator, catalogItemTypeValidator, catalogPriceModeValidator } from "./schema";

const PICKER_RESULTS = 20;

const pickerRowValidator = v.object({
  _id: v.id("catalogItems"),
  code: v.string(),
  externalCode: v.optional(v.string()),
  name: v.string(),
  brand: v.optional(v.string()),
  itemType: v.optional(catalogItemTypeValidator),
  priceMode: v.optional(catalogPriceModeValidator),
  priceCents: v.number(),
  compareAtPriceCents: v.optional(v.number()),
  availability: catalogAvailabilityValidator,
  visible: v.boolean(),
  /** Só quando o item é da gestão: a tela marca a linha, para ninguém enviar por engano. */
  visibility: v.optional(v.literal("admins")),
  /** Quem busca pode mudar a disponibilidade desta linha (a mutation confere de novo). */
  canSetAvailability: v.boolean(),
  /** Só a primeira foto: é a que vai ao cliente. */
  imageUrls: v.array(v.string()),
  variants: v.array(
    v.object({
      name: v.string(),
      priceCents: v.optional(v.number()),
      availability: v.optional(catalogAvailabilityValidator),
    }),
  ),
});

const itemArg = v.object({ productId: v.id("catalogItems"), variant: v.optional(v.string()) });

function pickerRow(p: Doc<"catalogItems">) {
  return {
    _id: p._id,
    code: p.code,
    ...(p.externalCode ? { externalCode: p.externalCode } : {}),
    name: p.name,
    ...(p.brand ? { brand: p.brand } : {}),
    ...(p.itemType ? { itemType: p.itemType } : {}),
    ...(p.priceMode ? { priceMode: p.priceMode } : {}),
    priceCents: p.priceCents,
    ...(p.compareAtPriceCents !== undefined ? { compareAtPriceCents: p.compareAtPriceCents } : {}),
    availability: p.availability,
    visible: p.visible,
    ...(p.visibility === "admins" ? { visibility: "admins" as const } : {}),
    imageUrls: p.imageUrls.slice(0, 1),
    variants: p.variants.map((variant) => ({
      name: variant.name,
      ...(variant.priceCents !== undefined ? { priceCents: variant.priceCents } : {}),
      ...(variant.availability ? { availability: variant.availability } : {}),
    })),
  };
}

function currencyOf(org: Doc<"organizations"> | null): string {
  return org?.settings?.currency ?? "BRL";
}

/**
 * Busca da janela "Enviar produtos": a mesma busca do catálogo (com correção de
 * digitação) mais o código no sistema externo exato. Sem texto, os primeiros
 * por nome. Só o que a pessoa vê; módulo desligado = vazio. Com `now`, o preço é o
 * vigente (o mesmo que o envio usa); sem ele, o preço base.
 */
export const searchForSend = query({
  args: { organizationId: v.id("organizations"), query: v.string(), includeHidden: v.optional(v.boolean()), now: v.optional(v.number()) },
  returns: v.object({ currency: v.string(), products: v.array(pickerRowValidator) }),
  handler: async (ctx, args) => {
    const viewer = await requireCatalogReader(ctx, args.organizationId);
    const currency = currencyOf(await ctx.db.get(args.organizationId));
    if (!viewer) return { currency, products: [] };
    const text = args.query.trim();
    const priced = pricedAt(args.now);
    const row = (p: Doc<"catalogItems">) => ({ ...pickerRow(priced(p)), canSetAvailability: canSetAvailability(viewer, p) });
    const allowed = (p: Doc<"catalogItems">) => args.includeHidden === true || p.visible;
    if (!text) {
      const rows = await takeVisibleItems(ctx, viewer, { limit: PICKER_RESULTS * 3 });
      return { currency, products: rows.filter(allowed).slice(0, PICKER_RESULTS).map(row) };
    }
    const found: Doc<"catalogItems">[] = [];
    const external = await getVisibleItemByExternalCode(ctx, viewer, text);
    if (external && allowed(external)) found.push(external);
    const ranked = await searchCatalog(ctx, viewer, {
      query: text,
      includeHidden: args.includeHidden,
      limit: PICKER_RESULTS,
    });
    for (const { product } of ranked) if (!found.some((p) => p._id === product._id)) found.push(product);
    return { currency, products: found.slice(0, PICKER_RESULTS).map(row) };
  },
});

/**
 * Produtos escolhidos, que quem envia vê (item de gestão enviado por quem o vê sai como mensagem comum), já com nome, preço e
 * foto do envio.
 */
async function loadSendItems(
  ctx: QueryCtx,
  viewer: CatalogViewer,
  choices: { productId: Id<"catalogItems">; variant?: string }[],
): Promise<SendItem[]> {
  const selectionError = sendSelectionError(choices.length);
  if (selectionError) throw new ConvexError(selectionError);
  const items: SendItem[] = [];
  for (const choice of choices) {
    const product = await getVisibleItem(ctx, viewer, choice.productId);
    if (!product) throw new ConvexError(ITEM_NOT_FOUND);
    const sendable: SendableProduct = product;
    const item = resolveSendItem(sendable, choice.variant);
    if (!item) throw new ConvexError(`A variação "${choice.variant}" não existe mais em "${product.name}".`);
    items.push(item);
  }
  return dedupeSendItems(items);
}

/** Confere quem envia e devolve o que a action precisa para preparar as fotos. */
export const internalPrepareSend = internalQuery({
  args: { conversationId: v.id("conversations"), items: v.array(itemArg) },
  returns: v.object({
    organizationId: v.id("organizations"),
    memberId: v.id("teamMembers"),
    imageUrls: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new ConvexError("Conversa não encontrada");
    const member = await requirePermission(ctx, conversation.organizationId, "inbox", "reply");
    await assertConversationAccess(ctx, member, conversation);
    await assertModule(ctx, conversation.organizationId, "catalog");
    await assertConversationSendAllowed(ctx, conversation);
    const items = await loadSendItems(ctx, await loadCatalogViewer(ctx, member), args.items);
    const imageUrls = [...new Set(items.flatMap((item) => (item.imageUrl ? [item.imageUrl] : [])))];
    return { organizationId: conversation.organizationId, memberId: member._id, imageUrls };
  },
});

/**
 * Grava a sequência numa transação: guardas do envio comum uma vez, uma
 * mensagem por parte (na ordem, com o intervalo do canal), foto ligada à sua
 * mensagem, um registro de envio por produto e uma auditoria do envio inteiro.
 */
export const internalCommitSend = internalMutation({
  args: {
    conversationId: v.id("conversations"),
    intro: v.optional(v.string()),
    items: v.array(itemArg),
    photos: v.array(v.object({ imageUrl: v.string(), fileId: v.id("files") })),
    notOnWhatsappAck: v.optional(v.boolean()),
  },
  returns: v.object({ messages: v.number(), products: v.number() }),
  handler: async (ctx, args) => {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation) throw new ConvexError("Conversa não encontrada");
    const organizationId = conversation.organizationId;
    const member = await requirePermission(ctx, organizationId, "inbox", "reply");
    // Carteira por responsável: reconferida aqui, na transação que grava (a prévia pode ter ficado velha).
    await assertConversationAccess(ctx, member, conversation);
    await assertModule(ctx, organizationId, "catalog");
    const items = await loadSendItems(ctx, await loadCatalogViewer(ctx, member), args.items);
    await assertConversationSendAllowed(ctx, conversation);
    await assertGroupConversationSendable(ctx, conversation);
    const acked = await assertManualSendAllowed(ctx, conversation, args.notOnWhatsappAck, member);

    // Só foto preparada nesta organização e ainda solta vira anexo; o resto sai no texto.
    const fileByUrl = new Map<string, Id<"files">>();
    for (const photo of args.photos) {
      const file = await ctx.db.get(photo.fileId);
      if (file && file.organizationId === organizationId && !file.messageId) fileByUrl.set(photo.imageUrl, file._id);
    }
    const currency = currencyOf(await ctx.db.get(organizationId));
    const parts = buildProductSendParts({ intro: args.intro, items, currency, photoReady: (url) => fileByUrl.has(url) });

    const now = Date.now();
    const senderType = member.type === "ai" ? "ai" : "human";
    let firstMessageId: Id<"messages"> | undefined;
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index];
      const fresh = (await ctx.db.get(conversation._id)) ?? conversation;
      const createdAt = now + index;
      const fileId = part.kind === "photo" ? fileByUrl.get(part.imageUrl) : undefined;
      // leadContact: via-applyOutbound (human: envio de produtos; ai se agente)
      const messageId = await ctx.db.insert(
        "messages",
        withMessageSearch({
          organizationId,
          conversationId: fresh._id,
          ...(fresh.leadId ? { leadId: fresh.leadId } : {}),
          direction: "outbound",
          senderId: member._id,
          senderType,
          content: part.text,
          contentType: fileId ? "image" : "text",
          ...(fileId ? { attachments: [fileId] } : {}),
          isInternal: false,
          metadata: { productSend: { index, count: parts.length } },
          createdAt,
        }),
      );
      firstMessageId ??= messageId;
      if (fileId) await ctx.db.patch(fileId, { messageId });
      for (const item of part.items) {
        await ctx.db.insert("catalogProductSends", {
          organizationId,
          conversationId: fresh._id,
          ...(fresh.leadId ? { leadId: fresh.leadId } : {}),
          messageId,
          code: item.code,
          ...(item.variant ? { variant: item.variant } : {}),
          memberId: member._id,
          sentAt: createdAt,
        });
      }
      await applyOutboundMessageSideEffects(ctx, {
        conversation: fresh,
        member,
        messageId,
        now: createdAt,
        activityContent: `Message sent via ${fresh.channel}`,
        contact: senderType,
        // Escolher e enviar produtos é responder: assume o repasse pendente uma vez.
        humanReply: index === 0,
        // Um ato de envio = uma mensagem creditada à pessoa, com qualquer número de produtos.
        creditMember: index === 0,
      });
    }
    if (acked && firstMessageId) await recordNotOnWhatsappAck(ctx, { messageId: firstMessageId, member, now });

    const description = items.length === 1 ? "Enviou 1 produto do catálogo pelo chat" : `Enviou ${items.length} produtos do catálogo pelo chat`;
    await ctx.db.insert("auditLogs", {
      organizationId,
      entityType: "conversation",
      entityId: conversation._id,
      action: "create",
      actorId: member._id,
      actorType: senderType,
      metadata: {
        conversationId: conversation._id,
        ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
        // Ids, nunca códigos: o automático contém o nome, e este registro vai a quem pode não ver o item.
        productIds: [...new Set(args.items.map((item) => item.productId))],
        messages: parts.length,
      },
      description,
      severity: "low",
      createdAt: now,
    });
    await resolveRepliedNotifications(ctx, { conversation, sender: member, isInternal: false });
    // "Só classificar": a fala da equipe também arma o turno (mesma porta do envio comum).
    if (senderType === "human" && firstMessageId) {
      await maybeScheduleClassifyOnTeamMessage(ctx, { conversation, messageId: firstMessageId });
    }
    return { messages: parts.length, products: items.length };
  },
});

/**
 * "Enviar produtos": prepara as fotos (JPEG, reaproveitando a conversão já
 * feita) e grava a sequência. Foto que falha vai como texto. Se o envio for
 * recusado (modo leitura, número sem WhatsApp sem aceite…), as fotos preparadas
 * são descartadas e o erro volta para a tela.
 */
export const sendProducts = action({
  args: {
    conversationId: v.id("conversations"),
    intro: v.optional(v.string()),
    items: v.array(itemArg),
    notOnWhatsappAck: v.optional(v.boolean()),
  },
  returns: v.object({ messages: v.number(), products: v.number() }),
  handler: async (ctx, args): Promise<{ messages: number; products: number }> => {
    const prepared: { organizationId: Id<"organizations">; memberId: Id<"teamMembers">; imageUrls: string[] } =
      await ctx.runQuery(internal.catalogSend.internalPrepareSend, {
        conversationId: args.conversationId,
        items: args.items,
      });
    // Uma foto de cada vez, como no atendente (a conversão reaproveita a já feita do mesmo endereço).
    const photos: { imageUrl: string; fileId: Id<"files"> }[] = [];
    for (const imageUrl of prepared.imageUrls) {
      try {
        const fileId: Id<"files"> | null = await ctx.runAction(internal.catalogPhotos.internalPreparePhoto, {
          organizationId: prepared.organizationId,
          agentMemberId: prepared.memberId,
          url: imageUrl,
        });
        if (fileId) photos.push({ imageUrl, fileId });
      } catch (e) {
        console.warn(JSON.stringify({ event: "catalogSendPhotoFailed", error: e instanceof Error ? e.name : "erro" }));
      }
    }
    try {
      return await ctx.runMutation(internal.catalogSend.internalCommitSend, {
        conversationId: args.conversationId,
        ...(args.intro !== undefined ? { intro: args.intro } : {}),
        items: args.items,
        photos,
        ...(args.notOnWhatsappAck !== undefined ? { notOnWhatsappAck: args.notOnWhatsappAck } : {}),
      });
    } catch (e) {
      if (photos.length > 0) {
        await ctx.runMutation(internal.attendantAgenda.internalDiscardUnlinkedFiles, {
          fileIds: photos.map((p) => p.fileId),
        });
      }
      throw e;
    }
  },
});
