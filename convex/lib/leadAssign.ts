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
 *
 * Também é a ÚNICA porta do registro de atribuição (tabela `leadAssignments` e `leads.assignedAt`,
 * `pendingAssignmentId`, `closedOwnerId`), atrás da env `LEAD_ASSIGNMENT_LEDGER`: ver a segunda metade do arquivo e
 * docs/architecture/leads-pipeline.md. Teste de build: `leadAssignmentsPort.test.ts`.
 */
import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { appUrl } from "./appUrl";
import { buildAuditDescription } from "./auditDescription";
import { assertAssignableMember } from "./auth";
import { classifyMessageContact } from "./leadContact";
import { resolveClosingMember, resolveDeviceMemberKey } from "./memberMetrics";
import { memberClosureValidator, scheduleMemberClosures, type MemberClosure, type OutboundAuthor } from "./metricsHooks";
import { countsForMetrics, parseMetricsRollupFlag } from "./metricsRules";
import { resolveLeadReassignedNotifications } from "./notificationResolve";
import { notifyLeadAssigned } from "./notify";
import { readBudget, type ReadBudget } from "./readBudget";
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
 * número cai no admin mais antigo. A linha do registro de atribuição sai marcada: não conta como recebida, e o fechamento
 * só é da pessoa se ela tiver agido sobre o lead (`fallbackStillApplies`, `repliedSinceAssigned`).
 */
export type LeadCreditFallback = "admin";

type LeadExtraPatch = Partial<
  Omit<Doc<"leads">, "_id" | "_creationTime" | "organizationId" | "assignedTo" | "stageId" | "assignedAt" | "pendingAssignmentId" | "closedOwnerId">
>;

/** A mensagem que aceitou o repasse (`via: "handoff_reply"`): quando e por quem. */
export type AssignmentReply = { at: number; author: NonNullable<OutboundAuthor> };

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
  /** Criação desse repasse (registro de atribuição). */
  requestedAt?: number;
  /** Só `handoff_reply`: a resposta que aceitou o repasse, gravada já na abertura da linha. */
  reply?: AssignmentReply;
  /** Atribuição sem crédito para a pessoa (vai para a auditoria). Ausente = o normal. */
  creditFallback?: LeadCreditFallback;
  /** Op em massa: `assignedAt` é a hora da op, não a do ato. Marca a linha do registro. */
  approx?: boolean;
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

  const ledger = await recordReassignment(ctx, args, assignee?.type === "human" ? assignee._id : null, now);
  await ctx.db.patch(lead._id, { lastActivityAt: now, updatedAt: now, ...args.extraPatch, ...ledger, assignedTo: toMemberId });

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

// ── Registro de atribuição (`leadAssignments`) ──────────────────────────────

type LedgerFields = Partial<Pick<Doc<"leads">, "assignedAt" | "pendingAssignmentId" | "closedOwnerId">>;

/** Linhas lidas por lead ao trocar de responsável ou fechar (as mais novas; na prática são poucas). */
const ROWS_PER_LEAD = 100;

/** O registro está ligado para esta conta? Mesmo formato de `METRICS_ROLLUP`. */
export function assignmentLedgerEnabled(organizationId: string): boolean {
  return parseMetricsRollupFlag(process.env.LEAD_ASSIGNMENT_LEDGER, organizationId);
}

async function assignmentRows(ctx: MutationCtx, leadId: Id<"leads">, limit = ROWS_PER_LEAD): Promise<Doc<"leadAssignments">[]> {
  return await ctx.db
    .query("leadAssignments")
    .withIndex("by_lead", (q) => q.eq("leadId", leadId))
    .order("desc")
    .take(limit);
}

/** Encerra as linhas abertas (normalmente uma; mais de uma só se a env ficou desligada no meio). */
async function endOpenRows(
  ctx: MutationCtx,
  rows: readonly Doc<"leadAssignments">[],
  endReason: NonNullable<Doc<"leadAssignments">["endReason"]>,
  now: number
): Promise<void> {
  for (const row of rows) {
    if (row.endedAt === undefined) await ctx.db.patch(row._id, { endedAt: now, endReason });
  }
}

/** Campos `firstReply*`: pelo celular, o dono efetivo do número; compartilhado ou sem dono, sem autor. */
async function firstReplyFields(ctx: MutationCtx, organizationId: Id<"organizations">, reply: AssignmentReply) {
  const { at, author } = reply;
  if (author.via === "app") return { firstReplyAt: at, firstReplyBy: author.memberId, firstReplyVia: "app" as const };
  const key = await resolveDeviceMemberKey(ctx, { organizationId, channelConfigId: author.channelConfigId });
  const by = key === "device" || key === "shared" || key === "none" ? undefined : key;
  return { firstReplyAt: at, ...(by ? { firstReplyBy: by } : {}), firstReplyVia: "device" as const };
}

