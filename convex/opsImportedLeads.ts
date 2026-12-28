/**
 * Backfill de `leads.importedAt` (12/2026): marca os leads criados por importação (CSV e celular) ANTES do campo existir,
 * para os relatórios não os contarem como contatos novos. Sem ele, um período que inclua a importação os conta.
 *
 * `internalBackfillImportedLeads` percorre `importJobBatches`, que guarda em `createdIds` os ids de contatos e leads que
 * cada lote criou, e grava `importedAt = createdAt` em cada lead ainda sem o campo. O fechamento de quem foi importado
 * direto numa etapa final tem o mesmo instante, então também sai de vendas e perdidos. Importação desfeita: o lead não
 * existe mais (`missing`). Idempotente; não mexe em `updatedAt`.
 *
 * Conta por execução contra METADE dos tetos do Convex: lote de até 50 linhas, então `MAX_PAGE_SIZE` = 20 lotes dá até
 * 1.000 leads lidos por id (1.001 faixas, ~2 MiB) e 1.000 escritas. Fora dessa conta está o tamanho dos próprios lotes:
 * `updated[].before` guarda os campos alterados de cada contato, e um documento vai até 1 MiB. Se uma página falhar por
 * bytes lidos, repita a partir do `cursor` do último log com `pageSize` menor (5, ou 1).
 *
 * Saída: só contagens. O dry run (padrão) devolve UMA página; siga com `cursor` = `nextCursor`. A execução real encadeia
 * as páginas e registra no log, por página, `cursor`, `nextCursor`, `pageSize` e os totais até ali. O cursor de uma execução COM `organizationId` não vale numa SEM.
 *
 *   npx convex run opsImportedLeads:internalBackfillImportedLeads '{}'
 *   npx convex run opsImportedLeads:internalBackfillImportedLeads '{"dryRun":false}'
 */
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";

const MAX_PAGE_SIZE = 20;
const totalsValidator = v.object({
  batches: v.number(),
  /** Leads que ganharam (no dry run, ganhariam) o campo. */
  marked: v.number(),
  already: v.number(),
  missing: v.number(),
  /** Id de lead de outra conta num lote (não deveria existir): nunca é escrito. */
  otherOrg: v.number(),
});

export const internalBackfillImportedLeads = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    organizationId: v.optional(v.id("organizations")),
    cursor: v.optional(v.union(v.string(), v.null())),
    /** Lotes por execução, de 1 a 20 (padrão 20). */
    pageSize: v.optional(v.number()),
    /** Interno: a soma das páginas anteriores da mesma execução real. */
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    totals: totalsValidator,
    isDone: v.boolean(),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const { organizationId } = args;
    const dryRun = args.dryRun ?? true;
    const pageSize = args.pageSize ?? MAX_PAGE_SIZE;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
      throw new ConvexError(`pageSize deve ser um inteiro de 1 a ${MAX_PAGE_SIZE}`);
    }
    const batches = ctx.db.query("importJobBatches");
    const page = await (organizationId
      ? batches.withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      : batches
    ).paginate({ numItems: pageSize, cursor: args.cursor ?? null });

    const totals = { ...(args.totals ?? { batches: 0, marked: 0, already: 0, missing: 0, otherOrg: 0 }) };
    const markBatch = async (batch: Doc<"importJobBatches">) => {
      for (const id of new Set(batch.createdIds)) {
        const leadId = ctx.db.normalizeId("leads", id);
        if (!leadId) continue; // contato
        const lead = await ctx.db.get(leadId);
        if (!lead) totals.missing++;
        else if (lead.organizationId !== batch.organizationId) totals.otherOrg++;
        else if (lead.importedAt !== undefined) totals.already++;
        else {
          totals.marked++;
          if (!dryRun) await ctx.db.patch(leadId, { importedAt: lead.createdAt });
        }
      }
    };
    for (const batch of page.page) await markBatch(batch);
    totals.batches += page.page.length;

    const nextCursor = page.isDone ? null : page.continueCursor;
    if (!dryRun) {
      const log = { organizationId: organizationId ?? null, cursor: args.cursor ?? null, nextCursor, pageSize, ...totals, isDone: page.isDone };
      console.log(`[opsImportedLeads] ${JSON.stringify(log)}`);
    }
    if (!dryRun && nextCursor) {
      await ctx.scheduler.runAfter(0, internal.opsImportedLeads.internalBackfillImportedLeads, {
        dryRun, organizationId, pageSize, cursor: nextCursor, totals,
      });
    }
    return { dryRun, totals, isDone: page.isDone, nextCursor };
  },
});
