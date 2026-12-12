/**
 * Webhooks de saída: cadastro, segredo e permissão.
 *
 * - Ler (`getWebhooks`): `settings:view`. Quem não pode recebe `[]` (a tela não
 *   quebra). O segredo NUNCA sai numa listagem: só `secretLast4`. A URL completa
 *   (o caminho pode carregar token do receptor) só para `settings:manage`; quem
 *   só vê recebe a `origin`.
 * - Gerir (criar, editar, excluir, rotacionar, revelar, reenviar, testar):
 *   `settings:manage` + conta com e-mail (`requireAccountWithEmail`).
 * - Segredo: gerado no SERVIDOR (32 bytes do CSPRNG, `whsec_…`), guardado
 *   cifrado (`secretEncrypted`, mesma `lib/secretCrypto` dos tokens de canal).
 *   Aparece uma vez na criação/rotação e depois só por "Revelar" (auditado).
 *   Segredo legado em texto (`secret`) continua valendo.
 * - URL: `lib/webhookDelivery.validateWebhookUrl` (https, destino público).
 *
 * A entrega (fila, tentativas, assinatura) mora em `webhookDeliveries.ts` /
 * `webhookDeliveryNode.ts`.
 */
import { v, ConvexError } from "convex/values";
import { action, internalMutation, internalQuery, mutation, query, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { getAuthUserId } from "@convex-dev/auth/server";
import { buildAuditDescription } from "./lib/auditDescription";
import { getActiveMembership, requireAccountWithEmail, requirePermission } from "./lib/auth";
import { hasPermission, resolvePermissions, type Role } from "./lib/permissions";
import { assertPlanWritable } from "./lib/readOnly";
import { secretLast4 } from "./lib/secretCrypto";
import { decryptWebhookSecret, encryptWebhookSecret } from "./lib/webhookSecrets";
import {
  generateWebhookSecret,
  isInsecureWebhookUrl,
  urlOrigin,
  validateWebhookUrl,
  WEBHOOK_MIN_CLIENT_SECRET_CHARS,
  WEBHOOK_SECRET_GRACE_MS,
} from "./lib/webhookDelivery";
import { cancelPendingDeliveries, getDeliveryHealth, getDeliveryState } from "./lib/webhookQueue";
import { checkSubscriptionEvents, subscriptionErrorMessage } from "./lib/webhookEvents";

/**
 * Nomes de evento da inscrição contra o catálogo (`lib/webhookEvents.ts`). Nome NOVO desconhecido = recusa com
 * sugestão; nome desconhecido que a inscrição já tinha continua (inscrição antiga não quebra; a tela sinaliza).
 */
function assertSubscribableEvents(events: string[], previous: string[] = []): void {
  const check = checkSubscriptionEvents(events, previous);
  if (!check.ok) throw new ConvexError(subscriptionErrorMessage(check.unknown));
}

const webhookViewValidator = v.object({
  _id: v.id("webhooks"),
  _creationTime: v.number(),
  name: v.string(),
  /** URL completa para quem gere; só a `origin` para quem só vê (`urlIsOrigin`). */
  url: v.string(),
  urlIsOrigin: v.boolean(),
  events: v.array(v.string()),
  isActive: v.boolean(),
  /** A URL redireciona (307/308) para esta origin: aviso "atualize a URL". */
  redirectOrigin: v.optional(v.string()),
  /** `http://` legado: entrega, mas sem criptografia no caminho. */
  insecure: v.boolean(),
  secretLast4: v.optional(v.string()),
  secretRotatedAt: v.optional(v.number()),
  previousSecretExpiresAt: v.optional(v.number()),
  autoDisabledAt: v.optional(v.number()),
  autoDisabledReason: v.optional(v.string()),
  lastTriggered: v.optional(v.number()),
  lastSuccessAt: v.optional(v.number()),
  lastFailureAt: v.optional(v.number()),
  lastError: v.optional(v.string()),
  consecutiveFailures: v.number(),
  createdAt: v.number(),
  /** "Mascarar dados pessoais" (`redactPii`): ausente nos webhooks antigos = dado completo. */
  redactPii: v.boolean(),
});

function cleanName(name: string): string {
  const n = name.trim();
  if (!n) throw new ConvexError("Dê um nome ao webhook.");
  return n.slice(0, 120);
}

function assertUrl(raw: string, opts: { allowLegacyHttp?: boolean } = {}): string {
  const check = validateWebhookUrl(raw, opts);
  if (!check.ok) throw new ConvexError(check.message);
  return check.url;
}

/** Gerir webhook: `settings:manage` + conta com e-mail. */
async function requireManage(ctx: MutationCtx, organizationId: Id<"organizations">) {
  const member = await requirePermission(ctx, organizationId, "settings", "manage");
  await requireAccountWithEmail(ctx);
  return member;
}

// ---------------------------------------------------------------------------
// Leitura
// ---------------------------------------------------------------------------

/** Lista da org (sem segredo). Sem `settings:view` = `[]`, nunca lança. */
export const getWebhooks = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(webhookViewValidator),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const member = await getActiveMembership(ctx, args.organizationId, userId);
    if (!member) return [];
    const perms = resolvePermissions(member.role as Role, (member as { permissions?: never }).permissions ?? undefined);
    if (!hasPermission(perms, "settings", "view")) return [];
    const canManage = hasPermission(perms, "settings", "manage");
    const rows = await ctx.db
      .query("webhooks")
      .withIndex("by_organization", (q) => q.eq("organizationId", args.organizationId))
      .take(100);
    const out = [];
    for (const w of rows) {
      const health = await ctx.db
        .query("webhookDeliveryHealth")
        .withIndex("by_webhook", (q) => q.eq("webhookId", w._id))
        .unique();
      const lastTriggered = Math.max(w.lastTriggered ?? 0, health?.lastSuccessAt ?? 0) || undefined;
      const last4 = w.secretLast4 ?? (w.secret ? secretLast4(w.secret) : undefined);
      out.push({
        _id: w._id,
        _creationTime: w._creationTime,
        name: w.name,
        url: canManage ? w.url : urlOrigin(w.url),
        urlIsOrigin: !canManage,
        events: w.events,
        isActive: w.isActive,
        ...(health?.redirectOrigin ? { redirectOrigin: health.redirectOrigin } : {}),
        insecure: isInsecureWebhookUrl(w.url),
        ...(last4 ? { secretLast4: last4 } : {}),
        ...(w.secretRotatedAt !== undefined ? { secretRotatedAt: w.secretRotatedAt } : {}),
        ...(w.previousSecretExpiresAt !== undefined ? { previousSecretExpiresAt: w.previousSecretExpiresAt } : {}),
        ...(w.autoDisabledAt !== undefined ? { autoDisabledAt: w.autoDisabledAt } : {}),
        ...(w.autoDisabledReason !== undefined ? { autoDisabledReason: w.autoDisabledReason } : {}),
        ...(lastTriggered !== undefined ? { lastTriggered } : {}),
        ...(health?.lastSuccessAt !== undefined ? { lastSuccessAt: health.lastSuccessAt } : {}),
        ...(health?.lastFailureAt !== undefined ? { lastFailureAt: health.lastFailureAt } : {}),
        ...(health?.lastError !== undefined ? { lastError: health.lastError } : {}),
        consecutiveFailures: health?.consecutiveFailures ?? 0,
        createdAt: w.createdAt,
        redactPii: w.redactPii === true,
      });
    }
    return out;
  },
});