/** Troca de responsável: encerra a linha aberta, abre a da nova pessoa e devolve os campos para o MESMO patch do lead. */
async function recordReassignment(
  ctx: MutationCtx,
  args: AssignLeadArgs,
  toPersonId: Id<"teamMembers"> | null,
  now: number
): Promise<LedgerFields> {
  const { lead, via } = args;
  if (!assignmentLedgerEnabled(lead.organizationId)) {
    // Sobra de uma fase ligada: a espera e a data são do responsável antigo.
    return lead.assignedAt === undefined && lead.pendingAssignmentId === undefined
      ? {}
      : { assignedAt: undefined, pendingAssignmentId: undefined };
  }
  const rows = await assignmentRows(ctx, lead._id);
  // Fechado ou arquivado: fora dos relatórios, então não recebe linha nem espera.
  const inactive = lead.closedType !== undefined || lead.archivedAt !== undefined;
  if (via === "undo") return await undoReassignment(ctx, rows, { toPersonId, inactive, now });

  await endOpenRows(ctx, rows, toPersonId ? "reassigned" : args.toMemberId ? "returned_to_ai" : "unassigned", now);
  if (!toPersonId) return { assignedAt: undefined, pendingAssignmentId: undefined };
  // Lead já fechado ou arquivado não é atendimento recebido: só "com a pessoa desde", como na importação.
  if (inactive) return { assignedAt: now, pendingAssignmentId: undefined };

  const rowId = await ctx.db.insert("leadAssignments", {
    organizationId: lead.organizationId,
    leadId: lead._id,
    memberId: toPersonId,
    assignedAt: now,
    ...(args.actor ? { assignedBy: args.actor._id } : {}),
    via,
    ...(args.handoffId ? { handoffId: args.handoffId } : {}),
    ...(args.requestedAt !== undefined ? { requestedAt: args.requestedAt } : {}),
    ...(args.creditFallback ? { creditFallback: args.creditFallback } : {}),
    ...(args.approx ? { approx: true } : {}),
    ...(args.reply ? await firstReplyFields(ctx, lead.organizationId, args.reply) : {}),
  });
  return { assignedAt: now, pendingAssignmentId: args.reply ? undefined : rowId };
}

/**
 * Desfazer: a linha desfeita vira `undone` e a anterior, se era da pessoa que volta, reabre com o relógio original.
 * Sem linha anterior (atribuído antes do registro) nada é criado: desfazer não é lead recebido.
 */
async function undoReassignment(
  ctx: MutationCtx,
  rows: readonly Doc<"leadAssignments">[],
  args: { toPersonId: Id<"teamMembers"> | null; inactive: boolean; now: number }
): Promise<LedgerFields> {
  const { toPersonId, inactive, now } = args;
  const none = { assignedAt: undefined, pendingAssignmentId: undefined };
  await endOpenRows(ctx, rows, "undone", now);
  if (!toPersonId) return none;
  let previous: Doc<"leadAssignments"> | undefined;
  for (const row of rows) {
    if (row.endedAt === undefined || row.endReason === "undone") continue;
    if (!previous || row.assignedAt > previous.assignedAt) previous = row;
  }
  if (!previous || previous.memberId !== toPersonId) return none;
  // Encerrada pelo fechamento, não pelo passo desfeito, ou lead fechado/arquivado desde então: continua encerrada.
  if (inactive || previous.endReason === "lead_closed") return { assignedAt: previous.assignedAt, pendingAssignmentId: undefined };
  await ctx.db.patch(previous._id, { endedAt: undefined, endReason: undefined });
  return {
    assignedAt: previous.assignedAt,
    // Linha do backfill nunca teve a primeira resposta medida: reabri-la como espera contaria meses de atraso falso.
    pendingAssignmentId: previous.firstReplyAt === undefined && previous.via !== "backfill" ? previous._id : undefined,
  };
}

/**
 * Primeira resposta de uma PESSOA depois da atribuição. Toda porta de envio espalha o retorno no patch do lead que já
 * faz, com o mesmo `author` das métricas por pessoa (`outboundAuthor`; `null` = IA, agente, automática). Sem espera
 * aberta: nenhuma leitura nem escrita. Com espera: lê e grava a linha uma vez. Nunca lança.
 */
