/**
 * Fila de entregas de webhook (mutations). Uma linha `webhookDeliveries` por
 * (evento, webhook); um worker por webhook (`webhookDeliveryNode.internalDrain`)
 * drena lotes de até `WEBHOOK_BATCH_SIZE` entregas vencidas em paralelo, em
 * laço, por até `WEBHOOK_DRAIN_BUDGET_MS`, e só então se reagenda.
 *
 * Controle de rajada: uma campanha que gera milhares de eventos NÃO agenda
 * milhares de actions de envio — cada evento vira só linhas na fila, e o
 * worker único de cada webhook avança em lotes (no máximo 10 POSTs simultâneos
 * por webhook). Webhooks diferentes têm workers diferentes: um receptor lento
 * não atrasa o outro.
 *
 * Disputa de escrita: o enfileiramento LÊ `webhookDeliveryState` (agendamento),
 * que só é gravado quando o agendamento muda (início/fim de um ciclo do worker),
 * nunca a cada lote. Os contadores por lote vão para `webhookDeliveryHealth`,
 * que o enfileiramento não lê.
 *
 * Worker único: `workerSeq` identifica o worker vivo; agendar um novo incrementa
 * a sequência, cancela o job anterior se ele ainda estava no futuro, e um job
 * antigo que acorde mesmo assim sai sem fazer nada.
 */
import type { MutationCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { WEBHOOK_WORKER_STALE_MS } from "./webhookDelivery";

export const CANCEL_BATCH = 200;

export async function getDeliveryState(
  ctx: MutationCtx,
  webhookId: Id<"webhooks">
): Promise<Doc<"webhookDeliveryState"> | null> {
  return await ctx.db
    .query("webhookDeliveryState")
    .withIndex("by_webhook", (q) => q.eq("webhookId", webhookId))
    .unique();
}

export async function getDeliveryHealth(
  ctx: MutationCtx,
  webhookId: Id<"webhooks">
): Promise<Doc<"webhookDeliveryHealth"> | null> {
  return await ctx.db
    .query("webhookDeliveryHealth")
    .withIndex("by_webhook", (q) => q.eq("webhookId", webhookId))
    .unique();
}

export async function getOrCreateHealth(
  ctx: MutationCtx,
  webhook: Pick<Doc<"webhooks">, "_id" | "organizationId">
): Promise<Doc<"webhookDeliveryHealth">> {
  const existing = await getDeliveryHealth(ctx, webhook._id);
  if (existing) return existing;
  const id = await ctx.db.insert("webhookDeliveryHealth", {
    organizationId: webhook.organizationId,
    webhookId: webhook._id,
    consecutiveFailures: 0,
  });
  return (await ctx.db.get(id))!;
}

async function getOrCreateState(ctx: MutationCtx, webhook: Doc<"webhooks">): Promise<Doc<"webhookDeliveryState">> {
  const existing = await getDeliveryState(ctx, webhook._id);
  if (existing) return existing;
  const id = await ctx.db.insert("webhookDeliveryState", {
    organizationId: webhook.organizationId,
    webhookId: webhook._id,
    workerSeq: 0,
  });
  return (await ctx.db.get(id))!;
}

/** Agenda um worker novo para `runAt` (o anterior vira obsoleto; se estava no futuro, é cancelado). */
export async function scheduleWorker(
  ctx: MutationCtx,
  state: Doc<"webhookDeliveryState">,
  runAt: number,
  now: number
): Promise<void> {
  if (state.workerJobId && state.workerRunAt !== undefined && state.workerRunAt > now) {
    const job = await ctx.db.system.get(state.workerJobId);
    if (job && job.state.kind === "pending") await ctx.scheduler.cancel(state.workerJobId);
  }
  const seq = state.workerSeq + 1;
  const at = Math.max(runAt, now);
  const jobId = await ctx.scheduler.runAt(at, internal.webhookDeliveryNode.internalDrain, {
    webhookId: state.webhookId,
    seq,
  });
  await ctx.db.patch(state._id, { workerSeq: seq, workerRunAt: at, workerJobId: jobId });
}

/**
 * Garante um worker para uma entrega que vence em `dueAt`. Não agenda (nem grava)
 * se já houver um vivo que vai rodar até lá (em execução ou agendado antes).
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
 * Fim de um ciclo do worker: reagenda para a próxima entrega pendente, ou deixa
 * o webhook ocioso. Grava o estado só se o agendamento mudar.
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
    if (state.workerRunAt !== undefined || state.workerJobId !== undefined) {
      await ctx.db.patch(state._id, { workerRunAt: undefined, workerJobId: undefined });
    }
    return;
  }
  await scheduleWorker(ctx, state, next.nextAttemptAt, now);
}

/**
 * Cancela as entregas pendentes de um webhook desativado/excluído: um lote aqui,
 * e o resto em lotes de `CANCEL_BATCH` por `internalCancelPending` (mutation que
 * se reagenda, sem passar pela action de envio).
 */
export async function cancelPendingDeliveries(
  ctx: MutationCtx,
  webhookId: Id<"webhooks">,
  now: number,
  reason: string
): Promise<number> {
  const pending = await ctx.db
    .query("webhookDeliveries")
    .withIndex("by_webhook_and_status_and_next_attempt", (q) => q.eq("webhookId", webhookId).eq("status", "pending"))
    .take(CANCEL_BATCH);
  for (const d of pending) {
    await ctx.db.patch(d._id, { status: "canceled", error: reason, completedAt: now });
  }
  if (pending.length === CANCEL_BATCH) {
    await ctx.scheduler.runAfter(0, internal.webhookDeliveries.internalCancelPending, { webhookId, reason });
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
