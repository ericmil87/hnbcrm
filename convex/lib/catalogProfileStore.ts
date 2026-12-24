// Leitura do vocabulário de perfil (`catalogProfileTraits`), compartilhada pela
// tela, pela busca do atendente e pela IA de cadastro.
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { PROFILE_LIMITS, type Trait } from "./catalogProfile";

/** Vocabulário da org na ordem escolhida pela empresa. */
export async function loadTraits(ctx: { db: QueryCtx["db"] }, organizationId: Id<"organizations">): Promise<Doc<"catalogProfileTraits">[]> {
  const rows = await ctx.db
    .query("catalogProfileTraits")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .take(PROFILE_LIMITS.traits * 2);
  return rows.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

export const asTrait = (doc: Doc<"catalogProfileTraits">): Trait => ({
  name: doc.name,
  key: doc.key,
  values: doc.values,
  multi: doc.multi,
});