export async function firstReplyPatch(
  ctx: MutationCtx,
  args: {
    lead: Pick<Doc<"leads">, "_id" | "organizationId" | "assignedAt" | "pendingAssignmentId">;
    at: number;
    author: OutboundAuthor;
    isInternal?: boolean;
    /** Marcas de automática, campanha, eco e histórico; as portas em que `author` já decide não passam. */
    metadata?: Record<string, unknown>;
  }
): Promise<LedgerFields> {
  const { lead, at, author, metadata } = args;
  const rowId = lead.pendingAssignmentId;
  if (rowId === undefined) return {};
  const cleared = { pendingAssignmentId: undefined };
  if (!assignmentLedgerEnabled(lead.organizationId)) return cleared;
  if (!author || args.isInternal === true || !countsForMetrics({ metadata })) return {};
  const senderId = author.via === "app" ? author.memberId : undefined;
  if (classifyMessageContact({ direction: "outbound", senderType: "human", senderId, metadata }).by !== "human") return {};
  // Mensagem do celular que chegou atrasada, digitada antes da atribuição: não responde a ela.
  if (lead.assignedAt !== undefined && at < lead.assignedAt) return {};
  try {
    const row = await ctx.db.get(rowId);
    if (row && row.leadId === lead._id && row.endedAt === undefined && row.firstReplyAt === undefined) {
      await ctx.db.patch(row._id, await firstReplyFields(ctx, lead.organizationId, { at, author }));
    }
    return cleared;
  } catch (error) {
    console.error(`[leadAssign] first_reply: ${error instanceof Error ? error.name : "erro"}`);
    return {};
  }
}

/**
 * A marca `creditFallback` ainda tira o fechamento da pessoa? Deixa de valer quando ela mesma agiu: respondeu (na linha)
 * ou é quem fecha. Pura: as respostas dela depois do aceite não estão na linha (`repliedSinceAssigned`).
 */
export function fallbackStillApplies(
  row: Pick<Doc<"leadAssignments">, "creditFallback" | "firstReplyBy" | "memberId">,
  closedBy: Id<"teamMembers"> | undefined
): boolean {
  return row.creditFallback !== undefined && row.firstReplyBy !== row.memberId && closedBy !== row.memberId;
}

/** Conversas do lead e mensagens de cada uma (as mais novas) lidas para achar uma resposta da pessoa. */
const REPLY_SCAN_CONVERSATIONS = 3;
const REPLY_SCAN_MESSAGES = 50;
/**
 * O que TODOS os fechamentos de uma mutation podem ler nessa busca. O lote de 100 leads sem a resposta procurada leria até
 * 15.300 documentos e passaria de 16 MiB; assim sobra folga para os leads e as escritas do lote. O que não cabe não perde o
 * crédito: é decidido logo depois, em mutations à parte (`settleLateCredits`).
 */
const REPLY_SCAN_LIMITS = { docs: 1_500, bytes: 4 * 1024 * 1024 };

/** Fechamento de um lote cuja busca não coube na verba: quem leva o crédito sai depois, em `settleLateCredits`. */
export const lateCreditValidator = v.object({
  leadId: v.id("leads"),
  /** A linha da atribuição que valia ao fechar. */
  assignmentId: v.id("leadAssignments"),
  /** O que falta somar à pessoa; ausente = não entra no rollup (env desligada ou lead arquivado). */
  closure: v.optional(memberClosureValidator),
});
export type LateCredit = Infer<typeof lateCreditValidator>;
/** A busca de um lote: uma verba para todos os leads e os que ficaram para depois. */
export type ReplyScan = { budget: ReadBudget; late: LateCredit[] };
export const newReplyScan = (): ReplyScan => ({ budget: readBudget(REPLY_SCAN_LIMITS), late: [] });

/**
 * A pessoa escreveu ao cliente depois de receber o lead? A linha marcada já NASCE respondida (pelo celular, sem autor),
 * então `firstReplyBy` nunca passa a ser ela: a prova são as mensagens. Só lida ao fechar um lead ainda com a marca, para
 * não custar nada no envio. Mesmo critério das métricas por pessoa: automática, campanha, nota e texto da IA não contam.
 * Lê uma mensagem por vez, da mais nova até a atribuição, só as gravadas até `until` (o fechamento), e para na primeira dela.
 * `null` = a verba acabou antes de saber.
 */