// ---------------------------------------------------------------------------
// Criação
// ---------------------------------------------------------------------------

async function insertWebhook(
  ctx: MutationCtx,
  member: Doc<"teamMembers">,
  args: {
    organizationId: Id<"organizations">;
    name: string;
    url: string;
    events: string[];
    secret?: string;
    secretEncrypted?: string;
    secretLast4: string;
    /** Ausente = `true`: webhook novo nasce com "Mascarar dados pessoais" ligado. */
    redactPii?: boolean;
  }
): Promise<Id<"webhooks">> {
  await assertPlanWritable(ctx, args.organizationId, "criar webhooks");
  // Catálogo único (`lib/webhookEvents.ts`): nome desconhecido ou reservado (`webhook.test`) = recusa com sugestão.
  assertSubscribableEvents(args.events);
  const name = cleanName(args.name);
  const url = assertUrl(args.url);
  const now = Date.now();
  const webhookId = await ctx.db.insert("webhooks", {
    organizationId: args.organizationId,
    name,
    url,
    events: args.events,
    ...(args.secretEncrypted ? { secretEncrypted: args.secretEncrypted } : { secret: args.secret }),
    secretLast4: args.secretLast4,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    redactPii: args.redactPii ?? true,
  });
  const metadata = { name, url, events: args.events, redactPii: args.redactPii ?? true };
  await ctx.db.insert("auditLogs", {
    organizationId: args.organizationId,
    entityType: "webhook",
    entityId: webhookId,
    action: "create",
    actorId: member._id,
    actorType: "human",
    metadata,
    description: buildAuditDescription({ action: "create", entityType: "webhook", metadata }),
    severity: "high",
    createdAt: now,
  });
  return webhookId;
}

