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
 * Regra (PR-2b): cada mensagem do aparelho é avaliada pela MESMA regra do
 * ingest (pré-filtro + início do turno + silêncio antes do turno,
 * `findDeviceTurn`), sobre as 12 lidas mais as até 8 mensagens ANTERIORES à
 * leitura (uma leitura extra, só quando há mensagem do aparelho entre as 12),
 * para achar a mensagem antes do primeiro turno. `unmarkFalse: true` também
 * remove `metadata.autoReply` das mensagens marcadas que a regra atual não
 * reconhece (marcas erradas da regra antiga, contador `messagesUnmarked`) e
 * recarimba contando-as como resposta; sem ele, elas só são contadas em
 * `falseMarksFound` e seguem puladas. Só sai a marca REPROVADA em definitivo;
 * veredito inconclusivo (lote cheio dentro do turno, ou mensagem colada no fim
 * das 12 lidas) mantém a marca (`inconclusiveMarks`).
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
 * `pageSize` menor (ex.: 50): cada candidata lê até 12 + 8 mensagens.
 *
 * `internalUnmarkFalseAutoReplies` (PR-2b): marcas `autoReply` erradas fora das
 * conversas candidatas (ex.: resposta humana no meio da conversa). Percorre
 * `messages` por `_creationTime` desc (com `organizationId`, `by_organization`,
 * que também ordena por `_creationTime` dentro da org; sem, a tabela toda), UMA
 * `.paginate()` por execução, e para em `sinceMs`. Cada mensagem marcada (via
 * aparelho) é reavaliada com a regra atual, lendo até 9 mensagens da conversa
 * (`by_conversation_and_created`, desc, até `createdAt + 2 s`, a própria
 * inclusa); só as REPROVADAS em definitivo perdem a marca (inconclusiva, ex.
 * lote cheio dentro do turno, fica marcada e conta em `inconclusiveMarks`).
 * Devolve até 20 ids de mensagem e de conversa, sem texto. NÃO reconstitui `firstResponseAt` nem
 * `metricsDaily` (o dia já fechado fica como está; para o carimbo das
 * candidatas, rode `internalRestampFirstResponse` com `unmarkFalse`).
 * Execução real encadeia as páginas até `sinceMs`; dry run devolve o cursor
 * (`countAll: true` encadeia também o dry run; o total sai no log).
 *
 *   npx convex run opsConversations:internalUnmarkFalseAutoReplies '{"sinceMs":<ms>,"dryRun":true}'
 *   npx convex run opsConversations:internalUnmarkFalseAutoReplies '{"sinceMs":<ms>,"dryRun":false}'
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  AUTO_REPLY_CLOCK_SKEW_MS,
  AUTO_REPLY_TURN_SCAN,
  DEVICE_AUTO_REPLY_KEY,
  RESTAMP_SCAN_MESSAGES,
  evaluateStoredDeviceMessage,
  isDeviceAutoReply,
  isRestampCandidate,
  recomputeFirstResponse,
  type TurnMessage,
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
  falseMarksFound: v.optional(v.number()),
  messagesUnmarked: v.optional(v.number()),
  inconclusiveMarks: v.optional(v.number()),
  pages: v.number(),
});

/** Copia o metadata sem a marca de automática. */
function withoutAutoReply(metadata: Record<string, unknown> | undefined): Record<string, unknown> {
  const rest = { ...(metadata ?? {}) };
  delete rest[DEVICE_AUTO_REPLY_KEY];
  return rest;
}

