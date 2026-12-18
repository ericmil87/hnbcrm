/**
 * Fila e histórico das entregas de webhook (mutations/queries). A rede mora em
 * `webhookDeliveryNode.ts` ("use node", `safeFetch`). Regras puras em
 * `lib/webhookDelivery.ts`; mecânica do worker em `lib/webhookQueue.ts`.
 */
import { v, ConvexError } from "convex/values";
import { internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
import { getActiveMembership, isMembershipRevoked, requireAccountWithEmail, requirePermission } from "./lib/auth";
import { hasPermission, resolvePermissions, type Role } from "./lib/permissions";
import { createNotification } from "./lib/notify";
import { notificationCopy } from "./lib/notificationCopy";
import {
  autoDisableReason,
  isPermanentFailure,
  nextRetryDelayMs,
  shouldAutoDisable,
  WEBHOOK_BATCH_SIZE,
  WEBHOOK_MAX_ATTEMPTS,
  WEBHOOK_DELIVERY_RETENTION_MS,
  WEBHOOK_ERROR_MAX_CHARS,
  WEBHOOK_LEASE_MS,
  WEBHOOK_WORKER_STALE_MS,
} from "./lib/webhookDelivery";
import {
  cancelPendingDeliveries,
  enqueueDelivery,
  getDeliveryState,
  getOrCreateHealth,
  scheduleNextOrIdle,
  scheduleWorker,
} from "./lib/webhookQueue";
import { internal } from "./_generated/api";
import { cronsDisabled } from "./lib/cronGuard";

/** Material de assinatura entregue SÓ a actions internas (nunca ao cliente). */
const secretMaterialValidator = v.object({
  secret: v.optional(v.string()),
  secretEncrypted: v.optional(v.string()),
  previousSecretEncrypted: v.optional(v.string()),
  previousSecretExpiresAt: v.optional(v.number()),
});

function secretMaterial(w: Doc<"webhooks">) {
  return {
    ...(w.secret !== undefined ? { secret: w.secret } : {}),
    ...(w.secretEncrypted !== undefined ? { secretEncrypted: w.secretEncrypted } : {}),
    ...(w.previousSecretEncrypted !== undefined ? { previousSecretEncrypted: w.previousSecretEncrypted } : {}),
    ...(w.previousSecretExpiresAt !== undefined ? { previousSecretExpiresAt: w.previousSecretExpiresAt } : {}),
  };
}

// ---------------------------------------------------------------------------
// Worker: pegar lote, registrar resultado, fim do ciclo
// ---------------------------------------------------------------------------

/**
 * Pega até `WEBHOOK_BATCH_SIZE` entregas vencidas do webhook e as "aluga"
 * (`nextAttemptAt = agora + lease`, `attempt + 1`): se o worker morrer sem
 * registrar, elas voltam sozinhas depois do lease. `null` = worker obsoleto ou
 * webhook desativado/apagado (o ciclo acaba). Lote vazio = nada vencido agora.
 * NÃO grava `webhookDeliveryState` (que o enfileiramento lê): o estado só muda
 * quando o agendamento muda (`internalFinishDrain`).
 */
export const internalClaim = internalMutation({
  args: { webhookId: v.id("webhooks"), seq: v.number() },
  returns: v.union(
    v.null(),
    v.object({
      url: v.string(),
      material: secretMaterialValidator,
      items: v.array(
        v.object({
          deliveryId: v.id("webhookDeliveries"),
          attempt: v.number(),
          eventId: v.string(),
          event: v.string(),
          body: v.string(),
        })
      ),
    })
  ),
  handler: async (ctx, args) => {
    const state = await getDeliveryState(ctx, args.webhookId);
    if (!state || state.workerSeq !== args.seq) return null;
    const now = Date.now();
    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook || !webhook.isActive) {
      // Desativado/apagado entre o enfileiramento e o envio: não entrega (cancela em lotes) e fica ocioso.
      await cancelPendingDeliveries(ctx, args.webhookId, now, webhook ? "Webhook desativado." : "Webhook excluído.");
      await ctx.db.patch(state._id, { workerRunAt: undefined, workerJobId: undefined });
      return null;
    }
    const due = await ctx.db
      .query("webhookDeliveries")
      .withIndex("by_webhook_and_status_and_next_attempt", (q) =>
        q.eq("webhookId", args.webhookId).eq("status", "pending").lte("nextAttemptAt", now)
      )
      .take(WEBHOOK_BATCH_SIZE);

    const items: { deliveryId: Id<"webhookDeliveries">; attempt: number; eventId: string; event: string; body: string }[] = [];
    for (const d of due) {
      if (d.attempt >= WEBHOOK_MAX_ATTEMPTS) {
        // Lease vencido depois da última tentativa (worker morreu sem registrar): não tenta de novo.
        await ctx.db.patch(d._id, {
          status: "failed",
          error: d.error ?? "Tentativas esgotadas (sem resposta registrada).",
          completedAt: now,
        });
        continue;
      }
      const payload = await ctx.db.get(d.payloadId);
      if (!payload) {
        await ctx.db.patch(d._id, { status: "failed", error: "Conteúdo do evento expirou.", completedAt: now });
        continue;
      }
      const attempt = d.attempt + 1;
      await ctx.db.patch(d._id, { attempt, lastAttemptAt: now, nextAttemptAt: now + WEBHOOK_LEASE_MS });
      items.push({ deliveryId: d._id, attempt, eventId: d.eventId, event: d.event, body: payload.body });
    }
    return { url: webhook.url, material: secretMaterial(webhook), items };
  },
});

