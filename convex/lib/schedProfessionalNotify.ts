/**
 * Agenda v2: aviso ao PROFISSIONAL dono do horário quando OUTRA pessoa (membro da equipe, Copiloto, API/MCP, IA)
 * marca, remarca, cancela, troca o profissional ou desfaz um horário dele. Tipo `appointment_changed_by_other` (preferência
 * própria `agendaChanged`, pessoal: sino, push e Telegram). Chamado pelos efeitos pós-ato da porta (`schedBookingOps.ts`),
 * na MESMA transação do ato (retry da mutation desfaz tudo: nunca duplica).
 *
 * "O profissional do horário" é o resolvedor de `schedApprovalNotify.professionalMemberIds` (recurso-pessoa ligado a
 * membro humano ativo, org igual, com ao menos `agenda: view_own`): aqui não existe outro.
 *
 * Regras (cada uma travada em `schedProfessionalNotify.test.ts`):
 *  - ator = o próprio profissional não avisa (`createNotification` ignora `actorId === memberId`), inclusive ao desfazer;
 *  - ator `system` (confirmação pelo WhatsApp, link público, jobs, limpeza do contato) não avisa por aqui. LACUNA CONHECIDA:
 *    na confirmação pelo WhatsApp o aviso (`appointment_created`/sugestão) vai ao responsável da conversa, não ao profissional;
 *  - a IA marcando sozinha não avisa aqui (`appointment_ai_booked` já inclui o profissional); pedido `pending_approval`
 *    também não (aviso próprio); aprovar o pedido conta como "marcado";
 *  - só ato sobre horário FUTURO; um aviso por ato e por pessoa (grupo = um aviso com "N pessoas"). Remarcar de um
 *    horário passado para um futuro chega ao profissional como "marcou" (o antigo não conta);
 *  - troca de profissional: o antigo recebe "tirou da sua agenda", o novo "passou para a sua agenda"; quem fica não é avisado
 *    quando só o profissional mudou (`skipStaying`);
 *  - cascatas em massa ficam de fora no chamador (`professionalNotice: false`, `systemReason`);
 *  - ato por integração (`via` REST/MCP, chave de API) entra no sino, mas SEM push nem Telegram (`bellOnly`).
 * O aviso NUNCA impede o ato: as LEITURAS (profissionais, grupo) ficam num `try/catch` que registra só o tipo do erro; as
 * escritas (`createNotification`) não são envolvidas, porque um erro de escrita no meio da transação não é recuperável.
 * Sem telefone, e-mail nem nome de cliente no texto.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { createNotification } from "./notify";
import { notificationCopy } from "./notificationCopy";
import { professionalMemberIds } from "./schedApprovalNotify";
import { actorMemberId, type SchedActor } from "./schedBookingEffects";
import { formatSlotLabel } from "./schedTime";
import type { UiLocale } from "./uiLocale";

type Appt = Doc<"schedAppointments">;

/**
 * `before` = o(s) horário(s) como estavam ANTES do ato (documento lido antes do patch); `after` = como ficaram.
 *  - booked: só `after` (aprovar um pedido também é "booked");
 *  - rescheduled: `before` = o antigo, `after` = o novo (também a troca de profissional no mesmo horário);
 *  - cancelled: só `before`;
 *  - undone: `before` = o(s) desfeito(s), `after` = o(s) antigo(s) restaurado(s) (remarcação desfeita);
 *  - reinstated: só `after` (desfazer cancelamento: o horário voltou); unapproved: só `before` (desfazer aprovação).
 */
export type ProfessionalAct =
  | { kind: "booked"; before?: undefined; after: Appt[] }
  | { kind: "rescheduled"; before: Appt[]; after: Appt[]; skipStaying?: boolean }
  | { kind: "cancelled"; before: Appt[]; after?: undefined }
  | { kind: "undone"; before: Appt[]; after?: Appt[] }
  | { kind: "reinstated"; before?: undefined; after: Appt[] }
  | { kind: "unapproved"; before: Appt[]; after?: undefined };

const GROUP_SCAN_MAX = 10;
const GONE_KINDS: ReadonlySet<string> = new Set(["moved_out", "cancelled", "undone"]);
const LIVE = (a: Appt) => a.status === "scheduled" || a.status === "confirmed";

