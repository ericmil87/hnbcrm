/**
 * Agenda v2: avisos à equipe sobre o que a IA (ou, no futuro, o link público) fez na agenda.
 *
 * - `appointment_pending_approval` (D1): horário registrado em `pending_approval`. Um aviso por agendamento (sem
 *   `coalesce`: cada proposta é uma decisão); grupo (`partyKey`) = UM aviso pela pessoa principal, com "grupo de N
 *   pessoas". O primeiro pedido do dia (local da org) que ficou pendente por causa do teto diário da IA
 *   (`ai.maxAiBookingsPerOrgPerDay`) sai com o texto de "teto atingido" (`dailyCap`, carimbo `claimAiCapNoticeDay` em `schedOutcomeNotice.ts`); os
 *   seguintes, com o texto normal.
 * - `appointment_ai_booked`: a IA marcou SOZINHA (nasceu `scheduled`). Vai também ao profissional do horário
 *   (recurso-pessoa ligado a membro com ao menos `agenda: view_own`), que entra primeiro na lista. B3: o mesmo aviso (com
 *   `data.kind`) quando a IA remarca sozinha, cancela a pedido do cliente ou o cliente desiste de um pedido pela conversa.
 *
 * Destinatários: membros HUMANOS ativos da org com `agenda >= edit` (teto 25), a mesma regra do aviso de conflito.
 * O sino abre a fila de pendências / a conversa (`notificationTargets`). Sem telefone nem e-mail; o pedido de aprovação leva
 * o PRIMEIRO nome do cliente só para quem o vê pela carteira (acertos) e sai das não lidas quando o pedido é resolvido. Preferências: `agendaApproval` (pedido para aprovar) e `agendaAiBooked` (marcou sozinha), pares dos tipos em
 * `PREFERENCE_FLAG`. Como os avisos irmãos (conflito),
 * não há exclusão por org de demonstração nem por `billing.quiet`: o aviso nasce de um ato real na agenda.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { isMembershipRevoked } from "./auth";
import { createNotification, notificationVisibility } from "./notify";
import { canSeeConversationId, loadMemberScope } from "./memberScopeDb";
import { notificationCopy } from "./notificationCopy";
import { dictionaryFor } from "./notificationDict";
import type { UiLocale } from "./uiLocale";
import { hasPermission, type Permissions, resolvePermissions, type Role } from "./permissions";
import { appointmentLabel } from "./schedBookingEffects";
import { resolveSchedSettings } from "./schedSettingsDefaults";

const MAX_RECIPIENTS = 25;


const activeHuman = (m: Doc<"teamMembers">, orgId: Id<"organizations">) =>
  m.organizationId === orgId && m.type === "human" && !isMembershipRevoked(m) && !!m.userId;
const agendaAtLeast = (m: Doc<"teamMembers">, level: "view_own" | "edit") =>
  hasPermission(resolvePermissions(m.role as Role, m.permissions as Permissions | undefined), "agenda", level);

/** Membros humanos ativos com `agenda >= edit` (teto 25). */
async function agendaEditors(ctx: MutationCtx, organizationId: Id<"organizations">, max = MAX_RECIPIENTS): Promise<Doc<"teamMembers">[]> {
  const members = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "human"))
    .take(200);
  return members.filter((m) => activeHuman(m, organizationId) && agendaAtLeast(m, "edit")).slice(0, max);
}

/**
 * Quem recebe os PEDIDOS (para aprovar, vencidos, comprovante do sinal): a escolha da org (`approval.notifyMemberIds`) entre quem ainda pode
 * aprovar. Sem escolha, ou se ninguém dela serve mais (saiu, perdeu a permissão, ou não vê ESTE pedido pela carteira), todos com
 * `agenda >= edit`: pedido nunca fica sem aviso. Preferência desligada é escolha da pessoa e não conta como falta.
 */
async function approvalRecipients(ctx: MutationCtx, organizationId: Id<"organizations">, appointment?: Doc<"schedAppointments">): Promise<Doc<"teamMembers">[]> {
  const all = await agendaEditors(ctx, organizationId, 200);
  const doc = await ctx.db
    .query("schedSettings")
    .withIndex("by_organization", (q) => q.eq("organizationId", organizationId))
    .first();
  const chosen = resolveSchedSettings(doc).approval.notifyMemberIds;
  const picked: Doc<"teamMembers">[] = [];
  for (const m of chosen ? all.filter((x) => chosen.includes(x._id)) : []) {
    const scope = appointment ? await loadMemberScope(ctx, m) : null;
    if (!scope || scope.all || (await notificationVisibility(ctx, scope, m)({ organizationId, conversationId: appointment!.conversationId, data: { appointmentId: appointment!._id } }))) picked.push(m);
  }
  return (picked.length > 0 ? picked : all).slice(0, MAX_RECIPIENTS);
}

