/**
 * Agenda v2 pela REST/MCP com chave de AGENTE (P1-2). Um agente externo (chave de membro IA, ou chave de
 * pessoa criada "age como agente") marca, remarca e cancela SOB A MESMA POLÍTICA da IA nativa da agenda,
 * reaproveitando as portas — nenhuma escrita de agendamento fora de `schedBookingOps`:
 *
 *  - ator da porta = `{ type: "ai", member, conversationId }`, origem `ai`: valem a matriz de regras da IA
 *    (`SERVICE_NOT_AI_BOOKABLE`, limite por contato/dia, mensagens genéricas), o teto diário da org e o estado
 *    inicial de `decideInitialStatus` (IA nunca se aprova sozinha sem `book: "auto"` + aceite);
 *  - `ai.book: "off"` = recusa (403 na rota); `propose` = nasce `pending_approval`; `auto` (com o aceite) = marca;
 *  - remarcar/cancelar = a política das tools do Atendente (`changePolicyOf` + `changeFactsOf` + `changeAbilityOf`,
 *    `aiChangesToday`): interruptor `changeToolsEnabled`, `reschedule` off/propose/auto, cancelar marcado só com
 *    `cancel: "auto"` + aceite, antecedência mínima, grupo/conflito/serviço com a equipe. Remarcar em `propose` vira
 *    pedido de troca (`rescheduleOfId`), como o Atendente faz;
 *  - sempre dentro de uma conversa 1:1 do cliente (a IA nativa só age na própria conversa): a porta confere que o
 *    agendamento é do contato da conversa (`belongsToConversation`);
 *  - conversa que a IA não poderia atender agora (repasse aberto, lead de outra pessoa, IA pausada, opt-out da IA)
 *    não muda nada (subconjunto de `changeHold` do Atendente que vale para quem não é o atendente nativo).
 *
 * Diferença deliberada: o Atendente cancela em DUAS fases (pergunta canônica + "SIM" do cliente). Pela REST não há
 * como o servidor provar a resposta do cliente; o cancelamento sai com `byClass: "ai"` (a política de cancelamento
 * do serviço vale) e a descrição da tool manda confirmar com o cliente antes.
 *
 * Fora do alcance do agente (só de pessoa, recusados no router): fechar/reabrir recurso, `force`, resolver conflito,
 * mudar status, trocar recursos, marcar em grupo.
 */
import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { effectiveRelation, isOffBusiness } from "./contactRelation";
import { getLeadRef } from "./leadRef";
import { isMembershipRevoked } from "./auth";
import { MODULE_LABELS, modulesOf } from "./orgModules";
import { completeLegacyPermissions, hasPermission, type Permissions } from "./permissions";
import { resolveSchedSettings, type ResolvedSchedSettings } from "./schedSettingsDefaults";
import { aiChangesToday, changeFactsOf, changePolicyOf, loadContactAgenda } from "./schedAiOps";
import { AI_CHANGES_PER_CONTACT_PER_DAY, changeAbilityOf, type ChangeBlock } from "./schedAttendantTools";
import { bookAppointmentCore, cancelAppointmentCore, rescheduleAppointmentCore, type BookResult } from "./schedBookingOps";
import { notifyAiBooked } from "./schedApprovalNotify";
import { assertValidTimezone } from "./schedTime";
import { assertConversationAccess } from "./memberScopeDb";

/** Política da org desligada para a IA (403 na rota). */
export const AGENT_AGENDA_OFF =
  "A marcação pela IA está desligada nesta organização (Agenda > Configurações > IA), e chaves de agente seguem a mesma política. Deixe pronto e peça a uma pessoa da equipe para marcar.";
/** Remarcar/cancelar pela IA desligado: 409 `agent_policy` `reason: "mudancas_desligadas"` (E2E-3, como as outras recusas de política). */
export const AGENT_CHANGE_OFF =
  "Remarcar e cancelar pela IA estão desligados nesta organização, e chaves de agente seguem a mesma política. Deixe pronto e peça a uma pessoa da equipe.";
