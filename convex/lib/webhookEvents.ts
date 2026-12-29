/**
 * Catálogo ÚNICO dos eventos que o HNBCRM emite (webhooks e feed de eventos).
 *
 * Fonte da verdade lida por: a porta `scheduleWebhookEvent` (o tipo do argumento `event` é `WebhookEventName`, então
 * emitir um nome fora daqui não compila), a validação da inscrição (`convex/webhooks.ts`), o feed (`convex/eventFeed.ts`,
 * `GET /api/v1/events`), a tela (seletor de eventos em Configurações), a página de desenvolvedores, o `llmsTxt.ts` e a
 * OpenAPI. Puro (sem `ctx`, sem deps de servidor): o frontend importa este arquivo direto, como `lib/metricsCatalog.ts`.
 *
 * Teste de build `webhookEvents.test.ts`: todo nome emitido no código está aqui e todo nome daqui é emitido.
 *
 * Grafias herdadas (NÃO renomear: quem já assina depende delas): `task.cancelled`, `calendar_event.cancelled` e
 * `appointment.cancelled` têm dois "l"; `campaign.canceled` e `handoff.canceled`, um. `teamMember.*` é camelCase, o
 * resto é snake_case. `task.bulk_*` nasce de um template (`task.bulk_${action}`).
 */
import { hasPermission, type PermissionCategory, type Permissions } from "./permissions";

/** Áreas do catálogo: agrupam o seletor da tela e decidem quem lê o evento no feed. */
export type WebhookEventArea =
  | "leads"
  | "contacts"
  | "inbox"
  | "catalog"
  | "groups"
  | "tasks"
  | "agenda"
  | "campaigns"
  | "channels"
  | "forms"
  | "data"
  | "team";

type AreaPermission = { category: PermissionCategory; level: string };

/**
 * Área → permissão mínima para LER o evento no feed. Categorias com "próprio/todos" exigem o nível que vê TUDO
 * (`view_all`): o evento fala de registros de qualquer membro, e o feed não filtra por dono do registro.
 */
export const WEBHOOK_EVENT_AREAS: Record<WebhookEventArea, { label: string; permission: AreaPermission }> = {
  leads: { label: "Leads", permission: { category: "leads", level: "view_all" } },
  contacts: { label: "Contatos", permission: { category: "contacts", level: "view" } },
  inbox: { label: "Conversas e mensagens", permission: { category: "inbox", level: "view_all" } },
  catalog: { label: "Catálogo", permission: { category: "catalog", level: "view" } },
  groups: { label: "Grupos do WhatsApp", permission: { category: "inbox", level: "view_all" } },
  tasks: { label: "Tarefas", permission: { category: "tasks", level: "view_all" } },
  agenda: { label: "Agenda", permission: { category: "agenda", level: "view_all" } },
  campaigns: { label: "Campanhas e publicações em grupo", permission: { category: "campaigns", level: "view" } },
  channels: { label: "Canais", permission: { category: "settings", level: "view" } },
  forms: { label: "Formulários", permission: { category: "settings", level: "view" } },
  data: { label: "Exportação e importação", permission: { category: "settings", level: "manage" } },
  team: { label: "Equipe", permission: { category: "team", level: "view" } },
};

export type WebhookEventDef = {
  name: string;
  area: WebhookEventArea;
  /** PT-BR, curta (tela e página de desenvolvedores). */
  description: string;
  /** Inglês, com os campos do payload (llms-full e OpenAPI). */
  descriptionEn: string;
  /** Campos do payload (nível de cima) que carregam telefone ou e-mail completos: mascarados com `redactPii`. */
  piiFields: readonly string[];
  /** `false` = só webhook, nunca gravado no feed (volume alto demais para guardar 7 dias). Ausente = vai ao feed. */
  feed?: boolean;
  /**
   * `true` = OPT-IN: só é entregue a webhook que lista o nome; quem assina `*` NÃO recebe (volume alto). Ver
   * `isOptInEvent` e `webhookMatches` (`lib/webhookDispatch.ts`).
   */
  optIn?: boolean;
  /** Observação de grafia/compatibilidade (aparece na documentação). */
  note?: string;
};

const NO_PII: readonly string[] = [];

/**
 * Lista FECHADA, em ordem de exibição. Acrescentar um evento = uma linha aqui + a emissão pela porta.
 * `as const satisfies` mantém os nomes como literais (tipo `WebhookEventName`).
 */
