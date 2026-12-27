/**
 * Porta ÚNICA de atribuição de lead: toda mudança de `leads.assignedTo` de um lead que JÁ EXISTE passa por
 * `assignLeadCore` (tela, REST/MCP, lote, Copiloto, assumir conversa, aceitar repasse, devolver à IA, desfazer).
 * Teste de build: `leadAssignPort.test.ts`.
 *
 * O que a porta faz quando o responsável MUDA: um patch no lead, auditoria `assign`, atividade, avisos do dono
 * anterior resolvidos, `lead.assigned` (com `via`) e, conforme `notify`, sino e e-mail do novo responsável. Mesmo
 * responsável: só o `extraPatch`, sem evento nem rastro.
 *
 * O que é do CHAMADOR, antes de chamar: permissão, carteira (`memberScope`) e regra de agente × pessoa. A porta só
 * confere se o destino pode receber atribuição (`assertAssignableMember`).
 */
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { appUrl } from "./appUrl";
import { buildAuditDescription } from "./auditDescription";
import { assertAssignableMember } from "./auth";
import { resolveLeadReassignedNotifications } from "./notificationResolve";
import { notifyLeadAssigned } from "./notify";
import { scheduleWebhookEvent } from "./webhookDispatch";

/**
 * Por onde o responsável mudou. Sai no payload de `lead.assigned` (contrato público: acrescentar valor é livre,
 * renomear não). É o ATO, não a superfície: assumir pelo Telegram é `assume`.
 */
export type LeadAssignVia =
  | "app" // tela do lead
  | "rest" // REST e MCP (POST /leads/assign)
  | "bulk" // ação em lote da lista
  | "copilot" // ferramenta `assignLead` do Copiloto
  | "assume" // "Assumir conversa"
  | "handoff" // repasse aceito de propósito
  | "handoff_reply" // repasse aceito porque a pessoa respondeu o cliente
  | "return_to_ai" // "Devolver à IA", com ou sem instrução
  | "undo"; // Desfazer do Telegram

/** Por onde o lead NASCEU atribuído (`recordInitialAssignment`); não sai em `lead.assigned`. */
export type LeadInitialAssignVia =
  | "create" // tela, REST e Copiloto
  | "form" // formulário público
  | "start" // "Iniciar conversa"
  | "inbound"; // mensagem recebida (IA por `autoAssign` ou dono forçado)

/**
 * Sino/e-mail do NOVO responsável, como cada caminho sempre fez:
 *  - `full` (tela, REST): sino + e-mail com o valor do lead; atribuir a si mesmo não manda e-mail;
 *  - `copilot`: só destino humano; e-mail sem valor, inclusive para si mesmo;
 *  - `none`: lote, assumir, repasse, devolver, desfazer.
 */
export type LeadAssignNotify = "full" | "copilot" | "none";

/**
 * O responsável foi escolhido por falta de opção, não por ter agido: repasse respondido pelo celular sem dono certo do
 * número cai no admin mais antigo. O registro de atribuição (A2) não conta esse caso como resposta da pessoa.
 */
export type LeadCreditFallback = "admin";

type LeadExtraPatch = Partial<
  Omit<Doc<"leads">, "_id" | "_creationTime" | "organizationId" | "assignedTo" | "stageId">
>;

export type AssignLeadArgs = {
  lead: Doc<"leads">;
  /** `undefined` = sem responsável. */
  toMemberId: Id<"teamMembers"> | undefined;
  /** Destino já validado por `assertAssignableMember` NESTA transação (lote): a porta não relê o membro a cada lead. */
  assignee?: Doc<"teamMembers">;
  /** Quem fez. `null` só quando o membro já não existe (job agendado): o rastro sai como "system". */
  actor: Doc<"teamMembers"> | null;
  via: LeadAssignVia;
  notify: LeadAssignNotify;
  /**
   * Outros campos do lead no MESMO patch. Gravados também quando o responsável não muda. Vencem o `lastActivityAt` e o
   * `updatedAt` que a porta carimba.
   */
  extraPatch?: LeadExtraPatch;
  /** Repasse que originou a atribuição (vai para a auditoria). */
  handoffId?: Id<"handoffs">;
  /** Atribuição sem crédito para a pessoa (vai para a auditoria). Ausente = o normal. */
  creditFallback?: LeadCreditFallback;
  /** Texto/metadados próprios da auditoria (somados a título e nome do responsável). */
  audit?: { description?: string; metadata?: Record<string, unknown> };
  /** Texto/metadados próprios da atividade; `"caller"` = o chamador já escreve a dele (nunca duas na linha do tempo). */
  activity?: { content?: string; metadata?: Record<string, unknown> } | "caller";
  now?: number;
};