/** Membros ligados aos recursos-pessoa do agendamento (≤ 4 leituras por id). */
async function professionalsOf(ctx: MutationCtx, a: Doc<"schedAppointments">): Promise<Doc<"teamMembers">[]> {
  const out: Doc<"teamMembers">[] = [];
  for (const r of a.resources) {
    const res = await ctx.db.get(r.resourceId);
    if (!res || res.organizationId !== a.organizationId || res.kind !== "person" || !res.teamMemberId) continue;
    const m = await ctx.db.get(res.teamMemberId);
    if (m && activeHuman(m, a.organizationId) && agendaAtLeast(m, "view_own") && !out.some((x) => x._id === m._id)) out.push(m);
  }
  return out;
}

/** Ids dos membros-profissionais (recurso-pessoa) do agendamento: o job guarda para avisar o dono do horário. */
export async function professionalMemberIds(ctx: MutationCtx, a: Doc<"schedAppointments">): Promise<Id<"teamMembers">[]> {
  return (await professionalsOf(ctx, a)).map((m) => m._id);
}

/**
 * Pedidos que VENCERAM sem resposta (pelo prazo ou porque o horário passou): UM aviso por org por passada do job, com a
 * contagem, sem horário nem nome de cliente. Tipo `appointment_pending_approval` (flag `agendaApproval`, abre a fila de
 * pendências). Destinatários: os profissionais dos horários vencidos (membros humanos ativos com ao menos `agenda: view_own`)
 * + membros com `agenda >= edit`, teto 25 (profissionais primeiro).
 */
export async function notifyProposalsExpired(
  ctx: MutationCtx,
  args: { organizationId: Id<"organizations">; count: number; professionalIds: Id<"teamMembers">[] }
): Promise<number> {
  if (args.count <= 0) return 0;
  const pros: Doc<"teamMembers">[] = [];
  for (const id of args.professionalIds.slice(0, MAX_RECIPIENTS)) {
    const m = await ctx.db.get(id);
    if (m && activeHuman(m, args.organizationId) && agendaAtLeast(m, "view_own") && !pros.some((x) => x._id === m._id)) pros.push(m);
  }
  const editors = await approvalRecipients(ctx, args.organizationId);
  const recipients = [...pros, ...editors.filter((m) => !pros.some((p) => p._id === m._id))].slice(0, MAX_RECIPIENTS);
  const orgCopy = (locale: UiLocale) => notificationCopy({ type: "appointment_pending_approval", expiredCount: args.count }, { locale });
  // O profissional que não edita a agenda recebe texto SEM número: a contagem é da org inteira, não dos pedidos dele.
  const ownCopy = (locale: UiLocale) => notificationCopy({ type: "appointment_pending_approval", expiredOwn: true }, { locale });
  let sent = 0;
  for (const m of recipients) {
    // Editor restrito pela carteira também não vê a contagem da org: texto sem número, como o do profissional.
    const orgWide = editors.some((e) => e._id === m._id) && (await loadMemberScope(ctx, m)).all;
    const id = await createNotification(ctx, {
      organizationId: args.organizationId,
      memberId: m._id,
      type: "appointment_pending_approval",
      copyFor: orgWide ? orgCopy : ownCopy,
      data: { reason: "proposals_expired", ...(orgWide ? { expiredCount: args.count } : {}) },
    });
    if (id) sent++;
  }
  return sent;
}

function partyLabel(a: Doc<"schedAppointments">, tz: string, partySize: number | undefined, locale?: UiLocale): string {
  const label = appointmentLabel(a, tz, locale);
  return partySize && partySize > 1 ? dictionaryFor(locale).slot.party(label, partySize) : label;
}

