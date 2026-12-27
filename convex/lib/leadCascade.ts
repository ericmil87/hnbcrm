/**
 * Exclusão definitiva de lead — núcleo compartilhado por `leads.deleteLead`,
 * `leads.bulkDeleteLeads`, `leads.internalDeleteLead` (REST), a confirmação do
 * copiloto e a cascata de `boards.deleteBoard`.
 *
 * Duas metades:
 *  1. CABEÇA (síncrona, `hardDeleteLead`): audit log com SNAPSHOT completo do
 *     doc (fica consultável em Auditoria — o viewer expande `changes.before`),
 *     webhook `lead.deleted` e delete do doc do lead. Barata o bastante para
 *     rodar em lote (bulk de 100) dentro de uma mutation.
 *  2. CASCATA (batched, agendada): filhos do lead — conversas (+ mensagens,
 *     blobs, fila da IA, agendamentos), repasses, atividades e documentos — e
 *     limpeza das referências opcionais (tasks/eventos/arquivos). Roda com
 *     orçamento de escritas por execução e o job se RE-AGENDA até exaurir
 *     (um job sequencial, nunca N jobs por lead).
 *
 * Contatos: só saem junto quando pedido explicitamente E o contato não tem mais
 * nenhum lead depois desta exclusão (snapshot em audit log, igual ao lead).
 */
import { v } from "convex/values";
import { deleteFileRow } from "./storageUsage";
import { MutationCtx } from "../_generated/server";
import { Doc, Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { buildAuditDescription } from "./auditDescription";
import { deleteBlobIfUnreferenced } from "./fileRefs";
import { purgeFollowUpsOfConversation } from "./followUpOps";
import { deleteRuntime } from "./conversationRuntime";
import { resolveEntityNotifications, type ResolveTarget } from "./notificationResolve";
import { scheduleWebhookEvent } from "./webhookDispatch";
import { emitContactDeleted } from "./contactEvents";
import { deleteMetaIdentitiesForContact } from "./metaIdentity";
import { deleteContactAvatarArtifacts, deleteContactAvatarRows } from "./contactAvatarOps";
import { markContactDeletedCancelFailedCore } from "./schedBookingOps";

// Escritas por execução do job. Convex aceita muito mais por transação; o teto
// baixo mantém cada execução curta e o re-agendamento previsível.
export const CASCADE_WRITE_BUDGET = 150;

/** Escritas estimadas de um cancelamento pela porta (agendamento, alocações, conflito, auditoria, webhook). */
const SCHED_CANCEL_WRITE_COST = 8;

const QUEUE_STATUSES = ["pending", "processing", "done", "skipped", "failed"] as const;
const SCHEDULED_STATUSES = ["pending", "sent", "canceled", "failed"] as const;

export const actorTypeValidator = v.union(
  v.literal("human"),
  v.literal("ai"),
  v.literal("system")
);

export type CascadeActorType = "human" | "ai" | "system";

export type WriteBudget = { left: number };

/** `hardDeleteLead({redactPersonalData})`: motivo e título fixos (Contatos fora do CRM). */
export const REDACTED_DELETE_REASON = "private_contact";
export const REDACTED_LEAD_TITLE = "Contato fora do CRM";

export function newBudget(left: number = CASCADE_WRITE_BUDGET): WriteBudget {
  return { left };
}

/**
 * Snapshot de um doc para `auditLogs.changes.before`.
 * O viewer (src/components/AuditLogs.tsx) monta uma tabela campo→valor, então
 * escalares e listas de escalares vão crus e o resto vira JSON legível.
 * `_id`/`_creationTime` viram `id`/`creationTime` — o Convex rejeita nome de
 * campo começando com underscore.
 */
export function buildEntitySnapshot(doc: Record<string, any>): Record<string, any> {
  const snapshot: Record<string, any> = {};
  for (const [key, value] of Object.entries(doc)) {
    if (value === undefined) continue;
    const field = key === "_id" ? "id" : key === "_creationTime" ? "creationTime" : key;
    if (field.startsWith("_")) continue;
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      snapshot[field] = value;
    } else if (
      Array.isArray(value) &&
      value.every((item) => typeof item === "string" || typeof item === "number")
    ) {
      snapshot[field] = value;
    } else {
      snapshot[field] = JSON.stringify(value);
    }
  }
  return snapshot;
}