const resultValidator = v.object({
  deliveryId: v.id("webhookDeliveries"),
  attempt: v.number(),
  ok: v.boolean(),
  httpStatus: v.optional(v.number()),
  durationMs: v.number(),
  error: v.optional(v.string()),
  /** Entregue depois de 307/308 para outra origin (aviso "atualize a URL"). */
  redirectOrigin: v.optional(v.string()),
  /** Falha sem nova tentativa (3xx, prazo estourado, URL/IP recusado): `classifyDeliveryFailure`. */
  noRetry: v.optional(v.boolean()),
  /** Prazo estourado (o receptor pode ter recebido): a entrega fica `failed`, mas não conta para a desativação automática. */
  uncertain: v.optional(v.boolean()),
});

async function adminMembers(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const members = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "human"))
    .take(500);
  return members
    .filter(
      (m) =>
        !isMembershipRevoked(m) &&
        hasPermission(resolvePermissions(m.role as Role, m.permissions ?? undefined), "settings", "manage")
    )
    .slice(0, 25);
}

/** Desliga o webhook por falhas seguidas: auditoria, sino aos admins, pendentes cancelados. */
async function autoDisable(ctx: MutationCtx, webhook: Doc<"webhooks">, health: Doc<"webhookDeliveryHealth">, now: number) {
  const reason = autoDisableReason(health);
  await ctx.db.patch(webhook._id, { isActive: false, autoDisabledAt: now, autoDisabledReason: reason, updatedAt: now });
  await cancelPendingDeliveries(ctx, webhook._id, now, "Webhook desativado automaticamente.");
  await ctx.db.insert("auditLogs", {
    organizationId: webhook.organizationId,
    entityType: "webhook",
    entityId: webhook._id,
    action: "update",
    actorType: "system",
    changes: { before: { isActive: true }, after: { isActive: false } },
    metadata: { name: webhook.name, autoDisabled: true, consecutiveFailures: health.consecutiveFailures },
    description: `Webhook '${webhook.name}' desativado automaticamente: ${reason}`,
    severity: "high",
    createdAt: now,
  });
  for (const m of await adminMembers(ctx, webhook.organizationId)) {
    await createNotification(ctx, {
      organizationId: webhook.organizationId,
      memberId: m._id,
      type: "webhook_auto_disabled",
      copyFor: (locale) => notificationCopy({ type: "webhook_auto_disabled", webhookName: webhook.name, reason }, { locale }),
      data: { webhookId: webhook._id },
    });
  }
}

/**
 * Grava o resultado de um lote: sucesso, nova tentativa com backoff, ou falha
 * definitiva (tentativas esgotadas, HTTP 410 ou `noRetry`: 3xx, prazo
 * estourado, URL/IP recusado). Os contadores vão para
 * `webhookDeliveryHealth` (que o enfileiramento não lê). Não reagenda: quem
 * reagenda é `internalFinishDrain`, no fim do ciclo do worker.
 */