/** Ato que a agenda reserva a pessoas (403 na rota). */
export const AGENT_PERSON_ONLY =
  "Esta ação da agenda é só de pessoa: chaves de agente não fecham nem reabrem recurso, não forçam regras, não resolvem conflito, não mudam status, não trocam recursos nem marcam em grupo. Deixe pronto e peça a uma pessoa da equipe.";
/** Prefixo do bloqueio de política no ato (409 na rota, com `reason`). */
export const AGENT_BLOCKED_PREFIX = "AGENT_SCHED_BLOCKED:";
export const AGENT_CONVERSATION_REQUIRED =
  "Chave de agente marca dentro de uma conversa do cliente: informe conversationId (a mesma regra da IA nativa da agenda).";

type AgentBlock = ChangeBlock | "conversa_com_equipe" | "outra_conversa" | "outro_contato" | "outro_lead" | "mudancas_desligadas";

const BLOCK_TEXT: Record<AgentBlock, string> = {
  politica: "a política da IA da agenda não permite; com a equipe",
  prazo: "está perto demais do horário; a equipe precisa ver",
  grupo: "horário de grupo; a equipe cuida",
  pedido_pendente: "ainda é um pedido aguardando a equipe (cancele o pedido e marque outro)",
  troca_pendente: "já há um pedido de troca aguardando a equipe",
  conflito: "este horário precisa de ajuste da equipe",
  servico: "este serviço não permite pela conversa; a equipe cuida",
  ja_comecou: "o horário já começou",
  outro_cadastro: "o horário está em outro cadastro do cliente; a equipe cuida",
  limite_diario: "o cliente já mudou horários pela IA hoje; a equipe cuida das próximas mudanças",
  conversa_com_equipe: "a equipe está cuidando desta conversa agora (repasse aberto, lead de outra pessoa, IA pausada ou opt-out da IA)",
  outra_conversa: "o conversationId informado não é a conversa deste agendamento; use a conversa do agendamento (ou omita conversationId)",
  outro_contato: "o contactId informado não é o contato desta conversa; a chave de agente marca só para o cliente da conversa (omita contactId ou use a conversa desse contato)",
  outro_lead: "o leadId informado não é o lead desta conversa; a chave de agente marca só no lead da conversa (omita leadId ou use a conversa desse lead)",
  mudancas_desligadas: AGENT_CHANGE_OFF,
};

function blocked(reason: AgentBlock): never {
  throw new ConvexError(`${AGENT_BLOCKED_PREFIX}${reason}: ${BLOCK_TEXT[reason]}`);
}

type AgentAgenda = {
  org: Doc<"organizations">;
  tz: string;
  settings: ResolvedSchedSettings;
  member: Doc<"teamMembers">;
  permissions: Permissions;
  conversation: Doc<"conversations">;
  lead: Doc<"leads">;
  contact: Doc<"contacts">;
};

type AgentKey = {
  organizationId: Id<"organizations">;
  memberId: Id<"teamMembers">;
  /** Permissões EFETIVAS da chave (interseção chave ∩ membro). */
  permissions: Permissions;
  /** Chave que age: vai na auditoria dos três atos (`via: "rest_agent"` vem do ator). */
  apiKeyId?: Id<"apiKeys">;
};