export const WEBHOOK_EVENTS = [
  // ── Leads ──
  { name: "lead.created", area: "leads", description: "Lead criado", descriptionEn: "New lead created (payload: leadId, title, contactId, boardId, stageId)", piiFields: NO_PII },
  { name: "lead.updated", area: "leads", description: "Campos do lead alterados", descriptionEn: "Lead fields updated (payload: leadId, changes)", piiFields: NO_PII },
  { name: "lead.deleted", area: "leads", description: "Lead excluído", descriptionEn: "Lead deleted (payload: leadId, title, boardId)", piiFields: NO_PII },
  { name: "lead.stage_changed", area: "leads", description: "Lead mudou de etapa", descriptionEn: "Lead moved to a different stage (payload: leadId, boardId, oldStageId, newStageId, oldStageName, newStageName, closedType `won`/`lost`/null, reopened, actorType `human`/`ai`/`api`/`automation`)", piiFields: NO_PII },
  { name: "lead.won", area: "leads", description: "Lead ganho (uma vez por fechamento)", descriptionEn: "Lead closed as won, fired ONCE per closing by every path (UI, bulk, API/MCP, AI attendant, Copilot). Payload: leadId, value, currency, reason, stageId, stageName, boardId, actorType, actorId, closedAt. Moving between two won stages does not fire it again", piiFields: NO_PII },
  { name: "lead.lost", area: "leads", description: "Lead perdido (uma vez por fechamento)", descriptionEn: "Lead closed as lost; same rules and payload as lead.won (reason is the loss reason)", piiFields: NO_PII },
  { name: "order.completed", area: "leads", description: "Pedido do catálogo concluído", descriptionEn: "A catalog order built by the AI attendant was completed by the team (= confirmed sale). Payload: orderId, conversationId, leadId, totalCents, items [{code, variant?, quantity, name?, unitPriceCents?}]", piiFields: NO_PII },
  { name: "order.discarded", area: "leads", description: "Pedido do catálogo descartado", descriptionEn: "A catalog order was discarded by the team (same payload as order.completed)", piiFields: NO_PII },
  { name: "lead.assigned", area: "leads", description: "Responsável do lead mudou", descriptionEn: "Lead assigned or unassigned, whatever the path (payload: leadId, oldAssignedTo, newAssignedTo, via). via = app, rest, bulk, copilot, assume (conversation taken over), handoff (handoff accepted), handoff_reply (accepted by replying to the customer), return_to_ai or undo. Not fired when the assignee stays the same or when the lead is created already assigned", piiFields: NO_PII },
  { name: "lead.qualification_updated", area: "leads", description: "Qualificação (BANT) do lead mudou", descriptionEn: "Lead qualification (BANT) updated by a person, the API or the AI attendant (payload: leadId, qualification)", piiFields: NO_PII },
  { name: "lead.archived", area: "leads", description: "Lead arquivado", descriptionEn: "Lead archived (payload: leadId, title)", piiFields: NO_PII },
  { name: "lead.unarchived", area: "leads", description: "Lead desarquivado", descriptionEn: "Lead restored from the archive (payload: leadId, title)", piiFields: NO_PII },
  // ── Catálogo ── (`lib/catalogSideEffects.ts`; nunca de item visível só para a gestão)
  { name: "catalog.item.created", area: "catalog", description: "Item do catálogo criado", descriptionEn: "Catalog item visible to the whole team created by a person or the API/MCP (one event per item; spreadsheet imports in the app send catalog.items.imported instead). Payload: itemId, code, externalCode?, name, brand?, category?, itemType?, priceMode?, priceCents (base price), availability, quantity?, visible, visibility, ownerMemberId?. Management-only items (`visibility: \"admins\"`) never fire", piiFields: NO_PII },
  { name: "catalog.item.updated", area: "catalog", description: "Item do catálogo alterado", descriptionEn: "Catalog item changed, archived (`visible: false`) or restored (payload of catalog.item.created plus changedFields: string[]). When a team item becomes management-only the payload is just `{ itemId, visibility, changedFields: [\"visibility\"] }`: drop your copy. Availability changes fire catalog.item.availability_changed. Deleting an item fires catalog.item.removed. Spreadsheet imports in the app send catalog.items.imported instead", piiFields: NO_PII },
  { name: "catalog.item.availability_changed", area: "catalog", description: "Disponibilidade ou quantidade de um item mudou", descriptionEn: "Availability, quantity or availability note of a catalog item changed (payload of catalog.item.created plus previousAvailability?, previousQuantity?, changedFields). The note text is never sent, only the field name", piiFields: NO_PII },
  { name: "catalog.item.removed", area: "catalog", description: "Item do catálogo excluído", descriptionEn: "Catalog item deleted in the app: drop your copy (items that undoing a spreadsheet import took away come in catalog.items.imported instead). Payload: `{ itemId, code? }` (code is absent when the item had no code of its own). No name or price. Management-only items never fire, and archiving fires catalog.item.updated", piiFields: NO_PII },
  { name: "catalog.items.imported", area: "catalog", description: "Lote de uma importação por planilha gravado ou desfeito (um evento por lote, no lugar dos eventos por item)", descriptionEn: "One batch (up to 100 rows) of a spreadsheet import in the app was saved, or undone. It replaces the per-item catalog.item.* events for that batch; a large file sends one event per batch, all with the same runId. Payload: runId?, created, updated, removed, createdItemIds: string[], updatedItemIds: string[], removedItemIds: string[] (items that became management-only, or that undoing the import deleted: drop your copy). No names or prices: read the items through the API. Management-only items are neither counted nor listed", piiFields: NO_PII },
  // ── Contatos ──
  { name: "contact.created", area: "contacts", description: "Contato criado", descriptionEn: "New contact created by a person, the API/MCP, the Copilot, an inbound message or an Instagram/Messenger identity (payload: contactId, source `app`/`api`/`inbound`/`copilot`/`meta`). Bulk imports do not fire it (see import.completed). No phone, no e-mail", piiFields: NO_PII },
  { name: "contact.updated", area: "contacts", description: "Contato alterado", descriptionEn: "Contact changed by a person or the API (automatic enrichment, avatar sync and WhatsApp checks do not fire it). Field edits: `{ contactId, changedFields: string[], changes: {}, previous: {}, source: \"app\"|\"api\" }` (field NAMES only; `changes`/`previous` stay present and empty for compatibility). Contact type change: `{ contactId, changedFields: [\"relation\"], changes: { relation }, previous: { relation }, source }`", piiFields: NO_PII },
  { name: "contact.deleted", area: "contacts", description: "Contato excluído", descriptionEn: "Contact deleted (payload: contactId, source `app`/`lead_cascade`). No phone, no e-mail", piiFields: NO_PII },
  { name: "contact.opted_out", area: "contacts", description: "Telefone entrou na lista de não contatar", descriptionEn: "A phone entered the suppression list (payload: phone, source, campaignId?, contactId?, by?)", piiFields: ["phone"] },
  { name: "contact.opted_in", area: "contacts", description: "Telefone saiu da lista de não contatar", descriptionEn: "A phone was removed from the suppression list, the contact can be messaged again (payload: optOutId, contactId?, source of the original opt-out, by, phoneMasked = last 4 digits)", piiFields: NO_PII },
  // ── Conversas e mensagens ──
  { name: "conversation.created", area: "inbox", description: "Conversa criada", descriptionEn: "New conversation (1:1 or a WhatsApp group room) created (payload: conversationId, kind `direct`/`group`, channel, leadId?, channelConfigId?)", piiFields: NO_PII },
  { name: "conversation.assigned", area: "inbox", description: "Responsável da conversa mudou", descriptionEn: "Conversation assignee changed by a person (payload: conversationId, leadId?, oldAssignedTo, newAssignedTo, byMemberId). Transfers between departments fire conversation.transferred instead", piiFields: NO_PII },
  { name: "conversation.archived", area: "inbox", description: "Conversa arquivada", descriptionEn: "Conversation archived by a person (payload: conversationId, leadId?, byMemberId)", piiFields: NO_PII },
  { name: "conversation.unarchived", area: "inbox", description: "Conversa desarquivada", descriptionEn: "Conversation taken out of the archive by a person (payload: conversationId, leadId?, byMemberId)", piiFields: NO_PII },
  { name: "conversation.returned_to_ai", area: "inbox", description: "Conversa devolvida à IA", descriptionEn: "The conversation went back to the AI attendant: a person returned it (memberId, optionally with an instruction) or the system did because the customer was left unanswered after a takeover (source `assume_idle`, no memberId)", piiFields: NO_PII },
  { name: "conversation.bot_suspected", area: "inbox", description: "IA parou: o outro lado parece um robô", descriptionEn: "The AI attendant stopped replying because the other side looks like a bot (auto-reply, ticket confirmation, newsletter, another AI assistant); a handoff was opened and the lead got the bot tag. Payload: conversationId, leadId, source (`heuristic`/`model`), reason, score, signals, tag", piiFields: NO_PII },
  { name: "conversation.bot_cleared", area: "inbox", description: "Suspeita de robô retirada", descriptionEn: "A human cleared the bot suspicion (Return to AI / rejected the handoff); the tag was removed from the lead", piiFields: NO_PII },
  { name: "conversation.transferred", area: "inbox", description: "Conversa transferida para outro departamento ou pessoa", descriptionEn: "A conversation was transferred to another department and/or team member (departments module; payload: conversationId, leadId, transferId, from/to departmentId, from/to memberId, byMemberId, note)", piiFields: NO_PII },
  { name: "message.sent", area: "inbox", description: "Mensagem enviada numa conversa 1:1", descriptionEn: "Message sent to a 1:1 conversation (payload: messageId, conversationId, leadId, channel, senderType, senderId; no text). Group rooms fire group.message.sent instead", piiFields: NO_PII },
  { name: "message.received", area: "inbox", description: "Mensagem recebida de um contato", descriptionEn: "Inbound message from a contact (payload: messageId, conversationId, leadId, contactId, channel, externalId; no text)", piiFields: NO_PII },
  { name: "message.status_updated", area: "inbox", description: "Status de entrega mudou (enviada, entregue, lida, falhou). Alto volume: só chega a quem marcar este evento pelo nome (\"todos os eventos\" não inclui)", descriptionEn: "Delivery status of an outbound message changed: `sent` (provider accepted), `delivered`, `read`, `failed` (payload: messageId, messageIds, conversationId, leadId?, status). Receipts by watermark (Messenger/Instagram) arrive as ONE event with messageIds[] (up to 200) instead of one per message; a single receipt also carries messageIds: [messageId]. HIGH VOLUME and OPT-IN: delivered only to webhooks that list this exact name (a `*` subscription does NOT receive it), never stored in the event feed", piiFields: NO_PII, feed: false, optIn: true },
  { name: "message.send_failed", area: "inbox", description: "Envio de mensagem falhou", descriptionEn: "An outbound message could not be delivered: refused by WhatsApp/Meta, number without WhatsApp, channel down, read-only plan (payload: messageId, conversationId, leadId?, errorCode?, errorKind?, reason [digits masked])", piiFields: NO_PII },
  // ── Repasses ──
  { name: "handoff.requested", area: "inbox", description: "Repasse para humano pedido", descriptionEn: "Handoff requested (payload includes conversationId + origin: human, ai_keyword, ai_tool, ai_failure, bot_suspect, ai_budget; bot_suspect and ai_budget are set only by the internal core)", piiFields: NO_PII },
  { name: "handoff.accepted", area: "inbox", description: "Repasse aceito", descriptionEn: "Handoff accepted (payload includes conversationId)", piiFields: NO_PII },
  { name: "handoff.rejected", area: "inbox", description: "Repasse recusado", descriptionEn: "Handoff rejected", piiFields: NO_PII },
  { name: "handoff.canceled", area: "inbox", description: "Repasse cancelado", descriptionEn: "Pending handoff canceled (conversation returned to the AI, or the contact was marked as non-customer)", piiFields: NO_PII, note: "one \"l\" (canceled)" },
  // ── Grupos ──
  { name: "group.joined", area: "groups", description: "Número entrou num grupo", descriptionEn: "The connected number joined (or was added to) a WhatsApp group, registered with monitoring OFF (payload: groupChatId, jid, subject, channelConfigId, participantsCount, reason)", piiFields: NO_PII },
  { name: "group.left", area: "groups", description: "Número saiu do grupo", descriptionEn: "The connected number left the group, or was removed (payload: groupChatId, jid, subject)", piiFields: NO_PII },
  { name: "group.updated", area: "groups", description: "Grupo alterado (nome, admins, participantes)", descriptionEn: "Group name/topic/admins/participants changed (payload: groupChatId, jid, subject, join, leave, promote, demote)", piiFields: NO_PII },
  { name: "group.message.sent", area: "groups", description: "Mensagem publicada num grupo acompanhado", descriptionEn: "Outbound message published in a MONITORED group: manual reply, AI reply, scheduled post or campaign (payload: messageId, conversationId, kind, channel, senderType, senderId; NO leadId, a room is not a lead)", piiFields: NO_PII },
  { name: "group.message.received", area: "groups", description: "Mensagem recebida num grupo acompanhado", descriptionEn: "Inbound message in a MONITORED group (payload: messageId, conversationId, groupChatId, jid, subject, senderLid, senderPhone, senderName, contactId, externalId); 1:1 messages keep using message.received. High volume: webhook only, not stored in the event feed", piiFields: ["senderPhone"], feed: false },
  // ── Tarefas ──
  { name: "task.created", area: "tasks", description: "Tarefa criada", descriptionEn: "Task created (payload: taskId, title, type, priority, dueDate, assignedTo, assigneeIds, projectId, columnId)", piiFields: NO_PII },
  { name: "task.updated", area: "tasks", description: "Tarefa alterada", descriptionEn: "Task fields updated (payload: taskId, changes)", piiFields: NO_PII },
  { name: "task.assigned", area: "tasks", description: "Responsáveis da tarefa mudaram", descriptionEn: "Task assignees changed (payload: taskId, oldAssignedTo, newAssignedTo, assigneeIds)", piiFields: NO_PII },
  { name: "task.completed", area: "tasks", description: "Tarefa concluída", descriptionEn: "Task completed (payload: taskId, title)", piiFields: NO_PII },
  { name: "task.cancelled", area: "tasks", description: "Tarefa cancelada", descriptionEn: "Task cancelled (payload: taskId, title)", piiFields: NO_PII, note: "two \"l\" (cancelled)" },
  { name: "task.deleted", area: "tasks", description: "Tarefa excluída", descriptionEn: "Task deleted (payload: taskId, title)", piiFields: NO_PII },
  { name: "task.comment_added", area: "tasks", description: "Comentário na tarefa", descriptionEn: "Comment added to a task (payload: taskId, commentId, content)", piiFields: NO_PII },
  { name: "task.snoozed", area: "tasks", description: "Tarefa adiada", descriptionEn: "Task snoozed (payload: taskId, snoozedUntil)", piiFields: NO_PII },
  { name: "task.reminder_triggered", area: "tasks", description: "Lembrete da tarefa disparou", descriptionEn: "Task reminder fired at the due time (payload: taskId, title, dueDate, assignedTo)", piiFields: NO_PII },
  { name: "task.moved", area: "tasks", description: "Tarefa mudou de coluna", descriptionEn: "Task moved to a different kanban column", piiFields: NO_PII },
  { name: "task.due_soon", area: "tasks", description: "Aviso antecipado do prazo", descriptionEn: "Early reminder (reminderMinutesBefore) fired for a task", piiFields: NO_PII },
  { name: "task.followup_executed", area: "tasks", description: "Follow-up da IA executado", descriptionEn: "An AI follow-up ran at its due time (payload: followUpId, taskId, conversationId, leadId, outcome `done`/`not_needed`, messageId)", piiFields: NO_PII },
  { name: "task.followup_needs_human", area: "tasks", description: "Follow-up da IA voltou para a equipe (a IA não conseguiu executar ou pediu ajuda da equipe)", descriptionEn: "The AI could not run a follow-up it had scheduled, or asked the team for help during it (reasonCode `ia_pediu_equipe`); the task went back to a human (payload: followUpId, taskId, conversationId, leadId, reason, reasonCode, assignedTo)", piiFields: NO_PII },
  { name: "task.bulk_complete", area: "tasks", description: "Tarefas concluídas em lote", descriptionEn: "Several tasks completed at once (payload: taskIds, action)", piiFields: NO_PII, note: "built as task.bulk_${action}" },
  { name: "task.bulk_cancel", area: "tasks", description: "Tarefas canceladas em lote", descriptionEn: "Several tasks cancelled at once (payload: taskIds, action)", piiFields: NO_PII, note: "built as task.bulk_${action}" },
  { name: "task.bulk_assign", area: "tasks", description: "Tarefas atribuídas em lote", descriptionEn: "Several tasks assigned at once (payload: taskIds, action)", piiFields: NO_PII, note: "built as task.bulk_${action}" },
  { name: "task.bulk_delete", area: "tasks", description: "Tarefas excluídas em lote", descriptionEn: "Several tasks deleted at once (payload: taskIds, action)", piiFields: NO_PII, note: "built as task.bulk_${action}" },
  { name: "task_project.created", area: "tasks", description: "Projeto de tarefas criado", descriptionEn: "Task project created", piiFields: NO_PII },
  { name: "task_project.updated", area: "tasks", description: "Projeto de tarefas alterado", descriptionEn: "Task project or one of its columns updated", piiFields: NO_PII },
  { name: "task_project.archived", area: "tasks", description: "Projeto de tarefas arquivado", descriptionEn: "Task project archived", piiFields: NO_PII },
  { name: "task_project.deleted", area: "tasks", description: "Projeto de tarefas excluído", descriptionEn: "Task project deleted", piiFields: NO_PII },
  { name: "task_label.created", area: "tasks", description: "Etiqueta de tarefa criada", descriptionEn: "Task label created", piiFields: NO_PII },
  { name: "task_label.updated", area: "tasks", description: "Etiqueta de tarefa alterada", descriptionEn: "Task label updated", piiFields: NO_PII },
  { name: "task_label.deleted", area: "tasks", description: "Etiqueta de tarefa excluída", descriptionEn: "Task label deleted", piiFields: NO_PII },
  // ── Agenda ──
  { name: "calendar_event.created", area: "agenda", description: "Compromisso interno criado", descriptionEn: "Internal calendar event created (payload: eventId, title, eventType, startTime, endTime, assignedTo)", piiFields: NO_PII },
  { name: "calendar_event.updated", area: "agenda", description: "Compromisso interno alterado", descriptionEn: "Calendar event edited (payload: eventId, changes)", piiFields: NO_PII },
  { name: "calendar_event.rescheduled", area: "agenda", description: "Compromisso interno remarcado", descriptionEn: "Calendar event moved (payload: eventId, oldStartTime, newStartTime, newEndTime)", piiFields: NO_PII },
  { name: "calendar_event.completed", area: "agenda", description: "Compromisso interno concluído", descriptionEn: "Calendar event completed (payload: eventId, title)", piiFields: NO_PII },
  { name: "calendar_event.cancelled", area: "agenda", description: "Compromisso interno cancelado", descriptionEn: "Calendar event cancelled (payload: eventId, title)", piiFields: NO_PII, note: "two \"l\" (cancelled)" },
  { name: "calendar_event.deleted", area: "agenda", description: "Compromisso interno excluído", descriptionEn: "Calendar event deleted (payload: eventId, title)", piiFields: NO_PII },
  { name: "appointment.created", area: "agenda", description: "Agendamento marcado", descriptionEn: "Appointment booked (any channel: app, API/MCP, AI, public link, WhatsApp message from the team). Payload: appointmentId, status, origin, serviceName, startsAt (ISO with offset), startsAtLocal, timezone, resources [{ name, role }], leadId?, contactId?, previousAppointmentId?; no phone, no e-mail, no notes", piiFields: NO_PII },
  { name: "appointment.approved", area: "agenda", description: "Pedido de agendamento aprovado", descriptionEn: "A pending proposal was approved (status → scheduled)", piiFields: NO_PII },
  { name: "appointment.confirmed", area: "agenda", description: "Agendamento confirmado", descriptionEn: "Appointment confirmed", piiFields: NO_PII },
  { name: "appointment.rescheduled", area: "agenda", description: "Agendamento remarcado", descriptionEn: "Moved to a new time (payload is the NEW appointment; previousAppointmentId = the old one)", piiFields: NO_PII },
  { name: "appointment.cancelled", area: "agenda", description: "Agendamento cancelado", descriptionEn: "Cancelled (also when a proposal is refused)", piiFields: NO_PII, note: "two \"l\" (cancelled)" },
  { name: "appointment.completed", area: "agenda", description: "Agendamento concluído", descriptionEn: "Marked as done", piiFields: NO_PII },
  { name: "appointment.no_show", area: "agenda", description: "Cliente não compareceu", descriptionEn: "Marked as no-show", piiFields: NO_PII },
  { name: "appointment.needs_attention", area: "agenda", description: "Agendamento precisa de atenção", descriptionEn: "The appointment lost its resource or hit a conflict (closed resource, capacity, removed resource, expired proposal) and needs a human", piiFields: NO_PII },
  { name: "appointment.undone", area: "agenda", description: "Marcação desfeita", descriptionEn: "A just-made booking was undone (not a cancellation; no late-cancel count)", piiFields: NO_PII },
  { name: "appointment.restored", area: "agenda", description: "Agendamento antigo restaurado", descriptionEn: "The old appointment of an undone reschedule is back (previousAppointmentId = the undone new one)", piiFields: NO_PII },
  { name: "appointment.customer_notice_failed", area: "agenda", description: "Aviso ao cliente não pôde ser enviado", descriptionEn: "The customer could not be told about an appointment change: no contact/conversation, channel down or unsupported, 24 h window closed, opted out, number without WhatsApp, read-only plan or an error (payload: appointmentId, noticeId, noticeEvent, reason, conversationId?, channel?). Deliberate skips (turned off, actor chose not to notify, API default) do not fire it", piiFields: NO_PII },
  // ── Campanhas e publicações ──
  { name: "campaign.created", area: "campaigns", description: "Campanha criada (rascunho)", descriptionEn: "Campaign draft created (payload: campaignId, name, provider, channelConfigId)", piiFields: NO_PII },
  { name: "campaign.started", area: "campaigns", description: "Campanha lançada", descriptionEn: "Campaign launched (payload: campaignId, name, provider, recipients, startAt)", piiFields: NO_PII },
  { name: "campaign.paused", area: "campaigns", description: "Campanha pausada", descriptionEn: "Campaign paused, manually or by a kill switch (payload: campaignId, name, reason, automatic). A general failure arrives as paused with automatic=true", piiFields: NO_PII },
  { name: "campaign.resumed", area: "campaigns", description: "Campanha retomada", descriptionEn: "Campaign resumed (payload: campaignId, name)", piiFields: NO_PII },
  { name: "campaign.completed", area: "campaigns", description: "Campanha terminou de enviar", descriptionEn: "Campaign finished sending (payload: campaignId, name, stats)", piiFields: NO_PII },
  { name: "campaign.canceled", area: "campaigns", description: "Campanha cancelada", descriptionEn: "Campaign canceled (payload: campaignId, name, stats)", piiFields: NO_PII, note: "one \"l\" (canceled)" },
  { name: "campaign.recipient_replied", area: "campaigns", description: "Destinatário da campanha respondeu", descriptionEn: "A campaign recipient replied within 7 days (payload: campaignId, recipientId, conversationId, leadId, phone)", piiFields: ["phone"] },
  { name: "group.post.activated", area: "campaigns", description: "Publicação programada ativada", descriptionEn: "A scheduled group post was activated (payload: groupPostId, name, nextRunAt, groups)", piiFields: NO_PII },
  { name: "group.post.pending", area: "campaigns", description: "Texto da publicação aguardando aprovação", descriptionEn: "The AI wrote the text of the next slot (payload: groupPostId, name, slotKey, dueAt, requiresApproval, text)", piiFields: NO_PII },
  { name: "group.post.sent", area: "campaigns", description: "Publicação programada enviada", descriptionEn: "A scheduled group post fired (payload: groupPostId, name, slotKey, generated, groups, delivered, messageIds)", piiFields: NO_PII },
  { name: "group.post.failed", area: "campaigns", description: "Publicação programada falhou", descriptionEn: "A scheduled group post could not run: generation error, no valid group, channel down (payload: groupPostId, name, reason, slotKey?, stage?)", piiFields: NO_PII },
  { name: "group.post.paused", area: "campaigns", description: "Publicação programada pausada", descriptionEn: "A scheduled group post was paused, manually or automatically (payload: groupPostId, name, reason, automatic)", piiFields: NO_PII },
  { name: "group.post.ended", area: "campaigns", description: "Publicação programada encerrada", descriptionEn: "A scheduled group post ended (payload: groupPostId, name, reason, stats)", piiFields: NO_PII },
  // ── Canais ──
  { name: "channel.connected", area: "channels", description: "Canal conectado (ou reconectado)", descriptionEn: "A channel is connected: a bridge WhatsApp session became `connected` (first pairing or recovery after channel.session_lost), a Meta WhatsApp number was added, or Instagram/Messenger was connected or reconnected (payload: channelConfigId, channel, provider, firstTime, phoneDisplay [masked] or accountMasked). It does NOT come paired with channel.session_lost: a session can drop and come back between two health checks (no session_lost), a Meta reauth recovery without reconnecting fires nothing, and a first connection has no session_lost before it", piiFields: NO_PII },
  { name: "channel.session_lost", area: "channels", description: "Canal perdeu a conexão", descriptionEn: "A bridge WhatsApp number lost its session (logged out on the phone, temporary ban, outdated gateway, or offline across two 15-min health checks); campaigns and group posts on the channel are paused. Payload: channelConfigId, provider [bridge|instagram|messenger], state [logged_out|temporarily_banned|outdated|disconnected for bridge; reauth_required or revoked for Instagram/Messenger], detail, phoneDisplay [masked] or accountMasked [last 4 digits]. Closest to a \"disconnected\" event, but not paired one-to-one with channel.connected", piiFields: NO_PII },
  // ── Formulários ──
  { name: "form.created", area: "forms", description: "Formulário criado", descriptionEn: "Form created (payload: formId, name, slug)", piiFields: NO_PII },
  { name: "form.updated", area: "forms", description: "Formulário alterado", descriptionEn: "Form updated (payload: formId, changes)", piiFields: NO_PII },
  { name: "form.submitted", area: "forms", description: "Formulário enviado", descriptionEn: "Form submitted (payload: formId, formName, leadId, contactId)", piiFields: NO_PII },
  { name: "form.abandoned", area: "forms", description: "Formulário abandonado no meio", descriptionEn: "A partially filled form was abandoned (payload: formId, sessionId, completionPercent, ...)", piiFields: NO_PII },
  { name: "experiment.concluded", area: "forms", description: "Teste A/B de formulário concluído", descriptionEn: "Form A/B experiment concluded (payload: experimentId, name, winnerVariantKey)", piiFields: NO_PII },
  // ── Exportação e importação ──
  { name: "export.completed", area: "data", description: "Exportação pronta", descriptionEn: "Export job finished (payload: jobId, scope, entity, format, status, rowCount and size (both absent when entity is products), fileName, expiresAt, requestedBy)", piiFields: NO_PII },
  { name: "export.failed", area: "data", description: "Exportação falhou", descriptionEn: "Export job failed (same payload, with `error`)", piiFields: NO_PII },
  { name: "import.completed", area: "data", description: "Importação concluída", descriptionEn: "Import job finished, `status` is `completed` or `completed_with_errors` (payload: jobId, entity, fileName, created, updated, skipped, failed, total)", piiFields: NO_PII },
  { name: "import.failed", area: "data", description: "Importação falhou", descriptionEn: "Import job failed (payload: jobId, entity, fileName, error)", piiFields: NO_PII },
  { name: "import.rolled_back", area: "data", description: "Importação desfeita", descriptionEn: "Import undone (payload: jobId, entity, fileName, deleted, reverted)", piiFields: NO_PII },
  // ── Equipe ──
  { name: "teamMember.updated", area: "team", description: "Membro da equipe alterado", descriptionEn: "Team member updated (payload: teamMemberId, changes)", piiFields: NO_PII, note: "camelCase (teamMember), unlike the rest" },
  { name: "teamMember.removed", area: "team", description: "Membro removido da equipe", descriptionEn: "Team member removed (payload: teamMemberId, name)", piiFields: NO_PII, note: "camelCase (teamMember), unlike the rest" },
] as const satisfies readonly WebhookEventDef[];