export async function assignLeadCore(ctx: MutationCtx, args: AssignLeadArgs): Promise<{ changed: boolean }> {
  const { lead, toMemberId, actor, via } = args;
  const now = args.now ?? Date.now();
  const oldAssignedTo = lead.assignedTo;

  // Mesmo responsável não é atribuição nova, nem quando ele já foi removido: por isso antes do assert.
  if (toMemberId === oldAssignedTo) {
    if (args.extraPatch) await ctx.db.patch(lead._id, { updatedAt: now, ...args.extraPatch });
    return { changed: false };
  }

  const prechecked =
    args.assignee?._id === toMemberId && args.assignee?.organizationId === lead.organizationId ? args.assignee : undefined;
  const assignee = toMemberId ? (prechecked ?? (await assertAssignableMember(ctx, lead.organizationId, toMemberId))) : null;

  await ctx.db.patch(lead._id, { lastActivityAt: now, updatedAt: now, ...args.extraPatch, assignedTo: toMemberId });

  // >>> A2 (registro de atribuição): encerrar a linha anterior e abrir a nova AQUI, e só aqui. `via`, `handoffId`,
  // >>> `creditFallback`, `actor` e `now` já chegam de todos os caminhos.

  const actorType = actor === null ? ("system" as const) : actor.type === "ai" ? ("ai" as const) : ("human" as const);
  const changes = { before: { assignedTo: oldAssignedTo }, after: { assignedTo: toMemberId } };
  const metadata = {
    title: lead.title,
    assigneeName: assignee?.name,
    ...(args.handoffId ? { handoffId: args.handoffId } : {}),
    ...(args.creditFallback ? { creditFallback: args.creditFallback } : {}),
    ...args.audit?.metadata,
  };
  await ctx.db.insert("auditLogs", {
    organizationId: lead.organizationId,
    entityType: "lead",
    entityId: lead._id,
    action: "assign",
    actorId: actor?._id,
    actorType,
    changes,
    metadata,
    description:
      args.audit?.description ?? buildAuditDescription({ action: "assign", entityType: "lead", metadata, changes }),
    severity: "medium",
    createdAt: now,
  });

  if (args.activity !== "caller") {
    await ctx.db.insert("activities", {
      organizationId: lead.organizationId,
      leadId: lead._id,
      type: "assignment",
      actorId: actor?._id,
      actorType,
      content: args.activity?.content ?? (assignee ? `Assigned to ${assignee.name}` : "Unassigned"),
      metadata: { oldAssignedTo, newAssignedTo: toMemberId, ...args.activity?.metadata },
      createdAt: now,
    });
  }

  await scheduleWebhookEvent(ctx, {
    organizationId: lead.organizationId,
    event: "lead.assigned",
    payload: { leadId: lead._id, oldAssignedTo, newAssignedTo: toMemberId, via },
  });

  // B2 (review): o dono anterior não fica com avisos das conversas do lead.
  await resolveLeadReassignedNotifications(ctx, {
    lead,
    previousOwnerId: oldAssignedTo,
    nextOwnerId: toMemberId,
    resolvedByMemberId: actor?._id,
  });

  if (assignee && actor) await notifyNewAssignee(ctx, { lead, assignee, actor, notify: args.notify });

  return { changed: true };
}

async function notifyNewAssignee(
  ctx: MutationCtx,
  args: { lead: Doc<"leads">; assignee: Doc<"teamMembers">; actor: Doc<"teamMembers">; notify: LeadAssignNotify }
): Promise<void> {
  const { lead, assignee, actor, notify } = args;
  if (notify === "none") return;
  if (notify === "copilot" && assignee.type !== "human") return;
  await notifyLeadAssigned(ctx, {
    organizationId: lead.organizationId,
    leadId: lead._id,
    leadTitle: lead.title,
    memberId: assignee._id,
    actor,
  });
  // Auto-atribuição: o sino já pula e o e-mail também.
  if (notify === "full" && assignee._id === actor._id) return;
  await ctx.scheduler.runAfter(0, internal.email.dispatchNotification, {
    organizationId: lead.organizationId,
    recipientMemberId: assignee._id,
    eventType: "leadAssigned",
    templateData: {
      leadTitle: lead.title,
      ...(notify === "full" && lead.value > 0
        ? { value: `${lead.currency} ${lead.value.toLocaleString("pt-BR")}` }
        : {}),
      assignedByName: actor.name,
      leadUrl: `${appUrl()}/app/pipeline`,
    },
  });
}

/**
 * Lead que NASCE atribuído: chamada por quem insere o lead, logo depois do insert (importação, demo e seeds não chamam).
 * Hoje não faz nada, de propósito: existe para o A2 gravar aqui a primeira linha de atribuição sem voltar aos
 * chamadores. NUNCA emite `lead.assigned`: o `lead.created` já saiu. `assignedTo` ausente = nasceu sem responsável.
 */
export async function recordInitialAssignment(
  _ctx: MutationCtx,
  _args: {
    organizationId: Id<"organizations">;
    leadId: Id<"leads">;
    assignedTo: Id<"teamMembers"> | undefined;
    /** Quem criou; ausente = sistema (mensagem recebida). */
    actorMemberId?: Id<"teamMembers">;
    via: LeadInitialAssignVia;
    now: number;
  }
): Promise<void> {}
