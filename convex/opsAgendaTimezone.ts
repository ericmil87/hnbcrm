/**
 * Ops SOMENTE LEITURA: lista as orgs cujo `settings.timezone` o `Intl` não reconhece (`reason: "invalid"`) ou aceita fora da regra de escrita (`"non_canonical"`) (gravado antes de
 * `updateOrganization`/`completeWizard` passarem a validar). Com fuso inválido, toda leitura da agenda lança
 * (`assertValidTimezone` em `lib/schedTime.ts`). Não corrige nada: quem decide o fuso certo é o dono da org.
 * Não escreve, então não há `dryRun`. Paginado por `cursor`; a saída traz só o id da org e o texto do fuso
 * gravado (sem nome, e-mail ou telefone).
 *
 *   npx convex run opsAgendaTimezone:internalListInvalidTimezones '{}'
 *   npx convex run opsAgendaTimezone:internalListInvalidTimezones '{"cursor":"<continueCursor>"}'
 */
import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { canonicalTimezone } from "./lib/schedConfigOps";
import { assertValidTimezone } from "./lib/schedTime";

const PAGE_SIZE = 200;

export const internalListInvalidTimezones = internalQuery({
  args: { cursor: v.optional(v.union(v.string(), v.null())), pageSize: v.optional(v.number()) },
  returns: v.object({
    scanned: v.number(),
    invalid: v.array(
      v.object({
        organizationId: v.id("organizations"),
        timezone: v.string(),
        // `invalid`: o Intl não conhece (a agenda lança). `non_canonical`: o Intl aceita, mas fora da regra de escrita
        // (ex.: "-03:00"); a leitura funciona, o Perfil ainda avisa.
        reason: v.union(v.literal("invalid"), v.literal("non_canonical")),
      })
    ),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("organizations").paginate({ cursor: args.cursor ?? null, numItems: Math.max(1, Math.min(PAGE_SIZE, Math.floor(args.pageSize ?? PAGE_SIZE))) });
    const invalid: Array<{ organizationId: Id<"organizations">; timezone: string; reason: "invalid" | "non_canonical" }> = [];
    for (const org of page.page) {
      const timezone = String(org.settings.timezone).slice(0, 60);
      try {
        assertValidTimezone(org.settings.timezone);
        if (canonicalTimezone(org.settings.timezone) === null) invalid.push({ organizationId: org._id, timezone, reason: "non_canonical" });
      } catch {
        invalid.push({ organizationId: org._id, timezone, reason: "invalid" });
      }
    }
    return { scanned: page.page.length, invalid, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});