async function repliedSinceAssigned(
  ctx: MutationCtx,
  row: Doc<"leadAssignments">,
  until: number,
  budget: ReadBudget
): Promise<boolean | null> {
  if (budget.spent) return null;
  const conversations = ctx.db
    .query("conversations")
    .withIndex("by_lead", (q) => q.eq("leadId", row.leadId))
    .order("desc");
  let scanned = 0;
  for await (const conversation of conversations) {
    if (++scanned > REPLY_SCAN_CONVERSATIONS) break;
    if (budget.spent) return null;
    budget.add(conversation);
    if (conversation.organizationId === row.organizationId && conversation.kind !== "group") {
      const messages = ctx.db
        .query("messages")
        .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversation._id).gte("createdAt", row.assignedAt).lte("createdAt", until))
        .order("desc");
      let read = 0;
      for await (const message of messages) {
        if (++read > REPLY_SCAN_MESSAGES) break;
        if (budget.spent) return null;
        budget.add(message);
        if (message.senderId === row.memberId && countsForMetrics(message) && classifyMessageContact(message).by === "human") return true;
      }
    }
  }
  return false;
}

/**
 * Fechar e reabrir (só `moveLeadToStageCore`, no patch dele). Fechamento novo: grava de quem ele é, sempre explícito
 * (pessoa, "shared" ou "none"), e encerra a linha aberta. Reabrir: tira `closedOwnerId`; a linha NÃO reabre (a espera
 * daquela atribuição já terminou). O `closedOwnerId` devolvido também é o crédito do rollup por pessoa. Num lote sem verba
 * para a busca, `closedOwnerId` sai "shared" PROVISÓRIO e `late` leva o lead a `settleLateCredits`, segundos depois.
 */
export async function leadClosurePatch(
  ctx: MutationCtx,
  args: { lead: Doc<"leads">; closedType: "won" | "lost" | null; closureEvent: "won" | "lost" | null; closedBy: Id<"teamMembers"> | undefined; now: number; /** Lote: a mesma verba para todos os leads. */ replyScan?: ReplyScan }
): Promise<{ fields: LedgerFields; late?: LateCredit }> {
  const { lead, now } = args;
  const cleared: LedgerFields = lead.closedOwnerId === undefined ? {} : { closedOwnerId: undefined };
  if (args.closedType === null) return { fields: cleared };
  if (args.closureEvent === null) return { fields: {} }; // ganho → outra etapa de ganho: o fechamento é o mesmo
  if (!assignmentLedgerEnabled(lead.organizationId)) return { fields: cleared };

  const rows = await assignmentRows(ctx, lead._id);
  // A linha da atribuição atual (a data a identifica, mesmo já encerrada por um fechamento anterior) prova que o
  // responsável é uma pessoa, sem ler o membro, e diz se ele só entrou por falta de opção (e não agiu).
  const current = rows.find((r) => r.memberId === lead.assignedTo && r.assignedAt === lead.assignedAt && r.endReason !== "undone");
  let uncredited = false;
  let late: LateCredit | undefined;
  if (current && fallbackStillApplies(current, args.closedBy)) {
    // Nenhuma pessoa escreveu ao cliente desde a atribuição (carimbo de `lib/leadContact`): nada a procurar. É o que
    // segura a leitura no fechamento em massa.
    const wrote = lead.lastHumanMessageAt !== undefined && lead.lastHumanMessageAt >= current.assignedAt;
    const replied = wrote ? await repliedSinceAssigned(ctx, current, now, (args.replyScan ?? newReplyScan()).budget) : false;
    uncredited = replied !== true;
    if (replied === null && args.replyScan) {
      late = { leadId: lead._id, assignmentId: current._id };
      args.replyScan.late.push(late);
    }
  }
  const closedOwnerId = uncredited
    ? "shared"
    : (current?.memberId ?? (await resolveClosingMember(ctx, { organizationId: lead.organizationId, lead })));
  await endOpenRows(ctx, rows, "lead_closed", now);
  return { fields: { closedOwnerId, pendingAssignmentId: undefined }, ...(late ? { late } : {}) };
}

/** Lote: agenda, uma vez no fim, os créditos que não couberam na verba. `at` = o instante dos fechamentos. */
export async function scheduleLateCredits(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; at: number; items: LateCredit[] }
): Promise<void> {
  if (args.items.length > 0) await ctx.scheduler.runAfter(0, internal.leads.internalSettleLateCredits, args);
}

