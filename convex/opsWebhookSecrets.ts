/**
 * Op: cifra os segredos LEGADOS de webhook (`webhooks.secret`, texto puro) com
 * a mesma `lib/secretCrypto` dos tokens de canal (`secretEncrypted`). A
 * assinatura não muda (mesmo segredo), então o receptor não percebe nada.
 *
 * `dryRun` (padrão true) só conta. Pagina por `cursor`. Nunca imprime segredo
 * (nem parte dele): a saída tem só contagens e ids.
 *
 *   npx convex run opsWebhookSecrets:internalEncryptLegacyWebhookSecrets '{}'
 *   npx convex run opsWebhookSecrets:internalEncryptLegacyWebhookSecrets '{"dryRun":false}'
 *   (repita com "cursor" enquanto isDone = false)
 */
import { v } from "convex/values";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { secretLast4 } from "./lib/secretCrypto";
import { encryptionKeyConfigured, encryptWebhookSecret, SERVER_CONFIG_MESSAGE } from "./lib/webhookSecrets";

const PAGE = 50;

type LegacyPage = {
  legacy: { webhookId: Id<"webhooks">; secret: string }[];
  scanned: number;
  isDone: boolean;
  continueCursor: string;
};
type EncryptReport = {
  dryRun: boolean;
  scanned: number;
  legacy: number;
  encrypted: number;
  skipped: number;
  legacyWebhookIds: Id<"webhooks">[];
  isDone: boolean;
  continueCursor: string;
  error?: string;
};

export const internalLegacySecretPage = internalQuery({
  args: { cursor: v.union(v.string(), v.null()) },
  returns: v.object({
    legacy: v.array(v.object({ webhookId: v.id("webhooks"), secret: v.string() })),
    scanned: v.number(),
    isDone: v.boolean(),
    continueCursor: v.string(),
  }),
  handler: async (ctx, args) => {
    const page = await ctx.db.query("webhooks").paginate({ cursor: args.cursor, numItems: PAGE });
    const legacy = page.page
      .filter((w) => !w.secretEncrypted && typeof w.secret === "string" && w.secret.length > 0)
      .map((w) => ({ webhookId: w._id, secret: w.secret as string }));
    return { legacy, scanned: page.page.length, isDone: page.isDone, continueCursor: page.continueCursor };
  },
});

export const internalStoreEncryptedSecret = internalMutation({
  args: { webhookId: v.id("webhooks"), secretEncrypted: v.string(), expectedLast4: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const w = await ctx.db.get(args.webhookId);
    // Só se ainda é o mesmo segredo legado (uma rotação no meio do caminho vence).
    if (!w || w.secretEncrypted || !w.secret || secretLast4(w.secret) !== args.expectedLast4) return false;
    await ctx.db.patch(w._id, {
      secret: undefined,
      secretEncrypted: args.secretEncrypted,
      secretLast4: args.expectedLast4,
      updatedAt: Date.now(),
    });
    await ctx.db.insert("auditLogs", {
      organizationId: w.organizationId,
      entityType: "webhook",
      entityId: w._id,
      action: "update",
      actorType: "system",
      metadata: { name: w.name, secretEncryptedAtRest: true },
      description: `Segredo do webhook '${w.name}' passou a ser guardado cifrado`,
      severity: "low",
      createdAt: Date.now(),
    });
    return true;
  },
});

export const internalEncryptLegacyWebhookSecrets = internalAction({
  args: {
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({
    dryRun: v.boolean(),
    scanned: v.number(),
    legacy: v.number(),
    encrypted: v.number(),
    skipped: v.number(),
    legacyWebhookIds: v.array(v.id("webhooks")),
    isDone: v.boolean(),
    continueCursor: v.string(),
    error: v.optional(v.string()),
  }),
  handler: async (ctx, args): Promise<EncryptReport> => {
    const dryRun = args.dryRun ?? true;
    const page: LegacyPage = await ctx.runQuery(internal.opsWebhookSecrets.internalLegacySecretPage, {
      cursor: args.cursor ?? null,
    });
    const base = {
      dryRun,
      scanned: page.scanned,
      legacy: page.legacy.length,
      legacyWebhookIds: page.legacy.map((l) => l.webhookId),
      isDone: page.isDone,
      continueCursor: page.continueCursor,
    };
    if (dryRun || page.legacy.length === 0) return { ...base, encrypted: 0, skipped: 0 };
    if (!encryptionKeyConfigured()) {
      console.error("[opsWebhookSecrets] CHANNEL_ENCRYPTION_KEY não configurada: nada foi cifrado.");
      return { ...base, encrypted: 0, skipped: page.legacy.length, error: SERVER_CONFIG_MESSAGE };
    }
    let encrypted = 0;
    let skipped = 0;
    for (const l of page.legacy) {
      const ok: boolean = await ctx.runMutation(internal.opsWebhookSecrets.internalStoreEncryptedSecret, {
        webhookId: l.webhookId as Id<"webhooks">,
        secretEncrypted: await encryptWebhookSecret(l.secret),
        expectedLast4: secretLast4(l.secret),
      });
      if (ok) encrypted++;
      else skipped++;
    }
    return { ...base, encrypted, skipped };
  },
});