export const internalRestampFirstResponse = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    countAll: v.optional(v.boolean()),
    /** Remove a marca `autoReply` que a regra atual não reconhece (padrão false). */
    unmarkFalse: v.optional(v.boolean()),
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
    /** Marcadas que a regra atual reprova em definitivo (com ou sem `unmarkFalse`; conta também nas conversas inconclusivas). */
    falseMarksFound: v.number(),
    /** Marcadas com veredito inconclusivo (leitura cortada dentro do turno): a marca fica. */
    inconclusiveMarks: v.number(),
    /** Real com `unmarkFalse`: marcas removidas. Dry run com `unmarkFalse`: as que seriam. */
    messagesUnmarked: v.number(),
    /** Até 20 ids de conversa recarimbadas/limpas nesta página (para conferir). */
    changedConversationIds: v.array(v.id("conversations")),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    totals: totalsValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const unmarkFalse = args.unmarkFalse === true;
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
    let falseMarksFound = 0;
    let messagesUnmarked = 0;
    let inconclusiveMarks = 0;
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
      // Mensagens anteriores à leitura (o turno precisa da mensagem antes do primeiro turno): só se houver aparelho.
      const hasDevice = messages.some((m) => (m.metadata as Record<string, unknown> | undefined)?.via === "device");
      const before: TurnMessage[] = hasDevice
        ? await ctx.db
            .query("messages")
            .withIndex("by_conversation_and_created", (q) =>
              q.eq("conversationId", c._id).lt("createdAt", c.firstInboundAt! - AUTO_REPLY_CLOCK_SKEW_MS)
            )
            .order("desc")
            .take(AUTO_REPLY_TURN_SCAN)
        : [];
      const result = recomputeFirstResponse(c.firstInboundAt!, messages, {
        truncated: messages.length >= RESTAMP_SCAN_MESSAGES,
        before,
        beforeComplete: before.length < AUTO_REPLY_TURN_SCAN,
        unmarkFalse,
      });
      const falseIds = result.falseAutoReplyIds ?? [];
      falseMarksFound += falseIds.length;
      inconclusiveMarks += result.inconclusiveMarkIds?.length ?? 0;
      if (result.inconclusive) {
        inconclusive++;
        continue;
      }

      messagesMarked += result.newlyDetectedAutoReplyIds.length;
      if (unmarkFalse) {
        messagesUnmarked += falseIds.length;
        if (!dryRun) {
          for (const id of falseIds) {
            const m = messages.find((x) => x._id === id)!;
            await ctx.db.patch(id, { metadata: withoutAutoReply(m.metadata as Record<string, unknown> | undefined) });
          }
        }
      }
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
      falseMarksFound: (prev.falseMarksFound ?? 0) + falseMarksFound,
      messagesUnmarked: (prev.messagesUnmarked ?? 0) + messagesUnmarked,
      inconclusiveMarks: (prev.inconclusiveMarks ?? 0) + inconclusiveMarks,
      pages: prev.pages + 1,
    };

    const chain = !page.isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsConversations.internalRestampFirstResponse, {
        ...(organizationId ? { organizationId } : {}),
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        ...(unmarkFalse ? { unmarkFalse: true } : {}),
        cursor: page.continueCursor,
        pageSize,
        totals,
      });
    }
    if (page.isDone && (!dryRun || args.countAll === true)) {
      console.log(JSON.stringify({ op: "restampFirstResponse", dryRun, byOrg: !!organizationId, ...totals }));
      if (!dryRun && organizationId && totals.restamped + totals.cleared + totals.messagesMarked + totals.messagesUnmarked > 0) {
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
      falseMarksFound,
      inconclusiveMarks,
      messagesUnmarked,
      changedConversationIds,
      isDone: page.isDone,
      continueCursor: page.isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});

// ── Marcas automáticas erradas (PR-2b) ────────────────────────────────────────

const UNMARK_DEFAULT_PAGE_SIZE = 200;
const UNMARK_MAX_PAGE_SIZE = 500;

const unmarkTotalsValidator = v.object({
  scanned: v.number(),
  marked: v.number(),
  messagesUnmarked: v.number(),
  inconclusiveMarks: v.number(),
  pages: v.number(),
});