/**
 * Decide o crédito dos fechamentos adiados, pela mesma regra e só com o que existia ao fechar. Cada execução tem verba
 * própria e agenda o que sobrar; anda pelo menos um lead por vez (o que sozinho não cabe na verba fica "shared"). O lead só é
 * corrigido se ainda está NAQUELE fechamento; o rollup conta o evento de qualquer jeito, como em todo fechamento.
 * Lead excluído antes desta execução: a cascata já apagou a linha de atribuição, e o fechamento conta em "shared". Aceito:
 * a janela é de segundos e não sobra de onde tirar a pessoa.
 */
export async function settleLateCredits(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; at: number; items: LateCredit[] }
): Promise<void> {
  const { organizationId, at, items } = args;
  const { budget } = newReplyScan();
  const closures: MemberClosure[] = [];
  let done = 0;
  for (const { leadId, assignmentId, closure } of items) {
    const row = await ctx.db.get(assignmentId); // apagada com o lead: ninguém a creditar
    const replied = row && row.organizationId === organizationId ? await repliedSinceAssigned(ctx, row, at, budget) : false;
    if (replied === null && done > 0) break;
    done += 1;
    if (closure) closures.push({ ...closure, creditOverride: replied && row ? row.memberId : "shared" });
    if (!replied || !row) continue;
    const lead = await ctx.db.get(leadId);
    if (lead?.organizationId === organizationId && lead.closedAt === at && lead.closedOwnerId === "shared") {
      await ctx.db.patch(leadId, { closedOwnerId: row.memberId });
    }
  }
  await scheduleMemberClosures(ctx, { organizationId, closures, at });
  await scheduleLateCredits(ctx, { organizationId, at, items: items.slice(done) });
}

/** Lead importado: só "com a pessoa desde". Não é atribuição recebida, então não tem linha. */
export function importedAssignmentFields(
  organizationId: Id<"organizations">,
  assignedTo: Id<"teamMembers"> | undefined,
  now: number
): Pick<LedgerFields, "assignedAt"> {
  return assignedTo && assignmentLedgerEnabled(organizationId) ? { assignedAt: now } : {};
}

type InitialAssignment = Pick<LedgerFields, "assignedAt" | "closedOwnerId">;

/**
 * Lead que NASCE atribuído, parte 1: os campos para o PRÓPRIO insert do lead (quem insere espalha o retorno e o devolve a
 * `recordInitialAssignment` em `initial`). Só o responsável que é uma pessoa tem campos. Nascido em etapa de ganho ou perda,
 * o fechamento é dela (com a IA ou sem responsável fica sem `closedOwnerId`: resolver exigiria ler o número). Com a env
 * desligada, nenhuma leitura.
 */
export async function initialAssignmentFields(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    /** Ausente = nasceu sem responsável. */
    assignedTo: Id<"teamMembers"> | undefined;
    stage: Pick<Doc<"stages">, "isClosedWon" | "isClosedLost">;
    now: number;
  }
): Promise<InitialAssignment> {
  const { organizationId, assignedTo, stage, now } = args;
  if (!assignedTo || !assignmentLedgerEnabled(organizationId)) return {};
  const member = await ctx.db.get(assignedTo);
  if (!member || member.organizationId !== organizationId || member.type !== "human") return {};
  return { assignedAt: now, ...(stage.isClosedWon || stage.isClosedLost ? { closedOwnerId: member._id } : {}) };
}

/**
 * Parte 2, logo depois do insert (importação, demo e seeds não chamam; o fechamento da planilha não é do dia). Grava a
 * primeira linha quando o responsável é uma pessoa; o único patch no lead é `pendingAssignmentId`, que só existe depois da
 * linha. NUNCA emite `lead.assigned`: o `lead.created` já saiu. Nascido fechado: sem linha nem espera, e o ganho ou a perda
 * entra nos números por pessoa, com qualquer responsável. Nascido arquivado (contato fora do comercial): nada.
 */
