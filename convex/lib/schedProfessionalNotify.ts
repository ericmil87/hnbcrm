/**
 * Agenda v2: aviso ao PROFISSIONAL dono do horário quando OUTRA pessoa (membro da equipe, Copiloto, API/MCP, IA)
 * marca, remarca ou cancela um horário dele. Tipo `appointment_changed` (preferência "Agenda: atividade", informativo:
 * sino e Telegram, sem push). Chamado pelos efeitos pós-ato da porta (`schedBookingOps.ts`), na MESMA transação do ato
 * (retry da mutation desfaz tudo: nunca duplica).
 *
 * "O profissional do horário" é o resolvedor de `schedApprovalNotify.professionalMemberIds` (recurso-pessoa ligado a
 * membro humano ativo, org igual, com ao menos `agenda: view_own`): aqui não existe outro.
 *
 * Regras (cada uma travada em `schedProfessionalNotify.test.ts`):
 *  - ator = o próprio profissional não avisa (`createNotification` ignora `actorId === memberId`);
 *  - ator `system` (confirmação pelo WhatsApp, link público, jobs, limpeza do contato) não avisa: tem aviso próprio;
 *  - a IA marcando sozinha não avisa aqui (`appointment_ai_booked` já inclui o profissional); pedido `pending_approval`
 *    também não (aviso próprio); aprovar o pedido conta como "marcado";
 *  - só ato sobre horário FUTURO; um aviso por ato e por pessoa (grupo = um aviso com "N pessoas");
 *  - troca de profissional na remarcação: o antigo recebe "tirou da sua agenda", o novo "passou para a sua agenda";
 *  - desfazer: avisa a reversão só a quem o ato original avisaria (o profissional que NÃO fez o ato original);
 *  - cascatas em massa ficam de fora no chamador (`professionalNotice: false`, `systemReason`).
 * Sem telefone, e-mail nem nome de cliente no texto.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { createNotification } from "./notify";
import { notificationCopy } from "./notificationCopy";
import { professionalMemberIds } from "./schedApprovalNotify";
import { actorMemberId, type SchedActor } from "./schedBookingEffects";
import { formatSlotLabel } from "./schedTime";

type Appt = Doc<"schedAppointments">;

/**
 * `before` = o(s) horário(s) como estavam ANTES do ato (documento lido antes do patch); `after` = como ficaram.
 *  - booked: só `after` (aprovar um pedido também é "booked");
 *  - rescheduled: `before` = o antigo, `after` = o novo;
 *  - cancelled: só `before`;
 *  - undone: `before` = o(s) desfeito(s), `after` = o(s) antigo(s) restaurado(s) (remarcação desfeita).
 */
export type ProfessionalAct =
  | { kind: "booked"; before?: undefined; after: Appt[] }
  | { kind: "rescheduled"; before: Appt[]; after: Appt[] }
  | { kind: "cancelled"; before: Appt[]; after?: undefined }
  | { kind: "undone"; before: Appt[]; after?: Appt[] };

const GROUP_SCAN_MAX = 10;
const LIVE = (a: Appt) => a.status === "scheduled" || a.status === "confirmed";

/** O grupo (`partyKey`) ainda ativo/pendente no mesmo instante, incluindo o próprio. Sem grupo: só ele. */
export async function partyMembersOf(ctx: MutationCtx, a: Appt): Promise<Appt[]> {
  const key = a.partyKey;
  if (key === undefined) return [a];
  const rows = await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_partyKey", (q) => q.eq("organizationId", a.organizationId).eq("partyKey", key))
    .take(GROUP_SCAN_MAX);
  // Irmão ainda pendente no instante da aprovação conta como o próprio ato (a cascata do grupo o aprova em seguida).
  const live = rows.filter((x) => x._id !== a._id && x.startTime === a.startTime && (x.status === "pending_approval" || LIVE(x)));
  return [a, ...live.map((x) => (x.status === "pending_approval" ? { ...x, status: a.status } : x))];
}

async function prosOf(ctx: MutationCtx, docs: Appt[]): Promise<Map<Id<"teamMembers">, Appt>> {
  const out = new Map<Id<"teamMembers">, Appt>();
  for (const d of docs) for (const id of await professionalMemberIds(ctx, d)) if (!out.has(id)) out.set(id, d);
  return out;
}

