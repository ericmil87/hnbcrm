/**
 * Fila de entregas de webhook (mutations). Uma linha `webhookDeliveries` por
 * (evento, webhook); um worker por webhook (`webhookDeliveryNode.internalDrain`)
 * drena até `WEBHOOK_BATCH_SIZE` entregas vencidas em paralelo e se reagenda.
 *
 * Controle de rajada: uma campanha que gera milhares de eventos NÃO agenda
 * milhares de actions de envio — cada evento vira só linhas na fila, e o
 * worker único de cada webhook avança em lotes (no máximo 10 POSTs simultâneos
 * por webhook). Webhooks diferentes têm workers diferentes: um receptor lento
 * não atrasa o outro.
 *
 * Worker único: `webhookDeliveryState.workerSeq` identifica o worker vivo;
 * agendar um novo incrementa a sequência e o anterior, ao acordar, sai sem
 * fazer nada. `workerRunAt` diz quando ele roda (ausente = ocioso).
 */
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { WEBHOOK_WORKER_STALE_MS } from "./webhookDelivery";

export async function getDeliveryState(
  ctx: MutationCtx,
  webhookId: Id<"webhooks">
): Promise<Doc<"webhookDeliveryState"> | null> {
  return await ctx.db
    .query("webhookDeliveryState")
    .withIndex("by_webhook", (q) => q.eq("webhookId", webhookId))
    .unique();
}

async function getOrCreateState(ctx: MutationCtx, webhook: Doc<"webhooks">): Promise<Doc<"webhookDeliveryState">> {
  const existing = await getDeliveryState(ctx, webhook._id);
  if (existing) return existing;
  const id = await ctx.db.insert("webhookDeliveryState", {
    organizationId: webhook.organizationId,
    webhookId: webhook._id,
    workerSeq: 0,
    consecutiveFailures: 0,
  });
  return (await ctx.db.get(id))!;
}

/** Agenda um worker novo (o anterior vira obsoleto) para `runAt`. */
export async function scheduleWorker(
  ctx: MutationCtx,
  state: Doc<"webhookDeliveryState">,
  runAt: number,
  now: number
): Promise<void> {
  const seq = state.workerSeq + 1;
  const at = Math.max(runAt, now);
  await ctx.db.patch(state._id, { workerSeq: seq, workerRunAt: at });
  await ctx.scheduler.runAt(at, internal.webhookDeliveryNode.internalDrain, { webhookId: state.webhookId, seq });
}

/**
 * Garante um worker para uma entrega que vence em `dueAt`. Não agenda se já
 * houver um vivo que vai rodar até lá (em execução ou agendado antes).
 */
export async function ensureWorker(
  ctx: MutationCtx,
  webhook: Doc<"webhooks">,
  dueAt: number,
  now: number
): Promise<void> {
  const state = await getOrCreateState(ctx, webhook);
  const runAt = state.workerRunAt;
  const stale = runAt !== undefined && runAt <= now && now - runAt > WEBHOOK_WORKER_STALE_MS;
  if (runAt !== undefined && runAt <= Math.max(dueAt, now) && !stale) return;
  await scheduleWorker(ctx, state, dueAt, now);
}

/**
 * Depois de um lote (ou de um lote vazio): reagenda o worker para a próxima
 * entrega pendente, ou deixa o webhook ocioso. Só o worker atual decide.
 */
export async function scheduleNextOrIdle(
  ctx: MutationCtx,
  state: Doc<"webhookDeliveryState">,
  now: number
): Promise<void> {
  const next = await ctx.db
    .query("webhookDeliveries")
    .withIndex("by_webhook_and_status_and_next_attempt", (q) =>
      q.eq("webhookId", state.webhookId).eq("status", "pending")
    )
    .first();
  if (!next) {
    await ctx.db.patch(state._id, { workerRunAt: undefined });
    return;
  }
  await scheduleWorker(ctx, state, next.nextAttemptAt, now);
}

/** Cancela as entregas pendentes de um webhook desativado (lote limitado; o resto cai no claim). */
export async function cancelPendingDeliveries(
  ctx: MutationCtx,
  webhookId: Id<"webhooks">,
  now: number,
  reason: string
): Promise<number> {
  const pending = await ctx.db
    .query("webhookDeliveries")
    .withIndex("by_webhook_and_status_and_next_attempt", (q) => q.eq("webhookId", webhookId).eq("status", "pending"))
    .take(200);
  for (const d of pending) {
    await ctx.db.patch(d._id, { status: "canceled", error: reason, completedAt: now });
  }
  return pending.length;
}

/** Insere uma entrega pendente e garante o worker. */
export async function enqueueDelivery(
  ctx: MutationCtx,
  args: {
    webhook: Doc<"webhooks">;
    eventId: string;
    event: string;
    payloadId: Id<"webhookPayloads">;
    now: number;
    manual?: boolean;
  }
): Promise<Id<"webhookDeliveries">> {
  const id = await ctx.db.insert("webhookDeliveries", {
    organizationId: args.webhook.organizationId,
    webhookId: args.webhook._id,
    eventId: args.eventId,
    event: args.event,
    payloadId: args.payloadId,
    status: "pending",
    attempt: 0,
    nextAttemptAt: args.now,
    createdAt: args.now,
    ...(args.manual ? { manual: true } : {}),
  });
  await ensureWorker(ctx, args.webhook, args.now, args.now);
  return id;
}