/** O grupo (`partyKey`) ainda ativo/pendente no mesmo instante, incluindo o próprio. Sem grupo: só ele. */
export async function partyMembersOf(ctx: MutationCtx, a: Appt): Promise<Appt[]> {
  const key = a.partyKey;
  if (key === undefined) return [a];
  // Mais novos primeiro: a chave do grupo pode se repetir (determinística) depois de cancelar e marcar de novo.
  const rows = await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_partyKey", (q) => q.eq("organizationId", a.organizationId).eq("partyKey", key))
    .order("desc")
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

type Kind = "booked" | "rescheduled" | "moved_in" | "moved_out" | "cancelled" | "undone" | "restored" | "reinstated" | "unapproved";

/** Devolve quantos avisos foram gravados. Nunca lança por falta de destinatário nem por falha de leitura. */
export async function notifyProfessionalsOfAct(ctx: MutationCtx, args: { act: ProfessionalAct; actor: SchedActor; tz: string; now: number }): Promise<number> {
  const { act, actor, tz, now } = args;
  if (actor.type === "system") return 0;
  if (actor.type === "ai" && act.kind === "booked") return 0; // `appointment_ai_booked` e o aviso de pedido já cobrem
  // Só o que o profissional já via (marcado/confirmado) e que ainda é futuro; o que passa a ver é o novo marcado futuro.
  const beforeLive = (act.before ?? []).filter((a) => LIVE(a) && a.startTime > now);
  const afterLive = (act.after ?? []).filter((a) => LIVE(a) && a.startTime > now);
  if (beforeLive.length === 0 && afterLive.length === 0) return 0;
  if (act.kind === "rescheduled" && afterLive.length === 0) return 0; // o novo é proposta (aviso próprio), não horário marcado
  const people = Math.max(act.after?.length ?? 0, act.before?.length ?? 0);
  const label = (a: Appt, locale?: UiLocale) => formatSlotLabel(a.startTime, 0, tz, locale);

  let planned: Array<{ memberId: Id<"teamMembers">; kind: Kind; ref: Appt; was?: Appt }> = [];
  try {
    const proBefore = await prosOf(ctx, beforeLive);
    const proAfter = await prosOf(ctx, afterLive);
    for (const memberId of new Set([...proBefore.keys(), ...proAfter.keys()])) {
      const was = proBefore.get(memberId);
      const will = proAfter.get(memberId);
      let kind: Kind;
      if (act.kind === "booked") kind = "booked";
      else if (act.kind === "cancelled") kind = "cancelled";
      else if (act.kind === "reinstated") kind = "reinstated";
      else if (act.kind === "unapproved") kind = "unapproved";
      else if (act.kind === "rescheduled") {
        if (was && will && act.skipStaying) continue; // só o profissional mudou: quem fica não tem o que saber
        kind = was && will ? "rescheduled" : will ? (beforeLive.length === 0 ? "booked" : "moved_in") : "moved_out";
      } else kind = will ? "restored" : "undone";
      planned.push({ memberId, kind, ref: (will ?? was)!, was });
    }
  } catch (e) {
    // Leitura falhou: o ato segue sem o aviso. Registra só o tipo do erro (nada de dado pessoal).
    console.error("schedProfessionalNotify: leitura falhou", e instanceof Error ? e.name : typeof e);
    planned = [];
  }

  const viaIntegration = actor.type === "human" && (actor.via === "rest" || actor.via === "mcp");
  let sent = 0;
  for (const { memberId, kind, ref, was } of planned) {
    const copyFor = (locale: UiLocale) => {
      const fromLabel = was && (kind === "rescheduled" || kind === "moved_out") ? label(was, locale) : undefined;
      return notificationCopy(
        {
          type: "appointment_changed_by_other",
          kind,
          ...(actor.type === "human" ? { actorName: actor.member.name } : { byAi: true }),
          serviceName: ref.serviceName,
          whenLabel: label(ref, locale),
          ...(fromLabel ? { fromLabel } : {}),
          ...(people > 1 && (kind === "booked" || kind === "cancelled" || kind === "undone") ? { people } : {}),
        },
        { locale }
      );
    };
    const id = await createNotification(ctx, {
      organizationId: ref.organizationId,
      memberId,
      type: "appointment_changed_by_other",
      copyFor,
      actorId: actorMemberId(actor),
      // Ato por integração (chave de API: REST/MCP) fica SÓ no sino: quem sincroniza a agenda por API geraria um push e uma
      // mensagem de Telegram por horário. Canais suprimidos pelo `bellOnly` da porta `createNotification`.
      ...(viaIntegration ? { bellOnly: true } : {}),
      // `localDate` leva o destino para a Agenda no dia quando o horário saiu da agenda dele (ver `notificationTargetPath`).
      // Nos tipos "saiu da agenda" NÃO vai `appointmentId`: o ato já tirou o horário dele (e o lead pode estar fora da
      // carteira), então o corte do sino (`notificationVisibility`) releria o documento alterado e descartaria o aviso.
      data: {
        ...(GONE_KINDS.has(kind) ? {} : { appointmentId: ref._id }),
        localDate: ref.localDate,
        change: kind,
      },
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
  let members: Appt[] = [appointment];
  try {
    members = await partyMembersOf(ctx, appointment);
  } catch (e) {
    console.error("schedProfessionalNotify: leitura do grupo falhou", e instanceof Error ? e.name : typeof e);
  }
  return notifyProfessionalsOfAct(ctx, { act: { kind: "booked", after: members }, actor, tz, now });
}