export type WebhookEventName = (typeof WEBHOOK_EVENTS)[number]["name"];

/** Inscrição em todos os eventos (inclusive os que nascerem depois). */
export const WEBHOOK_WILDCARD = "*";

const BY_NAME: ReadonlyMap<string, WebhookEventDef> = new Map(WEBHOOK_EVENTS.map((e) => [e.name, e as WebhookEventDef]));

export function isKnownWebhookEvent(name: string): name is WebhookEventName {
  return BY_NAME.has(name);
}

export function webhookEventDef(name: string): WebhookEventDef | undefined {
  return BY_NAME.get(name);
}

/** Vai para o feed de eventos? (eventos de volume alto ficam só no webhook). */
export function isFeedEvent(name: string): boolean {
  const def = BY_NAME.get(name);
  return !!def && def.feed !== false;
}

/** Evento opt-in: só para webhook que lista o nome; `*` não inclui. */
export function isOptInEvent(name: string): boolean {
  return BY_NAME.get(name)?.optIn === true;
}

/**
 * Nomes RESERVADOS: existem na entrega mas não são assináveis nem vão ao feed. `webhook.test` é o "Enviar teste" da tela
 * de webhooks (entregue só ao webhook testado, fora da porta de eventos). Inscrição com nome reservado é recusada.
 */
