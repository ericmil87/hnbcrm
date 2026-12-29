/**
 * Núcleo ÚNICO de "transferir conversa" (MVP "Central"): patch de setor/
 * responsável, linha em `conversationTransfers`, mensagem interna na timeline
 * (`metadata.kind:"transfer"`), sino, activity, audit e webhook.
 *
 * Quem valida (permissão, módulo, destino na org) é o chamador:
 * `conversationRouting.transferConversation` (UI) e `demoSim` (org de
 * demonstração, com `now` retroativo).
 */
import { MutationCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { armAssumeIdle } from "./assumeIdle";
import { createNotification } from "./notify";
import { notificationCopy } from "./notificationCopy";
import { resolveEntityNotifications } from "./notificationResolve";
import { getLeadRef } from "./leadRef";
import { lastMessagePatchForId } from "./conversationListFields";
import { scheduleWebhookEvent } from "./webhookDispatch";
import { withMessageSearch } from "./messageSearch";

export async function transferConversationCore(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    toDept: Doc<"departments"> | null;
    toMember: Doc<"teamMembers"> | null;
    actor: Doc<"teamMembers">;
    note?: string;
    now: number;
  }
): Promise<Id<"conversationTransfers">> {
  const { conversation, toDept, toMember, actor, note, now } = args;
  const orgId = conversation.organizationId;
  const fromDept = conversation.departmentId ? await ctx.db.get(conversation.departmentId) : null;

  // Setor sem pessoa = volta para a FILA do setor (sai do responsável
  // anterior). Pessoa sem setor = mantém o setor atual.
  const nextDepartmentId = toDept?._id ?? conversation.departmentId;
  const nextAssignedTo = toMember ? toMember._id : toDept ? undefined : conversation.assignedTo;
  const transferId = await ctx.db.insert("conversationTransfers", {
    organizationId: orgId,
    conversationId: conversation._id,
    ...(conversation.departmentId ? { fromDepartmentId: conversation.departmentId } : {}),
    ...(toDept ? { toDepartmentId: toDept._id } : {}),
    ...(conversation.assignedTo ? { fromMemberId: conversation.assignedTo } : {}),
    ...(toMember ? { toMemberId: toMember._id } : {}),
    byMemberId: actor._id,
    byType: actor.type === "ai" ? "ai" : "human",
    ...(note ? { note } : {}),
    createdAt: now,
  });

  // Evento de sistema na timeline da conversa (nota interna, nunca sai).
  const target = [toDept?.name, toMember?.name].filter(Boolean).join(" · ");
  // leadContact: none (nota interna de transferência)
  const noteMessageId = await ctx.db.insert("messages", withMessageSearch({
    organizationId: orgId,
    conversationId: conversation._id,
    ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
    direction: "internal",
    senderId: actor._id,
    senderType: actor.type === "ai" ? "ai" : "human",
    content: `${actor.name} transferiu a conversa para ${target}${note ? ` — ${note}` : ""}`,
    contentType: "text",
    isInternal: true,
    metadata: {
      kind: "transfer",
      transfer: {
        transferId,
        fromDept: fromDept ? { _id: fromDept._id, name: fromDept.name } : null,
        toDept: toDept ? { _id: toDept._id, name: toDept.name } : null,
        toMember: toMember ? { _id: toMember._id, name: toMember.name } : null,
        note: note ?? null,
      },
    },
    createdAt: now,
  }));

  // A nota NÃO mexe em `lastMessageAt` (a ordem da lista não muda) e também
  // não vira prévia da lista: nota interna fica fora de `lastMessage*` desde a
  // onda 2 de I/O (`lastMessagePatchFor` devolve null), então o spread abaixo é
  // no-op para ela e a prévia segue sendo a última mensagem com o cliente.
  await ctx.db.patch(conversation._id, {
    departmentId: nextDepartmentId,
    assignedTo: nextAssignedTo,
    messageCount: conversation.messageCount + 1,
    updatedAt: now,
    ...(await lastMessagePatchForId(ctx, conversation, noteMessageId)),
  });

  // Transferir para uma pessoa é ela assumir: a volta à IA (`lib/assumeIdle`) recomeça a contar para ela.
  if (toMember?.type === "human") await armAssumeIdle(ctx, conversation._id, { takeoverBy: toMember._id });

  // B2: quem deixou de ser o responsável não fica com "mensagem nova"/"resposta
  // sugerida" não lidas de uma conversa que não é mais dele (porta única).
  // Exceção (re-review): fila de setor SEM pessoa e o anterior é o dono do
  // lead → ele continua sendo quem recebe (`resolveRelayRecipient`), fica.
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  const stillRecipient = !toMember && !!lead?.assignedTo && lead.assignedTo === conversation.assignedTo;
  if (conversation.assignedTo && conversation.assignedTo !== nextAssignedTo && !stillRecipient) {
    await resolveEntityNotifications(ctx, {
      organizationId: orgId,
      target: { conversationId: conversation._id },
      memberId: conversation.assignedTo,
      resolvedByMemberId: actor._id,
      reason: "conversation_transferred_away",
      types: ["new_message", "ai_draft_pending"],
    });
  }

  // Sino: a pessoa de destino; sem pessoa, os membros do setor.
  const recipients = toMember ? [toMember._id] : (toDept?.memberIds ?? []);
  const contactName = lead?.title;
  for (const memberId of recipients.slice(0, 25)) {
    await createNotification(ctx, {
      organizationId: orgId,
      memberId,
      type: "conversation_transferred",
      copyFor: (locale) => notificationCopy({
        type: "conversation_transferred",
        kind: "transfer",
        actorName: actor.name,
        contactName,
        ...(!toMember ? { departmentName: toDept?.name ?? "" } : {}),
        ...(note ? { note } : {}),
      }, { locale }),
      conversationId: conversation._id,
      channel: conversation.channel,
      actorId: actor._id,
    });
  }

  if (conversation.leadId) {
    await ctx.db.insert("activities", {
      organizationId: orgId,
      leadId: conversation.leadId,
      type: "assignment",
      actorId: actor._id,
      actorType: actor.type === "ai" ? "ai" : "human",
      content: `Conversa transferida para ${target}`,
      metadata: {
        conversationId: conversation._id,
        transferId,
        toDepartmentId: toDept?._id,
        toMemberId: toMember?._id,
      },
      createdAt: now,
    });
  }

  await ctx.db.insert("auditLogs", {
    organizationId: orgId,
    entityType: "conversation",
    entityId: conversation._id,
    action: "assign",
    actorId: actor._id,
    actorType: actor.type === "ai" ? "ai" : "human",
    changes: {
      before: { departmentId: conversation.departmentId, assignedTo: conversation.assignedTo },
      after: { departmentId: nextDepartmentId, assignedTo: nextAssignedTo },
    },
    metadata: { transfer: true, note },
    description: `Transferiu a conversa para ${target}`,
    severity: "low",
    createdAt: now,
  });

  await scheduleWebhookEvent(ctx, {
    organizationId: orgId,
    event: "conversation.transferred",
    payload: {
      conversationId: conversation._id,
      ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
      transferId,
      fromDepartmentId: conversation.departmentId ?? null,
      toDepartmentId: toDept?._id ?? null,
      fromMemberId: conversation.assignedTo ?? null,
      toMemberId: toMember?._id ?? null,
      byMemberId: actor._id,
      note: note ?? null,
    },
  });

  return transferId;
}