/** Primeiro nome do cliente para o título do aviso (uma linha, sem controle, até 30 caracteres); ausente sem nome. */
function clientFirstName(a: Doc<"schedAppointments">): string | undefined {
  // split em vez de replace: o guarda da porta única (schedulingPort.test) lê `.replace(` como escrita.
  const first = (a.contactName ?? "").split(/[\s\u0000-\u001f\u007f*_~`]+/).find((p) => p.length > 0) ?? "";
  if (!first) return undefined;
  return first.length > 30 ? `${first.slice(0, 29)}…` : first;
}

export async function notifyPendingApproval(
  ctx: MutationCtx,
  args: {
    appointment: Doc<"schedAppointments">;
    tz: string;
    /** Grupo: a pessoa principal avisa UMA vez pelas N pessoas. */
    partySize?: number;
    /** Primeiro pedido do dia que ficou pendente pelo teto diário da IA na org: o texto diz que o teto foi atingido. */
    dailyCap?: number;
  }
): Promise<number> {
  const a = args.appointment;
  const recipients = await approvalRecipients(ctx, a.organizationId, a);
  const firstName = clientFirstName(a);
  // Com o nome do cliente: SÓ chega a quem pode ver esse cliente porque `createNotification` (porta única do sino) descarta
  // o aviso do restrito pela carteira que não vê o agendamento de `data.appointmentId` (`notificationVisibility`, a mesma
  // `appointmentVisibility` da agenda). Um filtro aqui seria a mesma regra repetida (revisão do #258: código morto).
  const copyFor = (locale: UiLocale) =>
    notificationCopy(
      {
        type: "appointment_pending_approval",
        label: partyLabel(a, args.tz, args.partySize, locale),
        dailyCap: args.dailyCap,
        ...(firstName ? { firstName } : {}),
      },
      { locale }
    );
  let sent = 0;
  for (const m of recipients) {
    const id = await createNotification(ctx, {
      organizationId: a.organizationId,
      memberId: m._id,
      type: "appointment_pending_approval",
      copyFor,
      ...(a.conversationId ? { conversationId: a.conversationId as Id<"conversations"> } : {}),
      data: { appointmentId: a._id, ...(args.dailyCap !== undefined ? { reason: "ai_daily_cap", dailyCap: args.dailyCap } : {}) },
    });
    if (id) sent++;
  }
  return sent;
}

/** A IA marcou sozinha: profissional do horário + `agenda >= edit` (teto 25, profissional primeiro). */
export async function notifyAiBooked(
  ctx: MutationCtx,
  args: {
    appointment: Doc<"schedAppointments">;
    tz: string;
    partySize?: number;
    /**
     * B3: a IA REMARCOU (`appointment` = o novo; `from` = o antigo), CANCELOU ou o cliente DESISTIU do pedido pela conversa
     * (`appointment` = o cancelado). Mesmo tipo e mesma preferência (`agendaAiBooked`); `data.kind` diz o que foi.
     */
    change?: { kind: "rescheduled" | "cancelled" | "withdrawn"; from?: Doc<"schedAppointments"> };
  }
): Promise<number> {
  const a = args.appointment;
  const kind = args.change?.kind;
  const pros = await professionalsOf(ctx, a);
  const editors = await agendaEditors(ctx, a.organizationId);
  // Troca feita e cancelamento de horário MARCADO: o profissional do horário (antigo e novo) já recebe o aviso da porta
  // (`appointment_changed_by_other`, `schedProfessionalNotify`); aqui vai só para quem edita a agenda, sem repetir para ele.
  // Desistência de PEDIDO (pendente) a porta não avisa ao profissional: este aviso continua indo para ele.
  const skipPros = kind === "rescheduled" || kind === "cancelled";
  const skip = skipPros ? [...pros, ...(args.change?.from ? await professionalsOf(ctx, args.change.from) : [])] : [];
  const recipients = (skipPros ? editors.filter((m) => !skip.some((p) => p._id === m._id)) : [...pros, ...editors.filter((m) => !pros.some((p) => p._id === m._id))]).slice(0, MAX_RECIPIENTS);
  const copyFor = (locale: UiLocale) =>
    notificationCopy(
      {
        type: "appointment_ai_booked",
        label: partyLabel(a, args.tz, args.partySize, locale),
        ...(kind ? { kind } : {}),
        ...(args.change?.from ? { fromLabel: appointmentLabel(args.change.from, args.tz, locale) } : {}),
      },
      { locale }
    );
  const org = await ctx.db.get(a.organizationId);
  let sent = 0;
  for (const m of recipients) {
    // Todo destinatário restrito pela carteira (profissional ou editor) que não vê a conversa: sem o id dela, o corte do sino
    // (`notificationVisibility`) testaria a conversa e descartaria o aviso de um horário que é dele. Fica o `appointmentId`.
    let withConversation = !!a.conversationId;
    if (withConversation) {
      const scope = await loadMemberScope(ctx, m, org);
      withConversation = await canSeeConversationId(ctx, scope, a.conversationId as Id<"conversations">);
    }
    const id = await createNotification(ctx, {
      organizationId: a.organizationId,
      memberId: m._id,
      type: "appointment_ai_booked",
      copyFor,
      ...(withConversation ? { conversationId: a.conversationId as Id<"conversations"> } : {}),
      data: { appointmentId: a._id, ...(kind ? { kind } : {}) },
    });
    if (id) sent++;
  }
  return sent;
}

/**
 * Sinal: chegou imagem/arquivo do cliente para um pedido que esperava o comprovante (`late: false`), ou só depois de a vaga ser solta
 * (`late: true`: a equipe precisa responder e marcar de novo). Mesmo tipo e preferência do pedido para aprovar.
 */
export async function notifyDepositReceipt(ctx: MutationCtx, args: { appointment: Doc<"schedAppointments">; tz: string; late: boolean }): Promise<number> {
  const a = args.appointment;
  const firstName = clientFirstName(a);
  const copyFor = (locale: UiLocale) =>
    notificationCopy(
      { type: "appointment_pending_approval", label: appointmentLabel(a, args.tz, locale), receipt: args.late ? "late" : "arrived", ...(firstName ? { firstName } : {}) },
      { locale }
    );
  let sent = 0;
  for (const m of await approvalRecipients(ctx, a.organizationId, a)) {
    const id = await createNotification(ctx, {
      organizationId: a.organizationId,
      memberId: m._id,
      type: "appointment_pending_approval",
      copyFor,
      ...(a.conversationId ? { conversationId: a.conversationId as Id<"conversations"> } : {}),
      data: { appointmentId: a._id, reason: args.late ? "deposit_receipt_late" : "deposit_receipt" },
    });
    if (id) sent++;
  }
  return sent;
}
