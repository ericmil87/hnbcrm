/**
 * Tabelas dos chamados de suporte (Ajuda → /admin/suporte). Espalhadas em `schema.ts`
 * (`...supportTables`). Schema SÓ aditivo: DEV e PROD aceitam os mesmos documentos.
 * Decisões: `docs/architecture/support.md`.
 */
import { defineTable } from "convex/server";
import { v } from "convex/values";
import {
  supportAuthorTypeValidator,
  supportLastMessageByValidator,
  supportTicketCategoryValidator,
  supportTicketContextValidator,
  supportTicketPriorityValidator,
  supportTicketStatusValidator,
} from "./lib/supportTickets";

export const supportTables = {
  // Chamado: pertence à org de quem abriu (multi-tenant). O suporte é super-admin da
  // plataforma e responde sem linha em `teamMembers`.
  supportTickets: defineTable({
    organizationId: v.id("organizations"),
    createdByMemberId: v.id("teamMembers"),
    createdByUserId: v.id("users"),
    // Sequencial por deployment, para humanos ("#42"). Próximo número vem do contador
    // `supportCounters` (só aberturas disputam entre si; patch num chamado não conflita).
    number: v.number(),
    subject: v.string(),
    category: supportTicketCategoryValidator,
    priority: supportTicketPriorityValidator,
    // "Isso está me impedindo de trabalhar" (o cliente só marca isto; prioridade é do suporte).
    blockingWork: v.boolean(),
    status: supportTicketStatusValidator,
    context: supportTicketContextValidator,
    // Última mensagem PÚBLICA (nota interna nunca mexe nestes campos: o cliente vê a prévia).
    lastMessageAt: v.number(),
    lastMessagePreview: v.string(),
    lastMessageBy: supportLastMessageByValidator,
    // Mensagens públicas do suporte ainda não lidas pelo autor / do cliente ainda não lidas pelo suporte.
    unreadByCustomer: v.number(),
    unreadBySupport: v.number(),
    messageCount: v.number(),
    firstResponseAt: v.optional(v.number()),
    resolvedAt: v.optional(v.number()),
    closedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    // Lista "Meus chamados" e badge de não lidas do autor (range `unreadByCustomer > 0`). Pelo
    // USUÁRIO dentro da org: removido e reconvidado ganha outro `teamMembers` e continua dono.
    .index("by_organization_and_created_by_user_and_last_message", ["organizationId", "createdByUserId", "lastMessageAt"])
    .index("by_organization_and_created_by_user_and_unread", ["organizationId", "createdByUserId", "unreadByCustomer"])
    // Admin da org: todos os chamados da org (também é o índice do purge por org).
    .index("by_organization_and_last_message", ["organizationId", "lastMessageAt"])
    // Inbox GLOBAL do suporte (sem org de propósito: o suporte atende todas).
    .index("by_status_and_last_message", ["status", "lastMessageAt"])
    .index("by_last_message", ["lastMessageAt"])
    .index("by_number", ["number"]),

  // Mensagens do chamado. `internal` = nota do suporte: NUNCA sai para o lado do cliente
  // (a leitura do cliente usa o índice com `internal: false`).
  supportTicketMessages: defineTable({
    ticketId: v.id("supportTickets"),
    organizationId: v.id("organizations"),
    authorType: supportAuthorTypeValidator,
    authorMemberId: v.optional(v.id("teamMembers")),
    authorUserId: v.optional(v.id("users")),
    // Nome exibido, gravado no envio (suporte: nome do super-admin ou "Suporte HNBCRM").
    authorName: v.string(),
    body: v.string(),
    internal: v.boolean(),
    // Até 5 linhas de `files` (`fileType: "support_attachment"`, mesma org do chamado).
    fileIds: v.array(v.id("files")),
    createdAt: v.number(),
  })
    .index("by_ticket_and_created", ["ticketId", "createdAt"])
    .index("by_ticket_and_internal_and_created", ["ticketId", "internal", "createdAt"])
    .index("by_organization_and_created", ["organizationId", "createdAt"]),

  // Respostas prontas do suporte. EXCEÇÃO ao multi-tenant (como `platformAlerts`): dado da
  // PLATAFORMA, sem `organizationId`; só funções com `requirePlatformAdmin` leem/escrevem.
  supportCannedReplies: defineTable({
    title: v.string(),
    body: v.string(),
    createdByUserId: v.id("users"),
    updatedByUserId: v.optional(v.id("users")),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_title", ["title"]),

  // Contador da numeração dos chamados. EXCEÇÃO ao multi-tenant (dado da plataforma, um doc por
  // `name`; hoje só "ticketNumber"). Doc dedicado: só aberturas simultâneas disputam o OCC.
  supportCounters: defineTable({
    name: v.string(),
    value: v.number(),
    updatedAt: v.number(),
  }).index("by_name", ["name"]),

  // Anexo salvo (`saveAttachment`) ainda não usado em mensagem. Sai quando a mensagem o usa; a
  // faxina (`support.internalSweepOrphanAttachments`, cron) apaga arquivo + blob dos que passam
  // de 24 h aqui. Leitura sempre por índice e com teto.
  supportPendingAttachments: defineTable({
    fileId: v.id("files"),
    organizationId: v.id("organizations"),
    createdAt: v.number(),
  })
    .index("by_file", ["fileId"])
    .index("by_created", ["createdAt"])
    .index("by_organization_and_created", ["organizationId", "createdAt"]),
};