export const internalRecordResults = internalMutation({
  args: { webhookId: v.id("webhooks"), seq: v.number(), results: v.array(resultValidator) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    let successes = 0;
    let failures = 0;
    let lastError: string | undefined;
    let redirectOrigin: string | undefined;
    let sawDirectSuccess = false;
    for (const r of args.results) {
      const d = await ctx.db.get(r.deliveryId);
      // Só o dono do aluguel registra (outro worker pode ter reaproveitado a entrega depois do lease).
      if (!d || d.webhookId !== args.webhookId || d.status !== "pending" || d.attempt !== r.attempt) continue;
      const error = r.error?.slice(0, WEBHOOK_ERROR_MAX_CHARS);
      const base = {
        lastAttemptAt: now,
        durationMs: Math.max(0, Math.round(r.durationMs)),
        httpStatus: r.httpStatus,
        error: r.ok ? undefined : error,
      };
      if (r.ok) {
        successes++;
        if (r.redirectOrigin) redirectOrigin = r.redirectOrigin;
        else sawDirectSuccess = true;
        await ctx.db.patch(d._id, { ...base, status: "succeeded", completedAt: now });
        continue;
      }
      // Receptor lento (n8n/Make que só respondem no fim do fluxo) processa o evento e estoura o
      // prazo: isso não é "endpoint fora do ar" e não pode desativar o webhook do cliente.
      if (r.uncertain) {
        await ctx.db.patch(d._id, { ...base, status: "failed", completedAt: now });
        continue;
      }
      failures++;
      lastError = error;
      const delay = isPermanentFailure(r.httpStatus) || r.noRetry ? null : nextRetryDelayMs(r.attempt);
      if (delay === null) {
        await ctx.db.patch(d._id, { ...base, status: "failed", completedAt: now });
      } else {
        await ctx.db.patch(d._id, { ...base, nextAttemptAt: now + delay });
      }
    }
    if (successes === 0 && failures === 0) return null;

    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook) return null;
    const health = await getOrCreateHealth(ctx, webhook);
    // Ordem dentro do lote é paralela: um sucesso no lote zera a sequência.
    const patch: Partial<Doc<"webhookDeliveryHealth">> =
      successes > 0
        ? { consecutiveFailures: failures, failingSince: failures > 0 ? now : undefined, lastSuccessAt: now }
        : { consecutiveFailures: health.consecutiveFailures + failures, failingSince: health.failingSince ?? now };
    if (failures > 0) Object.assign(patch, { lastFailureAt: now, lastError });
    // Aviso de redirecionamento: grava só quando muda; some quando a URL entrega direto.
    const nextRedirect = redirectOrigin ?? (sawDirectSuccess ? undefined : health.redirectOrigin);
    if (nextRedirect !== health.redirectOrigin) patch.redirectOrigin = nextRedirect;
    await ctx.db.patch(health._id, patch);
    const fresh = (await ctx.db.get(health._id))!;
    if (webhook.isActive && shouldAutoDisable(fresh, now)) {
      await autoDisable(ctx, webhook, fresh, now);
    }
    return null;
  },
});

/** Fim de um ciclo do worker: reagenda para a próxima pendente (ou ocioso). Só o worker vivo. */
export const internalFinishDrain = internalMutation({
  args: { webhookId: v.id("webhooks"), seq: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await getDeliveryState(ctx, args.webhookId);
    if (!state || state.workerSeq !== args.seq) return null;
    await scheduleNextOrIdle(ctx, state, Date.now());
    return null;
  },
});

/**
 * Cancela as entregas pendentes de um webhook desativado/excluído em lotes de
 * 200, reagendando-se enquanto houver (mutation; não passa pela action de envio).
 * Para se o webhook voltou a ficar ativo no meio do caminho.
 */
export const internalCancelPending = internalMutation({
  args: { webhookId: v.id("webhooks"), reason: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const webhook = await ctx.db.get(args.webhookId);
    if (webhook?.isActive) return 0;
    return await cancelPendingDeliveries(ctx, args.webhookId, Date.now(), args.reason);
  },
});

// ---------------------------------------------------------------------------
// Crons: worker morto e retenção
// ---------------------------------------------------------------------------

/**
 * Reagenda o worker de webhooks cujo worker sumiu (action morreu) e ainda têm
 * pendências. O worker antigo, se acordar, vê `workerSeq` novo e sai; as
 * entregas que ele alugou voltam depois do lease, e o registro confere o
 * `attempt` (resultado atrasado do worker morto não sobrescreve o novo).
 */
export const internalSweepStaleWorkers = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    if (cronsDisabled()) return 0;
    const now = Date.now();
    const stale = await ctx.db
      .query("webhookDeliveryState")
      .withIndex("by_worker_run_at", (q) => q.gt("workerRunAt", 0).lt("workerRunAt", now - WEBHOOK_WORKER_STALE_MS))
      .take(100);
    for (const state of stale) {
      await scheduleWorker(ctx, state, now, now);
    }
    return stale.length;
  },
});

const PURGE_BATCH = 400;
/** Reenvio recusado na última hora da retenção (o cron poderia apagar o corpo antes do envio). */
const WEBHOOK_RESEND_MARGIN_MS = 60 * 60_000;

