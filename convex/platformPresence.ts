// Heartbeat de presença/último acesso (painel /admin). Regras e motivo da tabela própria em
// `lib/platformPresence.ts`; decisões em docs/architecture/platform-admin.md.
import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { mutation } from "./_generated/server";
import { getActiveMembership } from "./lib/auth";
import { normalizePresenceArea, shouldWritePresence } from "./lib/platformPresence";
import { bumpPlatformStat, spDayKey } from "./lib/platformStats";
import { noteOrgActive } from "./lib/platformOrgActivity";

/**
 * Usuário logado avisa que está no app (`area` = chave da allowlist). Sem login = no-op.
 * `organizationId` só é gravado se o usuário for membro ATIVO dela (senão grava sem org).
 * Escreve só quando o registro tem mais de ~45 s ou a área/org mudou; senão é só uma leitura.
 */
export const heartbeat = mutation({
  args: { organizationId: v.optional(v.id("organizations")), area: v.string() },
  returns: v.object({ written: v.boolean() }),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { written: false };
    const area = normalizePresenceArea(args.area);
    if (!area) throw new ConvexError("Área inválida.");

    let organizationId = args.organizationId;
    if (organizationId && !(await getActiveMembership(ctx, organizationId, userId))) organizationId = undefined;

    const now = Date.now();
    const existing = await ctx.db
      .query("userPresence")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .first();
    if (!shouldWritePresence(existing, { area, organizationId }, now)) return { written: false };

    const today = spDayKey(now);
    const firstOfDay = !existing || existing.seenDay !== today;
    const orgChanged = !!organizationId && (existing?.organizationId ?? null) !== organizationId;
    // Painel /admin: usuário distinto do dia (1ª escrita do dia) e org distinta do dia. Só a escrita que
    // já aconteceria; o doc do dia nunca é tocado aqui (a porta agenda).
    if (firstOfDay) await bumpPlatformStat(ctx, "activeUsers", 1, now);
    if (organizationId && (firstOfDay || orgChanged)) await noteOrgActive(ctx, organizationId, now);
    if (!existing) {
      await ctx.db.insert("userPresence", { userId, organizationId, area, lastSeenAt: now, seenDay: today, firstSeenToday: now });
      return { written: true };
    }
    await ctx.db.patch(existing._id, {
      organizationId,
      area,
      lastSeenAt: now,
      ...(existing.seenDay !== today ? { seenDay: today, firstSeenToday: now } : {}),
    });
    return { written: true };
  },
});
