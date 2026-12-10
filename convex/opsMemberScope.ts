/**
 * Carteira por responsável — ops (`dryRun` padrão TRUE).
 *
 * `internalBackfillLeadChannel`: carimba `leads.channelConfigId` nos leads LEGADOS (sem número) a
 * partir das conversas 1 a 1 deles. Sem isso, ao ligar o módulo, o lead antigo de um cliente que
 * fala com o número do corretor A só seria carimbado na próxima mensagem; até lá ele não aparece na
 * carteira de A pela regra direta (`canSeeLeadDirect`) e o roteamento por número (lib/leadChannel.ts)
 * não tem sinal para decidir.
 *
 * Percorre as conversas da org (só as do número, quando `channelConfigId` vem; índice
 * `by_organization_and_channel_config`; senão `by_organization`), UMA `.paginate()` por execução,
 * `pageSize` ≤ 150 (= no máximo 150 escritas). Para cada conversa direta (não grupo) com lead e
 * número, cujo lead está sem número: carimba o número da conversa. Lead com conversas em DOIS
 * números: vence a primeira vista, as outras contam em `conflicts`. Nunca troca um número gravado.
 * Só escreve com o módulo ligado (dry run informa `moduleOn`); módulo desligado na execução real =
 * sai sem ler nenhuma conversa. Idempotente. Saída só com contagens (sem telefone, nome ou id).
 *
 * Escrita direta de `leads.channelConfigId` permitida aqui e em `lib/leadChannel.ts` (guard
 * `leadChannelPort.test.ts`). Agendado (execução real) por `setOrgModulesCore` (memberScope
 * desligado → ligado) e por `channelConfigs.setChannelOwners` (lista nova não vazia, só o número).
 *
 *   npx convex run opsMemberScope:internalBackfillLeadChannel '{"organizationId":"…"}'
 *   npx convex run opsMemberScope:internalBackfillLeadChannel '{"organizationId":"…","dryRun":false}'
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { modulesOf } from "./lib/orgModules";

const DEFAULT_PAGE_SIZE = 150;
const MAX_PAGE_SIZE = 150;

const totalsValidator = v.object({
  scanned: v.number(),
  stamped: v.number(),
  alreadyStamped: v.number(),
  conflicts: v.number(),
  skipped: v.number(),
  pages: v.number(),
});

export const internalBackfillLeadChannel = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    channelConfigId: v.optional(v.id("channelConfigs")),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    moduleOn: v.boolean(),
    scanned: v.number(),
    /** Real: leads carimbados nesta página. Dry run: os que seriam. */
    stamped: v.number(),
    alreadyStamped: v.number(),
    conflicts: v.number(),
    skipped: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    totals: totalsValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = Number.isFinite(args.pageSize)
      ? Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(args.pageSize!)))
      : DEFAULT_PAGE_SIZE;
    const prev = args.totals ?? { scanned: 0, stamped: 0, alreadyStamped: 0, conflicts: 0, skipped: 0, pages: 0 };

    const org = await ctx.db.get(args.organizationId);
    const moduleOn = modulesOf(org).memberScope;
    const channelConfigId = args.channelConfigId;
    // Número apagado (ou de outra org) entre o agendamento e a execução: nada a fazer.
    const config = channelConfigId ? await ctx.db.get(channelConfigId) : null;
    const badChannel = !!channelConfigId && (!config || config.organizationId !== args.organizationId);
    if (!org || badChannel || (!moduleOn && !dryRun)) {
      return {
        dryRun,
        moduleOn,
        scanned: 0,
        stamped: 0,
        alreadyStamped: 0,
        conflicts: 0,
        skipped: 0,
        isDone: true,
        continueCursor: null,
        scheduledNext: false,
        totals: prev,
      };
    }

    const base = channelConfigId
      ? ctx.db
          .query("conversations")
          .withIndex("by_organization_and_channel_config", (q) =>
            q.eq("organizationId", args.organizationId).eq("channelConfigId", channelConfigId),
          )
      : ctx.db.query("conversations").withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId));
    const page = await base.paginate({ cursor: args.cursor ?? null, numItems: pageSize });

    let stamped = 0;
    let alreadyStamped = 0;
    let conflicts = 0;
    let skipped = 0;
    // Dry run não escreve: lembra o "primeiro visto" da página para contar conflito igual à real.
    const seen = new Map<Id<"leads">, Id<"channelConfigs">>();
    for (const c of page.page) {
      if (c.kind === "group" || !c.leadId || !c.channelConfigId) {
        skipped++;
        continue;
      }
      const lead = await ctx.db.get(c.leadId);
      if (!lead || lead.organizationId !== args.organizationId) {
        skipped++;
        continue;
      }
      const current = lead.channelConfigId ?? seen.get(lead._id);
      if (current !== undefined) {
        if (current === c.channelConfigId) alreadyStamped++;
        else conflicts++;
        continue;
      }
      seen.set(lead._id, c.channelConfigId);
      stamped++;
      if (!dryRun) await ctx.db.patch(lead._id, { channelConfigId: c.channelConfigId });
    }

    const totals = {
      scanned: prev.scanned + page.page.length,
      stamped: prev.stamped + stamped,
      alreadyStamped: prev.alreadyStamped + alreadyStamped,
      conflicts: prev.conflicts + conflicts,
      skipped: prev.skipped + skipped,
      pages: prev.pages + 1,
    };
    const chain = !dryRun && !page.isDone;
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsMemberScope.internalBackfillLeadChannel, {
        organizationId: args.organizationId,
        ...(channelConfigId ? { channelConfigId } : {}),
        dryRun: false,
        cursor: page.continueCursor,
        pageSize,
        totals,
      });
    }
    if (!dryRun && page.isDone) {
      console.log(JSON.stringify({ op: "backfillLeadChannel", byChannel: !!channelConfigId, ...totals }));
    }
    return {
      dryRun,
      moduleOn,
      scanned: page.page.length,
      stamped,
      alreadyStamped,
      conflicts,
      skipped,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});
