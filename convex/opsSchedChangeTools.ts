/**
 * Ops (B3): liga ou desliga as tools de REMARCAR e CANCELAR do Atendente IA numa organização (`schedSettings.ai.changeToolsEnabled`).
 * O interruptor NÃO está no `updateSettings` público: a tela só mostra o estado ("Em teste"). Só a operação liga, por org, depois da
 * simulação com modelo real (o juiz de afirmação precisa ser remedido com as frases "remarcado/cancelado" verdadeiras).
 *
 * `dryRun` padrão TRUE (só diz o que mudaria). Real: grava o campo (sem tocar o resto do documento), com auditoria de severidade ALTA
 * (quem rodou, quando, antes/depois). Saída só com ids e booleanos.
 *
 *   npx convex run opsSchedChangeTools:internalSetChangeToolsEnabled '{"organizationId":"<id>","enabled":true,"operator":"eric"}'
 *   npx convex run opsSchedChangeTools:internalSetChangeToolsEnabled '{"organizationId":"<id>","enabled":true,"operator":"eric","dryRun":false}'
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

export const internalSetChangeToolsEnabled = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    enabled: v.boolean(),
    /** Quem rodou (vai na auditoria; texto curto, sem dado de cliente). */
    operator: v.string(),
    dryRun: v.optional(v.boolean()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    organizationId: v.id("organizations"),
    before: v.boolean(),
    after: v.boolean(),
    changed: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new Error("Organização não encontrada");
    const operator = args.operator.trim().slice(0, 60);
    if (operator.length === 0) throw new Error("Informe quem está rodando (operator)");
    const doc = await ctx.db
      .query("schedSettings")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .first();
    const before = doc?.ai?.changeToolsEnabled === true;
    const changed = before !== args.enabled;
    if (dryRun || !changed) return { dryRun, organizationId: args.organizationId, before, after: dryRun ? before : args.enabled, changed };

    const now = Date.now();
    if (doc) {
      await ctx.db.patch(doc._id, { ai: { ...(doc.ai ?? {}), changeToolsEnabled: args.enabled }, updatedAt: now });
    } else {
      await ctx.db.insert("schedSettings", { organizationId: args.organizationId, ai: { changeToolsEnabled: args.enabled }, updatedAt: now });
    }
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "schedSettings",
      entityId: doc?._id ?? args.organizationId,
      action: "update",
      actorType: "system",
      changes: { before: { changeToolsEnabled: before }, after: { changeToolsEnabled: args.enabled } },
      metadata: { op: "internalSetChangeToolsEnabled", operator, at: now },
      description: args.enabled
        ? `Operação ligou as ferramentas de remarcar e cancelar da IA (por ${operator})`
        : `Operação desligou as ferramentas de remarcar e cancelar da IA (por ${operator})`,
      severity: "high",
      createdAt: now,
    });
    return { dryRun: false, organizationId: args.organizationId, before, after: args.enabled, changed: true };
  },
});
