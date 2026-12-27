/**
 * Equipe: medição antes de ligar `REPORTS_V2` numa conta. Só leitura (por isso sem `dryRun`); a saída não traz
 * dado de lead nenhum.
 *
 * `internalMeasureLeadSize`: tamanho aproximado dos leads ABERTOS, os que `team.getTeamSnapshot` lê. Bytes =
 * tamanho do JSON do documento em UTF-8 (o Convex conta parecido, não igual). Com média acima de ~5 KiB e 2.500
 * abertos a consulta passa de 16 MiB e falha: baixe `TEAM_LEADS_CAP` (`lib/teamSnapshotDb.ts`). Repita com
 * `nextCursor` para outra amostra.
 *
 *   npx convex run opsTeam:internalMeasureLeadSize '{"organizationId":"…"}'
 */
import type { PaginationOptions } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internalQuery } from "./_generated/server";

const MAX_SAMPLE = 500;

export const internalMeasureLeadSize = internalQuery({
  args: {
    organizationId: v.id("organizations"),
    cursor: v.optional(v.union(v.string(), v.null())),
    /** Leads por execução, de 1 a 500 (padrão 500). */
    sample: v.optional(v.number()),
  },
  returns: v.object({
    count: v.number(),
    avgBytes: v.number(),
    p95Bytes: v.number(),
    isDone: v.boolean(),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const sample = args.sample ?? MAX_SAMPLE;
    if (!Number.isInteger(sample) || sample < 1 || sample > MAX_SAMPLE) {
      throw new ConvexError(`sample deve ser um inteiro de 1 a ${MAX_SAMPLE}`);
    }
    // Lead muito grande: a página para em 8 MiB em vez de a medição falhar. O tipo público da 1.31.2 omite o campo.
    const paging: PaginationOptions & { maximumBytesRead: number } = {
      numItems: sample,
      cursor: args.cursor ?? null,
      maximumBytesRead: 8 * 1024 * 1024,
    };
    const page = await ctx.db
      .query("leads")
      .withIndex("by_organization_and_archived_and_closed", (q) =>
        q.eq("organizationId", args.organizationId).eq("archivedAt", undefined).eq("closedAt", undefined),
      )
      .order("desc")
      .paginate(paging);
    const encoder = new TextEncoder();
    const sizes = page.page.map((lead) => encoder.encode(JSON.stringify(lead)).length).sort((a, b) => a - b);
    const count = sizes.length;
    return {
      count,
      avgBytes: count === 0 ? 0 : Math.round(sizes.reduce((sum, n) => sum + n, 0) / count),
      p95Bytes: count === 0 ? 0 : sizes[Math.ceil(count * 0.95) - 1],
      isDone: page.isDone,
      nextCursor: page.isDone ? null : page.continueCursor,
    };
  },
});