export const internalUnmarkFalseAutoReplies = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    /** Só mensagens gravadas (`_creationTime`) a partir deste instante. */
    sinceMs: v.number(),
    dryRun: v.optional(v.boolean()),
    /** Dry run encadeado: só conta; o total sai no log da última página. */
    countAll: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
    pageSize: v.optional(v.number()),
    totals: v.optional(unmarkTotalsValidator),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    /** Mensagens do aparelho com a marca, reavaliadas nesta página. */
    marked: v.number(),
    /** Real: marcas removidas nesta página. Dry run: as que seriam. */
    messagesUnmarked: v.number(),
    /** Marcadas com veredito inconclusivo (lote cheio dentro do turno): a marca fica. */
    inconclusiveMarks: v.number(),
    /** Até 20 ids de mensagem desmarcadas (ou a desmarcar) nesta página. */
    unmarkedMessageIds: v.array(v.id("messages")),
    /** Até 20 conversas distintas dessas mensagens. */
    unmarkedConversationIds: v.array(v.id("conversations")),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
    scheduledNext: v.boolean(),
    totals: unmarkTotalsValidator,
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const pageSize = Math.max(1, Math.min(UNMARK_MAX_PAGE_SIZE, Math.floor(args.pageSize ?? UNMARK_DEFAULT_PAGE_SIZE)));
    const organizationId = args.organizationId;
    const base = organizationId
      ? ctx.db.query("messages").withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
      : ctx.db.query("messages");
    const page = await base.order("desc").paginate({ cursor: args.cursor ?? null, numItems: pageSize });

    let scanned = 0;
    let marked = 0;
    let messagesUnmarked = 0;
    let inconclusiveMarks = 0;
    let reachedSince = false;
    const unmarkedMessageIds: Array<Id<"messages">> = [];
    const unmarkedConversationIds: Array<Id<"conversations">> = [];

    for (const m of page.page) {
      if (m._creationTime < args.sinceMs) {
        reachedSince = true;
        break;
      }
      scanned++;
      const meta = (m.metadata ?? undefined) as Record<string, unknown> | undefined;
      if (m.direction !== "outbound" || meta?.via !== "device" || !isDeviceAutoReply(m)) continue;
      marked++;
      // O mesmo lote que o ingest leu (8), mais a própria mensagem, que já está gravada.
      const neighbors = await ctx.db
        .query("messages")
        .withIndex("by_conversation_and_created", (q) =>
          q.eq("conversationId", m.conversationId).lte("createdAt", m.createdAt + AUTO_REPLY_CLOCK_SKEW_MS)
        )
        .order("desc")
        .take(AUTO_REPLY_TURN_SCAN + 1);
      const verdict = evaluateStoredDeviceMessage(m, neighbors, neighbors.length < AUTO_REPLY_TURN_SCAN + 1);
      if (verdict === "auto") continue;
      if (verdict === "inconclusive") {
        inconclusiveMarks++;
        continue;
      }
      messagesUnmarked++;
      if (unmarkedMessageIds.length < MAX_IDS_PER_PAGE) unmarkedMessageIds.push(m._id);
      if (unmarkedConversationIds.length < MAX_IDS_PER_PAGE && !unmarkedConversationIds.includes(m.conversationId)) {
        unmarkedConversationIds.push(m.conversationId);
      }
      if (!dryRun) await ctx.db.patch(m._id, { metadata: withoutAutoReply(meta) });
    }

    const prev = args.totals ?? { scanned: 0, marked: 0, messagesUnmarked: 0, inconclusiveMarks: 0, pages: 0 };
    const totals = {
      scanned: prev.scanned + scanned,
      marked: prev.marked + marked,
      messagesUnmarked: prev.messagesUnmarked + messagesUnmarked,
      inconclusiveMarks: prev.inconclusiveMarks + inconclusiveMarks,
      pages: prev.pages + 1,
    };
    const isDone = page.isDone || reachedSince;
    const chain = !isDone && (!dryRun || args.countAll === true);
    if (chain) {
      await ctx.scheduler.runAfter(0, internal.opsConversations.internalUnmarkFalseAutoReplies, {
        ...(organizationId ? { organizationId } : {}),
        sinceMs: args.sinceMs,
        dryRun,
        ...(args.countAll ? { countAll: true } : {}),
        cursor: page.continueCursor,
        pageSize,
        totals,
      });
    }
    if (isDone && (!dryRun || args.countAll === true)) {
      console.log(JSON.stringify({ op: "unmarkFalseAutoReplies", dryRun, byOrg: !!organizationId, sinceMs: args.sinceMs, ...totals }));
      if (!dryRun && organizationId && totals.messagesUnmarked > 0) {
        await ctx.db.insert("auditLogs", {
          organizationId,
          entityType: "organization",
          entityId: organizationId,
          action: "update",
          actorType: "system",
          metadata: { op: "opsConversations.internalUnmarkFalseAutoReplies", sinceMs: args.sinceMs, ...totals },
          description: `Ops: ${totals.messagesUnmarked} marca(s) de resposta automática do aparelho removida(s)`,
          severity: "low",
          createdAt: Date.now(),
        });
      }
    }

    return {
      dryRun,
      scanned,
      marked,
      messagesUnmarked,
      inconclusiveMarks,
      unmarkedMessageIds,
      unmarkedConversationIds,
      isDone,
      continueCursor: isDone ? null : page.continueCursor,
      scheduledNext: chain,
      totals,
    };
  },
});
