/**
 * "Criar lead deste membro" (D3) — núcleo compartilhado.
 *
 * Duas superfícies precisam EXATAMENTE do mesmo comportamento: a mutation do
 * painel de membros (`groupChats.createLeadFromMember`, F2) e a tool do
 * copiloto (`createLeadFromGroupMember`, F4). Duplicar significaria, um dia,
 * uma delas criar a conversa 1:1 e a outra não.
 *
 * Vive em `lib/` porque `copilot.ts` não pode importar `groupChats.ts` (o
 * módulo de grupos agenda internals e o ciclo degradaria a inferência da API
 * gerada). As PERMISSÕES ficam com o chamador: a mutation usa
 * `requirePermission`, a tool usa `assertAgentCan` — gates diferentes para
 * atores diferentes, mesma escrita no banco.
 */
import { MutationCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import {
  ensureLeadForContact,
  findAttendantForChannel,
  findOrCreateContactByPhone,
  findContactsByPhoneCandidates,
} from "./inboundRouting";
import { channelConfigPatchFor } from "./conversationListFields";
import { findParticipantByKey, patchParticipantByKey } from "./groupParticipantsStore";
import { contactRelationMirrorFor } from "./contactRelationGuard";
import { emitConversationCreated } from "./conversationEvents";
import { assertPairNotIgnored } from "./ignoredChatsGate";

export interface GroupMemberLeadResult {
  contactId: Id<"contacts">;
  leadId: Id<"leads">;
  conversationId: Id<"conversations">;
  created: boolean;
  memberName: string;
}

export async function createLeadFromGroupMemberCore(
  ctx: MutationCtx,
  args: {
    group: Doc<"groupChats">;
    participantKey: string;
    actorId: Id<"teamMembers">;
    actorType: "human" | "ai";
    /** Sufixo da descrição do audit (ex.: " (via Copiloto)"). */
    via?: string;
  }
): Promise<GroupMemberLeadResult> {
  const { group } = args;
  const participant = await findParticipantByKey(ctx, group, args.participantKey);
  if (!participant) throw new Error("Membro não encontrado neste grupo");
  // Sem telefone não há contato possível: no modo LID o número só aparece em
  // `PhoneNumber` do `/group/info`, e quem fecha a privacidade não o expõe.
  const phone = participant.phone;
  if (!phone) {
    throw new Error("Este membro não expõe o telefone — não dá para criar o lead");
  }

  const config = await ctx.db.get(group.channelConfigId);
  // Contatos fora do CRM neste número: nem contato, nem lead, nem conversa 1:1 (doc do número já lido).
  if (config) await assertPairNotIgnored(ctx, config, phone);

  const existingContact = (await findContactsByPhoneCandidates(ctx, group.organizationId, phone))[0] ?? null;

  const contactId = await findOrCreateContactByPhone(ctx, {
    organizationId: group.organizationId,
    phone,
    firstName: participant.name,
    phoneIsChannelJid: true,
  });
  const org = await ctx.db.get(group.organizationId);
  const attendant = config ? await findAttendantForChannel(ctx, org, config) : null;
  const pipeline = attendant?.agentProfile?.pipelineConfig;
  const leadId = await ensureLeadForContact(ctx, {
    organizationId: group.organizationId,
    contactId,
    preferredBoardId: pipeline?.boardId,
    preferredStageId: pipeline?.initialStageId,
    // Carteira por responsável: o lead do membro é o do número do grupo (lib/leadChannel.ts).
    portfolioChannel: { _id: group.channelConfigId, ownerMemberIds: config?.ownerMemberIds },
    inboundChannel: "whatsapp",
  });

  // Conversa 1:1 do lead neste canal (a do grupo é outra, `kind:"group"`) — é
  // para ela que a equipe puxa a pessoa quando o assunto é individual.
  const now = Date.now();
  const existingConversations = await ctx.db
    .query("conversations")
    .withIndex("by_lead_and_channel", (q) => q.eq("leadId", leadId).eq("channel", "whatsapp"))
    .take(20);
  let conversationId = existingConversations.find((c) => c.kind !== "group")?._id;
  if (!conversationId) {
    conversationId = await ctx.db.insert("conversations", {
      organizationId: group.organizationId,
      leadId,
      channel: "whatsapp",
      ...(await channelConfigPatchFor(ctx, {}, group.channelConfigId)),
      // Espelho do tipo de contato (PR1), como em `getOrCreateConversation`.
      ...(await contactRelationMirrorFor(ctx.db, leadId)),
      status: "active",
      messageCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    await emitConversationCreated(ctx, {
      organizationId: group.organizationId,
      conversationId,
      kind: "direct",
      channel: "whatsapp",
      leadId,
      channelConfigId: group.channelConfigId,
    });
  }

  // Marca o vínculo no grupo: da próxima vez o painel mostra o chip do contato
  // em vez de oferecer "criar lead" de novo.
  // Fase 4d: patch só da linha do membro (e do array legado se a sala ainda
  // não migrou).
  if (participant.contactId !== contactId) {
    const legacyPatch = await patchParticipantByKey(
      ctx,
      group,
      args.participantKey,
      { contactId },
      now
    );
    await ctx.db.patch(group._id, { ...legacyPatch, updatedAt: now });
  }

  const memberName = participant.name ?? phone;
  await ctx.db.insert("auditLogs", {
    organizationId: group.organizationId,
    entityType: "lead",
    entityId: leadId,
    action: "create",
    actorId: args.actorId,
    actorType: args.actorType,
    metadata: {
      name: memberName,
      groupChatId: group._id,
      groupName: group.subject,
      source: "grupo",
      ...(args.via ? { via: args.via } : {}),
    },
    description: `Criou lead a partir do membro '${memberName}' do grupo '${group.subject}'${
      args.via ? ` (via ${args.via})` : ""
    }`,
    severity: "medium",
    createdAt: now,
  });

  return { contactId, leadId, conversationId, created: existingContact === null, memberName };
}
