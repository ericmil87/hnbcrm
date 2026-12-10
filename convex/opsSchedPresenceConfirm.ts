/**
 * Ops (bloco 3): liga ou desliga a CONFIRMAÇÃO DE PRESENÇA por resposta ao lembrete numa organização
 * (`schedSettings.reminders.confirmByReply`). Ligado (e com o lembrete ligado), o lembrete de horário de uma pessoa termina com
 * "Para confirmar presença, responda SIM." e a primeira resposta do cliente, INTEIRA da lista branca, confirma o horário pela porta.
 *
 * Fora do `updateSettings` público de propósito: muda o texto que vai ao cliente e o guard de afirmação da IA, e a simulação com modelo
 * real ainda não foi feita. A tela só passa a ter o interruptor num PR próprio, depois dela.
 *
 * `dryRun` padrão TRUE. Ligar exige o lembrete ligado (com aceite): sem ele não faria nada. Real: grava só o campo (merge no grupo
 * `reminders`, o salvamento da tela preserva), auditoria de severidade ALTA (quem rodou, quando, antes/depois). Saída só com ids e booleanos.
 *
 *   npx convex run opsSchedPresenceConfirm:internalSetPresenceConfirmEnabled '{"organizationId":"<id>","enabled":true,"operator":"eric"}'
 *   npx convex run opsSchedPresenceConfirm:internalSetPresenceConfirmEnabled '{"organizationId":"<id>","enabled":true,"operator":"eric","dryRun":false}'
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { resolveSchedSettings } from "./lib/schedSettingsDefaults";

export const internalSetPresenceConfirmEnabled = internalMutation({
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
    /** O lembrete está ligado (com aceite)? Sem ele a confirmação não tem efeito, e ligar é recusado. */
    remindersEnabled: v.boolean(),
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
    const remindersEnabled = resolveSchedSettings(doc).reminders.enabled;
    if (args.enabled && !remindersEnabled) throw new Error("Ligue o lembrete ao cliente (com o aceite) antes da confirmação de presença por resposta");
    const before = doc?.reminders?.confirmByReply === true;
    const changed = before !== args.enabled;
    if (dryRun || !changed) return { dryRun, organizationId: args.organizationId, before, after: dryRun ? before : args.enabled, changed, remindersEnabled };

    const now = Date.now();
    if (doc) {
      await ctx.db.patch(doc._id, { reminders: { ...(doc.reminders ?? {}), confirmByReply: args.enabled }, updatedAt: now });
    } else {
      // Só desligar chega aqui sem documento (ligar exige o lembrete, que exige o documento): nada a gravar além do campo.
      await ctx.db.insert("schedSettings", { organizationId: args.organizationId, reminders: { confirmByReply: args.enabled }, updatedAt: now });
    }
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "schedSettings",
      entityId: doc?._id ?? args.organizationId,
      action: "update",
      actorType: "system",
      changes: { before: { confirmByReply: before }, after: { confirmByReply: args.enabled } },
      metadata: { op: "internalSetPresenceConfirmEnabled", operator, at: now },
      description: args.enabled
        ? `Operação ligou a confirmação de presença por resposta ao lembrete (por ${operator})`
        : `Operação desligou a confirmação de presença por resposta ao lembrete (por ${operator})`,
      severity: "high",
      createdAt: now,
    });
    return { dryRun: false, organizationId: args.organizationId, before, after: args.enabled, changed: true, remindersEnabled };
  },
});