export const RESERVED_WEBHOOK_EVENTS: readonly string[] = ["webhook.test"];

// ── Validação da inscrição ──

function editDistance(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length];
}

/** Nome do catálogo mais parecido (para "você quis dizer…"). */
export function suggestWebhookEvent(name: string): string | null {
  const needle = name.trim().toLowerCase();
  let best: string | null = null;
  let bestScore = Infinity;
  for (const e of WEBHOOK_EVENTS) {
    const score = editDistance(needle, e.name.toLowerCase());
    if (score < bestScore) {
      bestScore = score;
      best = e.name;
    }
  }
  // Longe demais = sem sugestão (um nome aleatório não vira "lead.created").
  return best !== null && bestScore <= Math.max(3, Math.floor(needle.length / 3)) ? best : null;
}

/** Nomes da inscrição que o catálogo não conhece (`*` vale). Usado para sinalizar inscrições antigas. */
export function unknownSubscribedEvents(events: readonly string[]): string[] {
  return events.filter((e) => e !== WEBHOOK_WILDCARD && !BY_NAME.has(e));
}

export type SubscriptionCheck = { ok: true } | { ok: false; unknown: { name: string; suggestion: string | null }[] };

/**
 * Valida os nomes de uma inscrição. Nome desconhecido NOVO é recusado (com sugestão); um nome desconhecido que a
 * inscrição JÁ tinha (`previous`) continua aceito: inscrições antigas não quebram ao serem editadas.
 */