type Kind = "booked" | "rescheduled" | "moved_in" | "moved_out" | "cancelled" | "undone" | "restored";

/** Devolve quantos avisos foram gravados. Nunca lança por falta de destinatário. */
export async function notifyProfessionalsOfAct(ctx: MutationCtx, args: { act: ProfessionalAct; actor: SchedActor; tz: string; now: number }): Promise<number> {
  const { act, actor, tz, now } = args;
  if (actor.type === "system") return 0;
  if (actor.type === "ai" && act.kind === "booked") return 0; // `appointment_ai_booked` e o aviso de pedido já cobrem
  // Só o que o profissional já via (marcado/confirmado) e que ainda é futuro; o que passa a ver é o novo marcado futuro.
  const beforeLive = (act.before ?? []).filter((a) => LIVE(a) && a.startTime > now);
  const afterLive = (act.after ?? []).filter((a) => LIVE(a) && a.startTime > now);
  const proBefore = await prosOf(ctx, beforeLive);
  const proAfter = await prosOf(ctx, afterLive);
  if (proBefore.size === 0 && proAfter.size === 0) return 0;
  if (act.kind === "rescheduled" && afterLive.length === 0) return 0; // o novo é proposta (aviso próprio), não horário marcado
  const people = Math.max(act.after?.length ?? 0, act.before?.length ?? 0);
  const label = (a: Appt) => formatSlotLabel(a.startTime, 0, tz);
  // Desfazer só avisa quem o ato original avisaria: quem fez o ato original (`createdBy`) é o profissional e já sabe.
  const originalActors = new Set<string>(act.kind === "undone" ? act.before.flatMap((a) => (a.createdBy ? [a.createdBy as string] : [])) : []);
  let sent = 0;
  for (const memberId of new Set([...proBefore.keys(), ...proAfter.keys()])) {
    if (originalActors.has(memberId)) continue;
    const was = proBefore.get(memberId);
    const will = proAfter.get(memberId);
    const ref = (will ?? was)!;
    let kind: Kind;
    if (act.kind === "booked") kind = "booked";
    else if (act.kind === "cancelled") kind = "cancelled";
    else if (act.kind === "rescheduled") kind = was && will ? "rescheduled" : will ? (beforeLive.length === 0 ? "booked" : "moved_in") : "moved_out";
    else kind = will ? "restored" : "undone";
    const fromLabel = was && (kind === "rescheduled" || kind === "moved_out") ? label(was) : undefined;
    const copy = notificationCopy({
      type: "appointment_changed",
      kind,
      ...(actor.type === "human" ? { actorName: actor.member.name } : { byAi: true }),
      serviceName: ref.serviceName,
      whenLabel: label(ref),
      ...(fromLabel ? { fromLabel } : {}),
      ...(people > 1 && (kind === "booked" || kind === "cancelled" || kind === "undone") ? { people } : {}),
    });
    const id = await createNotification(ctx, {
      organizationId: ref.organizationId,
      memberId,
      type: "appointment_changed",
      ...copy,
      actorId: actorMemberId(actor),
      data: { appointmentId: (kind === "moved_out" || kind === "cancelled" || kind === "undone" ? was! : ref)._id, change: kind },
    });
    if (id) sent++;
  }
  return sent;
}

/**
 * Gancho dos efeitos pós-ato da porta: marcar (grupo = um aviso pelo grupo todo) ou remarcar (`previous` = o antigo,
 * como estava antes do patch). Quem chama não passa nada de grupo; só a pessoa principal chama (acompanhante não).
 */
export async function notifyProfessionalsOfBooking(
  ctx: MutationCtx,
  args: { appointment: Appt; previous?: Appt; actor: SchedActor; tz: string; now: number }
): Promise<number> {
  const { appointment, previous, actor, tz, now } = args;
  if (actor.type === "system" || (actor.type === "ai" && !previous)) return 0;
  if (previous) return notifyProfessionalsOfAct(ctx, { act: { kind: "rescheduled", before: [previous], after: [appointment] }, actor, tz, now });
  return notifyProfessionalsOfAct(ctx, { act: { kind: "booked", after: await partyMembersOf(ctx, appointment) }, actor, tz, now });
}