async function loadAgentAgenda(ctx: MutationCtx, key: AgentKey, conversationId: Id<"conversations"> | undefined): Promise<AgentAgenda> {
  const org = await ctx.db.get(key.organizationId);
  if (!org) throw new ConvexError("Organização não encontrada");
  if (!modulesOf(org).scheduling) throw new ConvexError(`Módulo não habilitado: ${MODULE_LABELS.scheduling}`);
  const member = await ctx.db.get(key.memberId);
  if (!member || member.organizationId !== org._id || isMembershipRevoked(member)) {
    throw new ConvexError("Responsável não encontrado nesta organização");
  }
  const permissions = completeLegacyPermissions(key.permissions) as Permissions;
  if (!hasPermission(permissions, "agenda", "edit")) throw new Error("Permissão insuficiente");
  const doc = await ctx.db
    .query("schedSettings")
    .withIndex("by_organization", (q) => q.eq("organizationId", org._id))
    .first();
  const settings = resolveSchedSettings(doc);
  if (settings.ai.book === "off") throw new ConvexError(AGENT_AGENDA_OFF);
  if (!conversationId) throw new ConvexError(AGENT_CONVERSATION_REQUIRED);
  const conversation = await ctx.db.get(conversationId);
  if (!conversation || conversation.organizationId !== org._id) throw new ConvexError("Conversa não encontrada");
  if (conversation.kind === "group") throw new ConvexError("A agenda não está disponível em grupos para chaves de agente.");
  const lead = await getLeadRef(ctx.db, conversation.leadId);
  if (!lead || lead.organizationId !== org._id) throw new ConvexError("Conversa não encontrada");
  // Carteira por responsável: a chave de um membro restrito só age nas conversas da carteira dele (404 igual).
  await assertConversationAccess(ctx, member, conversation, lead);
  const contact = lead.contactId ? await ctx.db.get(lead.contactId) : null;
  if (!contact || contact.organizationId !== org._id) throw new ConvexError("A agenda precisa do contato desta conversa.");
  if (isOffBusiness(effectiveRelation(contact, conversation))) {
    throw new ConvexError("A agenda não está disponível para este contato (marcado como fora do comercial).");
  }
  return { org, tz: assertValidTimezone(org.settings.timezone), settings, member, permissions, conversation, lead, contact };
}

/** Subconjunto de `changeHold` (Atendente) que vale para um agente externo. `true` = não mexe. */
function teamOwnsConversation(a: AgentAgenda, now: number): boolean {
  if (a.conversation.aiPausedUntil !== undefined && a.conversation.aiPausedUntil > now) return true;
  if (a.lead.handoffState && a.lead.handoffState.status !== "completed") return true;
  if (a.lead.assignedTo !== undefined && a.lead.assignedTo !== a.member._id) return true;
  if (a.contact.aiOptOut === true) return true;
  return false;
}

const aiActor = (a: AgentAgenda) => ({ type: "ai" as const, member: a.member, conversationId: a.conversation._id, via: "rest_agent" as const });

/** Metadados da auditoria dos atos da chave agente (`via` sai do ator; `via` aqui seria chave reservada). */
const agentAudit = (a: AgentAgenda, key: AgentKey, extra: Record<string, string | boolean> = {}) => ({
  conversationId: a.conversation._id,
  ...(key.apiKeyId ? { apiKeyId: key.apiKeyId } : {}),
  ...extra,
});

export type AgentBookArgs = AgentKey & {
  conversationId?: Id<"conversations">;
  /** Opcionais: o contato/lead vêm da conversa; informados e diferentes = 409 `outro_contato`/`outro_lead`. */
  contactId?: Id<"contacts">;
  leadId?: Id<"leads">;
  serviceId: Id<"schedServices">;
  variantKey?: string;
  startTime: number;
  resourceIds?: Id<"schedResources">[];
  allowResourceFallback?: boolean;
  notes?: string;
  idempotencyKey?: string;
  mode: "preview" | "commit";
};

