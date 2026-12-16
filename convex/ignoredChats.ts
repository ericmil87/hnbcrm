/**
 * Contatos fora do CRM — leituras públicas e política da org (módulo opcional `privateContacts`).
 *
 * As regras puras estão em `lib/ignoredChats.ts`; marcar/voltar/limpar ficam em outro módulo. Aqui:
 *  - `listMyIgnoredChats`: a lista PESSOAL (números de que sou responsável + o que eu mesmo marquei).
 *    Admin/gerente não ganham linhas só por serem admin.
 *  - `getIgnoredSummary`: o que admin/gerente enxerga (quantidade; 4 últimos dígitos só se a política deixa).
 *    Nunca telefone inteiro nem nome do contato.
 *  - `getPrivateContactsPolicy` / `setPrivateContactsPolicy`: política (`settings.privateContacts`).
 *  - (1c) `previewIgnore`, `setChatIgnored`, `unsetChatIgnored` e o job de limpeza: porta única em
 *    `lib/ignoredChatsOps.ts`.
 *
 * Módulo DESLIGADO com linhas na tabela: as linhas e o `ignoredCount` ficam (o portão de entrada só olha o
 * `ignoredCount`, então o descarte continua: desligar o módulo nunca volta a gravar conversa pessoal em
 * silêncio). As duas listas continuam mostrando as linhas e "Voltar" continua permitido (quem marcou,
 * responsável pelo número, admin/gerente); só MARCAR é recusado.
 */
import { v, ConvexError } from "convex/values";
import { query, mutation, internalMutation } from "./_generated/server";
import { requireAccountWithEmail, requireAuth, requirePermission } from "./lib/auth";
import { seesWholeOrg } from "./lib/memberScope";
import {
  channelLabel,
  ignoredKindOf,
  privateContactsEnabled,
  policyOf,
  maskPhoneLast4,
  type IgnoredKind,
  type PrivateContactsPolicy,
} from "./lib/ignoredChats";
import type { Doc } from "./_generated/dataModel";
import { assertConversationAccess, canAccessConversation, loadMemberScope } from "./lib/memberScopeDb";
import { findIgnoredChat } from "./lib/ignoredChatsDb";
import {
  ACK_ERROR,
  WHATSAPP_ONLY_ERROR,
  canUnsetChatIgnored,
  buildIgnorePreview,
  ignoreRefusal,
  normalizeInputPhone,
  resolveIgnoreTargets,
  resolvePair,
  runIgnoreCleanupStep,
  setChatIgnoredCore,
  sweepIgnoredChat,
  unsetChatIgnoredCore,
} from "./lib/ignoredChatsOps";

/** Números lidos por org (mesmo teto do inbox, `channelConfigs.listChannelAccounts`). */
const CHANNEL_CAP = 100;
/** Linhas lidas por número. Acima disso a lista pessoal e os 4 últimos dígitos ficam parciais (a contagem segue exata). */
const ROWS_PER_CHANNEL_CAP = 200;

const whoCanValidator = v.union(v.literal("owner"), v.literal("anyAgent"), v.literal("managers"));
const adminSeesValidator = v.union(v.literal("countAndLast4"), v.literal("countOnly"));
/** Tipo da linha: WhatsApp (telefone) ou Instagram/Messenger (identidade da Meta). */
const kindValidator = v.union(v.literal("whatsapp"), v.literal("instagram"), v.literal("messenger"));

/** Rótulo seguro de uma linha da Meta: nenhum nome, @usuário nem id da plataforma é guardado (só o canal). */
function metaRowLabel(kind: IgnoredKind): string {
  return kind === "messenger" ? "Contato do Messenger" : "Contato do Instagram";
}