/**
 * LEGADO (app aberto antes desta versão): o segredo vinha do navegador. Agora só
 * aceita segredo forte (≥ 32 caracteres); o app novo usa `createWebhookWithSecret`.
 */
export const createWebhook = mutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    url: v.string(),
    events: v.array(v.string()),
    secret: v.string(),
    // Mascara telefone/e-mail nos eventos que os carregam. Ausente = true (webhook novo nasce mascarado).
    redactPii: v.optional(v.boolean()),
  },
  returns: v.id("webhooks"),
  handler: async (ctx, args) => {
    const member = await requireManage(ctx, args.organizationId);
    await assertPlanWritable(ctx, args.organizationId, "criar webhooks");
    assertSubscribableEvents(args.events);
    const secret = args.secret.trim();
    if (secret.length < WEBHOOK_MIN_CLIENT_SECRET_CHARS) {
      throw new ConvexError("Atualize a página: o segredo do webhook agora é gerado pelo servidor.");
    }
    return await insertWebhook(ctx, member, { ...args, secret, secretLast4: secretLast4(secret) });
  },
});

/** Checagem de permissão para as actions (antes de gerar/decifrar qualquer segredo). */
export const internalAssertCanManage = internalQuery({
  args: { organizationId: v.id("organizations") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requirePermission(ctx, args.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    return null;
  },
});

export const internalInsertWebhook = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    url: v.string(),
    events: v.array(v.string()),
    secretEncrypted: v.string(),
    secretLast4: v.string(),
    redactPii: v.optional(v.boolean()),
  },
  returns: v.id("webhooks"),
  handler: async (ctx, args) => {
    const member = await requireManage(ctx, args.organizationId);
    return await insertWebhook(ctx, member, args);
  },
});

/** Cria o webhook com segredo gerado no servidor. Devolve o segredo UMA vez. */
export const createWebhookWithSecret = action({
  args: {
    organizationId: v.id("organizations"),
    name: v.string(),
    url: v.string(),
    events: v.array(v.string()),
    // "Mascarar dados pessoais (telefone, e-mail, textos)". Ausente = true.
    redactPii: v.optional(v.boolean()),
  },
  returns: v.object({ webhookId: v.id("webhooks"), secret: v.string() }),
  handler: async (ctx, args): Promise<{ webhookId: Id<"webhooks">; secret: string }> => {
    await ctx.runQuery(internal.webhooks.internalAssertCanManage, { organizationId: args.organizationId });
    // Valida antes de cifrar (a mutation valida de novo).
    assertUrl(args.url);
    cleanName(args.name);
    assertSubscribableEvents(args.events);
    const secret = generateWebhookSecret();
    const webhookId: Id<"webhooks"> = await ctx.runMutation(internal.webhooks.internalInsertWebhook, {
      ...args,
      secretEncrypted: await encryptWebhookSecret(secret),
      secretLast4: secretLast4(secret),
    });
    return { webhookId, secret };
  },
});

// ---------------------------------------------------------------------------
// Edição / exclusão
// ---------------------------------------------------------------------------