export function checkSubscriptionEvents(events: readonly string[], previous: readonly string[] = []): SubscriptionCheck {
  const kept = new Set(previous);
  const unknown = unknownSubscribedEvents(events)
    .filter((e) => !kept.has(e) || RESERVED_WEBHOOK_EVENTS.includes(e))
    .map((name) => ({ name, suggestion: RESERVED_WEBHOOK_EVENTS.includes(name) ? null : suggestWebhookEvent(name) }));
  return unknown.length === 0 ? { ok: true } : { ok: false, unknown };
}

/** Mensagem PT-BR da recusa (servidor e tela usam a mesma). */
export function subscriptionErrorMessage(unknown: { name: string; suggestion: string | null }[]): string {
  const parts = unknown.map((u) =>
    RESERVED_WEBHOOK_EVENTS.includes(u.name)
      ? `"${u.name}" (nome reservado ao botão "Enviar teste", não assinável)`
      : u.suggestion
        ? `"${u.name}" (você quis dizer "${u.suggestion}"?)`
        : `"${u.name}"`
  );
  return `Evento desconhecido: ${parts.join(", ")}. Veja a lista de eventos em Configurações → Webhooks ou em /developers.`;
}

// ── Permissão por área (feed) ──

export function canReadEventArea(permissions: Permissions, area: WebhookEventArea): boolean {
  const p = WEBHOOK_EVENT_AREAS[area].permission;
  return hasPermission(permissions, p.category, p.level);
}