/** Marcar (ou prévia) como a IA: `propose` nasce pedido; `auto` + aceite marca (salvo as travas de `decideInitialStatus`). */
export async function agentBookCore(ctx: MutationCtx, args: AgentBookArgs): Promise<BookResult> {
  const now = Date.now();
  const a = await loadAgentAgenda(ctx, args, args.conversationId);
  // E2E-3 (defeito 5): antes o `contactId` divergente era descartado em silêncio e o agente achava que marcou para outro.
  if (args.contactId !== undefined && args.contactId !== a.contact._id) blocked("outro_contato");
  if (args.leadId !== undefined && args.leadId !== a.lead._id) blocked("outro_lead");
  if (teamOwnsConversation(a, now)) blocked("conversa_com_equipe");
  const auto = a.settings.ai.book === "auto" && a.settings.ai.autoAck !== undefined;
  return await bookAppointmentCore(ctx, {
    organizationId: args.organizationId,
    actor: aiActor(a),
    origin: "ai",
    mode: args.mode,
    serviceId: args.serviceId,
    ...(args.variantKey !== undefined ? { variantKey: args.variantKey } : {}),
    startTime: args.startTime,
    contactId: a.contact._id,
    leadId: a.lead._id,
    conversationId: a.conversation._id,
    ...(args.resourceIds ? { resourceIds: args.resourceIds } : {}),
    ...(args.allowResourceFallback !== undefined ? { allowResourceFallback: args.allowResourceFallback } : {}),
    ...(args.notes ? { notes: args.notes } : {}),
    ...(args.idempotencyKey && args.mode === "commit" ? { idempotencyKey: args.idempotencyKey } : {}),
    initialStatus: auto ? "scheduled" : "pending_approval",
    auditMetadata: agentAudit(a, args),
    now,
  });
}

/** Agendamento ativo do contato da conversa + veredito da política de mudança (mesmas funções do Atendente). */
async function changeVerdict(ctx: MutationCtx, a: AgentAgenda, appointment: Doc<"schedAppointments">, now: number) {
  const policy = changePolicyOf(a.settings, a.permissions, true);
  if (!policy) blocked("mudancas_desligadas");
  if (appointment.contactId !== a.contact._id) throw new ConvexError("Agendamento não encontrado");
  if (teamOwnsConversation(a, now)) blocked("conversa_com_equipe");
  const { activeRows } = await loadContactAgenda(ctx, { organizationId: a.org._id, contactId: a.contact._id, now, tz: a.tz });
  const rows = activeRows.some((r) => r._id === appointment._id) ? activeRows : [...activeRows, appointment];
  const services = (
    await ctx.db
      .query("schedServices")
      .withIndex("by_organization", (q) => q.eq("organizationId", a.org._id))
      .take(200)
  ).filter((s) => s.active && s.aiBookable !== false);
  const serviceDoc = await ctx.db.get(appointment.serviceId);
  const limitReached = (await aiChangesToday(ctx, { organizationId: a.org._id, contactId: a.contact._id, now, tz: a.tz })) >= AI_CHANGES_PER_CONTACT_PER_DAY;
  const facts = changeFactsOf(appointment, {
    services,
    serviceDoc: serviceDoc && serviceDoc.organizationId === a.org._id ? serviceDoc : null,
    activeRows: rows,
    leadId: a.lead._id,
    limitReached,
  });
  if (appointment.variantKey !== undefined && !serviceDoc?.variants?.some((v) => v.key === appointment.variantKey)) facts.serviceBlocked = true;
  return { policy, ability: changeAbilityOf(facts, policy, now) };
}

/**
 * Remarcar/cancelar valem na conversa DO AGENDAMENTO (carteira e "equipe cuidando" avaliados nela). `conversationId`
 * informado diferente = 409 claro; agendamento sem conversa usa o informado.
 */
function changeConversationOf(appointment: Doc<"schedAppointments">, conversationId: Id<"conversations"> | undefined): Id<"conversations"> | undefined {
  if (conversationId && appointment.conversationId && conversationId !== appointment.conversationId) blocked("outra_conversa");
  return appointment.conversationId ?? conversationId;
}

async function loadAppointmentOf(ctx: MutationCtx, organizationId: Id<"organizations">, appointmentId: Id<"schedAppointments">) {
  const appointment = await ctx.db.get(appointmentId);
  if (!appointment || appointment.organizationId !== organizationId) throw new ConvexError("Agendamento não encontrado");
  return appointment;
}

export type AgentRescheduleArgs = AgentKey & {
  appointmentId: Id<"schedAppointments">;
  conversationId?: Id<"conversations">;
  startTime: number;
  resourceIds?: Id<"schedResources">[];
  allowResourceFallback?: boolean;
  idempotencyKey?: string;
  mode: "preview" | "commit";
};

