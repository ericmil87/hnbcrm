/**
 * Equipe, Relatórios e Painel: tarefa agendada que soma um evento em `metricsMemberDaily`.
 *
 * Roda FORA da transação que gerou o evento (mensagem enviada, lead fechado): é aqui, e não na porta da
 * mensagem, que o fuso da conta, os donos do número e os membros são lidos. Agendada só por
 * `lib/metricsHooks.ts`, só com a env `METRICS_MEMBER_ROLLUP` ligada para a conta.
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { bumpMemberDaily, memberRollupEnabled, resolveClosingMember, resolveDeviceMemberKey, type MemberKey } from "./lib/memberMetrics";
import { localDayHour, safeMetricsTimezone } from "./lib/metricsRead";

export const internalBumpMemberDaily = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    /** Instante do evento (ms): decide o dia local. */
    at: v.number(),
    event: v.union(
      v.object({ kind: v.literal("app_message"), memberId: v.id("teamMembers"), replyMs: v.optional(v.number()) }),
      v.object({ kind: v.literal("device_message"), channelConfigId: v.optional(v.id("channelConfigs")), replyMs: v.optional(v.number()) }),
      v.object({
        kind: v.literal("closure"),
        closedType: v.union(v.literal("won"), v.literal("lost")),
        /** Responsável e número do lead no momento do fechamento. */
        assignedTo: v.optional(v.id("teamMembers")),
        channelConfigId: v.optional(v.id("channelConfigs")),
        value: v.number(),
        currency: v.string(),
      })
    ),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { organizationId, event } = args;
    if (!memberRollupEnabled(organizationId) || !Number.isFinite(args.at)) return null;
    const org = await ctx.db.get(organizationId);
    if (!org) return null; // conta apagada entre o agendamento e a execução
    const { day } = localDayHour(args.at, safeMetricsTimezone(org.settings.timezone));

    if (event.kind === "closure") {
      const memberKey = await resolveClosingMember(ctx, { organizationId, lead: event });
      const { closedType, value, currency } = event;
      await bumpMemberDaily(ctx, { organizationId, day, memberKey, event: { kind: "closure", closedType, value, currency } });
      return null;
    }
    const memberKey: MemberKey =
      event.kind === "app_message"
        ? event.memberId
        : await resolveDeviceMemberKey(ctx, { organizationId, channelConfigId: event.channelConfigId });
    await bumpMemberDaily(ctx, {
      organizationId,
      day,
      memberKey,
      event: { kind: "message", via: event.kind === "app_message" ? "app" : "device", replyMs: event.replyMs },
    });
    return null;
  },
});