/** Nomes que estas permissões podem ler no feed. */
export function readableEventNames(permissions: Permissions): WebhookEventName[] {
  return WEBHOOK_EVENTS.filter((e) => canReadEventArea(permissions, e.area)).map((e) => e.name);
}

// ── Id do evento ──

const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";

/**
 * Id único do evento (`evt_<tempo em base36>_<12 aleatórios>`). Gerado UMA vez na porta e usado pelo feed e pela entrega
 * do webhook (cabeçalho `X-HNBCRM-Event-Id`): o mesmo evento tem o mesmo id nos dois caminhos e em toda nova tentativa.
 * `Math.random` é permitido em mutation (o Convex semeia por execução); não é segredo, só precisa não colidir.
 */
export function newEventId(now: number = Date.now()): string {
  let rand = "";
  for (let i = 0; i < 12; i++) rand += ID_ALPHABET[Math.floor(Math.random() * ID_ALPHABET.length)];
  return `evt_${now.toString(36)}_${rand}`;
}

// ── Mascaramento de dados pessoais ──

/** "5581999992929" → "•••••••••2929"; e-mail → "j•••@dominio.com". Pura. */
export function maskPiiValue(value: unknown): unknown {
  if (typeof value !== "string" || value.length === 0) return value;
  const at = value.indexOf("@");
  if (at > 0) return `${value[0]}•••${value.slice(at)}`;
  const digits = value.replace(/\D/g, "");
  if (digits.length >= 4) return `${"•".repeat(Math.max(0, digits.length - 4))}${digits.slice(-4)}`;
  return "•".repeat(value.length);
}