/** Remarcar como a IA: `auto` (com o aceite) troca; `propose` cria o pedido de troca (o original segue valendo). */
export async function agentRescheduleCore(ctx: MutationCtx, args: AgentRescheduleArgs): Promise<BookResult> {
  const now = Date.now();
  const appointment = await loadAppointmentOf(ctx, args.organizationId, args.appointmentId);
  const a = await loadAgentAgenda(ctx, args, changeConversationOf(appointment, args.conversationId));
  const { policy, ability } = await changeVerdict(ctx, a, appointment, now);
  if (!ability.reschedule.ok) blocked(ability.reschedule.why);
  const actor = aiActor(a);
  const pin = {
    ...(args.resourceIds ? { resourceIds: args.resourceIds } : {}),
    // Mesma regra da troca do Atendente: o profissional não troca em silêncio.
    allowResourceFallback: args.allowResourceFallback ?? false,
  };
  const key = args.mode === "commit" ? args.idempotencyKey : undefined;
  if (policy.reschedule === "auto") {
    const result = await rescheduleAppointmentCore(ctx, {
      appointment, actor, startTime: args.startTime, ...pin, ...(key ? { idempotencyKey: key } : {}), mode: args.mode, now,
      auditMetadata: agentAudit(a, args),
    });
    if (result.ok && !("preview" in result) && result.created && result.status !== "pending_approval") {
      const fresh = await ctx.db.get(result.appointmentId);
      if (fresh) await notifyAiBooked(ctx, { appointment: fresh, tz: a.tz, change: { kind: "rescheduled", from: appointment } });
    }
    return result;
  }
  return await bookAppointmentCore(ctx, {
    organizationId: args.organizationId,
    actor,
    origin: "ai",
    mode: args.mode,
    serviceId: appointment.serviceId,
    ...(appointment.variantKey !== undefined ? { variantKey: appointment.variantKey } : {}),
    startTime: args.startTime,
    contactId: a.contact._id,
    leadId: appointment.leadId ?? a.lead._id,
    conversationId: a.conversation._id,
    resourceIds: args.resourceIds ?? appointment.resources.map((r) => r.resourceId),
    allowResourceFallback: pin.allowResourceFallback,
    initialStatus: "pending_approval",
    rescheduleOfId: appointment._id,
    ...(key ? { idempotencyKey: key } : {}),
    auditMetadata: agentAudit(a, args, { reschedule: true }),
    now,
  });
}

export type AgentCancelArgs = AgentKey & {
  appointmentId: Id<"schedAppointments">;
  conversationId?: Id<"conversations">;
  reason?: string;
};

/** Cancelar horário marcado (só com `cancel: "auto"` + aceite) ou retirar pedido pendente, como a IA. */
export async function agentCancelCore(ctx: MutationCtx, args: AgentCancelArgs): Promise<{ lateCancel: boolean; kind: "cancel" | "withdraw" }> {
  const now = Date.now();
  const appointment = await loadAppointmentOf(ctx, args.organizationId, args.appointmentId);
  const a = await loadAgentAgenda(ctx, args, changeConversationOf(appointment, args.conversationId));
  const { ability } = await changeVerdict(ctx, a, appointment, now);
  if (!ability.cancel.ok) blocked(ability.cancel.why);
  const kind = ability.cancel.kind ?? "cancel";
  const result = await cancelAppointmentCore(ctx, {
    appointment,
    actor: aiActor(a),
    byClass: "ai",
    auditMetadata: agentAudit(a, args),
    reason: args.reason ?? (kind === "cancel" ? "Cancelado por agente (API)" : "Pedido retirado por agente (API)"),
    now,
  });
  const after = (await ctx.db.get(appointment._id)) ?? appointment;
  await notifyAiBooked(ctx, { appointment: after, tz: a.tz, change: { kind: kind === "cancel" ? "cancelled" : "withdrawn" } });
  return { lateCancel: result.lateCancel, kind };
}
