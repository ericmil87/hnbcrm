/**
 * Ops de Contatos fora do CRM (`dryRun` padrão TRUE). Saída só com ids, contagens e "••• 1234".
 *
 *   npx convex run opsIgnoredChats:internalListIgnoredCounts '{"organizationId":"<org>"}'
 *   npx convex run opsIgnoredChats:internalListIgnoredCounts '{"organizationId":"<org>","dryRun":false}'   # corrige drift
 *   npx convex run opsIgnoredChats:internalUnignoreAllForChannel '{"channelConfigId":"<id>"}'
 *   npx convex run opsIgnoredChats:internalUnignoreAllForChannel '{"channelConfigId":"<id>","dryRun":false}'
 */
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { channelLabel, maskPhoneLast4 } from "./lib/ignoredChats";

/** Linhas contadas por número (acima disso o drift não é corrigido: rode por número). */
const COUNT_CAP = 1000;
const CHANNELS_PAGE = 50;
const DEFAULT_PAGE = 150;
const MAX_PAGE = 200;

async function countRows(
  ctx: { db: import("./_generated/server").QueryCtx["db"] },
  channelConfigId: Id<"channelConfigs">,
): Promise<number> {
  const rows = await ctx.db
    .query("ignoredChats")
    .withIndex("by_channel_config_and_phone", (q) => q.eq("channelConfigId", channelConfigId))
    .take(COUNT_CAP + 1);
  return rows.length;
}

/**
 * `ignoredCount` gravado × linhas reais, por número. Com `organizationId`: os números da org (até 100);
 * sem: a tabela de números inteira, por cursor. `dryRun:false` corrige o drift (≤ 1000 linhas) com UMA
 * auditoria por org corrigida.
 */
export const internalListIgnoredCounts = internalMutation({
  args: {
    organizationId: v.optional(v.id("organizations")),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.object({
    dryRun: v.boolean(),
    channels: v.array(
      v.object({
        channelConfigId: v.id("channelConfigs"),
        organizationId: v.id("organizations"),
        stored: v.number(),
        actual: v.number(),
        drift: v.boolean(),
      }),
    ),
    fixed: v.number(),
    isDone: v.boolean(),
    continueCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    let configs: Doc<"channelConfigs">[];
    let isDone = true;
    let continueCursor: string | null = null;
    if (args.organizationId) {
      const organizationId = args.organizationId;
      configs = await ctx.db
        .query("channelConfigs")
        .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
        .take(100);
    } else {
      const page = await ctx.db.query("channelConfigs").paginate({ cursor: args.cursor ?? null, numItems: CHANNELS_PAGE });
      configs = page.page;
      isDone = page.isDone;
      continueCursor = page.isDone ? null : page.continueCursor;
    }
    const channels = [];
    const fixedOrgs = new Map<Id<"organizations">, number>();
    let fixed = 0;
    for (const c of configs) {
      // WhatsApp e Meta (Instagram/Messenger): ambos guardam `ignoredCount`; os outros canais nunca.
      if (c.channel !== "whatsapp" && c.channel !== "instagram" && c.channel !== "messenger") continue;
      const stored = c.ignoredCount ?? 0;
      const actual = await countRows(ctx, c._id);
      if (stored === 0 && actual === 0) continue;
      const drift = stored !== actual;
      channels.push({ channelConfigId: c._id, organizationId: c.organizationId, stored, actual, drift });
      if (drift && !dryRun && actual <= COUNT_CAP) {
        await ctx.db.patch(c._id, { ignoredCount: actual, updatedAt: Date.now() });
        fixed++;
        fixedOrgs.set(c.organizationId, (fixedOrgs.get(c.organizationId) ?? 0) + 1);
      }
    }
    for (const [organizationId, n] of fixedOrgs) {
      await ctx.db.insert("auditLogs", {
        organizationId,
        entityType: "organization",
        entityId: organizationId,
        action: "update",
        actorType: "system",
        metadata: { via: "private_contacts", op: "recount", channelsFixed: n },
        description: "Corrigiu a contagem de Contatos fora do CRM (ops)",
        severity: "medium",
        createdAt: Date.now(),
      });
    }
    return { dryRun, channels, fixed, isDone, continueCursor };
  },
});

/**
 * Devolve ao CRM TODOS os contatos de um número (ex.: o número passou a ser da empresa). A entrada reabre;
 * nada volta. Real: apaga uma página, re-agenda até acabar e zera `ignoredCount`; auditoria `high` no
 * início e no fim (nunca por linha). `cursor` só marca a continuação (o índice recomeça do início).
 */
export const internalUnignoreAllForChannel = internalMutation({
  args: {
    channelConfigId: v.id("channelConfigs"),
    dryRun: v.optional(v.boolean()),
    cursor: v.optional(v.string()),
    pageSize: v.optional(v.number()),
  },
  returns: v.object({
    dryRun: v.boolean(),
    rows: v.number(),
    deleted: v.number(),
    done: v.boolean(),
    last4Sample: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    const dryRun = args.dryRun !== false;
    const channel = await ctx.db.get(args.channelConfigId);
    if (!channel) return { dryRun, rows: 0, deleted: 0, done: true, last4Sample: [] };
    const pageSize = Math.max(1, Math.min(MAX_PAGE, Math.floor(args.pageSize ?? DEFAULT_PAGE)));
    if (dryRun) {
      const rows = await ctx.db
        .query("ignoredChats")
        .withIndex("by_channel_config_and_phone", (q) => q.eq("channelConfigId", channel._id))
        .take(COUNT_CAP + 1);
      return { dryRun, rows: rows.length, deleted: 0, done: false, last4Sample: rows.slice(0, 10).map((r) => maskPhoneLast4(r.phone)) };
    }
    const now = Date.now();
    const label = channelLabel(channel);
    if (args.cursor === undefined) {
      await ctx.db.insert("auditLogs", {
        organizationId: channel.organizationId,
        entityType: "channelConfig",
        entityId: channel._id,
        action: "update",
        actorType: "system",
        metadata: { via: "private_contacts", op: "unignore_all_start", channelLabel: label, stored: channel.ignoredCount ?? 0 },
        description: `Começou a devolver ao CRM todos os contatos fora do CRM de ${label} (ops)`,
        severity: "high",
        createdAt: now,
      });
    }
    const page = await ctx.db
      .query("ignoredChats")
      .withIndex("by_channel_config_and_phone", (q) => q.eq("channelConfigId", channel._id))
      .take(pageSize + 1);
    const batch = page.slice(0, pageSize);
    for (const row of batch) await ctx.db.delete(row._id);
    const more = page.length > pageSize;
    if (more) {
      await ctx.db.patch(channel._id, { ignoredCount: Math.max(0, (channel.ignoredCount ?? 0) - batch.length), updatedAt: now });
      await ctx.scheduler.runAfter(0, internal.opsIgnoredChats.internalUnignoreAllForChannel, {
        channelConfigId: channel._id,
        dryRun: false,
        cursor: "continue",
        pageSize,
      });
    } else {
      await ctx.db.patch(channel._id, { ignoredCount: 0, updatedAt: now });
      await ctx.db.insert("auditLogs", {
        organizationId: channel.organizationId,
        entityType: "channelConfig",
        entityId: channel._id,
        action: "update",
        actorType: "system",
        metadata: { via: "private_contacts", op: "unignore_all_finish", channelLabel: label },
        description: `Devolveu ao CRM todos os contatos fora do CRM de ${label} (ops)`,
        severity: "high",
        createdAt: now,
      });
    }
    return { dryRun, rows: page.length, deleted: batch.length, done: !more, last4Sample: [] };
  },
});