/**
 * Retenção: apaga entregas e corpos com mais de 7 dias, em lotes (se reagenda
 * com cursor enquanto houver). Nunca apaga entrega `pending` nem corpo que ainda
 * tenha entrega `pending` (um reenvio em curso continua tendo o que enviar).
 */
export const internalPurgeOldDeliveries = internalMutation({
  args: {
    deliveriesAfter: v.optional(v.number()),
    payloadsAfter: v.optional(v.number()),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    if (cronsDisabled()) return 0;
    const cutoff = Date.now() - WEBHOOK_DELIVERY_RETENTION_MS;
    let removed = 0;
    const deliveries = await ctx.db
      .query("webhookDeliveries")
      .withIndex("by_creation_time", (q) => q.gt("_creationTime", args.deliveriesAfter ?? 0).lt("_creationTime", cutoff))
      .take(PURGE_BATCH);
    for (const d of deliveries) {
      if (d.status === "pending") continue;
      await ctx.db.delete(d._id);
      removed++;
    }
    const payloads = await ctx.db
      .query("webhookPayloads")
      .withIndex("by_creation_time", (q) => q.gt("_creationTime", args.payloadsAfter ?? 0).lt("_creationTime", cutoff))
      .take(PURGE_BATCH);
    for (const p of payloads) {
      const stillPending = await ctx.db
        .query("webhookDeliveries")
        .withIndex("by_payload_and_status", (q) => q.eq("payloadId", p._id).eq("status", "pending"))
        .first();
      if (stillPending) continue;
      await ctx.db.delete(p._id);
      removed++;
    }
    const moreDeliveries = deliveries.length === PURGE_BATCH;
    const morePayloads = payloads.length === PURGE_BATCH;
    if (moreDeliveries || morePayloads) {
      await ctx.scheduler.runAfter(0, internal.webhookDeliveries.internalPurgeOldDeliveries, {
        deliveriesAfter: moreDeliveries ? deliveries[deliveries.length - 1]._creationTime : cutoff,
        payloadsAfter: morePayloads ? payloads[payloads.length - 1]._creationTime : cutoff,
      });
    }
    return removed;
  },
});

// ---------------------------------------------------------------------------
// Tela: histórico, reenviar, enviar teste
// ---------------------------------------------------------------------------

const deliveryRowValidator = v.object({
  _id: v.id("webhookDeliveries"),
  eventId: v.string(),
  event: v.string(),
  status: v.union(v.literal("pending"), v.literal("succeeded"), v.literal("failed"), v.literal("canceled")),
  attempt: v.number(),
  nextAttemptAt: v.optional(v.number()),
  lastAttemptAt: v.optional(v.number()),
  httpStatus: v.optional(v.number()),
  durationMs: v.optional(v.number()),
  error: v.optional(v.string()),
  isTest: v.boolean(),
  manual: v.boolean(),
  createdAt: v.number(),
});

/** Últimas 50 entregas de um webhook (status, tentativa, duração, erro curto). Sem corpo. */
export const listWebhookDeliveries = query({
  args: { webhookId: v.id("webhooks") },
  returns: v.array(deliveryRowValidator),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook) return [];
    const member = await getActiveMembership(ctx, webhook.organizationId, userId);
    if (!member) return [];
    const perms = resolvePermissions(member.role as Role, (member as { permissions?: never }).permissions ?? undefined);
    if (!hasPermission(perms, "settings", "view")) return [];
    const rows = await ctx.db
      .query("webhookDeliveries")
      .withIndex("by_webhook", (q) => q.eq("webhookId", args.webhookId))
      .order("desc")
      .take(50);
    return rows.map((d) => ({
      _id: d._id,
      eventId: d.eventId,
      event: d.event,
      status: d.status,
      attempt: d.attempt,
      ...(d.status === "pending" ? { nextAttemptAt: d.nextAttemptAt } : {}),
      ...(d.lastAttemptAt !== undefined ? { lastAttemptAt: d.lastAttemptAt } : {}),
      ...(d.httpStatus !== undefined ? { httpStatus: d.httpStatus } : {}),
      ...(d.durationMs !== undefined ? { durationMs: d.durationMs } : {}),
      ...(d.error !== undefined ? { error: d.error } : {}),
      isTest: d.isTest === true,
      manual: d.manual === true,
      createdAt: d.createdAt,
    }));
  },
});

