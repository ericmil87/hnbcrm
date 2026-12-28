/**
 * Contatos fora do CRM — PORTA ÚNICA de marcar, voltar e limpar (1c). Toda escrita em `ignoredChats` e em
 * `channelConfigs.ignoredCount` passa por aqui ou por `opsIgnoredChats.ts` (guard `ignoredChatsWritePort.test.ts`).
 *
 * Marcar (`setChatIgnoredCore`, uma transação):
 *  1. módulo ligado, número de WhatsApp da org, `canIgnore` (política), carteira (o restrito precisa ver
 *     TODAS as conversas que vão sumir; sem conversa, precisa ser responsável pelo número), aceite;
 *  2. resolve o que é "daquele número" (`resolveIgnoreTargets`): conversas 1:1 de WhatsApp do contato cujo
 *     `channelConfigId` ATUAL é o número marcado (mesma regra com a Carteira ligada ou desligada; `messages`
 *     não guarda por qual número cada mensagem entrou);
 *  3. grava a linha + `ignoredCount` (exato por OCC: a leitura das duas grafias do 9º dígito e o doc do
 *     número entram no conjunto de leitura; marcação concorrente do mesmo par conflita e vira no-op);
 *  4. silencia as conversas-alvo na hora: arquiva, pausa a IA, cancela agendadas, follow-ups, repasses
 *     pendentes e ações pendentes do Copiloto/Telegram;
 *  5. audita (quem, número, 4 últimos dígitos; nunca nome/telefone), activity só em lead que FICA, aviso
 *     aos admins se havia negócio aberto, agenda a limpeza e a varredura de +120 s.
 *
 * Limpar (`runIgnoreCleanupStep`, job `ignoredChats.internalCleanupIgnoredChat`), argumentos só com ids:
 *  - fase `redact`: troca nome/telefone por "contato removido" nas linhas de `auditLogs` do lead, da
 *    conversa, dos repasses e do contato que vão sumir (agulhas lidas dos docs VIVOS; teto por execução,
 *    cursor por `_creationTime`);
 *  - fase `heads`: apaga avisos (não só resolve), buffer do relay, repasses da conversa cujo lead fica;
 *    `hardDeleteLead({redactPersonalData})` dos leads só daquele número (+ contato sem mais nada na conta);
 *    entrega o resto às cascatas existentes (`scheduleLeadCascade`, `internalContinueOrphanDelete`).
 *
 * Voltar (`unsetChatIgnoredCore`): só reabre a entrada. Nada volta. Vale com o módulo desligado.
 */
import { aiPauseFields } from "./conversationAiMode";
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { internal } from "../_generated/api";
import {
  canIgnore,
  channelLabel,
  ignoredKindOf,
  ignoredPhoneCandidates,
  isMetaIgnoredKind,
  maskPhoneLast4,
  policyOf,
  privateContactsEnabled,
  type IgnoredKind,
} from "./ignoredChats";
import { findIgnoredChat, findIgnoredIdentity } from "./ignoredChatsDb";
import { buildNeedles, redactAuditRowPatch } from "./ignoredChatsRedact";
import { findContactsByPhoneCandidates } from "./inboundRouting";
import { canSeeConversationDoc, loadMemberScope } from "./memberScopeDb";
import { ownsChannel, type MemberScope } from "./memberScope";
import { modulesOf } from "./orgModules";
import { hardDeleteLead, scheduleLeadCascade, type WriteBudget } from "./leadCascade";
import { pendingFollowUpsForConversation, resolveFollowUpOutcome } from "./followUpOps";
import { CONVERSATION_PENDING_TOOLS, loadPendingActionsForRelation } from "./contactRelationOps";
import { unreadFields } from "./unreadFields";
import { createNotification } from "./notify";
import { notificationCopy } from "./notificationCopy";
import { normalizeCampaignPhone } from "./phone";
import { resolveDefaultCountry } from "./orgPhone";
import { contactHasRecentAppointmentIn } from "./schedRead";

type ReadCtx = QueryCtx | MutationCtx;

// ── Textos (ConvexError PT-BR) ──
export const MODULE_OFF_ERROR = "O recurso Contatos fora do CRM está desligado nesta conta.";
export const NOT_ALLOWED_ERROR = "Você não pode tirar contatos do CRM neste número.";
export const UNSET_NOT_ALLOWED_ERROR = "Você não pode devolver este contato ao CRM.";
export const ACK_ERROR = "Confirme que entendeu que não dá para desfazer.";
export const WHATSAPP_ONLY_ERROR = "Por enquanto só dá para tirar do CRM conversas de WhatsApp.";
export const NO_CHANNEL_ERROR = "Esta conversa não está ligada a um número conectado.";
export const INVALID_PHONE_ERROR = "Telefone inválido.";
export const UNSUPPORTED_CHANNEL_ERROR = "Só dá para tirar do CRM conversas 1:1 de WhatsApp, Instagram e Messenger.";
export const NO_IDENTITY_ERROR = "Este contato não tem mais identidade neste canal (talvez já tenha saído do CRM).";

// ── Tetos ──
/** Leads do contato examinados (do mais recente). Acima disso o contato nunca é apagado. */
export const IGNORE_LEADS_CAP = 50;
/** Conversas por lead lidas (11 = "tem mais de 10": o lead fica). */
const LEAD_CONVERSATIONS_SCAN = 11;
/** Números lidos para "a conta tem 2+ WhatsApp" e para a conversa legada sem número. */
const CHANNELS_SCAN = 100;
/** Linhas de `auditLogs` lidas / alteradas por execução da fase `redact`. */
export const CLEANUP_AUDIT_READ_CAP = 300;
export const CLEANUP_AUDIT_PATCH_CAP = 150;
/** Escritas por execução da fase `heads` (avisos, repasses, buffer, cabeças). */
export const CLEANUP_HEADS_BUDGET = 300;
/** Varredura depois de marcar: pega o que um ingest com snapshot velho gravou depois da marcação. */
export const SWEEP_DELAY_MS = 120_000;
/** Folga da varredura: conversa criada até 60 s antes da marcação também é do ingest atrasado. */
const SWEEP_SLACK_MS = 60_000;
const HANDOFF_STATUSES = ["pending", "accepted", "rejected", "canceled"] as const;
/** Agendamento em aberto: o contato fica (apagá-lo cancelaria o horário; ver `cancelsOnContactDeletion`). */
const OPEN_APPOINTMENT_STATUSES: ReadonlySet<string> = new Set(["pending_approval", "scheduled", "confirmed"]);

// ─────────────────────────────────────────────────────────────────────────────
// Resolução: o que é "daquele número"
// ─────────────────────────────────────────────────────────────────────────────

export type IgnoreTargets = {
  contacts: Doc<"contacts">[];
  /** Leads de cada contato (mesma org), do mais recente; usado pela regra de apagar o contato. */
  leadsByContact: Map<Id<"contacts">, Doc<"leads">[]>;
  /** Conversas 1:1 de WhatsApp cujo número ATUAL é o marcado. */
  targetConversations: Doc<"conversations">[];
  /** Leads cujas conversas são TODAS alvo: saem inteiros (com o negócio). */
  leadsToDelete: Doc<"leads">[];
  /** Leads de conversa-alvo que têm outra conversa (Instagram, e-mail, outro número): ficam. */
  keptLeads: Doc<"leads">[];
  /** Existe conversa 1:1 de WhatsApp do contato em OUTRO número. */
  hasOtherNumberConversation: boolean;
  /** Lead que sai com negócio aberto (não arquivado, não fechado). */
  openDealLead: Doc<"leads"> | null;
};

/** WhatsApp da org (lidos sob demanda). */
async function whatsappChannelsOf(ctx: ReadCtx, organizationId: Id<"organizations">): Promise<Doc<"channelConfigs">[]> {
  const rows = await ctx.db
    .query("channelConfigs")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .take(CHANNELS_SCAN);
  return rows.filter((c) => c.channel === "whatsapp");
}