export const updateWebhook = mutation({
  args: {
    webhookId: v.id("webhooks"),
    name: v.optional(v.string()),
    url: v.optional(v.string()),
    events: v.optional(v.array(v.string())),
    isActive: v.optional(v.boolean()),
    redactPii: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook) throw new ConvexError("Webhook não encontrado.");
    const member = await requireManage(ctx, webhook.organizationId);

    const now = Date.now();
    const changes: Record<string, unknown> = {};
    const before: Record<string, unknown> = {};

    if (args.name !== undefined) {
      const name = cleanName(args.name);
      if (name !== webhook.name) {
        changes.name = name;
        before.name = webhook.name;
      }
    }
    if (args.url !== undefined && args.url.trim() !== webhook.url) {
      // URL nova: https obrigatório e destino público.
      changes.url = assertUrl(args.url);
      before.url = webhook.url;
    }
    if (args.events !== undefined) {
      assertSubscribableEvents(args.events, webhook.events);
      changes.events = args.events;
      before.events = webhook.events;
    }
    if (args.redactPii !== undefined && args.redactPii !== (webhook.redactPii === true)) {
      changes.redactPii = args.redactPii;
      before.redactPii = webhook.redactPii === true;
    }
    const reactivating = args.isActive === true && !webhook.isActive;
    if (args.isActive !== undefined && args.isActive !== webhook.isActive) {
      changes.isActive = args.isActive;
      before.isActive = webhook.isActive;
    }

    if (Object.keys(changes).length === 0) return null;

    await ctx.db.patch(args.webhookId, {
      ...changes,
      updatedAt: now,
      // Reativar (manual) limpa o selo de desativação automática.
      ...(reactivating ? { autoDisabledAt: undefined, autoDisabledReason: undefined } : {}),
    });
    const health = reactivating || "url" in changes ? await getDeliveryHealth(ctx, webhook._id) : null;
    if (health) {
      await ctx.db.patch(health._id, {
        ...(reactivating ? { consecutiveFailures: 0, failingSince: undefined } : {}),
        // URL nova: o aviso de redirecionamento era da antiga.
        ...("url" in changes ? { redirectOrigin: undefined } : {}),
      });
    }
    if (args.isActive === false && webhook.isActive) {
      await cancelPendingDeliveries(ctx, webhook._id, now, "Webhook desativado.");
    }

    const sensitive = "url" in changes || "isActive" in changes;
    await ctx.db.insert("auditLogs", {
      organizationId: webhook.organizationId,
      entityType: "webhook",
      entityId: args.webhookId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: { before, after: changes },
      description: buildAuditDescription({ action: "update", entityType: "webhook", changes: { before, after: changes } }),
      severity: sensitive ? "high" : "medium",
      createdAt: now,
    });

    return null;
  },
});

export const deleteWebhook = mutation({
  args: { webhookId: v.id("webhooks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook) throw new ConvexError("Webhook não encontrado.");
    const member = await requireManage(ctx, webhook.organizationId);

    const now = Date.now();
    await ctx.db.insert("auditLogs", {
      organizationId: webhook.organizationId,
      entityType: "webhook",
      entityId: args.webhookId,
      action: "delete",
      actorId: member._id,
      actorType: "human",
      metadata: { name: webhook.name, url: webhook.url },
      description: buildAuditDescription({ action: "delete", entityType: "webhook", metadata: { name: webhook.name, url: webhook.url } }),
      severity: "high",
      createdAt: now,
    });

    await cancelPendingDeliveries(ctx, webhook._id, now, "Webhook excluído.");
    const state = await getDeliveryState(ctx, webhook._id);
    if (state) {
      if (state.workerJobId && state.workerRunAt !== undefined && state.workerRunAt > now) {
        const job = await ctx.db.system.get(state.workerJobId);
        if (job && job.state.kind === "pending") await ctx.scheduler.cancel(state.workerJobId);
      }
      await ctx.db.delete(state._id);
    }
    const health = await getDeliveryHealth(ctx, webhook._id);
    if (health) await ctx.db.delete(health._id);
    await ctx.db.delete(args.webhookId);
    return null;
  },
});

// ---------------------------------------------------------------------------
// Segredo: gerar novo (rotação) e revelar
// ---------------------------------------------------------------------------

/** Material do segredo para as actions de rotação/revelação (com a mesma permissão de gerir). */
export const internalSecretMaterial = internalQuery({
  args: { webhookId: v.id("webhooks") },
  returns: v.object({
    organizationId: v.id("organizations"),
    secret: v.optional(v.string()),
    secretEncrypted: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook) throw new ConvexError("Webhook não encontrado.");
    await requirePermission(ctx, webhook.organizationId, "settings", "manage");
    await requireAccountWithEmail(ctx);
    return {
      organizationId: webhook.organizationId,
      ...(webhook.secret !== undefined ? { secret: webhook.secret } : {}),
      ...(webhook.secretEncrypted !== undefined ? { secretEncrypted: webhook.secretEncrypted } : {}),
    };
  },
});

export const internalApplyRotation = internalMutation({
  args: {
    webhookId: v.id("webhooks"),
    secretEncrypted: v.string(),
    secretLast4: v.string(),
    previousSecretEncrypted: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook) throw new ConvexError("Webhook não encontrado.");
    const member = await requireManage(ctx, webhook.organizationId);
    const now = Date.now();
    await ctx.db.patch(webhook._id, {
      secret: undefined,
      secretEncrypted: args.secretEncrypted,
      secretLast4: args.secretLast4,
      secretRotatedAt: now,
      previousSecretEncrypted: args.previousSecretEncrypted,
      previousSecretExpiresAt: args.previousSecretEncrypted ? now + WEBHOOK_SECRET_GRACE_MS : undefined,
      updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: webhook.organizationId,
      entityType: "webhook",
      entityId: webhook._id,
      action: "update",
      actorId: member._id,
      actorType: "human",
      metadata: { name: webhook.name, secretRotated: true },
      description: `Novo segredo gerado para o webhook '${webhook.name}' (o anterior assina junto por 24 h)`,
      severity: "high",
      createdAt: now,
    });
    return null;
  },
});