const policyReturn = v.object({ whoCan: whoCanValidator, adminSees: adminSeesValidator });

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
      kind: v.optional(kindValidator),
      rows: v.array(
        v.object({
          _id: v.id("ignoredChats"),
          /** Dígitos do WhatsApp; "" nas linhas da Meta (use `displayLabel`, nunca o id da plataforma). */
          phone: v.string(),
          setAt: v.number(),
          kind: v.optional(kindValidator),
          /** Só nas linhas da Meta: "Contato do Instagram" / "Contato do Messenger". */
          displayLabel: v.optional(v.string()),
        }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    // Sem checar o módulo: desligado com linhas, a lista continua (é dela que sai o "Voltar").
    const out = [];
    for (const c of await loadChannelsWithIgnored(ctx, args.organizationId)) {
      const isOwner = c.ownerMemberIds?.includes(member._id) === true;
      const kind = ignoredKindOf(c.channel) ?? "whatsapp";
      const all = await ctx.db
        .query("ignoredChats")
        .withIndex("by_organization_and_channel_config", (q) =>
          q.eq("organizationId", args.organizationId).eq("channelConfigId", c._id),
        )
        .take(ROWS_PER_CHANNEL_CAP);
      const rows = all
        .filter((r) => isOwner || r.setBy === member._id)
        .map((r) =>
          kind === "whatsapp"
            ? { _id: r._id, phone: r.phone, setAt: r.setAt, kind }
            : { _id: r._id, phone: "", setAt: r.setAt, kind, displayLabel: metaRowLabel(kind) },
        );
      if (rows.length === 0) continue;
      out.push({ channelConfigId: c._id, label: channelLabel(c), isOwner, kind, rows });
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
      kind: v.optional(kindValidator),
      /** "••• 4321" (só linhas de WhatsApp); vazio quando a política é `countOnly` e nos números da Meta. */
      last4: v.array(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const member = await requireAuth(ctx, args.organizationId);
    if (member.type !== "human" || !seesWholeOrg(member)) throw new Error("Permissão insuficiente");
    const org = await ctx.db.get(args.organizationId);
    // Módulo desligado com linhas: o admin continua vendo a contagem (o descarte continua valendo).
    const policy = policyOf(org);
    const out = [];
    for (const c of await loadChannelsWithIgnored(ctx, args.organizationId)) {
      const ownerNames: string[] = [];
      for (const id of c.ownerMemberIds ?? []) {
        const owner = await ctx.db.get(id);
        if (owner && owner.organizationId === args.organizationId) ownerNames.push(owner.name);
      }
      let last4: string[] = [];
      const kind = ignoredKindOf(c.channel) ?? "whatsapp";
      if (kind === "whatsapp" && policy.adminSees === "countAndLast4") {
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
        kind,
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

// ─────────────────────────────────────────────────────────────────────────────
// 1c: marcar, prévia, voltar, limpeza (porta única `lib/ignoredChatsOps.ts`)
// ─────────────────────────────────────────────────────────────────────────────

/** Alvo: a conversa OU o par (número conectado, telefone). Exatamente um dos dois. */
const targetArgs = {
  organizationId: v.id("organizations"),
  conversationId: v.optional(v.id("conversations")),
  channelConfigId: v.optional(v.id("channelConfigs")),
  phone: v.optional(v.string()),
};

const previewReturn = v.object({
  allowed: v.boolean(),
  /** Tipo do contato (ausente = whatsapp em clientes antigos). */
  kind: v.optional(kindValidator),
  /** Texto PT-BR da recusa (módulo desligado, política, carteira) quando `allowed` é false. */
  refusal: v.optional(v.string()),
  alreadyIgnored: v.boolean(),
  channelLabel: v.string(),
  /** "••• 4321" — nunca o telefone inteiro. "" para Instagram/Messenger (sem telefone). */
  phoneLast4: v.string(),
  /** APROXIMADO (soma de `conversations.messageCount`): a tela diz "cerca de". */
  messageCount: v.number(),
  conversationsToDelete: v.number(),
  leadWillBeDeleted: v.boolean(),
  contactWillBeDeleted: v.boolean(),
  openDeal: v.union(v.null(), v.object({ stageName: v.string() })),
  aiHandled: v.boolean(),
  campaignOrAdOrigin: v.boolean(),
  /** Carteira desligada: a conversa do contato está em OUTRO número e não será apagada. */
  conversationOnOtherNumber: v.boolean(),
  /** Carteira desligada, 2+ WhatsApp: a conversa apagada pode ter mensagens de outros números. */
  mixedHistoryPossible: v.boolean(),
});

/** Prévia recusada sem par resolvido: só o motivo, nada sobre número ou telefone. */
function unresolvedPreview(refusal: string) {
  return {
    allowed: false,
    refusal,
    alreadyIgnored: false,
    channelLabel: "",
    phoneLast4: "",
    messageCount: 0,
    conversationsToDelete: 0,
    leadWillBeDeleted: false,
    contactWillBeDeleted: false,
    openDeal: null,
    aiHandled: false,
    campaignOrAdOrigin: false,
    conversationOnOtherNumber: false,
    mixedHistoryPossible: false,
  };
}

/**
 * Confirmação de "Tirar do CRM": contagem e avisos. `inbox:reply`; conversa fora da carteira ou de outra
 * org = `null`; alvo que não resolve (sem número conectado, sem telefone) = recusa com o motivo. Nunca devolve nome nem telefone inteiro.
 */
export const previewIgnore = query({
  args: targetArgs,
  returns: v.union(v.null(), previewReturn),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "inbox", "reply");
    const org = await ctx.db.get(args.organizationId);
    if (!org) return null;
    if (args.conversationId) {
      const conversation = await ctx.db.get(args.conversationId);
      if (!conversation || conversation.organizationId !== args.organizationId) return null;
      if (!(await canAccessConversation(ctx, member, conversation))) return null;
    }
    let pair;
    try {
      pair = await resolvePair(ctx, org, args);
    } catch (e) {
      // Alvo que não dá para resolver (conversa sem número conectado, contato sem telefone, canal que não
      // é WhatsApp, telefone inválido): a tela mostra o MOTIVO em vez de "não foi possível carregar".
      // Só chega aqui quem já passou pela checagem de org e de carteira acima; o texto não fala do par.
      if (e instanceof ConvexError && typeof e.data === "string") return unresolvedPreview(e.data);
      return null;
    }
    const scope = await loadMemberScope(ctx, member, org);
    return await buildIgnorePreview(ctx, { org, member, pair, scope });
  },
});

/**
 * Tira o par (número conectado, telefone) do CRM — ou, pela conversa 1:1 de Instagram/Messenger, a identidade
 * do contato naquele número da Meta (a forma por par segue só WhatsApp): grava, cancela o que estava agendado e agenda a
 * limpeza do histórico daquele número (sem desfazer). `ack` precisa ser `true`. Sem conversa ainda
 * ("Adicionar número"): só grava a linha, a contagem e a auditoria.
 */
export const setChatIgnored = mutation({
  args: { ...targetArgs, ack: v.boolean() },
  returns: v.object({
    ignoredChatId: v.id("ignoredChats"),
    alreadyIgnored: v.boolean(),
    conversationsToDelete: v.number(),
    leadsToDelete: v.number(),
  }),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "inbox", "reply");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    if (args.conversationId) {
      const conversation = await ctx.db.get(args.conversationId);
      if (!conversation || conversation.organizationId !== args.organizationId) throw new ConvexError("Conversa não encontrada");
      // Carteira: antes de qualquer outra leitura (o `anyAgent` não checa visibilidade).
      await assertConversationAccess(ctx, member, conversation);
    }
    const pair = await resolvePair(ctx, org, args);
    return await setChatIgnoredCore(ctx, { org, member, pair, ack: args.ack });
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// PR3-C: em lote por telefones (triagem da importação .vcf e "Adicionar número")
// ─────────────────────────────────────────────────────────────────────────────

/** Telefones por chamada (cada um roda a porta inteira de marcar: leitura de contatos/leads/conversas). */
export const IGNORE_BY_PHONES_CAP = 25;

function assertPhonesCap(phones: ReadonlyArray<string>): void {
  if (phones.length === 0) throw new ConvexError("Informe ao menos um telefone.");
  if (phones.length > IGNORE_BY_PHONES_CAP) {
    throw new ConvexError(`No máximo ${IGNORE_BY_PHONES_CAP} telefones por vez.`);
  }
}

/**
 * Prévia do lote: SÓ totais (quantos dos telefones têm conversa naquele número, mensagens aproximadas, negócios
 * abertos). Mesma permissão/política/Carteira do `previewIgnore`: recusado = só o motivo, sem nenhuma contagem
 * (a consulta não é sonda). Até `IGNORE_BY_PHONES_CAP` telefones, uma resolução de alvos por telefone (só índices).
 */
export const previewIgnoreByPhones = query({
  args: { organizationId: v.id("organizations"), channelConfigId: v.id("channelConfigs"), phones: v.array(v.string()) },
  returns: v.union(
    v.null(),
    v.object({
      allowed: v.boolean(),
      refusal: v.optional(v.string()),
      channelLabel: v.string(),
      /** Telefones recebidos (sem repetição) / os que não são telefone. */
      total: v.number(),
      invalid: v.number(),
      alreadyIgnored: v.number(),
      /** Quantos dos telefones têm conversa 1:1 naquele número (que será apagada). */
      withConversations: v.number(),
      conversationsToDelete: v.number(),
      /** APROXIMADO (soma de `conversations.messageCount`). */
      messageCount: v.number(),
      openDeals: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "inbox", "reply");
    assertPhonesCap(args.phones);
    const org = await ctx.db.get(args.organizationId);
    const channel = await ctx.db.get(args.channelConfigId);
    if (!org || !channel || channel.organizationId !== args.organizationId || channel.channel !== "whatsapp") return null;
    const scope = await loadMemberScope(ctx, member, org);
    const zero = { channelLabel: channelLabel(channel), total: 0, invalid: 0, alreadyIgnored: 0, withConversations: 0, conversationsToDelete: 0, messageCount: 0, openDeals: 0 };
    const seen = new Set<string>();
    let invalid = 0;
    let alreadyIgnored = 0;
    let withConversations = 0;
    let conversationsToDelete = 0;
    let messageCount = 0;
    let openDeals = 0;
    for (const raw of args.phones) {
      let phone: string;
      try {
        phone = normalizeInputPhone(raw, org);
      } catch {
        invalid++;
        continue;
      }
      if (seen.has(phone)) continue;
      seen.add(phone);
      const targets = await resolveIgnoreTargets(ctx, { organizationId: org._id, channelConfigId: channel._id, phone });
      const refusal = await ignoreRefusal(ctx, { org, member, channel, scope, targets: targets.targetConversations });
      if (refusal !== null) return { allowed: false, refusal, ...zero };
      if (await findIgnoredChat(ctx, { channelConfigId: channel._id, phone })) alreadyIgnored++;
      if (targets.targetConversations.length > 0) withConversations++;
      conversationsToDelete += targets.targetConversations.length;
      messageCount += targets.targetConversations.reduce((n, c) => n + (c.messageCount ?? 0), 0);
      if (targets.openDealLead) openDeals++;
    }
    return { allowed: true, channelLabel: channelLabel(channel), total: seen.size, invalid, alreadyIgnored, withConversations, conversationsToDelete, messageCount, openDeals };
  },
});

/**
 * Tira vários telefones de UM número do CRM de uma vez (triagem do .vcf, "Adicionar número"). Cada telefone passa
 * por `setChatIgnoredCore` (mesma permissão, política, Carteira e limpeza do histórico: conversa existente É
 * apagada; a confirmação/aceite é da tela, aqui `ack` precisa ser `true`). Resultado por telefone, na ordem
 * recebida, SÓ com os 4 últimos dígitos: `ignored` (marcado agora), `already` (já estava ou repetido no lote),
 * `invalid` (não é telefone), `refused` (+ `refusal` em PT-BR). Um telefone recusado não interrompe os outros.
 * Teto `IGNORE_BY_PHONES_CAP` por chamada.
 */
export const setChatsIgnoredByPhones = mutation({
  args: { organizationId: v.id("organizations"), channelConfigId: v.id("channelConfigs"), phones: v.array(v.string()), ack: v.boolean() },
  returns: v.array(
    v.object({
      phoneLast4: v.string(),
      status: v.union(v.literal("ignored"), v.literal("already"), v.literal("invalid"), v.literal("refused")),
      refusal: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "inbox", "reply");
    assertPhonesCap(args.phones);
    if (args.ack !== true) throw new ConvexError(ACK_ERROR);
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    // O número precisa ser da org e de WhatsApp: erro ÚNICO da chamada, antes do laço (não um por telefone).
    const channel = await ctx.db.get(args.channelConfigId);
    if (!channel || channel.organizationId !== args.organizationId) throw new ConvexError("Número não encontrado");
    if (channel.channel !== "whatsapp") throw new ConvexError(WHATSAPP_ONLY_ERROR);
    const out: Array<{ phoneLast4: string; status: "ignored" | "already" | "invalid" | "refused"; refusal?: string }> = [];
    const done = new Set<string>();
    for (const raw of args.phones) {
      let phone: string;
      try {
        phone = normalizeInputPhone(raw, org);
      } catch {
        out.push({ phoneLast4: maskPhoneLast4(raw), status: "invalid" });
        continue;
      }
      const phoneLast4 = maskPhoneLast4(phone);
      if (done.has(phone)) {
        out.push({ phoneLast4, status: "already" });
        continue;
      }
      done.add(phone);
      try {
        const pair = await resolvePair(ctx, org, { channelConfigId: args.channelConfigId, phone });
        const res = await setChatIgnoredCore(ctx, { org, member, pair, ack: true });
        out.push({ phoneLast4, status: res.alreadyIgnored ? "already" : "ignored" });
      } catch (e) {
        if (e instanceof ConvexError && typeof e.data === "string") out.push({ phoneLast4, status: "refused", refusal: e.data });
        else throw e;
      }
    }
    return out;
  },
});

/**
 * "Voltar": a entrada reabre para o par; o histórico apagado não volta. Por id da linha ou pelo par.
 * Vale com o módulo desligado (quem marcou, responsável pelo número, admin/gerente).
 */
export const unsetChatIgnored = mutation({
  args: {
    organizationId: v.id("organizations"),
    ignoredChatId: v.optional(v.id("ignoredChats")),
    channelConfigId: v.optional(v.id("channelConfigs")),
    phone: v.optional(v.string()),
  },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, args) => {
    const member = await requirePermission(ctx, args.organizationId, "inbox", "reply");
    const org = await ctx.db.get(args.organizationId);
    if (!org) throw new ConvexError("Organização não encontrada");
    let row: Doc<"ignoredChats"> | null = null;
    if (args.ignoredChatId) {
      // Por id (veio de `listMyIgnoredChats`): sem permissão = erro, como antes.
      row = await ctx.db.get(args.ignoredChatId);
      if (!row || row.organizationId !== args.organizationId) return { removed: false };
    } else if (args.channelConfigId && args.phone) {
      // Pelo par (telefone digitado): sem permissão a resposta é IGUAL a "não há linha", senão a chamada
      // diria a quem não pode voltar que aquele telefone está fora do CRM naquele número.
      const channel = await ctx.db.get(args.channelConfigId);
      if (!channel || channel.organizationId !== args.organizationId) return { removed: false };
      row = await findIgnoredChat(ctx, { channelConfigId: channel._id, phone: normalizeInputPhone(args.phone, org) });
      if (!row || !(await canUnsetChatIgnored(ctx, { org, member, row, channel }))) return { removed: false };
    } else {
      throw new ConvexError("Informe o contato a devolver ao CRM.");
    }
    await unsetChatIgnoredCore(ctx, { org, member, row });
    return { removed: true };
  },
});

const cleanupStatsValidator = v.object({
  phase: v.union(v.literal("redact"), v.literal("heads"), v.literal("done")),
  auditRowsRead: v.number(),
  auditRowsPatched: v.number(),
  notificationsDeleted: v.number(),
  handoffsDeleted: v.number(),
  leadsDeleted: v.number(),
  contactsDeleted: v.number(),
  conversationsHandedOff: v.number(),
  conversationsSkipped: v.number(),
  rescheduled: v.boolean(),
});

/**
 * Limpeza do histórico de um par marcado. Só ids nos argumentos (nunca nome/telefone: o agendador guarda os
 * argumentos). Re-agenda a si mesmo por fase/cursor; idempotente (reexecutar não duplica nada).
 */
export const internalCleanupIgnoredChat = internalMutation({
  args: {
    organizationId: v.id("organizations"),
    channelConfigId: v.id("channelConfigs"),
    actorId: v.id("teamMembers"),
    conversationIds: v.array(v.id("conversations")),
    leadIdsToDelete: v.array(v.id("leads")),
    contactIds: v.array(v.id("contacts")),
    phase: v.union(v.literal("redact"), v.literal("heads")),
    contactIdsToDelete: v.optional(v.array(v.id("contacts"))),
    auditCursor: v.optional(v.object({ entity: v.number(), after: v.number() })),
    // Instante gravado em `archivedAt` pela marcação (conversa que muda de número só desarquiva se for este).
    quietedAt: v.optional(v.number()),
  },
  returns: cleanupStatsValidator,
  handler: async (ctx, args) => await runIgnoreCleanupStep(ctx, args),
});

/** +120 s depois de marcar: o que um ingest com snapshot velho gravou depois da marcação também sai. */
export const internalSweepIgnoredChat = internalMutation({
  args: { ignoredChatId: v.id("ignoredChats") },
  returns: v.number(),
  handler: async (ctx, args) => await sweepIgnoredChat(ctx, args.ignoredChatId),
});