export async function recordInitialAssignment(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    leadId: Id<"leads">;
    /** O que foi inserido no lead: ninguém o relê. */
    lead: Pick<Doc<"leads">, "assignedTo" | "channelConfigId" | "archivedAt" | "value" | "currency">;
    /** O retorno de `initialAssignmentFields`, já gravado no insert. */
    initial: InitialAssignment;
    /** Quem criou; ausente = sistema (mensagem recebida). */
    actorMemberId?: Id<"teamMembers">;
    via: LeadInitialAssignVia;
    /** Etapa em que o lead nasceu (o chamador já a tem). */
    stage: Pick<Doc<"stages">, "isClosedWon" | "isClosedLost">;
    now: number;
  }
): Promise<void> {
  const { organizationId, leadId, lead, initial, stage, now } = args;
  if (lead.archivedAt !== undefined) return;
  if (stage.isClosedWon || stage.isClosedLost) {
    const closure = {
      closedType: stage.isClosedWon ? ("won" as const) : ("lost" as const),
      ...(lead.assignedTo ? { assignedTo: lead.assignedTo } : {}),
      ...(lead.channelConfigId ? { channelConfigId: lead.channelConfigId } : {}),
      value: lead.value,
      currency: lead.currency,
      ...(initial.closedOwnerId ? { creditOverride: initial.closedOwnerId } : {}),
    };
    await scheduleMemberClosures(ctx, { organizationId, closures: [closure], at: now });
    return;
  }
  if (initial.assignedAt === undefined || !lead.assignedTo) return;
  const rowId = await ctx.db.insert("leadAssignments", {
    organizationId,
    leadId,
    memberId: lead.assignedTo,
    assignedAt: initial.assignedAt,
    ...(args.actorMemberId ? { assignedBy: args.actorMemberId } : {}),
    via: args.via,
  });
  await ctx.db.patch(leadId, { pendingAssignmentId: rowId });
}

// ── Backfill do registro (`opsTeamBackfill.internalBackfillAssignments`) ─────

/** Uma atribuição do passado, já reconstruída do histórico. */
export type BackfillAssignment = Pick<
  Doc<"leadAssignments">,
  "memberId" | "assignedAt" | "assignedBy" | "handoffId" | "requestedAt" | "creditFallback" | "endedAt" | "endReason"
>;

/** Mesma atribuição vista por duas fontes (a porta e a auditoria carimbam a mesma transação). */
const SAME_ACT_MS = 1000;

/** Linhas do registro que o backfill lê por lead: acima disso não dá para saber o que já existe, e o lead é pulado. */
export const BACKFILL_ROWS_PER_LEAD = 500;

/**
 * Grava as linhas do passado de UM lead: `via: "backfill"`, `approx: true`, sem primeira resposta. Não toca em linha
 * que já existe e não insere o que outra linha já cobre (mesma pessoa no mesmo instante, ou linha ao vivo dela
 * aberta naquela hora). `currentAssignedAt` = data da atribuição atual, quando o histórico termina na pessoa que é
 * a responsável hoje: entra em `leads.assignedAt` só se o campo estiver ausente. Nunca grava `pendingAssignmentId`.
 * `dryRun` só conta; fora dele, no-op com a env desligada. O corte é do chamador.
 */
export async function backfillLeadAssignments(
  ctx: MutationCtx,
  args: { lead: Doc<"leads">; rows: readonly BackfillAssignment[]; currentAssignedAt?: number; dryRun: boolean; /** Soma o que ler aqui. */ budget?: ReadBudget }
): Promise<{ inserted: number; skippedExisting: number; stamped: boolean; tooBig: boolean }> {
  const { lead, rows, currentAssignedAt, dryRun } = args;
  const none = { inserted: 0, skippedExisting: 0, stamped: false, tooBig: false };
  if (!dryRun && !assignmentLedgerEnabled(lead.organizationId)) return none;
  let inserted = 0;
  let skippedExisting = 0;
  const existing = rows.length > 0 ? await assignmentRows(ctx, lead._id, BACKFILL_ROWS_PER_LEAD + 1) : [];
  if (args.budget) existing.forEach(args.budget.add);
  if (existing.length > BACKFILL_ROWS_PER_LEAD) return { ...none, tooBig: true };
  for (const row of rows) {
    const covered = existing.some(
      (e) =>
        e.memberId === row.memberId &&
        (Math.abs(e.assignedAt - row.assignedAt) <= SAME_ACT_MS ||
          (e.via !== "backfill" && e.assignedAt < row.assignedAt && (e.endedAt === undefined || e.endedAt > row.assignedAt)))
    );
    if (covered) {
      skippedExisting += 1;
      continue;
    }
    inserted += 1;
    if (dryRun) continue;
    await ctx.db.insert("leadAssignments", {
      organizationId: lead.organizationId,
      leadId: lead._id,
      via: "backfill",
      approx: true,
      ...row,
    });
  }
  const stamped = currentAssignedAt !== undefined && lead.assignedAt === undefined;
  if (stamped && !dryRun) await ctx.db.patch(lead._id, { assignedAt: currentAssignedAt });
  return { inserted, skippedExisting, stamped, tooBig: false };
}