/**
 * A conversa ainda é "daquele número"? Mesma regra de `resolveIgnoreTargets` (legada sem número: só com um
 * WhatsApp na conta). `singleWhatsapp` é memo do chamador.
 */
async function conversationOnNumber(
  ctx: ReadCtx,
  c: Doc<"conversations">,
  channelConfigId: Id<"channelConfigs">,
  memo: { singleWhatsapp?: boolean },
): Promise<boolean> {
  if (c.channelConfigId !== undefined) return c.channelConfigId === channelConfigId;
  if (memo.singleWhatsapp === undefined) {
    const wa = await whatsappChannelsOf(ctx, c.organizationId);
    memo.singleWhatsapp = wa.length === 1 && wa[0]._id === channelConfigId;
  }
  return memo.singleWhatsapp;
}

type TargetClass = "target" | "otherNumber" | "skip";

/**
 * Miolo comum (WhatsApp e identidade da Meta): para cada contato, seus leads (do mais recente) e as conversas
 * de cada lead; `classify` diz o que cada conversa é. Um lead sai inteiro só quando TODAS as conversas dele
 * (lidas até `LEAD_CONVERSATIONS_SCAN`) são alvo.
 */
async function gatherTargets(
  ctx: ReadCtx,
  args: {
    organizationId: Id<"organizations">;
    contacts: Doc<"contacts">[];
    createdSince?: number;
    classify: (c: Doc<"conversations">) => Promise<TargetClass>;
  },
): Promise<IgnoreTargets> {
  const { contacts } = args;
  const leadsByContact = new Map<Id<"contacts">, Doc<"leads">[]>();
  const conversationsByLead = new Map<Id<"leads">, Doc<"conversations">[]>();
  const leadsById = new Map<Id<"leads">, Doc<"leads">>();
  const targets: Doc<"conversations">[] = [];
  let hasOtherNumberConversation = false;

  for (const contact of contacts) {
    const leads = (
      await ctx.db
        .query("leads")
        .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
        .order("desc")
        .take(IGNORE_LEADS_CAP + 1)
    ).filter((l) => l.organizationId === args.organizationId);
    leadsByContact.set(contact._id, leads);
    for (const lead of leads.slice(0, IGNORE_LEADS_CAP)) {
      if (leadsById.has(lead._id)) continue;
      leadsById.set(lead._id, lead);
      const conversations = await ctx.db
        .query("conversations")
        .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
        .take(LEAD_CONVERSATIONS_SCAN);
      conversationsByLead.set(lead._id, conversations);
      for (const c of conversations) {
        if (c.organizationId !== args.organizationId) continue;
        const kind = await args.classify(c);
        if (kind === "skip") continue;
        if (kind === "otherNumber") {
          hasOtherNumberConversation = true;
          continue;
        }
        if (args.createdSince !== undefined && c.createdAt < args.createdSince) continue;
        targets.push(c);
      }
    }
  }

  const targetIds = new Set<string>(targets.map((c) => c._id));
  const leadsToDelete: Doc<"leads">[] = [];
  const keptLeads: Doc<"leads">[] = [];
  const seen = new Set<string>();
  for (const c of targets) {
    if (!c.leadId || seen.has(c.leadId)) continue;
    seen.add(c.leadId);
    const lead = leadsById.get(c.leadId);
    if (!lead) continue;
    const all = conversationsByLead.get(lead._id) ?? [];
    if (all.length < LEAD_CONVERSATIONS_SCAN && all.every((x) => targetIds.has(x._id))) leadsToDelete.push(lead);
    else keptLeads.push(lead);
  }
  const openDealLead =
    leadsToDelete.find((l) => l.archivedAt === undefined && l.closedAt === undefined && l.closedType === undefined) ?? null;
  return {
    contacts,
    leadsByContact,
    targetConversations: targets,
    leadsToDelete,
    keptLeads,
    hasOtherNumberConversation,
    openDealLead,
  };
}

/**
 * Leitura pura (query ou mutation), só índices. `createdSince` (varredura): só conversas criadas a partir
 * daí entram como alvo.
 */
export async function resolveIgnoreTargets(
  ctx: ReadCtx,
  args: {
    organizationId: Id<"organizations">;
    channelConfigId: Id<"channelConfigs">;
    phone: string;
    createdSince?: number;
    /** Contato da conversa marcada: entra mesmo com o telefone gravado sem DDI/formatado (busca por grafia falha). */
    knownContacts?: ReadonlyArray<Doc<"contacts">>;
  },
): Promise<IgnoreTargets> {
  const contacts = await findContactsByPhoneCandidates(ctx, args.organizationId, args.phone);
  for (const known of args.knownContacts ?? []) {
    if (known.organizationId === args.organizationId && !contacts.some((c) => c._id === known._id)) contacts.push(known);
  }
  let singleWhatsapp: boolean | null = null;
  return await gatherTargets(ctx, {
    organizationId: args.organizationId,
    contacts,
    createdSince: args.createdSince,
    classify: async (c) => {
      if (c.kind === "group" || c.channel !== "whatsapp") return "skip";
      let onThisNumber = c.channelConfigId === args.channelConfigId;
      if (c.channelConfigId === undefined) {
        // Conversa legada sem número: só é deste número quando a conta tem um WhatsApp só.
        if (singleWhatsapp === null) {
          const wa = await whatsappChannelsOf(ctx, args.organizationId);
          singleWhatsapp = wa.length === 1 && wa[0]._id === args.channelConfigId;
        }
        onThisNumber = singleWhatsapp;
      }
      if (!onThisNumber) return c.channelConfigId !== undefined ? "otherNumber" : "skip";
      return "target";
    },
  });
}

/**
 * Instagram/Messenger: as conversas 1:1 do CONTATO da identidade NAQUELE número da Meta (mesmo canal e mesmo
 * `channelConfigId`; conversa de outro canal ou de outra conta do mesmo canal não é alvo). Mesma regra de lead
 * e de contato do WhatsApp. Só índices.
 */
export async function resolveIdentityIgnoreTargets(
  ctx: ReadCtx,
  args: {
    organizationId: Id<"organizations">;
    channel: Doc<"channelConfigs">;
    contactId: Id<"contacts">;
    createdSince?: number;
  },
): Promise<IgnoreTargets> {
  const contact = await ctx.db.get(args.contactId);
  const contacts = contact && contact.organizationId === args.organizationId ? [contact] : [];
  return await gatherTargets(ctx, {
    organizationId: args.organizationId,
    contacts,
    createdSince: args.createdSince,
    classify: async (c) =>
      c.kind !== "group" && c.channel === args.channel.channel && c.channelConfigId === args.channel._id ? "target" : "skip",
  });
}

/**
 * O contato sai junto? Só quando não sobra nada dele na conta: nenhum lead fora dos que saem, nenhuma
 * identidade de Instagram/Messenger (a que está sendo tirada não conta), nenhum grupo, nenhum agendamento em aberto (pedido, marcado ou
 * confirmado, entre os 20 mais recentes: o que a exclusão do contato CANCELARIA fica com o contato). No
 * máximo 3 leituras indexadas (os leads vêm da resolução) e sem relógio: serve à prévia (query).
 */
export async function contactDeletable(
  ctx: ReadCtx,
  contact: Pick<Doc<"contacts">, "_id" | "organizationId">,
  contactLeads: ReadonlyArray<Pick<Doc<"leads">, "_id">>,
  leadIdsToDelete: ReadonlySet<string>,
  /**
   * Marcação de Instagram/Messenger: a identidade que está saindo (já apagada pela marcação, ou ainda lida
   * pela prévia) NÃO mantém o contato por si só; qualquer OUTRA identidade mantém.
   */
  removingIdentityId?: Id<"contactChannelIdentities">,
): Promise<boolean> {
  if (contactLeads.length > IGNORE_LEADS_CAP) return false;
  if (!contactLeads.every((l) => leadIdsToDelete.has(l._id))) return false;
  const identities = await ctx.db
    .query("contactChannelIdentities")
    .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
    .take(2);
  if (identities.some((i) => i._id !== removingIdentityId)) return false;
  const group = await ctx.db
    .query("groupParticipants")
    .withIndex("by_organization_and_contact", (q) => q.eq("organizationId", contact.organizationId).eq("contactId", contact._id))
    .first();
  if (group) return false;
  return !(await contactHasRecentAppointmentIn(ctx, contact._id, OPEN_APPOINTMENT_STATUSES, 20));
}

