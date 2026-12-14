/**
 * Zumbis da fila da IA (`aiReplyQueue`): watchdog do cron e ops manual.
 * Regra de "morto" e fechamento: `lib/aiQueueZombies.ts` (fonte única).
 *
 *  - internalSweepZombies (cron "ai queue watchdog", 5 min): fecha `processing`
 *    sem movimento há mais de 12 min e `pending` com `nextAttemptAt` vencido há
 *    mais de 30 min. Por índice, 50 por status e por execução; lote cheio se
 *    reagenda. Depois de fechar um item do atendente 1:1 de origem reativa
 *    (inbound do cliente), reenfileira o atendimento SÓ quando a última mensagem
 *    visível da conversa é um inbound do cliente com menos de 30 min: o
 *    enqueue normal reavalia tudo (elegibilidade, pausa, repasse, horário).
 *    Conversa antiga nunca é respondida sozinha, e mensagem com palavra-chave
 *    de repasse não volta ao enqueue (o repasse dela já foi aberto).
 *
 *  - internalCloseZombies (ops, `dryRun` default TRUE): lista (e, no real,
 *    fecha) os zumbis de um status. NUNCA reenfileira: quem decide responder
 *    uma conversa antiga é uma pessoa. Saída só com ids, nome da org com
 *    dígitos mascarados e datas; nenhum nome de contato, telefone ou texto.
 *
 *   npx convex run opsAiQueue:internalCloseZombies '{}'
 *   npx convex run opsAiQueue:internalCloseZombies '{"status":"pending"}'
 *   npx convex run opsAiQueue:internalCloseZombies '{"dryRun":false}'
 */
import { v } from "convex/values";
import { internalMutation, MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { cronsDisabled } from "./lib/cronGuard";
import { maskDigitRuns } from "./lib/telegramFormat";
import { matchesHandoffKeyword } from "./lib/handoffKeywords";
import {
  QUEUE_PENDING_LOST_MS,
  QUEUE_PROCESSING_DEAD_MS,
  closeDeadQueueItem,
  queueItemStuckSince,
} from "./lib/aiQueueZombies";

const SWEEP_BATCH = 50;
/** Janela do reenfileiramento automático: inbound sem resposta mais novo que isto. */
export const ZOMBIE_RECOVER_WINDOW_MS = 30 * 60 * 1000;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;

type QueueItem = Doc<"aiReplyQueue">;
type ZombieStatus = "processing" | "pending";

/**
 * Zumbis de um status, do mais antigo para o mais novo, pelo índice do próprio
 * critério. `after` (exclusivo) é o cursor do dry run.
 */
async function deadItems(
  ctx: MutationCtx,
  status: ZombieStatus,
  now: number,
  limit: number,
  after?: number
): Promise<QueueItem[]> {
  if (status === "processing") {
    const before = now - QUEUE_PROCESSING_DEAD_MS;
    return await ctx.db
      .query("aiReplyQueue")
      .withIndex("by_status_and_updated", (q) =>
        after === undefined
          ? q.eq("status", "processing").lt("updatedAt", before)
          : q.eq("status", "processing").gt("updatedAt", after).lt("updatedAt", before)
      )
      .take(limit);
  }
  const before = now - QUEUE_PENDING_LOST_MS;
  return await ctx.db
    .query("aiReplyQueue")
    .withIndex("by_status_and_next_attempt", (q) =>
      after === undefined
        ? q.eq("status", "pending").lt("nextAttemptAt", before)
        : q.eq("status", "pending").gt("nextAttemptAt", after).lt("nextAttemptAt", before)
    )
    .take(limit);
}

/**
 * Depois de fechar um zumbi do atendente 1:1: há cliente esperando AGORA?
 * Só item de origem reativa (sem `origin`); a última mensagem não interna da
 * conversa precisa ser um inbound do cliente dentro da janela. Se alguém (IA
 * ou equipe) já respondeu, ou o inbound é antigo, nada é reenfileirado.
 */
async function recoverWaitingCustomer(ctx: MutationCtx, item: QueueItem, now: number): Promise<boolean> {
  if (item.origin !== undefined) return false;
  const conversation = await ctx.db.get(item.conversationId);
  if (!conversation || conversation.kind === "group") return false;
  const recent = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", item.conversationId))
    .order("desc")
    .take(10);
  const last = recent.find((m) => !m.isInternal);
  if (!last || last.direction !== "inbound" || last.senderType !== "contact") return false;
  if (now - last.createdAt > ZOMBIE_RECOVER_WINDOW_MS) return false;
  // Pedido de humano por palavra-chave já foi tratado (repasse aberto) quando a
  // mensagem chegou: passar de novo pelo enqueue abriria um segundo repasse se o
  // primeiro já tivesse sido resolvido.
  const agent = await ctx.db.get(item.agentMemberId);
  if (matchesHandoffKeyword(last.content, agent?.agentProfile?.handoffKeywords)) return false;
  await ctx.scheduler.runAfter(0, internal.attendant.internalEnqueueFromInbound, { messageId: last._id });
  return true;
}

export const internalSweepZombies = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if (cronsDisabled()) return null;
    const now = Date.now();
    let closed = 0;
    let recovered = 0;
    let more = false;
    for (const status of ["processing", "pending"] as const) {
      const items = await deadItems(ctx, status, now, SWEEP_BATCH);
      if (items.length === SWEEP_BATCH) more = true;
      for (const item of items) {
        if (!(await closeDeadQueueItem(ctx, item._id, now))) continue;
        closed++;
        if (await recoverWaitingCustomer(ctx, item, now)) recovered++;
      }
    }
    if (closed > 0) console.warn(JSON.stringify({ event: "aiQueueZombiesClosed", closed, recovered }));
    if (more) await ctx.scheduler.runAfter(0, internal.opsAiQueue.internalSweepZombies, {});
    return null;
  },
});

