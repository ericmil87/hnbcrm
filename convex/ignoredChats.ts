/**
 * Contatos fora do CRM — leituras públicas e política da org (módulo opcional `privateContacts`).
 *
 * As regras puras estão em `lib/ignoredChats.ts`; marcar/voltar/limpar ficam em outro módulo. Aqui:
 *  - `listMyIgnoredChats`: a lista PESSOAL (números de que sou responsável + o que eu mesmo marquei).
 *    Admin/gerente não ganham linhas só por serem admin.
 *  - `getIgnoredSummary`: o que admin/gerente enxerga (quantidade; 4 últimos dígitos só se a política deixa).
 *    Nunca telefone inteiro nem nome do contato.
 *  - `getPrivateContactsPolicy` / `setPrivateContactsPolicy`: política (`settings.privateContacts`).
 */
import { v, ConvexError } from "convex/values";
import { query, mutation } from "./_generated/server";
import { requireAccountWithEmail, requireAuth, requirePermission } from "./lib/auth";
import { seesWholeOrg } from "./lib/memberScope";
import { privateContactsEnabled, policyOf, maskPhoneLast4, type PrivateContactsPolicy } from "./lib/ignoredChats";
import type { Doc } from "./_generated/dataModel";

/** Números lidos por org (mesmo teto do inbox, `channelConfigs.listChannelAccounts`). */
const CHANNEL_CAP = 100;
/** Linhas lidas por número. Acima disso a lista pessoal e os 4 últimos dígitos ficam parciais (a contagem segue exata). */
const ROWS_PER_CHANNEL_CAP = 200;

const whoCanValidator = v.union(v.literal("owner"), v.literal("anyAgent"), v.literal("managers"));
const adminSeesValidator = v.union(v.literal("countAndLast4"), v.literal("countOnly"));
const policyReturn = v.object({ whoCan: whoCanValidator, adminSees: adminSeesValidator });

/** Rótulo do número conectado: o apelido, ou "WhatsApp ····1234". Nunca o telefone inteiro. */
function channelLabel(c: Doc<"channelConfigs">): string {
  const name = c.displayName?.trim();
  if (name) return name;
  const digits = (c.displayPhoneNumber ?? c.bridgePhone ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `WhatsApp ····${digits.slice(-4)}` : "WhatsApp";
}

async function loadChannelsWithIgnored(
  ctx: { db: import("./_generated/server").QueryCtx["db"] },
  organizationId: Doc<"organizations">["_id"],
): Promise<Doc<"channelConfigs">[]> {
  const configs = await ctx.db
    .query("channelConfigs")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .take(CHANNEL_CAP);
  // `ignoredCount` ausente/0 = nada a ler naquele número.
  return configs.filter((c) => (c.ignoredCount ?? 0) > 0);
}

export const listMyIgnoredChats = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      channelConfigId: v.id("channelConfigs"),
      label: v.string(),
      isOwner: v.boolean(),
      rows: v.array(v.object({ _id: v.id("ignoredChats"), phone: v.string(), setAt: v.number() })),
    }),
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    const org = await ctx.db.get(args.organizationId);
    if (!privateContactsEnabled(org)) return [];
    const out = [];
    for (const c of await loadChannelsWithIgnored(ctx, args.organizationId)) {
      const isOwner = c.ownerMemberIds?.includes(member._id) === true;
      const all = await ctx.db
        .query("ignoredChats")
        .withIndex("by_organization_and_channel_config", (q) =>
          q.eq("organizationId", args.organizationId).eq("channelConfigId", c._id),
        )
        .take(ROWS_PER_CHANNEL_CAP);
      const rows = all
        .filter((r) => isOwner || r.setBy === member._id)
        .map((r) => ({ _id: r._id, phone: r.phone, setAt: r.setAt }));
      if (rows.length === 0) continue;
      out.push({ channelConfigId: c._id, label: channelLabel(c), isOwner, rows });
    }
    return out;
  },
});

export const getIgnoredSummary = query({
  args: { organizationId: v.id("organizations") },
  returns: v.array(
    v.object({
      channelConfigId: v.id("channelConfigs"),
      label: v.string(),
      ownerNames: v.array(v.string()),
      count: v.number(),
      /** "••• 4321"; vazio quando a política é `countOnly`. */
      last4: v.array(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    if (member.type !== "human" || !seesWholeOrg(member)) throw new Error("Permissão insuficiente");
    const org = await ctx.db.get(args.organizationId);
    if (!privateContactsEnabled(org)) return [];
    const policy = policyOf(org);
    const out = [];
    for (const c of await loadChannelsWithIgnored(ctx, args.organizationId)) {
      const ownerNames: string[] = [];
      for (const id of c.ownerMemberIds ?? []) {
        const owner = await ctx.db.get(id);
        if (owner && owner.organizationId === args.organizationId) ownerNames.push(owner.name);
      }
      let last4: string[] = [];
      if (policy.adminSees === "countAndLast4") {
        const rows = await ctx.db
          .query("ignoredChats")
          .withIndex("by_organization_and_channel_config", (q) =>
            q.eq("organizationId", args.organizationId).eq("channelConfigId", c._id),
          )
          .take(ROWS_PER_CHANNEL_CAP);
        last4 = rows.map((r) => maskPhoneLast4(r.phone));
      }
      out.push({
        channelConfigId: c._id,
        label: channelLabel(c),
        ownerNames,
        count: c.ignoredCount ?? 0,
        last4,
      });
    }
    return out;
  },
});

export const getPrivateContactsPolicy = query({
  args: { organizationId: v.id("organizations") },
  returns: v.object({ enabled: v.boolean(), whoCan: whoCanValidator, adminSees: adminSeesValidator }),
  handler: async (ctx, args) => {
    await requireAuth(ctx, args.organizationId);
    const org = await ctx.db.get(args.organizationId);
    return { enabled: privateContactsEnabled(org), ...policyOf(org) };
  },
});

/**
 * Política da org (quem pode tirar contatos do CRM; o que o admin enxerga). `settings:manage`, só
 * admin/gerente humano (quem a política restringe não a muda), conta com e-mail. Parcial. Não exige o
 * módulo ligado (o admin pode preparar). Mesmo valor = sem escrita nem auditoria; mudança é `high`.
 */
export const setPrivateContactsPolicy = mutation({
  args: {
    organizationId: v.id("organizations"),
    patch: v.object({ whoCan: v.optional(whoCanValidator), adminSees: v.optional(adminSeesValidator) }),
  },
  returns: policyReturn,
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "settings", "manage");
    if (member.type !== "human" || !seesWholeOrg(member)) {
      throw new ConvexError("Só administradores e gerentes mudam a política de Contatos fora do CRM.");
    }
    await requireAccountWithEmail(ctx, member.userId);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    const before: PrivateContactsPolicy = policyOf(org);
    const after: PrivateContactsPolicy = {
      whoCan: args.patch.whoCan ?? before.whoCan,
      adminSees: args.patch.adminSees ?? before.adminSees,
    };
    if (after.whoCan === before.whoCan && after.adminSees === before.adminSees) return after;
    const now = Date.now();
    await ctx.db.patch(args.organizationId, {
      settings: { ...org.settings, privateContacts: after },
      updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: args.organizationId,
      entityType: "organization",
      entityId: args.organizationId,
      action: "update",
      actorId: member._id,
      actorType: "human",
      changes: { before, after },
      metadata: { privateContactsPolicy: true, fields: Object.keys(args.patch) },
      description: "Alterou a política de Contatos fora do CRM",
      severity: "high",
      createdAt: now,
    });
    return after;
  },
});
