/**
 * SO PARA O RAMO `agenda-m/e2e-local` (ferramenta de teste E2E local; nunca na `main`). IA remarca/cancela (cenario Q): o "modelo" e o
 * proprio cenario, que chama as tools internas; estas duas funcoes fazem as pontas que o commit do atendente faria.
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { markOffersShownFromText } from "./lib/schedAiState";

/** O cliente escreve: mensagem de entrada + `lastInboundAt` (relogio real). Nao enfileira o Atendente (sem modelo no local). */
export const clientSays = internalMutation({
  args: { organizationId: v.id("organizations"), conversationId: v.id("conversations"), text: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const conv = await ctx.db.get(args.conversationId);
    if (!conv || conv.organizationId !== args.organizationId) throw new Error("conversa nao e da org");
    const now = Date.now();
    await ctx.db.insert("messages", {
      organizationId: args.organizationId, conversationId: args.conversationId, leadId: conv.leadId,
      direction: "inbound", senderType: "contact", content: args.text, contentType: "text", isInternal: false, createdAt: now,
    });
    await ctx.db.patch(args.conversationId, { lastInboundAt: now });
    return null;
  },
});

/** A resposta da IA SAIU: o commit do atendente marca ofertas e pergunta de cancelamento como mostradas (`markOffersShownFromText`). */
export const aiShows = internalMutation({
  args: { organizationId: v.id("organizations"), conversationId: v.id("conversations"), text: v.string(), cancelPromptCode: v.optional(v.string()) },
  returns: v.number(),
  handler: async (ctx, args) =>
    await markOffersShownFromText(ctx, {
      organizationId: args.organizationId,
      conversationId: args.conversationId,
      text: args.text,
      now: Date.now(),
      ...(args.cancelPromptCode ? { cancelPromptCode: args.cancelPromptCode } : {}),
    }),
});