function contactDisplayName(contact: Doc<"contacts">): string {
  return (
    [contact.firstName, contact.lastName].filter(Boolean).join(" ").trim() ||
    contact.email ||
    contact.phone ||
    "Contato sem nome"
  );
}

async function deleteFileWithBlob(ctx: MutationCtx, fileId: Id<"files">): Promise<number> {
  const file = await ctx.db.get(fileId);
  if (!file) return 0;
  // O blob só cai quando NENHUMA outra linha de `files` aponta para ele — uma
  // mensagem encaminhada compartilha o `storageId` com a original.
  await deleteBlobIfUnreferenced(ctx, file);
  await deleteFileRow(ctx, file);
  return 1;
}

/**
 * Mídia de grupo não baixada (v0.62): o descriptor CIFRADO da mensagem que
 * está sendo excluída sai junto — senão ficaria um segredo órfão até o cron
 * de 14 dias. Devolve quantas escritas fez (para o orçamento).
 */
async function deleteDeferredMediaOfMessage(
  ctx: MutationCtx,
  messageId: Id<"messages">
): Promise<number> {
  const row = await ctx.db
    .query("deferredGroupMedia")
    .withIndex("by_message", (q) => q.eq("messageId", messageId))
    .first();
  if (!row) return 0;
  await ctx.db.delete(row._id);
  return 1;
}

/**
 * Avisos não lidos da entidade que vai ser apagada viram lidos (porta única),
 * dentro do orçamento. `false` = orçamento acabou (o chamador re-agenda).
 */
async function resolveBeforeDelete(
  ctx: MutationCtx,
  organizationId: Id<"organizations">,
  target: ResolveTarget,
  budget: WriteBudget,
  reason: string
): Promise<boolean> {
  while (budget.left > 0) {
    const n = await resolveEntityNotifications(ctx, {
      organizationId,
      target,
      reason,
      scanLimit: Math.min(budget.left, 100),
    });
    budget.left -= n;
    if (n === 0) return true;
  }
  return false;
}

/**
 * Apaga uma conversa inteira (mensagens + blobs + fila da IA + agendadas) sob
 * orçamento de escritas. Exportada porque a cascata de exclusão de CANAL
 * (grupos de WhatsApp, v0.57) precisa exatamente disto — uma conversa de grupo
 * não tem lead, então não passa por `cascadeLeadChildren`.
 */
