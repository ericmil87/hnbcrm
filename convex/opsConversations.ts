/**
 * Ops de conversa (`dryRun` padrão TRUE).
 *
 * `internalRestampFirstResponse` (Painel v2, PR-2, achado 13.3): a saudação
 * automática do WhatsApp Business sai do aparelho e, até este PR, carimbava
 * `firstResponseAt`/`firstResponderType: "human"` segundos depois do primeiro
 * inbound. Esta op recarimba o passado com a MESMA regra pura do ingest
 * (`lib/deviceAutoReply.ts`).
 *
 * Percorre as conversas (da org, índice `by_organization_and_channel` com
 * `whatsapp`, quando `organizationId` vem; senão a tabela toda), UMA
 * `.paginate()` por execução, `pageSize` ≤ 100. Candidata: 1 a 1 de WhatsApp,
 * `firstResponderType: "human"` e `firstResponseAt - firstInboundAt` < 10 s.
 * Para cada uma relê 12 mensagens A PARTIR do primeiro inbound
 * (`by_conversation_and_created`, desde `firstInboundAt - 2 s`; histórico
 * importado antigo e abordagem ativa ficam antes e não gastam a leitura) e
 * recarimba pela primeira saída que conta como resposta
 * (`countsAsFirstResponse`, o mesmo critério do caminho ao vivo). Sem nenhuma:
 * leitura completa limpa o carimbo (a próxima saída carimba); leitura cortada
 * (12 lidas) é INCONCLUSIVA e nada é escrito (contador `inconclusive`).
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
 *
 * Cursor: o de uma execução COM `organizationId` não vale numa SEM (índices
 * diferentes) e vice-versa; nunca reaproveite. Sem org em PROD, prefira
 * `pageSize` menor (ex.: 50): cada candidata lê até 12 mensagens.
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  AUTO_REPLY_CLOCK_SKEW_MS,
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
  inconclusive: v.number(),
  messagesMarked: v.number(),
  marksNegativeDelta: v.number(),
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
    /** Leitura cortada sem resposta: nada escrito. */
    inconclusive: v.number(),
    messagesMarked: v.number(),
    /** Das marcadas, quantas ficaram "antes" do inbound (tolerância de relógio de −2 s): conferir no dry run. */
    marksNegativeDelta: v.number(),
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
      ? ctx.db
          .query("conversations")
          .withIndex("by_organization_and_channel", (q) => q.eq("organizationId", organizationId).eq("channel", "whatsapp"))
      : ctx.db.query("conversations");
    const page = await base.paginate({ cursor: args.cursor ?? null, numItems: pageSize });

    let candidates = 0;
    let restamped = 0;
    let cleared = 0;
    let unchanged = 0;
    let inconclusive = 0;
    let messagesMarked = 0;
    let marksNegativeDelta = 0;
    const changedConversationIds: Array<Id<"conversations">> = [];

    for (const c of page.page) {
      if (!isRestampCandidate(c)) continue;
      candidates++;
      const messages = await ctx.db
        .query("messages")
        .withIndex("by_conversation_and_created", (q) =>
          q.eq("conversationId", c._id).gte("createdAt", c.firstInboundAt! - AUTO_REPLY_CLOCK_SKEW_MS)
        )
        .order("asc")
        .take(RESTAMP_SCAN_MESSAGES);
      const result = recomputeFirstResponse(c.firstInboundAt!, messages, {
        truncated: messages.length >= RESTAMP_SCAN_MESSAGES,
      });
      if (result.inconclusive) {
        inconclusive++;
        continue;
      }

      messagesMarked += result.newlyDetectedAutoReplyIds.length;
      const inboundTimes = messages.filter((m) => m.direction === "inbound").map((m) => m.createdAt);
      for (const id of result.newlyDetectedAutoReplyIds) {
        const at = messages.find((x) => x._id === id)!.createdAt;
        if (inboundTimes.some((t) => t > at && t <= at + AUTO_REPLY_CLOCK_SKEW_MS)) marksNegativeDelta++;
      }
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
      scanned: 0, candidates: 0, restamped: 0, cleared: 0, unchanged: 0, inconclusive: 0, messagesMarked: 0, marksNegativeDelta: 0, pages: 0,
    };
    const totals = {
      scanned: prev.scanned + page.page.length,
      candidates: prev.candidates + candidates,
      restamped: prev.restamped + restamped,
      cleared: prev.cleared + cleared,
      unchanged: prev.unchanged + unchanged,
      inconclusive: prev.inconclusive + inconclusive,
      messagesMarked: prev.messagesMarked + messagesMarked,
      marksNegativeDelta: prev.marksNegativeDelta + marksNegativeDelta,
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
      inconclusive,
      messagesMarked,
      marksNegativeDelta,
      changedConversationIds,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});
