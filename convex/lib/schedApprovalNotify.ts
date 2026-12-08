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
 * O sino abre a fila de pendências / a conversa (`notificationTargets`). Sem telefone, e-mail nem nome de cliente no
 * texto. Preferências: `agendaApproval` (pedido para aprovar) e `agendaAiBooked` (marcou sozinha), pares dos tipos em
 * `PREFERENCE_FLAG`. Como os avisos irmãos (conflito),
 * não há exclusão por org de demonstração nem por `billing.quiet`: o aviso nasce de um ato real na agenda.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { isMembershipRevoked } from "./auth";
import { createNotification } from "./notify";
import { notificationCopy } from "./notificationCopy";
import { hasPermission, type Permissions, resolvePermissions, type Role } from "./permissions";
import { appointmentLabel } from "./schedBookingEffects";

const MAX_RECIPIENTS = 25;


const activeHuman = (m: Doc<"teamMembers">, orgId: Id<"organizations">) =>
  m.organizationId === orgId && m.type === "human" && !isMembershipRevoked(m) && !!m.userId;
const agendaAtLeast = (m: Doc<"teamMembers">, level: "view_own" | "edit") =>
  hasPermission(resolvePermissions(m.role as Role, m.permissions as Permissions | undefined), "agenda", level);

/** Membros humanos ativos com `agenda >= edit` (teto 25). */
async function agendaEditors(ctx: MutationCtx, organizationId: Id<"organizations">): Promise<Doc<"teamMembers">[]> {
  const members = await ctx.db
    .query("teamMembers")
    .withIndex("by_organization_and_type", (q) => q.eq("organizationId", organizationId).eq("type", "human"))
    .take(200);
  return members.filter((m) => activeHuman(m, organizationId) && agendaAtLeast(m, "edit")).slice(0, MAX_RECIPIENTS);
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

function partyLabel(a: Doc<"schedAppointments">, tz: string, partySize: number | undefined): string {
  const label = appointmentLabel(a, tz);
  return partySize && partySize > 1 ? `${label} (grupo de ${partySize} pessoas)` : label;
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
  const recipients = await agendaEditors(ctx, a.organizationId);
  const copy = notificationCopy({ type: "appointment_pending_approval", label: partyLabel(a, args.tz, args.partySize), dailyCap: args.dailyCap });
  let sent = 0;
  for (const m of recipients) {
    const id = await createNotification(ctx, {
      organizationId: a.organizationId,
      memberId: m._id,
      type: "appointment_pending_approval",
      ...copy,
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
  const pros = await professionalsOf(ctx, a);
  const editors = await agendaEditors(ctx, a.organizationId);
  const recipients = [...pros, ...editors.filter((m) => !pros.some((p) => p._id === m._id))].slice(0, MAX_RECIPIENTS);
  const kind = args.change?.kind;
  const copy = notificationCopy({
    type: "appointment_ai_booked",
    label: partyLabel(a, args.tz, args.partySize),
    ...(kind ? { kind } : {}),
    ...(args.change?.from ? { fromLabel: appointmentLabel(args.change.from, args.tz) } : {}),
  });
  let sent = 0;
  for (const m of recipients) {
    const id = await createNotification(ctx, {
      organizationId: a.organizationId,
      memberId: m._id,
      type: "appointment_ai_booked",
      ...copy,
      ...(a.conversationId ? { conversationId: a.conversationId as Id<"conversations"> } : {}),
      data: { appointmentId: a._id, ...(kind ? { kind } : {}) },
    });
    if (id) sent++;
  }
  return sent;
}