/**
 * Gera um segredo novo. Por 24 h o anterior continua assinando em paralelo
 * (`X-HNBCRM-Signature: v1=<novo>,v1=<anterior>`), para trocar no receptor sem
 * perder evento. O cabeçalho legado `X-Webhook-Signature` passa a usar o novo
 * na hora (só tem uma assinatura).
 */
export const rotateWebhookSecret = action({
  args: { webhookId: v.id("webhooks") },
  returns: v.object({ secret: v.string() }),
  handler: async (ctx, args): Promise<{ secret: string }> => {
    const current = await ctx.runQuery(internal.webhooks.internalSecretMaterial, args);
    const previousPlain = current.secretEncrypted ? null : (current.secret ?? null);
    const previousSecretEncrypted =
      current.secretEncrypted ?? (previousPlain ? await encryptWebhookSecret(previousPlain) : undefined);
    const secret = generateWebhookSecret();
    await ctx.runMutation(internal.webhooks.internalApplyRotation, {
      webhookId: args.webhookId,
      secretEncrypted: await encryptWebhookSecret(secret),
      secretLast4: secretLast4(secret),
      ...(previousSecretEncrypted ? { previousSecretEncrypted } : {}),
    });
    return { secret };
  },
});

export const internalAuditReveal = internalMutation({
  args: { webhookId: v.id("webhooks") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const webhook = await ctx.db.get(args.webhookId);
    if (!webhook) return null;
    const member = await requireManage(ctx, webhook.organizationId);
    await ctx.db.insert("auditLogs", {
      organizationId: webhook.organizationId,
      entityType: "webhook",
      entityId: webhook._id,
      action: "update",
      actorId: member._id,
      actorType: "human",
      metadata: { name: webhook.name, secretRevealed: true },
      description: `Segredo do webhook '${webhook.name}' exibido`,
      severity: "high",
      createdAt: Date.now(),
    });
    return null;
  },
});

/** Mostra o segredo atual a quem pode gerir (ação explícita, auditada). */
export const revealWebhookSecret = action({
  args: { webhookId: v.id("webhooks") },
  returns: v.object({ secret: v.string() }),
  handler: async (ctx, args): Promise<{ secret: string }> => {
    const current = await ctx.runQuery(internal.webhooks.internalSecretMaterial, args);
    const secret = current.secretEncrypted ? await decryptWebhookSecret(current.secretEncrypted) : (current.secret ?? "");
    await ctx.runMutation(internal.webhooks.internalAuditReveal, args);
    return { secret };
  },
});