/**
 * Política do que NÃO sai no feed (sempre) nem no webhook com `redactPii` (o "Mascarar dados pessoais"). Regra por NOME
 * de campo, em qualquer profundidade (objetos aninhados e arrays):
 *  - texto livre e identificação de pessoa: OMITIDOS (`content`, `text`, `note`, `notes`, `summary`, `senderName`,
 *    `senderLid`) e qualquer campo de e-mail (`email`, `contactEmail`…);
 *  - telefone: MASCARADO (só os 4 últimos dígitos) em `phone`, `senderPhone`, `whatsappNumber`… (campos que já vêm
 *    mascarados, `*Masked`/`*Display`, ficam como estão);
 *  - `changes`/`previous` (valores antigos e novos): viram só os NOMES dos campos, em `changedFields`;
 *  - por evento (`EVENT_OMIT_FIELDS`): `lead.*` omite `title` e `reason` (motivo de fechamento digitado; `lossReasonKey`
 *    fica), `handoff.*` omite `reason` e `task.followup_needs_human` omite `reason` (fica `reasonCode`).
 * O consumidor busca o detalhe pela API com o id do payload (`leadId`, `contactId`, `messageId`…), com a permissão da chave.
 */
export const PRIVATE_TEXT_FIELDS: readonly string[] = ["content", "text", "note", "notes", "summary", "senderName", "senderLid"];
export const EVENT_OMIT_FIELDS: ReadonlyArray<{ prefix: string; fields: readonly string[] }> = [
  { prefix: "lead.", fields: ["title", "reason"] },
  { prefix: "handoff.", fields: ["reason"] },
  { prefix: "task.followup_needs_human", fields: ["reason"] },
];
const EMAIL_KEY = /e-?mail/i;
const PHONE_KEY = /phone|whatsapp/i;
const ALREADY_MASKED_KEY = /(Masked|Display)$/;