/** Reenvia uma entrega que falhou/foi cancelada: nova entrega com o MESMO id de evento (o receptor deduplica). */
export const retryWebhookDelivery = mutation({
  args: { deliveryId: v.id("webhookDeliveries") },
  returns: v.id("webhookDeliveries"),
  handler: async (ctx, args) => {
    const delivery = await ctx.db.get(args.deliveryId);
    if (!delivery) throw new ConvexError("Entrega não encontrada.");
    const member = await requirePermission(ctx, delivery.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    if (delivery.isTest) throw new ConvexError("Use \"Enviar teste\" para um novo teste.");
    if (delivery.status !== "failed" && delivery.status !== "canceled") {
      throw new ConvexError("Só dá para reenviar uma entrega que falhou ou foi cancelada.");
    }
    const webhook = await ctx.db.get(delivery.webhookId);
    if (!webhook) throw new ConvexError("Webhook não encontrado.");
    if (!webhook.isActive) throw new ConvexError("Ative o webhook antes de reenviar.");
    const now = Date.now();
    const payload = await ctx.db.get(delivery.payloadId);
    if (!payload || now - payload.createdAt >= WEBHOOK_DELIVERY_RETENTION_MS - WEBHOOK_RESEND_MARGIN_MS) {
      throw new ConvexError("O conteúdo desse evento expirou (guardamos por 7 dias) e não dá para reenviar.");
    }
    // O webhook mascara dados pessoais hoje, mas esta entrega guardou o corpo completo: não reenvia sem a máscara.
    if (webhook.redactPii === true && payload.redacted !== true) {
      throw new ConvexError(
        "Este webhook agora mascara dados pessoais, mas esta entrega foi guardada com os dados completos. Por segurança ela não é reenviada; os próximos eventos já saem mascarados."
      );
    }
    const id = await enqueueDelivery(ctx, {
      webhook,
      eventId: delivery.eventId,
      event: delivery.event,
      payloadId: delivery.payloadId,
      now,
      manual: true,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: webhook.organizationId,
      entityType: "webhook",
      entityId: webhook._id,
      action: "update",
      actorId: member._id,
      actorType: "human",
      metadata: { name: webhook.name, resentEvent: delivery.event, eventId: delivery.eventId },
      description: `Reenvio manual do evento ${delivery.event} para o webhook '${webhook.name}'`,
      severity: "low",
      createdAt: now,
    });
    return id;
  },
});

/** Material do "Enviar teste" (quem pode gerir; vale também para webhook desativado). */
export const internalTestMaterial = internalQuery({
  args: { webhookId: v.id("webhooks") },
  returns: v.object({ organizationId: v.id("organizations"), name: v.string(), url: v.string(), material: secretMaterialValidator }),
  handler: async (ctx, args) => {
    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook) throw new ConvexError("Webhook não encontrado.");
    await requirePermission(ctx, webhook.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    return {
      organizationId: webhook.organizationId,
      name: webhook.name,
      url: webhook.url,
      material: secretMaterial(webhook),
    };
  },
});

/** Grava o teste já entregue (sem novas tentativas; não conta para a desativação automática). */
export const internalRecordTest = internalMutation({
  args: {
    webhookId: v.id("webhooks"),
    eventId: v.string(),
    body: v.string(),
    ok: v.boolean(),
    httpStatus: v.optional(v.number()),
    durationMs: v.number(),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook) return null;
    const member = await requirePermission(ctx, webhook.organizationId, "settings", "manage");
    const now = Date.now();
    const payloadId = await ctx.db.insert("webhookPayloads", {
      organizationId: webhook.organizationId,
      eventId: args.eventId,
      event: "webhook.test",
      body: args.body,
      createdAt: now,
    });
    await ctx.db.insert("webhookDeliveries", {
      organizationId: webhook.organizationId,
      webhookId: webhook._id,
      eventId: args.eventId,
      event: "webhook.test",
      payloadId,
      status: args.ok ? "succeeded" : "failed",
      attempt: 1,
      nextAttemptAt: now,
      lastAttemptAt: now,
      httpStatus: args.httpStatus,
      durationMs: Math.max(0, Math.round(args.durationMs)),
      error: args.ok ? undefined : args.error?.slice(0, WEBHOOK_ERROR_MAX_CHARS),
      isTest: true,
      createdAt: now,
      completedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: webhook.organizationId,
      entityType: "webhook",
      entityId: webhook._id,
      action: "update",
      actorId: member._id,
      actorType: "human",
      metadata: { name: webhook.name, test: true, ok: args.ok, httpStatus: args.httpStatus ?? null },
      description: `Teste do webhook '${webhook.name}': ${args.ok ? "entregue" : "falhou"}`,
      severity: "low",
      createdAt: now,
    });
    return null;
  },
});