export async function deleteConversationCascade(
  ctx: MutationCtx,
  conversationId: Id<"conversations">,
  budget: WriteBudget,
  /** Motivo gravado nos avisos resolvidos (cascata de lead = padrão; grupo/demo passam o seu). */
  reason: string = "lead_deleted"
): Promise<boolean> {
  const conv = await ctx.db.get(conversationId);
  if (conv && !(await resolveBeforeDelete(ctx, conv.organizationId, { conversationId }, budget, reason))) return false;
  // Mídia adiada só existe em sala de grupo (`insertDeferredGroupMedia`, ingest de grupo). Conversa
  // 1:1 conhecida pula a leitura por mensagem; na dúvida (conversa já apagada) a sonda fica.
  const mayHaveDeferredMedia = !conv || conv.kind === "group" || conv.groupChatId !== undefined;
  // Follow-ups da IA PRIMEIRO: cancelar o `runAt` em voo antes de apagar a
  // conversa. Sem isto o `fire` acorda amanhã para uma conversa que não existe
  // mais — e a tarefa dele sobreviveria à cascata (ela só perde o `leadId`).
  if (!(await purgeFollowUpsOfConversation(ctx, conversationId, budget))) return false;

  while (budget.left > 0) {
    const page = await ctx.db
      .query("messages")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const message of page) {
      for (const fileId of message.attachments ?? []) {
        budget.left -= await deleteFileWithBlob(ctx, fileId);
      }
      if (mayHaveDeferredMedia) budget.left -= await deleteDeferredMediaOfMessage(ctx, message._id);
      await ctx.db.delete(message._id);
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  // Histórico de transferências (nota livre da equipe): sem a conversa, a linha ficava órfã.
  while (budget.left > 0) {
    const rows = await ctx.db
      .query("conversationTransfers")
      .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
      .take(Math.min(budget.left, 100));
    if (rows.length === 0) break;
    for (const row of rows) {
      await ctx.db.delete(row._id);
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  for (const status of QUEUE_STATUSES) {
    const items = await ctx.db
      .query("aiReplyQueue")
      .withIndex("by_conversation_and_status", (q) =>
        q.eq("conversationId", conversationId).eq("status", status)
      )
      .take(Math.min(budget.left, 100));
    for (const item of items) {
      await ctx.db.delete(item._id);
      budget.left -= 1;
    }
    if (budget.left <= 0) return false;
  }

  for (const status of SCHEDULED_STATUSES) {
    const rows = await ctx.db
      .query("scheduledMessages")
      .withIndex("by_conversation_and_status", (q) =>
        q.eq("conversationId", conversationId).eq("status", status)
      )
      .take(Math.min(budget.left, 100));
    for (const row of rows) {
      if (row.status === "pending" && row.scheduledFunctionId) {
        await ctx.scheduler.cancel(row.scheduledFunctionId as never);
      }
      await ctx.db.delete(row._id);
      budget.left -= 1;
    }
    if (budget.left <= 0) return false;
  }

  // Estado efêmero da conversa (presença/lock/pacing — fase 4b).
  budget.left -= await deleteRuntime(ctx, conversationId);

  // Agenda v2: ofertas da conversa (sem texto de cliente) e interpretações das mensagens do humano.
  const schedState = await ctx.db
    .query("schedConversationState")
    .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
    .take(5);
  for (const row of schedState) {
    await ctx.db.delete(row._id);
    budget.left -= 1;
  }
  while (budget.left > 0) {
    const rows = await ctx.db
      .query("schedInterpretations")
      .withIndex("by_conversation_and_status", (q) => q.eq("conversationId", conversationId))
      .take(Math.min(budget.left, 100));
    if (rows.length === 0) break;
    for (const row of rows) {
      await ctx.db.delete(row._id);
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  // Pedidos do catálogo montados nesta conversa.
  const orders = await ctx.db
    .query("catalogOrders")
    .withIndex("by_conversation", (q) => q.eq("conversationId", conversationId))
    .take(Math.max(1, budget.left));
  for (const order of orders) {
    await ctx.db.delete(order._id);
    budget.left -= 1;
  }
  if (budget.left <= 0) return false;

  // Produtos oferecidos nesta conversa (medição da recomendação).
  const offers = await ctx.db
    .query("catalogOffers")
    .withIndex("by_conversation_and_code", (q) => q.eq("conversationId", conversationId))
    .take(Math.max(1, budget.left));
  for (const offer of offers) {
    await ctx.db.delete(offer._id);
    budget.left -= 1;
  }
  if (budget.left <= 0) return false;

  // Produtos que a equipe enviou nesta conversa (medição do envio da equipe).
  const productSends = await ctx.db
    .query("catalogProductSends")
    .withIndex("by_conversation_and_code", (q) => q.eq("conversationId", conversationId))
    .take(Math.max(1, budget.left));
  for (const send of productSends) {
    await ctx.db.delete(send._id);
    budget.left -= 1;
  }
  if (budget.left <= 0) return false;

  await ctx.db.delete(conversationId);
  budget.left -= 1;
  return true;
}

/**
 * Filhos de um lead já excluído. Retorna `false` quando o orçamento acabou
 * antes de terminar — o chamador re-agenda com o mesmo leadId (as etapas são
 * idempotentes: o que já foi apagado não aparece na próxima varredura).
 */
export async function cascadeLeadChildren(
  ctx: MutationCtx,
  leadId: Id<"leads">,
  budget: WriteBudget
): Promise<boolean> {
  while (budget.left > 0) {
    const conversation = await ctx.db
      .query("conversations")
      .withIndex("by_lead", (q) => q.eq("leadId", leadId))
      .first();
    if (!conversation) break;
    if (!(await deleteConversationCascade(ctx, conversation._id, budget))) return false;
  }
  if (budget.left <= 0) return false;

  // Mensagens órfãs (conversa já apagada em execução anterior, mensagem não)
  while (budget.left > 0) {
    const page = await ctx.db
      .query("messages")
      .withIndex("by_lead", (q) => q.eq("leadId", leadId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const message of page) {
      for (const fileId of message.attachments ?? []) {
        budget.left -= await deleteFileWithBlob(ctx, fileId);
      }
      budget.left -= await deleteDeferredMediaOfMessage(ctx, message._id);
      await ctx.db.delete(message._id);
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  while (budget.left > 0) {
    const page = await ctx.db
      .query("handoffs")
      .withIndex("by_lead", (q) => q.eq("leadId", leadId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const handoff of page) {
      if (!(await resolveBeforeDelete(ctx, handoff.organizationId, { handoffId: handoff._id }, budget, "lead_deleted"))) return false;
      await ctx.db.delete(handoff._id);
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  // Registro de atribuição: é do lead, sai com ele.
  while (budget.left > 0) {
    const page = await ctx.db
      .query("leadAssignments")
      .withIndex("by_lead", (q) => q.eq("leadId", leadId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const row of page) {
      await ctx.db.delete(row._id);
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  while (budget.left > 0) {
    const page = await ctx.db
      .query("activities")
      .withIndex("by_lead", (q) => q.eq("leadId", leadId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const activity of page) {
      await ctx.db.delete(activity._id);
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  while (budget.left > 0) {
    const page = await ctx.db
      .query("leadDocuments")
      .withIndex("by_lead", (q) => q.eq("leadId", leadId))
      .take(Math.min(budget.left, 50));
    if (page.length === 0) break;
    for (const document of page) {
      budget.left -= await deleteFileWithBlob(ctx, document.fileId);
      await ctx.db.delete(document._id);
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  // Referências opcionais: o registro sobrevive, o vínculo some.
  while (budget.left > 0) {
    const page = await ctx.db
      .query("tasks")
      .withIndex("by_lead", (q) => q.eq("leadId", leadId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const task of page) {
      await ctx.db.patch(task._id, { leadId: undefined });
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  while (budget.left > 0) {
    const page = await ctx.db
      .query("calendarEvents")
      .withIndex("by_lead", (q) => q.eq("leadId", leadId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const event of page) {
      await ctx.db.patch(event._id, { leadId: undefined });
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  // Agenda v2: o agendamento é histórico da operação (agenda, relatório): fica, só perde o vínculo. Excluir só o LEAD
  // não cancela nada: o contato (o cliente) continua existindo e o horário segue dele (o cancelamento é da cascata do CONTATO).
  while (budget.left > 0) {
    const page = await ctx.db
      .query("schedAppointments")
      .withIndex("by_lead_and_start", (q) => q.eq("leadId", leadId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const appointment of page) {
      await ctx.db.patch(appointment._id, { leadId: undefined });
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  while (budget.left > 0) {
    const page = await ctx.db
      .query("files")
      .withIndex("by_lead", (q) => q.eq("leadId", leadId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const file of page) {
      await ctx.db.patch(file._id, { leadId: undefined });
      budget.left -= 1;
    }
  }
  return budget.left > 0;
}

/** Teto por agendamento (lembrete: até 2 linhas; aviso: poucas por cadeia): uma leitura limitada por tabela. */
const AGENDA_MESSAGE_ROWS_PER_APPOINTMENT = 50;

/**
 * Linhas de `schedCustomerNotices` e `schedReminders` de UM agendamento (`by_appointment`). Só na cascata do CONTATO:
 * excluir só o lead mantém o agendamento do contato vivo, e a linha do lembrete é a idempotência dele (apagar deixaria
 * o mesmo horário ser lembrado de novo por outra conversa). Devolve quantas escritas fez.
 */
async function deleteAgendaCustomerMessageRows(ctx: MutationCtx, appointmentId: Id<"schedAppointments">): Promise<number> {
  let writes = 0;
  const notices = await ctx.db
    .query("schedCustomerNotices")
    .withIndex("by_appointment", (q) => q.eq("appointmentId", appointmentId))
    .take(AGENDA_MESSAGE_ROWS_PER_APPOINTMENT);
  for (const row of notices) {
    await ctx.db.delete(row._id);
    writes++;
  }
  const reminders = await ctx.db
    .query("schedReminders")
    .withIndex("by_appointment", (q) => q.eq("appointmentId", appointmentId))
    .take(AGENDA_MESSAGE_ROWS_PER_APPOINTMENT);
  for (const row of reminders) {
    await ctx.db.delete(row._id);
    writes++;
  }
  return writes;
}

/**
 * Referências de um contato já excluído junto do lead. Mesma semântica de
 * retorno da cascata do lead.
 */
export async function cascadeContactRefs(
  ctx: MutationCtx,
  contactId: Id<"contacts">,
  budget: WriteBudget
): Promise<boolean> {
  // Foto de perfil do WhatsApp (linha lateral + arquivo + blob): o contato já
  // não existe, então a foto manual (`photoFileId`) sai pela varredura de
  // `files` abaixo. Idempotente: sem linha, nada a fazer.
  budget.left -= await deleteContactAvatarRows(ctx, contactId);
  while (budget.left > 0) {
    const page = await ctx.db
      .query("tasks")
      .withIndex("by_contact", (q) => q.eq("contactId", contactId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const task of page) {
      await ctx.db.patch(task._id, { contactId: undefined });
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  while (budget.left > 0) {
    const page = await ctx.db
      .query("calendarEvents")
      .withIndex("by_contact", (q) => q.eq("contactId", contactId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const event of page) {
      await ctx.db.patch(event._id, { contactId: undefined });
      budget.left -= 1;
    }
  }
  if (budget.left <= 0) return false;

  // Agenda v2: o que ainda ocuparia a agenda (pedido pendente, marcado que não terminou) é CANCELADO pela porta antes
  // (libera a vaga; auditoria + webhook; nenhuma mensagem: o cliente não existe mais); o resto é histórico da operação:
  // fica, sem o vínculo e sem dado pessoal. Cada linha tratada sai do índice (perde `contactId`): reexecutar retoma de
  // onde parou e não cancela duas vezes.
  const now = Date.now();
  let failed = 0;
  while (budget.left > 0) {
    const page = await ctx.db
      .query("schedAppointments")
      .withIndex("by_contact_and_start", (q) => q.eq("contactId", contactId))
      .take(Math.min(budget.left, 50));
    if (page.length === 0) break;
    for (const appointment of page) {
      if (budget.left <= 0) break;
      // Subtransação por agendamento: um cancelamento que lança não derruba o lote (nem a cascata inteira).
      try {
        const { cancelled } = await ctx.runMutation(internal.leads.internalCancelAppointmentOfDeletedContact, { appointmentId: appointment._id, now });
        budget.left -= SCHED_CANCEL_WRITE_COST * cancelled;
      } catch (error) {
        failed++;
        // Sem dado pessoal: só ids e o tipo do erro.
        console.error("[leadCascade] cancelamento do agendamento do contato excluído falhou", {
          appointmentId: appointment._id,
          organizationId: appointment.organizationId,
          error: error instanceof Error ? error.name : typeof error,
        });
        // Ficaria ativo e anônimo segurando a vaga: vai para a fila da equipe.
        if (await markContactDeletedCancelFailedCore(ctx, { appointmentId: appointment._id, now })) budget.left -= 1;
      }
      // Registro das mensagens da agenda a este cliente (aviso de mudança e lembrete): sai junto do contato, ANTES de o
      // agendamento perder `contactId` (depois disso ele não volta a esta faixa). Aviso pendente apagado = a entrega
      // agendada vira no-op (linha ausente).
      budget.left -= await deleteAgendaCustomerMessageRows(ctx, appointment._id);
      // LGPD: contato apagado = some a cópia do nome e o texto livre (nota, motivo, acompanhante).
      await ctx.db.patch(appointment._id, {
        contactId: undefined,
        contactName: undefined,
        guestName: undefined,
        notes: undefined,
        cancelReason: undefined,
      });
      budget.left -= 1;
    }
  }
  if (failed > 0) console.error("[leadCascade] cancelamentos que falharam nesta execução", { contactId, failed });
  if (budget.left <= 0) return false;

  while (budget.left > 0) {
    const page = await ctx.db
      .query("files")
      .withIndex("by_contact", (q) => q.eq("contactId", contactId))
      .take(Math.min(budget.left, 100));
    if (page.length === 0) break;
    for (const file of page) {
      if (file.fileType === "contact_photo") {
        budget.left -= await deleteFileWithBlob(ctx, file._id);
      } else {
        await ctx.db.patch(file._id, { contactId: undefined });
        budget.left -= 1;
      }
    }
  }
  return budget.left > 0;
}

/**
 * Cabeça da exclusão: audit com snapshot, webhook e delete do doc. A cascata
 * dos filhos é responsabilidade do chamador (ver `scheduleLeadCascade`).
 * Devolve o contato excluído junto, quando houver.
 */
export async function hardDeleteLead(
  ctx: MutationCtx,
  args: {
    lead: Doc<"leads">;
    actorId?: Id<"teamMembers">;
    actorType: CascadeActorType;
    deleteContact?: boolean;
    description?: string;
    extraMetadata?: Record<string, any>;
    /**
     * Contatos fora do CRM (`lib/ignoredChatsOps.ts`): audit SEM snapshot, sem título/nome/telefone/e-mail
     * e `lead.deleted` com título fixo. O título do lead é o nome (ou telefone) do contato.
     */
    redactPersonalData?: boolean;
  }
): Promise<{ deletedContactId: Id<"contacts"> | null }> {
  const { lead } = args;
  const redact = args.redactPersonalData === true;
  const now = Date.now();
  const metadata = {
    ...(redact ? { reason: REDACTED_DELETE_REASON } : { title: lead.title }),
    boardId: lead.boardId,
    contactId: lead.contactId,
    deleteContact: args.deleteContact === true,
    ...(args.extraMetadata ?? {}),
  };

  await ctx.db.insert("auditLogs", {
    organizationId: lead.organizationId,
    entityType: "lead",
    entityId: lead._id,
    action: "delete",
    actorId: args.actorId,
    actorType: args.actorType,
    ...(redact ? {} : { changes: { before: buildEntitySnapshot(lead) } }),
    metadata,
    description:
      args.description ??
      (redact
        ? "Excluiu o lead de um contato tirado do CRM"
        : buildAuditDescription({ action: "delete", entityType: "lead", metadata })),
    severity: "high",
    createdAt: now,
  });

  await scheduleWebhookEvent(ctx, {
    organizationId: lead.organizationId,
    event: "lead.deleted",
    payload: redact
      ? { leadId: lead._id, title: REDACTED_LEAD_TITLE, boardId: lead.boardId, reason: REDACTED_DELETE_REASON }
      : { leadId: lead._id, title: lead.title, boardId: lead.boardId },
  });

  await ctx.db.delete(lead._id);

  if (!args.deleteContact || !lead.contactId) return { deletedContactId: null };

  const contact = await ctx.db.get(lead.contactId);
  if (!contact || contact.organizationId !== lead.organizationId) {
    return { deletedContactId: null };
  }

  const remainingLead = await ctx.db
    .query("leads")
    .withIndex("by_contact", (q) => q.eq("contactId", contact._id))
    .first();
  // Contato com outro lead fica — sem erro, é o caso normal do bulk.
  if (remainingLead) return { deletedContactId: null };

  if (redact) {
    await ctx.db.insert("auditLogs", {
      organizationId: contact.organizationId,
      entityType: "contact",
      entityId: contact._id,
      action: "delete",
      actorId: args.actorId,
      actorType: args.actorType,
      metadata: { viaLeadId: lead._id, reason: REDACTED_DELETE_REASON },
      description: "Excluiu o contato junto do lead (contato tirado do CRM)",
      severity: "high",
      createdAt: now,
    });
  } else {
    const name = contactDisplayName(contact);
    await ctx.db.insert("auditLogs", {
      organizationId: contact.organizationId,
      entityType: "contact",
      entityId: contact._id,
      action: "delete",
      actorId: args.actorId,
      actorType: args.actorType,
      changes: { before: buildEntitySnapshot(contact) },
      metadata: { name, email: contact.email, viaLeadId: lead._id },
      description: `Excluiu o contato '${name}' junto do lead '${lead.title}'`,
      severity: "high",
      createdAt: now,
    });
  }
  await deleteMetaIdentitiesForContact(ctx, contact._id);
  // LGPD: foto do WhatsApp (linha lateral, arquivo, blob) e foto manual saem junto.
  await deleteContactAvatarArtifacts(ctx, contact);
  await ctx.db.delete(contact._id);
  await emitContactDeleted(ctx, { organizationId: contact.organizationId, contactId: contact._id, source: "lead_cascade" });

  return { deletedContactId: contact._id };
}

/**
 * Exclusão de conversa ÓRFÃ (sem lead: `leadId` ausente ou apontando para um
 * lead que não existe mais). Não há lead para a cascata normal varrer, então
 * a conversa sai por aqui: audit com snapshot + `deleteConversationCascade`,
 * e, se havia `leadId` pendurado, `cascadeLeadChildren` limpa o que ficou
 * amarrado a ele (repasses, atividades, mensagens soltas). Devolve `false`
 * quando o orçamento acabou; já deixa re-agendado
 * `conversations.internalContinueOrphanDelete` (idempotente).
 */
export async function hardDeleteOrphanConversation(
  ctx: MutationCtx,
  args: { conversation: Doc<"conversations">; actorId?: Id<"teamMembers">; actorType: CascadeActorType }
): Promise<boolean> {
  const { conversation } = args;
  // Re-execução (ex.: ops repetida): não duplica o audit de exclusão.
  const already = await ctx.db
    .query("auditLogs")
    .withIndex("by_entity", (q) => q.eq("entityType", "conversation").eq("entityId", conversation._id))
    .first();
  if (!already || already.action !== "delete") {
    await ctx.db.insert("auditLogs", {
      organizationId: conversation.organizationId,
      entityType: "conversation",
      entityId: conversation._id,
      action: "delete",
      actorId: args.actorId,
      actorType: args.actorType,
      changes: { before: buildEntitySnapshot(conversation) },
      metadata: { channel: conversation.channel, orphanLeadId: conversation.leadId },
      description: "Excluiu uma conversa sem lead",
      severity: "high",
      createdAt: Date.now(),
    });
  }
  return await continueOrphanConversationDelete(ctx, conversation._id, conversation.leadId);
}

export async function continueOrphanConversationDelete(
  ctx: MutationCtx,
  conversationId: Id<"conversations">,
  leadId?: Id<"leads">
): Promise<boolean> {
  const budget = newBudget();
  let done = true;
  if (await ctx.db.get(conversationId)) {
    done = await deleteConversationCascade(ctx, conversationId, budget, "conversation_deleted");
  }
  // Só varre por `leadId` se o lead de fato não existe (nunca toca lead vivo).
  if (done && leadId && !(await ctx.db.get(leadId))) {
    done = await cascadeLeadChildren(ctx, leadId, budget);
  }
  if (!done) {
    await ctx.scheduler.runAfter(0, internal.conversations.internalContinueOrphanDelete, {
      conversationId,
      ...(leadId ? { leadId } : {}),
    });
  }
  return done;
}

/** Agenda UM job sequencial para os filhos de todos os leads/contatos do lote. */
export async function scheduleLeadCascade(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    leadIds: Id<"leads">[];
    contactIds: Id<"contacts">[];
  }
): Promise<void> {
  if (args.leadIds.length === 0 && args.contactIds.length === 0) return;
  await ctx.scheduler.runAfter(0, internal.leads.internalCascadeDeleteLeads, {
    organizationId: args.organizationId,
    leadIds: args.leadIds,
    contactIds: args.contactIds,
  });
}