function redactValue(value: unknown, depth: number): unknown {
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  const src = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (PRIVATE_TEXT_FIELDS.includes(k) || EMAIL_KEY.test(k)) continue;
    if (PHONE_KEY.test(k) && !ALREADY_MASKED_KEY.test(k)) {
      out[k] = Array.isArray(v) ? v.map((x) => maskPiiValue(x)) : maskPiiValue(v);
      continue;
    }
    out[k] = redactValue(v, depth + 1);
  }
  return out;
}

/**
 * Aplica a política acima. Pura, sem efeito na entrada. Ponto ÚNICO: a linha do feed (`scheduleWebhookEvent`, sempre) e
 * a entrega do webhook com `redactPii` (`webhookTrigger.internalEnqueueEvent`, ANTES de montar e assinar o corpo).
 */
export function redactEventPayload(event: string, payload: unknown): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const src = payload as Record<string, unknown>;
  const omit = new Set(EVENT_OMIT_FIELDS.filter((r) => event.startsWith(r.prefix)).flatMap((r) => r.fields));
  const top: Record<string, unknown> = {};
  const changed = new Set<string>(Array.isArray(src.changedFields) ? (src.changedFields as unknown[]).filter((x): x is string => typeof x === "string") : []);
  for (const [k, v] of Object.entries(src)) {
    if (omit.has(k)) continue;
    if (k === "changes" || k === "previous") {
      if (v && typeof v === "object" && !Array.isArray(v)) for (const f of Object.keys(v)) changed.add(f);
      continue;
    }
    top[k] = v;
  }
  if ("changes" in src || "previous" in src || "changedFields" in src) top.changedFields = [...changed].sort();
  return redactValue(top, 0);
}

// ── Feed: constantes compartilhadas (servidor, REST, tela) ──

/** Retenção do feed (a limpeza roda de hora em hora, em lotes). */
export const EVENT_FEED_RETENTION_DAYS = 7;
/** Teto de `limit` em `GET /api/v1/events`. */
export const EVENT_FEED_MAX_LIMIT = 200;
export const EVENT_FEED_DEFAULT_LIMIT = 50;
/**
 * Janela de consolidação: o feed só devolve eventos com mais de alguns segundos. Uma transação que começou antes pode
 * gravar um evento com `createdAt` menor que o de outra já confirmada; sem a janela, um cursor que passou à frente
 * pularia esse evento para sempre.
 */
export const EVENT_FEED_SETTLE_MS = 5_000;

// ── Documentação gerada do catálogo (llms-full) ──

/** Tabela Markdown `| Event | Area | Description |` (inglês), com as notas de grafia, PII e "só webhook". */
export function webhookEventsMarkdownTable(): string {
  const cell = (s: string) => s.replace(/\|/g, "\\|");
  const rows = WEBHOOK_EVENTS.map((e) => {
    const def = e as WebhookEventDef;
    const extras = [
      def.piiFields.length > 0 ? `full phone in: ${def.piiFields.join(", ")} (masked with redactPii and in the feed)` : "",
      def.optIn ? "OPT-IN: only webhooks that list this name receive it; `*` does not" : "",
      def.feed === false ? "webhook only, not in the event feed" : "",
      def.note ?? "",
    ].filter(Boolean);
    const desc = extras.length > 0 ? `${def.descriptionEn} [${extras.join("; ")}]` : def.descriptionEn;
    return `| ${def.name} | ${WEBHOOK_EVENT_AREAS[def.area].label} | ${cell(desc)} |`;
  });
  return ["| Event | Area | Description |", "|-------|------|-------------|", ...rows].join("\n");
}