// ─────────────────────────────────────────────────────────────────────────────
// Par (número, telefone) a partir dos argumentos públicos
// ─────────────────────────────────────────────────────────────────────────────

export type PairArgs = {
  conversationId?: Id<"conversations">;
  channelConfigId?: Id<"channelConfigs">;
  phone?: string;
};

export type ResolvedPair = {
  channel: Doc<"channelConfigs">;
  /** Só dígitos. "" quando o alvo é uma identidade da Meta (`identity` preenchida). */
  phone: string;
  conversation: Doc<"conversations"> | null;
  /** Contato da conversa (forma por conversa); `null` na forma por par. */
  contact: Doc<"contacts"> | null;
  /** Instagram/Messenger: a identidade (PSID/IGSID) do contato naquele número. `null` no WhatsApp. */
  identity: Doc<"contactChannelIdentities"> | null;
};

/**
 * Valida a forma dos argumentos e acha o par. Conversa de outra org/grupo/sem número = `ConvexError`.
 * NÃO checa a visibilidade da conversa (quem chama usa a porta da carteira antes de qualquer outra leitura).
 */
export async function resolvePair(
  ctx: ReadCtx,
  org: Doc<"organizations">,
  args: PairArgs,
): Promise<ResolvedPair> {
  const byConversation = args.conversationId !== undefined;
  const byPair = args.channelConfigId !== undefined || args.phone !== undefined;
  if (byConversation === byPair) {
    throw new ConvexError("Informe a conversa ou o número conectado e o telefone.");
  }
  if (args.conversationId) {
    const conversation = await ctx.db.get(args.conversationId);
    if (!conversation || conversation.organizationId !== org._id) throw new ConvexError("Conversa não encontrada");
    if (conversation.kind === "group") throw new ConvexError(UNSUPPORTED_CHANNEL_ERROR);
    if (conversation.channel === "instagram" || conversation.channel === "messenger") {
      return await resolveMetaPair(ctx, org, conversation);
    }
    if (conversation.channel !== "whatsapp") throw new ConvexError(UNSUPPORTED_CHANNEL_ERROR);
    let channel = conversation.channelConfigId ? await ctx.db.get(conversation.channelConfigId) : null;
    if (!conversation.channelConfigId) {
      const wa = await whatsappChannelsOf(ctx, org._id);
      channel = wa.length === 1 ? wa[0] : null;
    }
    if (!channel || channel.organizationId !== org._id || channel.channel !== "whatsapp") throw new ConvexError(NO_CHANNEL_ERROR);
    const lead = conversation.leadId ? await ctx.db.get(conversation.leadId) : null;
    const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
    const phone = contactPairPhone(contact, org);
    if (!phone) throw new ConvexError("Este contato não tem telefone.");
    return { channel, phone, conversation, contact: contact && contact.organizationId === org._id ? contact : null, identity: null };
  }
  if (!args.channelConfigId || !args.phone) throw new ConvexError("Informe o número conectado e o telefone.");
  const channel = await ctx.db.get(args.channelConfigId);
  if (!channel || channel.organizationId !== org._id) throw new ConvexError("Número não encontrado");
  if (channel.channel !== "whatsapp") throw new ConvexError(WHATSAPP_ONLY_ERROR);
  const phone = normalizeInputPhone(args.phone, org);
  return { channel, phone, conversation: null, contact: null, identity: null };
}

/**
 * Conversa 1:1 do Instagram/Messenger: o número da Meta é o `channelConfigId` da conversa (estrito, sem
 * fallback) e o alvo é a identidade do contato naquele número. Sem identidade = erro (não há o que reconhecer
 * na entrada; é o caso de quem já foi tirado e ainda espera a limpeza).
 */
async function resolveMetaPair(ctx: ReadCtx, org: Doc<"organizations">, conversation: Doc<"conversations">): Promise<ResolvedPair> {
  const channel = conversation.channelConfigId ? await ctx.db.get(conversation.channelConfigId) : null;
  if (!channel || channel.organizationId !== org._id || channel.channel !== conversation.channel) throw new ConvexError(NO_CHANNEL_ERROR);
  const lead = conversation.leadId ? await ctx.db.get(conversation.leadId) : null;
  const contact = lead?.contactId ? await ctx.db.get(lead.contactId) : null;
  if (!contact || contact.organizationId !== org._id) throw new ConvexError(NO_IDENTITY_ERROR);
  const identities = await ctx.db
    .query("contactChannelIdentities")
    .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
    .take(50);
  const identity = identities.find((i) => i.channelConfigId === channel._id && i.organizationId === org._id);
  if (!identity) throw new ConvexError(NO_IDENTITY_ERROR);
  return { channel, phone: "", conversation, contact, identity };
}

/**
 * Telefone do par a partir do contato: `whatsappNumber` (o JID real que o provedor manda) quando existe;
 * senão `phone` normalizado com o país da org, igual ao "Adicionar número" ("(81) 99999-1234" vira
 * "5581999991234" e casa com o que o ingest recebe). Só cai nos dígitos crus quando a normalização
 * recusa (número curto/estranho): melhor gravar a linha com o que existe do que não marcar.
 */
function contactPairPhone(contact: Doc<"contacts"> | null, org: Doc<"organizations">): string | null {
  if (!contact) return null;
  const wa = ignoredPhoneCandidates(contact.whatsappNumber ?? "")[0];
  if (wa) return wa;
  if (!contact.phone) return null;
  const r = normalizeCampaignPhone(contact.phone, resolveDefaultCountry(org.settings));
  if (r.ok) return r.phone;
  return ignoredPhoneCandidates(contact.phone)[0] ?? null;
}

/** Telefone digitado ("Adicionar número"): porta `normalizeCampaignPhone` com o país da org. */
export function normalizeInputPhone(raw: string, org: Doc<"organizations">): string {
  const r = normalizeCampaignPhone(raw, resolveDefaultCountry(org.settings));
  if (!r.ok) throw new ConvexError(INVALID_PHONE_ERROR);
  return r.phone;
}

// ─────────────────────────────────────────────────────────────────────────────
// Permissão
// ─────────────────────────────────────────────────────────────────────────────