const zombieRowValidator = v.object({
  queueItemId: v.id("aiReplyQueue"),
  organizationId: v.id("organizations"),
  orgName: v.string(),
  conversationId: v.id("conversations"),
  origin: v.string(),
  attempts: v.number(),
  createdAt: v.number(),
  stuckSince: v.number(),
  ageHours: v.number(),
  followUp: v.boolean(),
  conversationMissing: v.boolean(),
  lastInboundAt: v.union(v.number(), v.null()),
  // O cliente escreveu DEPOIS de o item travar (mensagem que ficou sem turno).
  customerWroteAfter: v.boolean(),
  // A última mensagem da conversa é do cliente (ninguém respondeu).
  lastMessageIsInbound: v.boolean(),
});

export const internalCloseZombies = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    status: v.optional(v.union(v.literal("processing"), v.literal("pending"))),
    // Só no dry run: continua a listagem depois deste `stuckSince` (use o `nextCursor` devolvido).
    cursor: v.optional(v.number()),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    status: v.string(),
    found: v.number(),
    closed: v.number(),
    items: v.array(zombieRowValidator),
    nextCursor: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const status: ZombieStatus = args.status ?? "processing";
    const requested = args.pageSize ?? DEFAULT_PAGE_SIZE;
    const pageSize = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), MAX_PAGE_SIZE) : DEFAULT_PAGE_SIZE;
    const now = Date.now();
    // No real o fechamento tira o item do intervalo do índice: não há cursor a seguir.
    const items = await deadItems(ctx, status, now, pageSize, dryRun ? args.cursor : undefined);

    const orgNames = new Map<string, string>();
    const rows = [];
    let closed = 0;
    for (const item of items) {
      let orgName = orgNames.get(item.organizationId);
      if (orgName === undefined) {
        const org = await ctx.db.get(item.organizationId);
        orgName = maskDigitRuns(org?.name ?? "(org removida)");
        orgNames.set(item.organizationId, orgName);
      }
      const conversation = await ctx.db.get(item.conversationId);
      const stuckSince = queueItemStuckSince(item);
      rows.push({
        queueItemId: item._id,
        organizationId: item.organizationId,
        orgName,
        conversationId: item.conversationId,
        origin: item.origin ?? "inbound",
        attempts: item.attempts,
        createdAt: item.createdAt,
        stuckSince,
        ageHours: Math.round(((now - stuckSince) / 3_600_000) * 10) / 10,
        followUp: item.followUpId !== undefined,
        conversationMissing: conversation === null,
        lastInboundAt: conversation?.lastInboundAt ?? null,
        customerWroteAfter: (conversation?.lastInboundAt ?? 0) > stuckSince,
        lastMessageIsInbound: conversation?.lastMessageDirection === "inbound",
      });
      if (!dryRun && (await closeDeadQueueItem(ctx, item._id, now))) closed++;
    }

    if (closed > 0) console.warn(JSON.stringify({ event: "aiQueueZombiesClosedByOps", status, closed }));
    const full = items.length === pageSize;
    if (!dryRun && full) {
      await ctx.scheduler.runAfter(0, internal.opsAiQueue.internalCloseZombies, {
        dryRun: false,
        status,
        pageSize,
      });
    }
    return {
      dryRun,
      status,
      found: items.length,
      closed,
      items: rows,
      nextCursor: dryRun && full ? queueItemStuckSince(items[items.length - 1]) : null,
    };
  },
});
