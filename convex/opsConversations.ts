/**
 * Ops de conversa (`dryRun` padrão TRUE).
 *
 * `internalRestampFirstResponse` (Painel v2, PR-2, achado 13.3): a saudação
 * automática do WhatsApp Business sai do aparelho e, até este PR, carimbava
 * `firstResponseAt`/`firstResponderType: "human"` segundos depois do primeiro
 * inbound. Esta op recarimba o passado com a MESMA regra pura do ingest
 * (`lib/deviceAutoReply.ts`).
 *
 * Percorre as conversas (da org, índice `by_organization`, quando
 * `organizationId` vem; senão a tabela toda), UMA `.paginate()` por execução,
 * `pageSize` ≤ 100. Candidata: 1 a 1 de WhatsApp, `firstResponderType: "human"`
 * e `firstResponseAt - firstInboundAt` < 10 s. Para cada uma relê as 12 primeiras
 * mensagens (`by_conversation_and_created`) e recarimba pela primeira saída que
 * não seja automática; sem nenhuma, limpa o carimbo (a próxima saída carimba).
 * Também grava `metadata.autoReply: true` nas mensagens antigas que a regra
 * reconhece (para o painel e o repasse lerem a mesma marca do ingest novo).
 *
 * Idempotente: depois de recarimbada, a conversa sai do filtro ou dá o mesmo
 * resultado (sem escrita). Saída só com contagens e ids de conversa (nunca
 * telefone, e-mail ou texto de mensagem). Execução real encadeia as páginas e,
 * no fim, grava UM `auditLogs` quando há `organizationId` (a tabela exige org)
 * e um resumo em `console.log` sempre. `countAll: true` encadeia também o dry run
 * (só conta; o total sai no log da última página).
 *
 *   npx convex run opsConversations:internalRestampFirstResponse '{"dryRun":true}'
 *   npx convex run opsConversations:internalRestampFirstResponse '{"dryRun":true,"countAll":true}'
 *   npx convex run opsConversations:internalRestampFirstResponse '{"dryRun":false}'
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  DEVICE_AUTO_REPLY_KEY,
  RESTAMP_SCAN_MESSAGES,
  isRestampCandidate,
  recomputeFirstResponse,
} from "./lib/deviceAutoReply";

const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 100;
const MAX_IDS_PER_PAGE = 20;

const totalsValidator = v.object({
  scanned: v.number(),
  candidates: v.number(),
  restamped: v.number(),
  cleared: v.number(),
  unchanged: v.number(),
  messagesMarked: v.number(),
  pages: v.number(),
});

export const internalRestampFirstResponse = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    totals: v.optional(totalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    candidates: v.number(),
    /** Real: recarimbadas nesta página. Dry run: as que seriam. */
    restamped: v.number(),
    cleared: v.number(),
    unchanged: v.number(),
    messagesMarked: v.number(),
    /** Até 20 ids de conversa recarimbadas/limpas nesta página (para conferir). */
    changedConversationIds: v.array(v.id("conversations")),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    totals: totalsValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(args.pageSize ?? DEFAULT_PAGE_SIZE)));
    const organizationId = args.organizationId;
    const base = organizationId
      ? ctx.db.query("conversations").withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      : ctx.db.query("conversations");
    const page = await base.paginate({ cursor: args.cursor ?? null, numItems: pageSize });

    let candidates = 0;
    let restamped = 0;
    let cleared = 0;
    let unchanged = 0;
    let messagesMarked = 0;
    const changedConversationIds: Array<Id<"conversations">> = [];

    for (const c of page.page) {
      if (!isRestampCandidate(c)) continue;
      candidates++;
      const messages = await ctx.db
        .query("messages")
        .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", c._id))
        .order("asc")
        .take(RESTAMP_SCAN_MESSAGES);
      const result = recomputeFirstResponse(c.firstInboundAt!, messages);

      messagesMarked += result.newlyDetectedAutoReplyIds.length;
      if (!dryRun) {
        for (const id of result.newlyDetectedAutoReplyIds) {
          const m = messages.find((x) => x._id === id)!;
          await ctx.db.patch(id, { metadata: { ...(m.metadata ?? {}), [DEVICE_AUTO_REPLY_KEY]: true } });
        }
      }

      const same =
        result.firstResponseAt === c.firstResponseAt && result.firstResponderType === c.firstResponderType;
      if (same) {
        unchanged++;
        continue;
      }
      if (result.firstResponseAt === undefined) cleared++;
      else restamped++;
      if (changedConversationIds.length < MAX_IDS_PER_PAGE) changedConversationIds.push(c._id);
      if (!dryRun) {
        await ctx.db.patch(c._id, {
          firstResponseAt: result.firstResponseAt,
          firstResponderType: result.firstResponderType,
        });
      }
    }

    const prev = args.totals ?? {
      scanned: 0, candidates: 0, restamped: 0, cleared: 0, unchanged: 0, messagesMarked: 0, pages: 0,
    };
    const totals = {
      scanned: prev.scanned + page.page.length,
      candidates: prev.candidates + candidates,
      restamped: prev.restamped + restamped,
      cleared: prev.cleared + cleared,
      unchanged: prev.unchanged + unchanged,
      messagesMarked: prev.messagesMarked + messagesMarked,
      pages: prev.pages + 1,
    };

    const chain = !page.isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsConversations.internalRestampFirstResponse, {
        ...(organizationId ? { organizationId } : {}),
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: page.continueCursor,
        pageSize,
        totals,
      });
    }
    if (page.isDone && (!dryRun || args.countAll === true)) {
      console.log(JSON.stringify({ op: "restampFirstResponse", dryRun, byOrg: !!organizationId, ...totals }));
      if (!dryRun && organizationId && totals.restamped + totals.cleared + totals.messagesMarked > 0) {
        await ctx.db.insert("auditLogs", {
          organizationId,
          entityType: "organization",
          entityId: organizationId,
          action: "update",
          actorType: "system",
          metadata: { op: "opsConversations.internalRestampFirstResponse", ...totals },
          description: `Ops: primeira resposta recarimbada sem a saudação automática do aparelho (${totals.restamped} recarimbada(s), ${totals.cleared} limpa(s))`,
          severity: "low",
          createdAt: Date.now(),
        });
      }
    }

    return {
      dryRun,
      scanned: page.page.length,
      candidates,
      restamped,
      cleared,
      unchanged,
      messagesMarked,
      changedConversationIds,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});