/** `null` = pode; senão o texto da recusa. Não lança (a prévia mostra o motivo). */
export async function ignoreRefusal(
  ctx: ReadCtx,
  args: {
    org: Doc<"organizations">;
    member: Doc<"teamMembers">;
    channel: Doc<"channelConfigs">;
    scope: MemberScope;
    targets: ReadonlyArray<Doc<"conversations">>;
    /** Importação .vcf: o módulo desligado não impede PULAR quem já está fora (o portão continua valendo). */
    skipModuleCheck?: boolean;
  },
): Promise<string | null> {
  if (!args.skipModuleCheck && !privateContactsEnabled(args.org)) return MODULE_OFF_ERROR;
  if (!canIgnore(args.member, policyOf(args.org), args.channel)) return NOT_ALLOWED_ERROR;
  if (!args.scope.all) {
    // Carteira ligada: `anyAgent` não checa visibilidade. O restrito precisa ver TODA conversa que some;
    // sem conversa ("Adicionar número"), precisa ser responsável pelo número.
    if (args.targets.length === 0) {
      if (!ownsChannel(args.scope, args.channel._id)) return NOT_ALLOWED_ERROR;
    } else {
      for (const c of args.targets) {
        if (!(await canSeeConversationDoc(ctx, args.scope, c))) return NOT_ALLOWED_ERROR;
      }
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Prévia
// ─────────────────────────────────────────────────────────────────────────────

export type IgnorePreview = {
  allowed: boolean;
  /** Tipo do contato: WhatsApp (telefone) ou Instagram/Messenger (identidade). */
  kind: IgnoredKind;
  refusal?: string;
  alreadyIgnored: boolean;
  channelLabel: string;
  phoneLast4: string;
  messageCount: number;
  conversationsToDelete: number;
  leadWillBeDeleted: boolean;
  contactWillBeDeleted: boolean;
  openDeal: { stageName: string } | null;
  aiHandled: boolean;
  campaignOrAdOrigin: boolean;
  conversationOnOtherNumber: boolean;
  mixedHistoryPossible: boolean;
};

/** Alvos do par: por telefone (WhatsApp) ou pelas conversas da identidade no número da Meta. */
async function resolveTargetsOfPair(ctx: ReadCtx, organizationId: Id<"organizations">, pair: ResolvedPair): Promise<IgnoreTargets> {
  if (pair.identity) {
    return await resolveIdentityIgnoreTargets(ctx, {
      organizationId,
      channel: pair.channel,
      contactId: pair.identity.contactId,
    });
  }
  return await resolveIgnoreTargets(ctx, {
    organizationId,
    channelConfigId: pair.channel._id,
    phone: pair.phone,
    knownContacts: pair.contact ? [pair.contact] : [],
  });
}

async function findExistingRow(ctx: ReadCtx, pair: ResolvedPair): Promise<Doc<"ignoredChats"> | null> {
  return pair.identity
    ? await findIgnoredIdentity(ctx, { channelConfigId: pair.channel._id, identity: pair.identity.externalId })
    : await findIgnoredChat(ctx, { channelConfigId: pair.channel._id, phone: pair.phone });
}

function pairKind(pair: ResolvedPair): IgnoredKind {
  return ignoredKindOf(pair.channel.channel) ?? "whatsapp";
}

/** "••• 4321" no WhatsApp; "" na Meta (a identidade da plataforma nunca sai, nem mascarada). */
function pairLast4(pair: ResolvedPair): string {
  return pair.identity ? "" : maskPhoneLast4(pair.phone);
}

function kindLabel(kind: IgnoredKind): string {
  return kind === "instagram" ? "Instagram" : kind === "messenger" ? "Messenger" : "WhatsApp";
}

export async function buildIgnorePreview(
  ctx: ReadCtx,
  args: { org: Doc<"organizations">; member: Doc<"teamMembers">; pair: ResolvedPair; scope: MemberScope },
): Promise<IgnorePreview> {
  const { org, pair } = args;
  const targets = await resolveTargetsOfPair(ctx, org._id, pair);
  const refusal = await ignoreRefusal(ctx, { ...args, channel: pair.channel, targets: targets.targetConversations });
  // Recusado: só o motivo e o que a pessoa já digitou/vê (número e 4 dígitos). Nada sobre o par (se já está
  // fora do CRM, quantas conversas, negócio aberto): a prévia não pode virar sonda de número alheio.
  // Aceito: quem PODE marcar (dono/admin) e já sabe o telefone inteiro descobre `alreadyIgnored`.
  if (refusal !== null) return refusedPreview(refusal, pair);
  const existing = await findExistingRow(ctx, pair);
  const portfolioOn = modulesOf(org).memberScope;
  const deleteIds = new Set<string>(targets.leadsToDelete.map((l) => l._id));

  let contactWillBeDeleted = false;
  for (const contact of targets.contacts) {
    if (await contactDeletable(ctx, contact, targets.leadsByContact.get(contact._id) ?? [], deleteIds, pair.identity?._id)) {
      contactWillBeDeleted = true;
      break;
    }
  }
  let openDeal: { stageName: string } | null = null;
  if (targets.openDealLead) {
    const stage = await ctx.db.get(targets.openDealLead.stageId);
    openDeal = { stageName: stage?.name ?? "Funil" };
  }
  const targetLeads = [...targets.leadsToDelete, ...targets.keptLeads];
  let aiHandled = targets.targetConversations.some((c) => c.firstResponderType === "ai");
  for (const lead of targetLeads) {
    if (aiHandled) break;
    if (lead.assignedTo) aiHandled = (await ctx.db.get(lead.assignedTo))?.type === "ai";
  }
  let campaignOrAdOrigin = targetLeads.some((l) => l.attribution !== undefined);
  for (const c of targets.targetConversations) {
    if (campaignOrAdOrigin) break;
    const recipient = await ctx.db
      .query("campaignRecipients")
      .withIndex("by_conversation", (q) => q.eq("conversationId", c._id))
      .first();
    campaignOrAdOrigin = recipient !== null;
  }
  const hasTargets = targets.targetConversations.length > 0;
  const mixedHistoryPossible =
    !pair.identity && !portfolioOn && hasTargets && (await whatsappChannelsOf(ctx, org._id)).length >= 2;
  return {
    allowed: true,
    kind: pairKind(pair),
    alreadyIgnored: existing !== null,
    channelLabel: channelLabel(pair.channel),
    phoneLast4: pairLast4(pair),
    messageCount: targets.targetConversations.reduce((n, c) => n + (c.messageCount ?? 0), 0),
    conversationsToDelete: targets.targetConversations.length,
    leadWillBeDeleted: targets.leadsToDelete.length > 0,
    contactWillBeDeleted,
    openDeal,
    aiHandled,
    campaignOrAdOrigin,
    conversationOnOtherNumber: !pair.identity && !portfolioOn && !hasTargets && targets.hasOtherNumberConversation,
    mixedHistoryPossible,
  };
}

function refusedPreview(refusal: string, pair: ResolvedPair): IgnorePreview {
  return {
    allowed: false,
    refusal,
    kind: pairKind(pair),
    alreadyIgnored: false,
    channelLabel: channelLabel(pair.channel),
    phoneLast4: pairLast4(pair),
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

// ─────────────────────────────────────────────────────────────────────────────
// Marcar
// ─────────────────────────────────────────────────────────────────────────────

export type SetChatIgnoredResult = {
  ignoredChatId: Id<"ignoredChats">;
  alreadyIgnored: boolean;
  conversationsToDelete: number;
  leadsToDelete: number;
};

/** Grafia a gravar: a do WhatsApp de um contato existente (JID real), senão a recebida. */
function storedPhone(phone: string, contacts: ReadonlyArray<Doc<"contacts">>): string {
  const candidates = ignoredPhoneCandidates(phone);
  for (const c of contacts) {
    const wa = (c.whatsappNumber ?? "").replace(/\D+/g, "");
    if (wa && candidates.includes(wa)) return wa;
  }
  return candidates[0] ?? phone;
}

export async function setChatIgnoredCore(
  ctx: MutationCtx,
  args: {
    org: Doc<"organizations">;
    member: Doc<"teamMembers">;
    pair: ResolvedPair;
    ack: boolean;
  },
): Promise<SetChatIgnoredResult> {
  const { org, member, pair } = args;
  const channel = pair.channel;
  if (channel.organizationId !== org._id || member.organizationId !== org._id) throw new ConvexError(NOT_ALLOWED_ERROR);
  if (channel.channel !== "whatsapp" && !pair.identity) throw new ConvexError(WHATSAPP_ONLY_ERROR);
  const now = Date.now();
  const scope = await loadMemberScope(ctx, member, org);
  const targets = await resolveTargetsOfPair(ctx, org._id, pair);
  const refusal = await ignoreRefusal(ctx, { org, member, channel, scope, targets: targets.targetConversations });
  if (refusal) throw new ConvexError(refusal);
  if (args.ack !== true) throw new ConvexError(ACK_ERROR);

  const existing = await findExistingRow(ctx, pair);
  if (existing) {
    // Repetição (ou sobra de um ingest atrasado): sem linha nova nem contagem; a limpeza é idempotente.
    if (targets.targetConversations.length > 0) {
      for (const c of targets.targetConversations) await quietConversation(ctx, c, member, now);
      await scheduleIgnoreCleanup(ctx, { organizationId: org._id, channelConfigId: channel._id, actorId: member._id, targets, quietedAt: now });
    }
    return {
      ignoredChatId: existing._id,
      alreadyIgnored: true,
      conversationsToDelete: targets.targetConversations.length,
      leadsToDelete: targets.leadsToDelete.length,
    };
  }

  const identity = pair.identity;
  // Meta: `phone` fica "" e a chave é a identidade; a linha da identidade some AGORA (nome/@usuário saem do
  // banco e a pessoa não é religada: o portão descarta o que chegar antes de recriá-la).
  const phone = identity ? "" : storedPhone(pair.phone, targets.contacts);
  const ignoredChatId = await ctx.db.insert("ignoredChats", {
    organizationId: org._id,
    channelConfigId: channel._id,
    phone,
    ...(identity ? { identity: identity.externalId } : {}),
    setBy: member._id,
    setAt: now,
  });
  if (identity) await ctx.db.delete(identity._id);
  await ctx.db.patch(channel._id, { ignoredCount: (channel.ignoredCount ?? 0) + 1, updatedAt: now });

  const targetIds = new Set<string>(targets.targetConversations.map((c) => c._id));
  for (const c of targets.targetConversations) await quietConversation(ctx, c, member, now);
  await deletePendingActionsOf(ctx, org._id, targetIds);

  const label = channelLabel(channel);
  const isMeta = identity !== null;
  const last4 = isMeta ? "" : maskPhoneLast4(phone);
  const kind = pairKind(pair);
  await ctx.db.insert("auditLogs", {
    organizationId: org._id,
    entityType: "channelConfig",
    entityId: channel._id,
    action: "update",
    actorId: member._id,
    actorType: "human",
    metadata: {
      via: "private_contacts",
      op: "ignore",
      ignoredChatId,
      kind,
      channelLabel: label,
      ...(isMeta ? {} : { phoneLast4: last4 }),
      conversationsToDelete: targets.targetConversations.length,
      leadsToDelete: targets.leadsToDelete.length,
      hadOpenDeal: targets.openDealLead !== null,
    },
    description: isMeta
      ? `${member.name} tirou do CRM um contato do ${kindLabel(kind)} em ${label}`
      : `${member.name} tirou do CRM o contato ${last4} em ${label}`,
    severity: "high",
    createdAt: now,
  });
  // Timeline: só no lead que FICA (o que sai perde a timeline inteira).
  for (const lead of targets.keptLeads) {
    await ctx.db.insert("activities", {
      organizationId: org._id,
      leadId: lead._id,
      type: "note",
      actorId: member._id,
      actorType: "human",
      content: `Conversa de ${kindLabel(kind)} em ${label} tirada do CRM por ${member.name}`,
      metadata: { via: "private_contacts", channelConfigId: channel._id },
      createdAt: now,
    });
  }

  if (targets.openDealLead) {
    const stage = await ctx.db.get(targets.openDealLead.stageId);
    await notifyAdminsOfRemovedDeal(ctx, { org, actor: member, channel, label, last4, stageName: stage?.name });
  }

  if (targets.targetConversations.length > 0) {
    await scheduleIgnoreCleanup(ctx, { organizationId: org._id, channelConfigId: channel._id, actorId: member._id, targets, quietedAt: now });
  }
  // Ingest com snapshot do número de ANTES da marcação pode gravar segundos depois: uma varredura barata.
  await ctx.scheduler.runAfter(SWEEP_DELAY_MS, internal.ignoredChats.internalSweepIgnoredChat, { ignoredChatId });

  return {
    ignoredChatId,
    alreadyIgnored: false,
    conversationsToDelete: targets.targetConversations.length,
    leadsToDelete: targets.leadsToDelete.length,
  };
}

/**
 * A conversa some do inbox e fica muda na hora (a limpeza vem depois, por job): arquivada, IA pausada
 * (condição 4, rechecada no claim e no commit), agendadas canceladas, follow-ups cancelados, repasse
 * pendente cancelado.
 */
async function quietConversation(
  ctx: MutationCtx,
  conversation: Doc<"conversations">,
  actor: Doc<"teamMembers">,
  now: number,
): Promise<void> {
  await ctx.db.patch(conversation._id, {
    archivedAt: conversation.archivedAt ?? now,
    // Só a marca de resposta humana sai; a de pausa feita por agente fica como sempre ficou (o agente a retoma).
    ...aiPauseFields(Number.MAX_SAFE_INTEGER, conversation.aiPausedByAgentId),
    ...unreadFields(0),
    updatedAt: now,
  });
  const scheduled = await ctx.db
    .query("scheduledMessages")
    .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversation._id).eq("status", "pending"))
    .take(50);
  for (const row of scheduled) {
    if (row.scheduledFunctionId) await ctx.scheduler.cancel(row.scheduledFunctionId as never);
    await ctx.db.patch(row._id, { status: "canceled", scheduledFunctionId: undefined });
  }
  for (const followUp of await pendingFollowUpsForConversation(ctx, conversation._id)) {
    await resolveFollowUpOutcome(ctx, followUp._id, { kind: "canceled", reason: "conversa_removida" });
  }
  const pending = await ctx.db
    .query("handoffs")
    .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversation._id).eq("status", "pending"))
    .take(20);
  for (const handoff of pending) {
    await ctx.db.patch(handoff._id, {
      status: "canceled",
      resolvedBy: actor._id,
      resolvedAt: now,
      metadata: { ...(handoff.metadata ?? {}), reason: "private_contact" },
    });
    if (handoff.leadId) {
      const lead = await ctx.db.get(handoff.leadId);
      if (lead?.handoffState) await ctx.db.patch(lead._id, { handoffState: undefined, updatedAt: now });
    }
  }
}

/** Ações pendentes do Copiloto/Telegram endereçadas às conversas (a prévia delas tem o texto): saem. */
async function deletePendingActionsOf(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  conversationIds: ReadonlySet<string>,
): Promise<number> {
  if (conversationIds.size === 0) return 0;
  let deleted = 0;
  for (const action of await loadPendingActionsForRelation(ctx, organizationId)) {
    const target = action.args.conversationId;
    if (!CONVERSATION_PENDING_TOOLS.has(action.tool) || typeof target !== "string" || !conversationIds.has(target)) continue;
    await ctx.db.delete(action._id);
    deleted++;
  }
  return deleted;
}

/** Sino dos admins/gerentes humanos (menos quem marcou). Sem nome nem telefone: etapa, número, 4 dígitos. */
async function notifyAdminsOfRemovedDeal(
  ctx: MutationCtx,
  args: {
    org: Doc<"organizations">;
    actor: Doc<"teamMembers">;
    channel: Doc<"channelConfigs">;
    label: string;
    /** "" na Meta (sem telefone). */
    last4: string;
    stageName?: string;
  },
): Promise<void> {
  const members = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization", (q) => q.eq("organizationId", args.org._id))
    .take(200);
  for (const m of members) {
    if (m.type !== "human" || (m.role !== "admin" && m.role !== "manager")) continue;
    // Quem marcou não se avisa (o `createNotification` já ignora ator = destinatário; explícito aqui).
    if (m._id === args.actor._id) continue;
    await createNotification(ctx, {
      organizationId: args.org._id,
      memberId: m._id,
      type: "private_contact_removed",
      copyFor: (locale) => notificationCopy({
        type: "private_contact_removed",
        actorName: args.actor.name,
        stageName: args.stageName,
        channelName: args.label,
        ...(args.last4 ? { phoneLast4: args.last4 } : {}),
      }, { locale }),
      channelConfigId: args.channel._id,
      data: args.last4 ? { phoneLast4: args.last4 } : {},
      actorId: args.actor._id,
      org: args.org,
    });
  }
}

async function scheduleIgnoreCleanup(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    channelConfigId: Id<"channelConfigs">;
    actorId: Id<"teamMembers">;
    targets: IgnoreTargets;
    /** `archivedAt` que `quietConversation` gravou agora (conversa que muda de número é desarquivada só se for este). */
    quietedAt: number;
    /** Varredura: leads sem conversa criados pelo ingest atrasado (saem como os outros). */
    extraLeadIds?: ReadonlyArray<Id<"leads">>;
  },
): Promise<void> {
  const leadIds = new Set<Id<"leads">>(args.targets.leadsToDelete.map((l) => l._id));
  for (const id of args.extraLeadIds ?? []) leadIds.add(id);
  await ctx.scheduler.runAfter(0, internal.ignoredChats.internalCleanupIgnoredChat, {
    organizationId: args.organizationId,
    channelConfigId: args.channelConfigId,
    actorId: args.actorId,
    conversationIds: args.targets.targetConversations.map((c) => c._id),
    leadIdsToDelete: [...leadIds],
    contactIds: args.targets.contacts.map((c) => c._id),
    phase: "redact",
    quietedAt: args.quietedAt,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Voltar
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Tira a linha (a entrada reabre; nada volta). Vale com o módulo DESLIGADO. Pode: quem marcou (humano
 * ativo), responsável pelo número, ou quem a política deixa marcar naquele número; com a Carteira ligada o
 * restrito precisa ser quem marcou ou responsável pelo número (`anyAgent` não reabre número alheio).
 */
export async function canUnsetChatIgnored(
  ctx: ReadCtx,
  args: { org: Doc<"organizations">; member: Doc<"teamMembers">; row: Doc<"ignoredChats">; channel: Doc<"channelConfigs"> | null },
): Promise<boolean> {
  const { org, member, row, channel } = args;
  if (row.organizationId !== org._id || member.organizationId !== org._id) return false;
  if (member.type !== "human") return false;
  const isSetter = row.setBy === member._id;
  const isOwner = channel?.ownerMemberIds?.includes(member._id) === true;
  if (isSetter || isOwner) return true;
  if (channel === null || !canIgnore(member, policyOf(org), channel)) return false;
  const scope = await loadMemberScope(ctx, member, org);
  return scope.all || ownsChannel(scope, row.channelConfigId);
}

export async function unsetChatIgnoredCore(
  ctx: MutationCtx,
  args: { org: Doc<"organizations">; member: Doc<"teamMembers">; row: Doc<"ignoredChats"> },
): Promise<void> {
  const { org, member, row } = args;
  const channel = row.organizationId === org._id ? await ctx.db.get(row.channelConfigId) : null;
  if (!(await canUnsetChatIgnored(ctx, { org, member, row, channel }))) throw new ConvexError(UNSET_NOT_ALLOWED_ERROR);

  const now = Date.now();
  await ctx.db.delete(row._id);
  if (channel) {
    await ctx.db.patch(channel._id, { ignoredCount: Math.max(0, (channel.ignoredCount ?? 0) - 1), updatedAt: now });
  }
  const label = channel ? channelLabel(channel) : "número removido";
  const isMeta = row.identity !== undefined;
  const last4 = isMeta ? "" : maskPhoneLast4(row.phone);
  await ctx.db.insert("auditLogs", {
    organizationId: org._id,
    entityType: "channelConfig",
    entityId: row.channelConfigId,
    action: "update",
    actorId: member._id,
    actorType: "human",
    metadata: {
      via: "private_contacts",
      op: "unignore",
      ignoredChatId: row._id,
      channelLabel: label,
      ...(isMeta ? { kind: ignoredKindOf(channel?.channel ?? "") ?? "instagram" } : { phoneLast4: last4 }),
      setBy: row.setBy,
      moduleEnabled: privateContactsEnabled(org),
    },
    description: isMeta
      ? `${member.name} devolveu ao CRM um contato do ${channel?.channel === "messenger" ? "Messenger" : "Instagram"} em ${label}`
      : `${member.name} devolveu ao CRM o contato ${last4} em ${label}`,
    severity: "medium",
    createdAt: now,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Limpar (job)
// ─────────────────────────────────────────────────────────────────────────────

export type CleanupArgs = {
  organizationId: Id<"organizations">;
  channelConfigId: Id<"channelConfigs">;
  actorId: Id<"teamMembers">;
  conversationIds: Id<"conversations">[];
  leadIdsToDelete: Id<"leads">[];
  contactIds: Id<"contacts">[];
  phase: "redact" | "heads";
  contactIdsToDelete?: Id<"contacts">[];
  auditCursor?: { entity: number; after: number };
  quietedAt?: number;
};

export type CleanupStats = {
  phase: "redact" | "heads" | "done";
  auditRowsRead: number;
  auditRowsPatched: number;
  notificationsDeleted: number;
  handoffsDeleted: number;
  leadsDeleted: number;
  contactsDeleted: number;
  conversationsHandedOff: number;
  /** Conversas que deixaram de ser do número marcado antes da fase `heads`: ficam. */
  conversationsSkipped: number;
  rescheduled: boolean;
};

type AuditEntity = { type: "lead" | "conversation" | "handoff" | "contact"; id: string };

/** Repasses das conversas-alvo e dos leads que saem (ordem estável entre execuções). */
async function handoffIdsOf(
  ctx: ReadCtx,
  conversationIds: ReadonlyArray<Id<"conversations">>,
  leadIds: ReadonlyArray<Id<"leads">>,
): Promise<Id<"handoffs">[]> {
  const ids = new Set<Id<"handoffs">>();
  for (const conversationId of conversationIds) {
    for (const status of HANDOFF_STATUSES) {
      const rows = await ctx.db
        .query("handoffs")
        .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversationId).eq("status", status))
        .take(50);
      for (const h of rows) ids.add(h._id);
    }
  }
  for (const leadId of leadIds) {
    const rows = await ctx.db.query("handoffs").withIndex("by_lead", (q) => q.eq("leadId", leadId)).take(50);
    for (const h of rows) ids.add(h._id);
  }
  return [...ids].sort();
}

export async function runIgnoreCleanupStep(ctx: MutationCtx, args: CleanupArgs): Promise<CleanupStats> {
  const stats: CleanupStats = {
    phase: args.phase,
    auditRowsRead: 0,
    auditRowsPatched: 0,
    notificationsDeleted: 0,
    handoffsDeleted: 0,
    leadsDeleted: 0,
    contactsDeleted: 0,
    conversationsHandedOff: 0,
    conversationsSkipped: 0,
    rescheduled: false,
  };
  const now = Date.now();
  const deleteLeadIds = new Set<string>(args.leadIdsToDelete);

  // Docs vivos (nunca nos argumentos: só ids).
  const conversations = (await Promise.all(args.conversationIds.map((id) => ctx.db.get(id)))).filter(
    (c): c is Doc<"conversations"> => c !== null && c.organizationId === args.organizationId,
  );
  const contacts = (await Promise.all(args.contactIds.map((id) => ctx.db.get(id)))).filter(
    (c): c is Doc<"contacts"> => c !== null && c.organizationId === args.organizationId,
  );

  let contactIdsToDelete = args.contactIdsToDelete;
  if (contactIdsToDelete === undefined) {
    contactIdsToDelete = [];
    for (const contact of contacts) {
      const leads = (
        await ctx.db
          .query("leads")
          .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
          .take(IGNORE_LEADS_CAP + 1)
      ).filter((l) => l.organizationId === args.organizationId);
      if (await contactDeletable(ctx, contact, leads, deleteLeadIds)) contactIdsToDelete.push(contact._id);
    }
  }

  if (args.phase === "redact") {
    const handoffIds = await handoffIdsOf(ctx, args.conversationIds, args.leadIdsToDelete);
    const leadIdsForTitles = new Set<Id<"leads">>(args.leadIdsToDelete);
    for (const c of conversations) if (c.leadId) leadIdsForTitles.add(c.leadId);
    const titleLeads = (await Promise.all([...leadIdsForTitles].map((id) => ctx.db.get(id)))).filter(
      (l): l is Doc<"leads"> => l !== null && l.organizationId === args.organizationId,
    );
    const needles = buildNeedles({
      names: [
        ...titleLeads.map((l) => l.title),
        ...contacts.map((c) => [c.firstName, c.lastName].filter(Boolean).join(" ")),
      ],
      phones: contacts.flatMap((c) => [c.phone, c.whatsappNumber]),
      emails: contacts.map((c) => c.email),
    });
    const entities: AuditEntity[] = [
      ...args.leadIdsToDelete.map((id) => ({ type: "lead" as const, id })),
      ...args.conversationIds.map((id) => ({ type: "conversation" as const, id })),
      ...handoffIds.map((id) => ({ type: "handoff" as const, id })),
      ...contactIdsToDelete.map((id) => ({ type: "contact" as const, id })),
    ];
    let cursor = args.auditCursor ?? { entity: 0, after: 0 };
    let capped = false;
    outer: while (cursor.entity < entities.length) {
      const entity = entities[cursor.entity];
      const room = CLEANUP_AUDIT_READ_CAP - stats.auditRowsRead;
      if (room <= 0) {
        capped = true;
        break;
      }
      const pageSize = Math.min(room, 100);
      const after = cursor.after;
      const page = await ctx.db
        .query("auditLogs")
        .withIndex("by_entity", (q) => q.eq("entityType", entity.type).eq("entityId", entity.id).gt("_creationTime", after))
        .take(pageSize);
      for (const row of page) {
        stats.auditRowsRead++;
        if (row.organizationId === args.organizationId) {
          const patch = redactAuditRowPatch(row, needles, now);
          if (patch) {
            if (stats.auditRowsPatched >= CLEANUP_AUDIT_PATCH_CAP) {
              stats.auditRowsRead--;
              capped = true;
              break outer;
            }
            await ctx.db.patch(row._id, patch);
            stats.auditRowsPatched++;
          }
        }
        cursor = { entity: cursor.entity, after: row._creationTime };
      }
      if (page.length < pageSize) cursor = { entity: cursor.entity + 1, after: 0 };
    }
    if (capped) {
      await ctx.scheduler.runAfter(0, internal.ignoredChats.internalCleanupIgnoredChat, {
        ...cleanupJobArgs(args),
        phase: "redact",
        contactIdsToDelete,
        auditCursor: cursor,
      });
      stats.rescheduled = true;
      logCleanup(stats);
      return stats;
    }
    stats.phase = "heads";
  }

  // ── Fase heads ──
  // Carteira desligada: a conversa pode ter passado para OUTRO número desde a marcação (ou entre execuções).
  // A que não é mais do número marcado fica, com o lead dela (`releaseConversation`).
  const memo: { singleWhatsapp?: boolean } = {};
  const live: Doc<"conversations">[] = [];
  for (const c of conversations) {
    if (await conversationOnNumber(ctx, c, args.channelConfigId, memo)) live.push(c);
    else {
      await releaseConversation(ctx, c, args.quietedAt, now);
      stats.conversationsSkipped++;
    }
  }
  const liveIds = new Set<string>(live.map((c) => c._id));

  // Recheque de cada lead: só sai se TODAS as conversas dele ainda são alvo (uma nova em outro canal/número,
  // ou uma que mudou de número, faz o lead ficar). Lead sem conversa nenhuma (varredura: ingest atrasado
  // criou contato/lead e o reforço descartou a mensagem) também sai.
  const leadsNow: Doc<"leads">[] = [];
  for (const leadId of args.leadIdsToDelete) {
    const lead = await ctx.db.get(leadId);
    if (!lead || lead.organizationId !== args.organizationId) continue;
    const convs = await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", lead._id)).take(LEAD_CONVERSATIONS_SCAN);
    if (convs.length >= LEAD_CONVERSATIONS_SCAN || !convs.every((c) => liveIds.has(c._id))) continue;
    leadsNow.push(lead);
  }
  const deleteNowIds = new Set<string>(leadsNow.map((l) => l._id));

  const budget: WriteBudget = { left: CLEANUP_HEADS_BUDGET };
  const liveHandoffIds = await handoffIdsOf(ctx, live.map((c) => c._id), leadsNow.map((l) => l._id));
  const done = await deleteSideRows(ctx, args, live, liveHandoffIds, deleteNowIds, budget, stats);
  if (!done) {
    await ctx.scheduler.runAfter(0, internal.ignoredChats.internalCleanupIgnoredChat, {
      ...cleanupJobArgs(args),
      phase: "heads",
      contactIdsToDelete,
    });
    stats.rescheduled = true;
    logCleanup(stats);
    return stats;
  }

  const deletedLeads: Id<"leads">[] = [];
  const deletedContacts: Id<"contacts">[] = [];
  // Candidatos da primeira execução (a redação precisou deles); a decisão é refeita aqui, na hora de apagar.
  const contactCandidates = new Set<string>(contactIdsToDelete);
  for (const lead of leadsNow) {
    const deleteContact =
      lead.contactId !== undefined &&
      contactCandidates.has(lead.contactId) &&
      (await contactStillDeletable(ctx, args.organizationId, lead.contactId, deleteNowIds));
    const { deletedContactId } = await hardDeleteLead(ctx, {
      lead,
      actorId: args.actorId,
      actorType: "human",
      deleteContact,
      redactPersonalData: true,
    });
    deletedLeads.push(lead._id);
    stats.leadsDeleted++;
    if (deletedContactId) {
      deletedContacts.push(deletedContactId);
      stats.contactsDeleted++;
    }
  }
  await scheduleLeadCascade(ctx, { organizationId: args.organizationId, leadIds: deletedLeads, contactIds: deletedContacts });

  // Conversa cujo lead FICA (ou sem lead): sai sozinha pela continuação da exclusão de conversa. Só as que
  // AINDA são do número (`live`, relidas nesta mesma transação).
  const deletedLeadSet = new Set<string>(deletedLeads);
  for (const c of live) {
    if (c.leadId && deletedLeadSet.has(c.leadId)) continue;
    const leadGone = c.leadId ? (await ctx.db.get(c.leadId)) === null : false;
    await ctx.scheduler.runAfter(0, internal.conversations.internalContinueOrphanDelete, {
      conversationId: c._id,
      ...(leadGone && c.leadId ? { leadId: c.leadId } : {}),
    });
    stats.conversationsHandedOff++;
  }
  stats.phase = "done";
  logCleanup(stats);
  return stats;
}

/**
 * Conversa que deixou de ser do número marcado (Carteira desligada, o contato falou por outro número): fica.
 * Volta do arquivo SÓ se fomos nós que arquivamos (`archivedAt` igual ao instante gravado por
 * `quietConversation`). A pausa da IA fica: `MAX_SAFE_INTEGER` também é a pausa manual e a do repasse,
 * então não dá para saber se fomos nós; quem atende retoma a IA na conversa.
 */
async function releaseConversation(
  ctx: MutationCtx,
  c: Doc<"conversations">,
  quietedAt: number | undefined,
  now: number,
): Promise<void> {
  if (quietedAt === undefined || c.archivedAt !== quietedAt) return;
  await ctx.db.patch(c._id, { archivedAt: undefined, updatedAt: now });
}

/** O contato ainda pode sair? Relido na hora (agendamento/identidade/grupo novos entre as fases o mantêm). */
async function contactStillDeletable(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  contactId: Id<"contacts">,
  leadIdsToDelete: ReadonlySet<string>,
): Promise<boolean> {
  const contact = await ctx.db.get(contactId);
  if (!contact || contact.organizationId !== organizationId) return false;
  const leads = (
    await ctx.db.query("leads").withIndex("by_contact", (q) => q.eq("contactId", contactId)).take(IGNORE_LEADS_CAP + 1)
  ).filter((l) => l.organizationId === organizationId);
  return await contactDeletable(ctx, contact, leads, leadIdsToDelete);
}

function cleanupJobArgs(args: CleanupArgs) {
  return {
    organizationId: args.organizationId,
    channelConfigId: args.channelConfigId,
    actorId: args.actorId,
    conversationIds: args.conversationIds,
    leadIdsToDelete: args.leadIdsToDelete,
    contactIds: args.contactIds,
    ...(args.quietedAt !== undefined ? { quietedAt: args.quietedAt } : {}),
  };
}

/** Só contagens (nunca nome, telefone nem id de contato). */
function logCleanup(stats: CleanupStats): void {
  console.log("[ignoredChats] limpeza", stats);
}

/**
 * Avisos (o texto tem nome e prévia da mensagem: APAGADOS, lidos ou não), buffer do relay e, quando o lead
 * fica, os repasses da conversa (o resumo tem o conteúdo). `false` = orçamento acabou (re-agenda).
 */
async function deleteSideRows(
  ctx: MutationCtx,
  args: CleanupArgs,
  conversations: ReadonlyArray<Doc<"conversations">>,
  handoffIds: ReadonlyArray<Id<"handoffs">>,
  deleteLeadIds: ReadonlySet<string>,
  budget: WriteBudget,
  stats: CleanupStats,
): Promise<boolean> {
  for (const c of conversations) {
    while (budget.left > 0) {
      const rows = await ctx.db
        .query("notifications")
        .withIndex("by_conversation_and_read", (q) => q.eq("conversationId", c._id))
        .take(Math.min(budget.left, 100));
      if (rows.length === 0) break;
      for (const n of rows) {
        await ctx.db.delete(n._id);
        budget.left--;
        stats.notificationsDeleted++;
      }
    }
    while (budget.left > 0) {
      const rows = await ctx.db
        .query("telegramRelayBuffer")
        .withIndex("by_conversation_and_member", (q) => q.eq("conversationId", c._id))
        .take(Math.min(budget.left, 50));
      if (rows.length === 0) break;
      for (const r of rows) {
        await ctx.db.delete(r._id);
        budget.left--;
      }
    }
  }
  for (const handoffId of handoffIds) {
    while (budget.left > 0) {
      const rows = await ctx.db
        .query("notifications")
        .withIndex("by_handoff_and_read", (q) => q.eq("handoffId", handoffId))
        .take(Math.min(budget.left, 100));
      if (rows.length === 0) break;
      for (const n of rows) {
        await ctx.db.delete(n._id);
        budget.left--;
        stats.notificationsDeleted++;
      }
    }
  }
  if (budget.left <= 0) return false;
  for (const handoffId of handoffIds) {
    if (budget.left <= 0) return false;
    const handoff = await ctx.db.get(handoffId);
    if (!handoff || handoff.organizationId !== args.organizationId) continue;
    // Lead que sai: a cascata do lead apaga o repasse. Lead que fica: sai aqui.
    if (handoff.leadId && deleteLeadIds.has(handoff.leadId)) continue;
    await ctx.db.delete(handoff._id);
    budget.left--;
    stats.handoffsDeleted++;
  }
  return budget.left > 0;
}

// ─────────────────────────────────────────────────────────────────────────────
// Varredura (+120 s) e cascata do número excluído
// ─────────────────────────────────────────────────────────────────────────────

async function findIdentityRow(
  ctx: ReadCtx,
  channel: Doc<"channelConfigs">,
  externalId: string,
): Promise<Doc<"contactChannelIdentities"> | null> {
  const identity = await ctx.db
    .query("contactChannelIdentities")
    .withIndex("by_channel_config_and_external_id", (q) => q.eq("channelConfigId", channel._id).eq("externalId", externalId))
    .first();
  return identity && identity.organizationId === channel.organizationId ? identity : null;
}

/**
 * Re-resolve o par e limpa o que um ingest com snapshot velho gravou a partir da marcação (folga de 60 s):
 *  - conversas do número criadas desde então (silencia agora, limpeza pelo job);
 *  - leads SEM nenhuma conversa criados desde então, de contatos do par, sem número ou do número marcado
 *    (corrida: a marcação caiu entre o portão da action e `internalRouteInbound`; contato/lead nasceram e o
 *    reforço descartou a mensagem). Saem pelo mesmo job (redação + `hardDeleteLead` redigido).
 * Devolve quantas conversas + leads sem conversa entraram na limpeza.
 */
export async function sweepIgnoredChat(ctx: MutationCtx, ignoredChatId: Id<"ignoredChats">): Promise<number> {
  const row = await ctx.db.get(ignoredChatId);
  if (!row) return 0;
  const since = row.setAt - SWEEP_SLACK_MS;
  let targets: IgnoreTargets;
  if (row.identity !== undefined) {
    // Meta: a marcação apagou a identidade; um ingest com snapshot velho pode tê-la recriado (contato e lead
    // novos). Acha pela chave, apaga de novo e limpa o que ela trouxe.
    const channel = await ctx.db.get(row.channelConfigId);
    const identity = channel ? await findIdentityRow(ctx, channel, row.identity) : null;
    if (!channel || !identity) return 0;
    targets = await resolveIdentityIgnoreTargets(ctx, {
      organizationId: row.organizationId,
      channel,
      contactId: identity.contactId,
      createdSince: since,
    });
    await ctx.db.delete(identity._id);
  } else {
    targets = await resolveIgnoreTargets(ctx, {
      organizationId: row.organizationId,
      channelConfigId: row.channelConfigId,
      phone: row.phone,
      createdSince: since,
    });
  }
  const orphanLeads: Id<"leads">[] = [];
  for (const contact of targets.contacts) {
    for (const lead of targets.leadsByContact.get(contact._id) ?? []) {
      if (lead.createdAt < since) continue;
      if (lead.channelConfigId !== undefined && lead.channelConfigId !== row.channelConfigId) continue;
      const anyConversation = await ctx.db
        .query("conversations")
        .withIndex("by_lead", (q) => q.eq("leadId", lead._id))
        .first();
      if (!anyConversation) orphanLeads.push(lead._id);
    }
  }
  const found = targets.targetConversations.length + orphanLeads.length;
  if (found === 0) return 0;
  const setter = await ctx.db.get(row.setBy);
  const now = Date.now();
  for (const c of targets.targetConversations) {
    if (setter) await quietConversation(ctx, c, setter, now);
  }
  await scheduleIgnoreCleanup(ctx, {
    organizationId: row.organizationId,
    channelConfigId: row.channelConfigId,
    actorId: row.setBy,
    targets,
    quietedAt: now,
    extraLeadIds: orphanLeads,
  });
  console.log("[ignoredChats] varredura", { conversations: targets.targetConversations.length, leadsWithoutConversation: orphanLeads.length });
  return found;
}

/**
 * Número excluído com gente fora do CRM: UMA linha de auditoria `high` dizendo quantas marcações somem
 * junto (sem telefone). Chamada por `channelConfigs.deleteChannelConfig`, que ainda tem o doc; as linhas
 * saem depois na cascata (`deleteIgnoredChatsOfChannel`).
 */
export async function auditIgnoredListDroppedWithChannel(
  ctx: MutationCtx,
  args: { channel: Doc<"channelConfigs">; actor: Doc<"teamMembers">; now: number },
): Promise<void> {
  const rows = args.channel.ignoredCount ?? 0;
  if (rows <= 0) return;
  const label = channelLabel(args.channel);
  await ctx.db.insert("auditLogs", {
    organizationId: args.channel.organizationId,
    entityType: "channelConfig",
    entityId: args.channel._id,
    action: "delete",
    actorId: args.actor._id,
    actorType: args.actor.type === "ai" ? "ai" : "human",
    metadata: { via: "private_contacts", op: "drop_with_channel", channelLabel: label, rows },
    description: `${rows} contato(s) fora do CRM em ${label} deixaram de valer com a exclusão do número`,
    severity: "high",
    createdAt: args.now,
  });
}

/**
 * Cascata de exclusão do NÚMERO (`groupChats.internalCascadeDeleteChannelGroups`): as linhas do número
 * saem (o telefone guardado não serve a mais nada). `false` = orçamento acabou.
 */
export async function deleteIgnoredChatsOfChannel(
  ctx: MutationCtx,
  channelConfigId: Id<"channelConfigs">,
  budget: WriteBudget,
): Promise<boolean> {
  while (budget.left > 0) {
    const rows = await ctx.db
      .query("ignoredChats")
      .withIndex("by_channel_config_and_phone", (q) => q.eq("channelConfigId", channelConfigId))
      .take(Math.min(budget.left, 100));
    if (rows.length === 0) return true;
    for (const r of rows) {
      await ctx.db.delete(r._id);
      budget.left--;
    }
  }
  const left = await ctx.db
    .query("ignoredChats")
    .withIndex("by_channel_config_and_phone", (q) => q.eq("channelConfigId", channelConfigId))
    .first();
  return left === null;
}
