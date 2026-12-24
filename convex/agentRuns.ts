/**
 * Registro de operações de IA (agentRuns) — SEM transcrições/PII (LGPD art. 37
 * sem duplicar art. 18): só tokens, custo estimado, nomes de tools e ponteiros.
 * Compartilhado por copiloto, atendente, simulador e passe de visão.
 */
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { sanitizeLlmError } from "./lib/llm/sanitize";
import { recordRunUsage } from "./aiSpend";
import { catalogUsageValidator } from "./schema";
import { notePlatformLlmFailure } from "./lib/platformLlmFailure";

export const internalStartRun = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    // Opcional (D7): tradução de inbound sem atendente IA não tem dono.
    memberId: v.optional(v.id("teamMembers")),
    kind: v.union(
      v.literal("copilot"),
      // Copiloto no Telegram (F3): mesmo loop, superfície e produto próprios.
      v.literal("telegram_copilot"),
      v.literal("attendant"),
      v.literal("simulator"),
      v.literal("vision"),
      v.literal("group_post"),
      // IA em grupos (F4): turno no grupo, radar de oportunidade e resumo.
      v.literal("group_reply"),
      v.literal("group_radar"),
      v.literal("group_summary"),
      // Rascunho de Atendente IA gerado no onboarding (fv2-18): não persiste nada.
      v.literal("attendant_draft"),
      // Tradução automática (F1).
      v.literal("translation"),
      // Onboarding conversacional v2 (P2.4).
      v.literal("onboarding"),
      // P4.1: síntese de voz da resposta em áudio do atendente.
      v.literal("tts"),
      // Agenda v2 (C1): segunda leitura da confirmação de horário enviada pelo humano.
      v.literal("sched_interpret"),
      // Agenda v2 (D3): juiz de afirmação da resposta da IA.
      v.literal("sched_claim_judge"),
      // Catálogo: "Gerar perfil com IA".
      v.literal("catalog_profile")
    ),
    conversationId: v.optional(v.id("conversations")),
    leadId: v.optional(v.id("leads")),
    triggerMessageId: v.optional(v.id("messages")),
    threadId: v.optional(v.id("copilotThreads")),
    provider: v.optional(v.string()),
    model: v.optional(v.string()),
  },
  returns: v.id("agentRuns"),
  handler: async (ctx, args) => {
    return await ctx.db.insert("agentRuns", {
      organizationId: args.organizationId,
      memberId: args.memberId,
      kind: args.kind,
      status: "running",
      conversationId: args.conversationId,
      leadId: args.leadId,
      triggerMessageId: args.triggerMessageId,
      threadId: args.threadId,
      provider: args.provider,
      model: args.model,
      requestCount: 0,
      startedAt: Date.now(),
    });
  },
});

export const internalFinishRun = internalMutation({
  args: {
    runId: v.id("agentRuns"),
    status: v.union(v.literal("done"), v.literal("error"), v.literal("aborted")),
    provider: v.optional(v.string()),
    model: v.optional(v.string()),
    requestCount: v.optional(v.number()),
    toolCallNames: v.optional(v.array(v.string())),
    promptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
    cachedPromptTokens: v.optional(v.number()),
    costUsdEstimate: v.optional(v.number()),
    // v0.69: parte do custo saiu do preço conservador (modelo sem preço).
    costEstimated: v.optional(v.boolean()),
    confidence: v.optional(v.number()),
    error: v.optional(v.string()),
    resultMessageId: v.optional(v.id("messages")),
    catalogUsed: v.optional(v.array(catalogUsageValidator)),
    catalogBlocked: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { runId, error, ...rest } = args;
    const clean = Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== undefined)
    );
    const before = await ctx.db.get(runId);
    const now = Date.now();
    // Chave da plataforma recusada / sem crédito na OpenRouter → alerta de
    // plataforma (agendado: não disputa a linha de dedupe com este commit).
    await notePlatformLlmFailure(ctx, error);
    await ctx.db.patch(runId, {
      ...clean,
      // Cinto e suspensório: sanitiza de novo mesmo que o chamador já o faça.
      ...(error !== undefined ? { error: sanitizeLlmError(error) } : {}),
      finishedAt: now,
    });
    // Contador mensal (v0.69) na MESMA transação — é o que o teto em R$ e o
    // painel de uso leem. Idempotente por run (só soma a diferença).
    if (before) {
      await recordRunUsage(
        ctx,
        before,
        {
          costUsdEstimate: args.costUsdEstimate,
          costEstimated: args.costEstimated,
          promptTokens: args.promptTokens,
          completionTokens: args.completionTokens,
          cachedPromptTokens: args.cachedPromptTokens,
        },
        now
      );
    }
    return null;
  },
});

// Medidor de uso: conversas atendidas no mês corrente (kill-switch de budget).
export const internalCountMonthlyAttendantRuns = internalQuery({
  args: { organizationId: v.id("organizations"), monthStart: v.number() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const runs = await ctx.db
      .query("agentRuns")
      .withIndex("by_organization_and_kind_and_started", (q) =>
        q
          .eq("organizationId", args.organizationId)
          .eq("kind", "attendant")
          .gte("startedAt", args.monthStart)
      )
      .collect();
    // Conta CONVERSAS distintas, não runs — o medidor amigável fala em conversas.
    const conversations = new Set(runs.map((r) => r.conversationId).filter(Boolean));
    return conversations.size;
  },
});
