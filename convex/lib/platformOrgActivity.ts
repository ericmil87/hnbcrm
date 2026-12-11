/**
 * Atividade por org (painel /admin): uma linha em `platformOrgActivity` por org, tocada no máximo UMA
 * vez por dia de SP (quando um usuário dela é visto pela 1ª vez no dia). Daí saem `activeOrgs` (métrica
 * diária, distinta por org) e "orgs ativas em 7/30 dias" (faixa de índice `by_last_active_day`).
 */
import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { bumpPlatformStat, spDayKey } from "./platformStats";

/** Marca a org como ativa em `now`; devolve `true` se for a 1ª vista dela no dia (contou `activeOrgs`). */
export async function noteOrgActive(ctx: MutationCtx, organizationId: Id<"organizations">, now: number): Promise<boolean> {
  const today = spDayKey(now);
  // Org de demonstração não conta (mesma regra de `channelsConnected`/`orgsActivated`).
  if ((await ctx.db.get(organizationId))?.settings?.demoMode === true) return false;
  const row = await ctx.db
    .query("platformOrgActivity")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .first();
  if (!row) {
    await ctx.db.insert("platformOrgActivity", { organizationId, lastActiveAt: now, lastActiveDay: today });
    await bumpPlatformStat(ctx, "activeOrgs", 1, now);
    return true;
  }
  if (row.lastActiveDay === today) return false;
  await ctx.db.patch(row._id, { lastActiveAt: now, lastActiveDay: today });
  await bumpPlatformStat(ctx, "activeOrgs", 1, now);
  return true;
}
