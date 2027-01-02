/**
 * Agenda v2 (B3) — tools do Atendente para REMARCAR e CANCELAR horários que o cliente já tem. Chamado por `schedulingAi.ts`
 * (mutations internas, uma por chamada de tool). Mesma disciplina de `bookOfferedTime` (`schedAiOps.ts`):
 *
 *  - a IA nunca manda id: aponta o horário pela ref curta (`a1`…) que o SERVIDOR escreveu em `horarios_do_cliente`, resolvida aqui
 *    contra os agendamentos ATIVOS do contato da conversa (mesma leitura e ordem de `loadContactAgenda`); ref implícita só com UM
 *    horário. A porta reconfere (`loadAppointment` + `belongsToConversation` para ator IA): duas camadas;
 *  - o horário NOVO só vem de código de oferta de REMARCAÇÃO (`rescheduleOfId` na oferta, emitida por `findRescheduleTimes`,
 *    mostrada ao cliente antes da última mensagem dele). Oferta de remarcação não marca horário novo (`bookOfferedTime` recusa) e
 *    oferta de marcação não troca horário (aqui recusa);
 *  - mesmo serviço, mesma variação e o MESMO profissional (pessoas do plano fixadas, `allowResourceFallback: false`): nunca troca de
 *    profissional em silêncio;
 *  - cancelar tem DUAS fases: `requestCancel` grava a intenção (`pendingCancel`, código `c{n}`, 30 min) com a pergunta CANÔNICA do
 *    servidor (`cancelPromptText`: serviço, dia, hora, pessoas e "Responda SIM para cancelar ou NÃO para manter."), que SUBSTITUI o texto do
 *    modelo no commit da rodada. `confirmCancel` só vale se a mensagem que SAIU foi essa pergunta (`shownAt`, marcado no commit só com a
 *    marca `schedCancelPrompt` = código e o texto exato gravado; qualquer outra saída mata a intenção) e o cliente respondeu DEPOIS, sem
 *    outra mensagem da equipe/IA no meio (janela de UM tiro). O modelo decide chamar; o servidor prova a ordem e só aceita quando as
 *    mensagens do cliente depois da pergunta, concatenadas, são INTEIRAS uma afirmação da lista branca (`cancelConfirmAnswer`);
 *  - conversa que a IA não pode atender agora (pausada, repasse aberto, lead de humano, opt-out, atendente desligado, suspeita de robô) não
 *    muda nada (`changeHold`, subconjunto de `evaluateEligibility`, conferido no ato: ação destrutiva, fail-closed);
 *  - teto de `AI_CHANGES_PER_CONTACT_PER_DAY` mudanças da IA por contato por dia local (`aiChangesToday`, carimbo `aiChange` da porta);
 *  - o que pode e o que não pode é UMA regra (`changeAbilityOf`), a mesma do envelope; aqui é reconferida no ato, com o documento;
 *  - toda escrita de agendamento pela porta (`rescheduleAppointmentCore`, `bookAppointmentCore` com `rescheduleOfId`,
 *    `cancelAppointmentCore`); estado da conversa só por `schedAiState`; nenhum `catch` em volta da porta.
 *
 * Interruptor: `access.changePolicy === null` (`ai.changeToolsEnabled` desligado, sem conversa, agente sem `agenda:edit`) = as tools
 * não existem no registry e, se chamadas mesmo assim, recusam aqui (o executor não confia no filtro do registry).
 *
 * CUSTO DE LEITURA (documentos): acesso (como as outras tools) + `loadContactAgenda` (≈ 1–5 lotes de 20 do contato) + 1 serviço; a busca
 * de remarcação soma o `searchSlots` de 1 dia (≈ 40–60); a troca/proposta soma a leitura da porta (≈ 15–25); o cancelamento, a da porta
 * de cancelar (≈ 5–10, mais os irmãos de grupo pendente).
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import {
  type ChangeBlock,
  type ChangeVerdict,
  cancelledResult,
  cancelPromptText,
  cancelQuestionResult,
  changeAbilityOf,
  changeBlockedResult,
  changeHandoffReason,
  findSlotsResult,
  reasonForProfessional,
  formatDayLabel,
  formatOfferLine,
  formatSlotText,
  noSlotsResult,
  parseBookArgs,
  parseConfirmCancelArgs,
  parseFindRescheduleArgs,
  parseRefArg,
  AI_CHANGES_PER_CONTACT_PER_DAY,
  rescheduledResult,
  rescheduleSlotsHeader,
  type ToolText,
  toolError,
  whichAppointmentResult,
  noticeLimitLabel,
} from "./schedAttendantTools";
import {
  accessError,
  aiChangesToday,
  changeFactsOf,
  chargeFindCall,
  loadContactAgenda,
  loadSchedAiAccess,
  offerIdempotencyKey,
  openHandoff,
  outcome,
  type SchedAiAccess,
  type SchedToolOutcome,
  TAKEN_CODES,
} from "./schedAiOps";
import { loadConversationState, offersStateOf, pendingCancelOf, saveConversationState } from "./schedAiState";
import { notifyAiBooked } from "./schedApprovalNotify";
import { type AppointmentDoc, bookAppointmentCore, cancelAppointmentCore, isExpiredProposalRow, rescheduleAppointmentCore } from "./schedBookingOps";
import { cancelConfirmAnswer } from "./schedIntent";
import { isAgendaNoticeMessage } from "./schedInterpretOps";
import { OFFER_TTL_MS } from "./schedConstants";
import { consumeOffer, invalidateOffers, issueOffers, type OfferPick, resolveOffer } from "./schedOffers";
import { resolveDateRef } from "./schedRelativeDates";
import { searchSlots, type UnavailableReason } from "./schedSearch";

type Access = Extract<SchedAiAccess, { ok: true }>;
type ToolArgs = { organizationId: Id<"organizations">; agentMemberId: Id<"teamMembers">; conversationId: Id<"conversations">; argsJson: string; agentRunId?: string };

const ACTIVE = ["pending_approval", "scheduled", "confirmed"] as const;
/** Ativo para a IA: pedido vencido pelo prazo (`proposal_expired`) já soltou a vaga e não é mais um pedido vivo. */
const isActive = (a: AppointmentDoc) => (ACTIVE as readonly string[]).includes(a.status) && !isExpiredProposalRow(a);

const UNAVAILABLE = toolError(
  "ferramenta_indisponivel",
  "Mudar horário pela conversa não está disponível aqui. Diga que a equipe cuida disso e chame requestHandoff."
);

const ON_HOLD = toolError(
  "ferramenta_indisponivel",
  "A equipe está cuidando desta conversa agora (ou a IA não pode atender este contato): NÃO mude nenhum horário. Diga que a equipe responde por aqui."
);

/**
 * Elegibilidade do atendente reconferida NO ATO (subconjunto de `evaluateEligibility` em `attendant.ts`, que este arquivo não importa):
 * a run pode ter começado antes de a equipe pausar a IA, assumir o lead, abrir um repasse ou o contato pedir opt-out. Mudar horário é
 * destrutivo: qualquer uma dessas recusa, sem tocar a porta. `null` = pode.
 */
function changeHold(access: Access, now: number): string | null {
  const conversation = access.conversation!;
  const lead = access.lead;
  if (access.org.settings.aiConfig?.attendantEnabled === false) return "atendente_desativado";
  if (access.agent.agentProfile?.kind !== "attendant") return "sem_atendente";
  if (conversation.aiPausedUntil !== undefined && conversation.aiPausedUntil > now) return "ia_pausada";
  if (lead?.handoffState && lead.handoffState.status !== "completed") return "handoff_pendente";
  if (conversation.botSuspicion && conversation.botSuspicion.clearedAt === undefined) return "suspeita_de_bot";
  if (lead?.assignedTo !== undefined && lead.assignedTo !== access.agent._id) return "lead_de_humano";
  if (access.contact?.aiOptOut === true) return "opt_out";
  return null;
}

/** Ator da porta: a IA desta conversa (a porta confere que o agendamento é do contato da conversa). */
const aiActor = (access: Access, conversationId: Id<"conversations">) => ({ type: "ai" as const, member: access.agent, conversationId });

/** Horário do contato que a IA apontou (ou o único), com os fatos e o que ela pode fazer com ele AGORA. */
type Target = {
  row: AppointmentDoc;
  label: string;
  serviceName: string;
  /** Pedido de troca: o horário que ele substitui (por extenso). */
  originalLabel?: string;
  ability: { reschedule: ChangeVerdict; cancel: ChangeVerdict };
};

async function serviceDocOf(ctx: MutationCtx, access: Access, row: AppointmentDoc): Promise<Doc<"schedServices"> | null> {
  const listed = access.services.find((s) => s._id === row.serviceId);
  if (listed) return listed;
  const doc = await ctx.db.get(row.serviceId);
  return doc && doc.organizationId === access.org._id ? doc : null;
}

/** Fatos e veredito de UM agendamento (lido agora), com a lista de ativos do contato para "há pedido de troca dele" e o teto do dia. */
async function abilityOf(ctx: MutationCtx, access: Access, row: AppointmentDoc, activeRows: readonly AppointmentDoc[], now: number) {
  const serviceDoc = await serviceDocOf(ctx, access, row);
  const limitReached = (await aiChangesToday(ctx, { organizationId: access.org._id, contactId: access.contact!._id, now, tz: access.tz })) >= AI_CHANGES_PER_CONTACT_PER_DAY;
  const facts = changeFactsOf(row, { services: access.services, serviceDoc, activeRows, leadId: access.lead?._id ?? null, limitReached });
  // Variação que o serviço já não tem: a busca não acha o plano; é com a equipe.
  if (row.variantKey !== undefined && !serviceDoc?.variants?.some((v) => v.key === row.variantKey)) facts.serviceBlocked = true;
  return changeAbilityOf(facts, access.changePolicy!, now);
}

/** Resolve a ref (`a1`…, ou implícita com UM horário) contra os ativos do contato. Erro = texto ao modelo (lista curta com as refs). */
async function resolveTarget(ctx: MutationCtx, access: Access, rawRef: unknown, now: number): Promise<{ ok: true; target: Target } | { ok: false; result: ToolText }> {
  const ref = parseRefArg(rawRef);
  if (!ref.ok) return { ok: false, result: toolError(ref.error, ref.proximo_passo) };
  const contact = access.contact!;
  const { upcoming, activeRows } = await loadContactAgenda(ctx, { organizationId: access.org._id, contactId: contact._id, now, tz: access.tz });
  const items = upcoming.map((u) => ({ ref: u.ref, label: u.label, serviceName: u.serviceName }));
  let index: number;
  if (ref.ref === undefined) {
    if (upcoming.length !== 1) return { ok: false, result: whichAppointmentResult(items, false) };
    index = 0;
  } else {
    index = upcoming.findIndex((u) => u.ref === ref.ref);
    // Ref que não existe (de outro contato, de outra conversa, inventada): a MESMA resposta genérica, com os horários DESTE cliente.
    if (index < 0) return { ok: false, result: whichAppointmentResult(items, true) };
  }
  const row = activeRows[index];
  const u = upcoming[index];
  return {
    ok: true,
    target: { row, label: u.label, serviceName: u.serviceName, ...(u.rescheduleOf ? { originalLabel: u.rescheduleOf } : {}), ability: await abilityOf(ctx, access, row, activeRows, now) },
  };
}

/** Não pode: pedido pendente/troca pendente = orientar a desistir (sem repasse); o resto = repasse com rótulo do que o cliente queria. */
async function blocked(ctx: MutationCtx, access: Access, conversationId: Id<"conversations">, action: "remarcar" | "cancelar", why: ChangeBlock, opts: { noticeHours?: number; label?: string } = {}): Promise<SchedToolOutcome> {
  if (why === "pedido_pendente" || why === "troca_pendente") return outcome(changeBlockedResult(action, why, { handoff: false, ...opts }));
  const handoff = await openHandoff(
    ctx,
    access,
    conversationId,
    changeHandoffReason(action, why),
    action === "remarcar" ? "O cliente pediu para remarcar um horário pela conversa e a IA não pode fazer essa troca. A equipe precisa conferir." : "O cliente pediu para cancelar um horário pela conversa e a IA não pode fazer esse cancelamento. A equipe precisa conferir."
  );
  return outcome(changeBlockedResult(action, why, { handoff, ...opts }), { handoff });
}

/** Pessoas do plano (profissional): fixadas na busca e na troca. Sem pessoa (só sala/equipamento): troca equivalente livre. */
function personsOf(access: Access, resourceIds: readonly string[]): Id<"schedResources">[] {
  return resourceIds.filter((id) => access.resources.find((r) => r._id === id)?.kind === "person") as Id<"schedResources">[];
}

// ---------------------------------------------------------------------------
// findRescheduleTimes
// ---------------------------------------------------------------------------

export async function findRescheduleTimesCore(ctx: MutationCtx, args: ToolArgs): Promise<SchedToolOutcome> {
  const now = Date.now(); // a tool lê o relógio UMA vez
  const access = await loadSchedAiAccess(ctx, { ...args, need: "consult" });
  if (!access.ok) return accessError(access.reason);
  const policy = access.changePolicy;
  if (!policy) return outcome(UNAVAILABLE);
  if (changeHold(access, now)) return outcome(ON_HOLD);
  if (policy.reschedule === "off") return await blocked(ctx, access, args.conversationId, "remarcar", "politica");

  const capped = await chargeFindCall(ctx, access, args, now);
  if (capped) return capped;
  const parsed = parseFindRescheduleArgs(args.argsJson);
  if (!parsed.ok) return outcome(toolError(parsed.error, parsed.proximo_passo));
  const resolved = await resolveTarget(ctx, access, parsed.args.ref, now);
  if (!resolved.ok) return outcome(resolved.result);
  const { row, label, ability } = resolved.target;
  if (!ability.reschedule.ok) return await blocked(ctx, access, args.conversationId, "remarcar", ability.reschedule.why, { label });

  const service = access.services.find((s) => s._id === row.serviceId)!;
  const maxAdvanceDays = service.maxAdvanceDays ?? access.settings.maxAdvanceDays;
  const when = resolveDateRef(parsed.args.dateRef, now, access.tz, { maxAdvanceDays });
  if (!when.ok) return outcome(toolError("data_invalida", when.error));
  const persons = personsOf(access, row.resources.map((r) => r.resourceId));
  const found = await searchSlots(ctx, {
    organizationId: access.org._id,
    serviceId: service._id,
    ...(row.variantKey !== undefined ? { variantKey: row.variantKey } : {}),
    fromLocalDate: when.from,
    toLocalDate: when.to,
    period: parsed.args.period,
    audience: "ai",
    now,
    limit: 3,
    explain: true,
    // O horário atual não conta como ocupado (trocar 10h por 10h30 do mesmo profissional) e o profissional é o MESMO.
    ignoreAppointmentId: row._id,
    ...(persons.length > 0 ? { resourceIds: persons } : {}),
    ...(parsed.args.timeMin !== undefined ? { wantTimeMin: parsed.args.timeMin } : {}),
  });
  const notCurrent = <T extends { startTime: number }>(xs: readonly T[]) => xs.filter((x) => x.startTime !== row.startTime);
  const wantedHit = found.wanted?.slot && found.wanted.slot.startTime !== row.startTime ? found.wanted.slot : undefined;
  let slots = notCurrent(found.slots);
  if (found.reason === "unverifiable" && slots.length === 0 && !wantedHit) {
    return outcome(toolError("agenda_indisponivel", "Não consegui verificar a agenda agora. Diga ao cliente que a equipe vê a troca e chame requestHandoff."));
  }
  if (slots.length === 0 && !wantedHit) {
    const next = found.firstPossible ? formatDayLabel(found.firstPossible.startTime, now, access.tz) : undefined;
    const none = noSlotsResult({ echo: when.echo, period: parsed.args.period, people: 1, nextDateLabel: next, ...(parsed.args.timeMin !== undefined ? { wanted: { timeMin: parsed.args.timeMin, reason: reasonForProfessional(found.wanted?.reason) } } : {}), reason: reasonForProfessional(found.emptyReason), noticeMin: found.noticeMin });
    return outcome({
      ...none,
      resultado: `${rescheduleSlotsHeader(label)}\n${none.resultado}`,
      proximo_passo: `${none.proximo_passo} Para a troca, consulte de novo com findRescheduleTimes. O horário de ${label} continua valendo; NÃO diga que foi remarcado.`,
    });
  }
  let wanted: { timeMin: number; available: boolean; reason?: UnavailableReason } | undefined;
  if (found.wanted) {
    wanted = { timeMin: found.wanted.timeMin, available: wantedHit !== undefined, reason: reasonForProfessional(found.wanted.reason) };
    slots = wantedHit ? [wantedHit, ...slots.filter((x) => x.startTime !== wantedHit.startTime)].slice(0, 3) : found.wanted.nearest.length > 0 ? notCurrent(found.wanted.nearest) : slots;
  }
  const picks: OfferPick[] = slots.map((s) => ({
    serviceId: service._id,
    ...(row.variantKey !== undefined ? { variantKey: row.variantKey } : {}),
    startTime: s.startTime,
    resourceIds: s.resourceIds,
    rescheduleOfId: row._id,
  }));
  const fresh = await loadConversationState(ctx, args.conversationId);
  const issued = issueOffers(offersStateOf(fresh), picks, now);
  await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: fresh, patch: { offers: issued.state }, now });
  const lines = issued.issued.map((o) => formatOfferLine(o.code, o.startTime, now, access.tz));
  const total = Math.max(found.totalFree - (found.slots.length - notCurrent(found.slots).length), lines.length);
  const base = findSlotsResult({ echo: when.echo, period: parsed.args.period, people: 1, lines, hasMore: total > lines.length, total, noticeMin: found.noticeMin, noticeLimit: noticeLimitLabel(now, access.tz, found.noticeMin), ...(found.noticeCut ? { noticeCut: true } : {}), ...(wanted ? { wanted } : {}) });
  return outcome(
    {
      ...base,
      resultado: `${rescheduleSlotsHeader(label)}\n${base.resultado}`,
      proximo_passo: `Ofereça estes horários para a TROCA (por dia da semana, data e hora, sem o código) e espere o cliente escolher. Só depois use rescheduleToOfferedTime com o código do escolhido. Até lá, o horário de ${label} continua valendo: NÃO diga que foi remarcado.`,
    },
    { offeredTimes: issued.issued.map((o) => o.startTime), codes: issued.issued.map((o) => o.code) }
  );
}

// ---------------------------------------------------------------------------
// rescheduleToOfferedTime
// ---------------------------------------------------------------------------

const RESCHEDULE_OFFER_ERROR = {
  desconhecida: toolError("oferta_desconhecida", "Esse código não é de uma oferta de troca desta conversa. Consulte de novo com findRescheduleTimes e só troque o que o cliente escolher."),
  expirada: toolError("oferta_expirada", "A oferta venceu (vale 30 minutos). Consulte de novo com findRescheduleTimes, ofereça e espere a escolha do cliente."),
  sem_resposta_do_cliente: toolError(
    "aguarde_resposta_do_cliente",
    "O cliente ainda não respondeu a esta oferta. Apresente os horários, espere a escolha dele e só então troque (em outra rodada)."
  ),
} as const;

export async function rescheduleToOfferedTimeCore(ctx: MutationCtx, args: ToolArgs): Promise<SchedToolOutcome> {
  const now = Date.now();
  const access = await loadSchedAiAccess(ctx, { ...args, need: "book" });
  if (!access.ok) return accessError(access.reason);
  const policy = access.changePolicy;
  if (!policy) return outcome(UNAVAILABLE);
  if (changeHold(access, now)) return outcome(ON_HOLD);
  if (policy.reschedule === "off") return await blocked(ctx, access, args.conversationId, "remarcar", "politica");
  const conversation = access.conversation!;
  const contact = access.contact!;

  const parsed = parseBookArgs(args.argsJson);
  if (!parsed.ok) return outcome(toolError(parsed.error, parsed.proximo_passo));
  const code = parsed.offer;
  const key = offerIdempotencyKey(args.conversationId, code);

  // Retry da mesma troca (o commit da resposta abortou e o turno rodou de novo): devolve o MESMO resultado.
  const hit = await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_idempotency", (q) => q.eq("organizationId", args.organizationId).eq("idempotencyKey", key))
    .first();
  // A troca pela porta herda a conversa do horário ANTIGO (marcado pela equipe = sem conversa): confere pelo contato (a chave já leva esta conversa).
  if (hit && hit.contactId === contact._id && isActive(hit)) {
    const fromId = hit.rescheduledFromId ?? hit.rescheduleOfId;
    const from = fromId ? await ctx.db.get(fromId) : null;
    if (from && from.organizationId === args.organizationId) {
      const done = hit.rescheduledFromId !== undefined && hit.status !== "pending_approval";
      return outcome(rescheduledResult(done ? "done" : "proposed", formatSlotText(from.startTime, now, access.tz), formatSlotText(hit.startTime, now, access.tz), true), {
        offeredTimes: [hit.startTime],
        booked: done ? "scheduled" : "pending",
        bookedStartTime: hit.startTime,
        change: { kind: done ? "rescheduled" : "proposed", from: from.startTime, to: hit.startTime },
      });
    }
  }

  const state = await loadConversationState(ctx, args.conversationId);
  const offers = offersStateOf(state);
  const resolved = resolveOffer(offers, code, now, conversation.lastInboundAt);
  if (!resolved.ok) return outcome(RESCHEDULE_OFFER_ERROR[resolved.error]);
  const offer = resolved.offer;
  if (!offer.rescheduleOfId) {
    return outcome(toolError("oferta_de_marcacao", "Este código é de um horário NOVO, não de troca: para trocar um horário que o cliente já tem, consulte com findRescheduleTimes. Para marcar um horário novo, use bookOfferedTime."));
  }

  // Camada 1: o alvo é um agendamento ATIVO do contato DESTA conversa (a porta reconfere pela conversa: camada 2).
  const target = await ctx.db.get(offer.rescheduleOfId as Id<"schedAppointments">);
  if (!target || target.organizationId !== args.organizationId || target.contactId !== contact._id || !isActive(target)) {
    await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: state, patch: { offers: invalidateOffers(offers) }, now });
    return outcome(toolError("horario_mudou", "O horário a trocar mudou (foi cancelado, trocado ou já não está ativo). Veja horarios_do_cliente: se o cliente ainda quiser, consulte de novo com findRescheduleTimes."));
  }
  const { activeRows } = await loadContactAgenda(ctx, { organizationId: args.organizationId, contactId: contact._id, now, tz: access.tz });
  const ability = await abilityOf(ctx, access, target, activeRows.some((r) => r._id === target._id) ? activeRows : [...activeRows, target], now);
  const fromLabel = formatSlotText(target.startTime, now, access.tz);
  if (!ability.reschedule.ok) return await blocked(ctx, access, args.conversationId, "remarcar", ability.reschedule.why, { label: fromLabel });

  const persons = personsOf(access, offer.resourceIds);
  // Mesmo profissional: as pessoas do plano da OFERTA (que a busca fixou nas do horário atual) não trocam; sala/equipamento equivalente pode.
  const pin = persons.length > 0 ? { resourceIds: persons, allowResourceFallback: false } : { resourceIds: offer.resourceIds as Id<"schedResources">[] };
  const actor = aiActor(access, args.conversationId);
  const auditMetadata = { conversationId: args.conversationId, offer: code, reschedule: true, ...(args.agentRunId ? { agentRunId: args.agentRunId } : {}) };
  const auto = policy.reschedule === "auto";
  const result = auto
    ? await rescheduleAppointmentCore(ctx, { appointment: target, actor, startTime: offer.startTime, ...pin, idempotencyKey: key, now })
    : await bookAppointmentCore(ctx, {
        organizationId: args.organizationId,
        actor,
        origin: "ai",
        serviceId: target.serviceId,
        variantKey: target.variantKey,
        startTime: offer.startTime,
        contactId: contact._id,
        leadId: target.leadId ?? access.lead?._id,
        conversationId: args.conversationId,
        ...pin,
        initialStatus: "pending_approval",
        // Proposta de troca: o original CONTINUA valendo até a equipe aprovar (aviso de aprovação da porta, `finalizeBooking`).
        rescheduleOfId: target._id,
        idempotencyKey: key,
        auditMetadata,
        now,
      });

  if (result.ok && !("preview" in result)) {
    const fresh = await ctx.db.get(result.appointmentId);
    const toTime = fresh?.startTime ?? offer.startTime;
    const toLabel = formatSlotText(toTime, now, access.tz);
    const done = auto && result.status !== "pending_approval";
    const intent = pendingCancelOf(state);
    await saveConversationState(ctx, {
      organizationId: args.organizationId,
      conversationId: args.conversationId,
      existing: state,
      // Troca fechada: as ofertas de troca do mesmo horário deixam de valer; a intenção de cancelar o antigo (se havia) também.
      patch: {
        offers: { ...consumeOffer(offers, code), offers: consumeOffer(offers, code).offers.filter((o) => o.rescheduleOfId !== target._id) },
        slotTakenCount: 0,
        ...(intent && intent.appointmentId === target._id ? { clearPendingCancel: true } : {}),
      },
      now,
    });
    // A IA trocou SOZINHA: aviso à equipe (mesmo tipo de "a IA marcou sozinha", `data.kind`). Proposta: o aviso de aprovação já saiu da porta.
    if (done && fresh && result.created) await notifyAiBooked(ctx, { appointment: fresh, tz: access.tz, change: { kind: "rescheduled", from: target } });
    return outcome(rescheduledResult(done ? "done" : "proposed", fromLabel, toLabel, result.duplicate), {
      offeredTimes: [toTime],
      booked: done ? "scheduled" : "pending",
      bookedStartTime: toTime,
      change: { kind: done ? "rescheduled" : "proposed", from: target.startTime, to: toTime },
    });
  }
  if (result.ok) return outcome(toolError("precisa_de_pessoa", "Não foi possível concluir a troca. Diga que a equipe confere e chame requestHandoff."));

  const codes = new Set(result.violations.map((x) => x.code as string));
  if (codes.has("AI_DAILY_LIMIT")) {
    const handoff = await openHandoff(
      ctx,
      access,
      args.conversationId,
      "Cliente quer remarcar um horário (limite diário de marcações da IA para este cliente)",
      "A IA atingiu o limite diário de marcações para este cliente e não pôde pedir a troca de horário. A equipe precisa conferir."
    );
    return outcome(changeBlockedResult("remarcar", "politica", { handoff, label: fromLabel }), { handoff });
  }
  if ([...codes].some((c) => TAKEN_CODES.has(c))) {
    const takenCount = (state?.slotTakenCount ?? 0) + 1;
    await saveConversationState(ctx, {
      organizationId: args.organizationId,
      conversationId: args.conversationId,
      existing: state,
      patch: { offers: invalidateOffers(offers), slotTakenCount: takenCount },
      now,
    });
    if (takenCount >= 2) {
      const handoff = await openHandoff(ctx, access, args.conversationId, "Cliente quer remarcar um horário (horário tomado duas vezes)", "Dois horários escolhidos para a troca foram tomados antes de a IA concluir. A equipe precisa assumir.");
      return outcome(
        toolError("horario_tomado", `Esse horário acabou de ser ocupado, e já foi a segunda vez: um repasse foi criado. Diga que a equipe vai ajudar com a troca e que o horário de ${fromLabel} continua valendo.`),
        { handoff }
      );
    }
    return outcome(
      toolError("horario_tomado", `Esse horário acabou de ser ocupado (os códigos antigos deixaram de valer). Diga isso, que o horário de ${fromLabel} continua valendo, e consulte de novo com findRescheduleTimes.`)
    );
  }
  // CLIENT_OVERLAP (outro horário do cliente no mesmo período) = conflito; MAX_ACTIVE_PER_CONTACT (a porta conta os OUTROS ativos do mesmo serviço,
  // padrão 1 para a IA) e o resto = regra do serviço: a equipe decide.
  const why: ChangeBlock = codes.has("CLIENT_OVERLAP") ? "conflito" : "servico";
  return await blocked(ctx, access, args.conversationId, "remarcar", why, { label: fromLabel });
}

// ---------------------------------------------------------------------------
// requestCancel / confirmCancel
// ---------------------------------------------------------------------------

function parseRequestCancelArgs(argsJson: string): unknown {
  try {
    const o = JSON.parse(argsJson || "{}");
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>).appointment : null;
  } catch {
    return null;
  }
}

export async function requestCancelCore(ctx: MutationCtx, args: ToolArgs): Promise<SchedToolOutcome> {
  const now = Date.now();
  const access = await loadSchedAiAccess(ctx, { ...args, need: "consult" });
  if (!access.ok) return accessError(access.reason);
  if (!access.changePolicy) return outcome(UNAVAILABLE);
  if (changeHold(access, now)) return outcome(ON_HOLD);

  const resolved = await resolveTarget(ctx, access, parseRequestCancelArgs(args.argsJson), now);
  if (!resolved.ok) return outcome(resolved.result);
  const { row, label, serviceName, originalLabel, ability } = resolved.target;
  if (!ability.cancel.ok) return await blocked(ctx, access, args.conversationId, "cancelar", ability.cancel.why, { label, ...(ability.cancel.noticeHours !== undefined ? { noticeHours: ability.cancel.noticeHours } : {}) });
  const kind = ability.cancel.kind ?? "cancel";
  // Grupo PENDENTE: desistir retira o pedido de todos (a porta cancela os irmãos junto). A pergunta diz quantas pessoas.
  const people = kind === "withdraw" && row.partyKey ? await partySizeOf(ctx, row) : 1;

  const state = await loadConversationState(ctx, args.conversationId);
  const seq = (state?.cancelSeq ?? 0) + 1;
  const code = `c${seq}`;
  // A pergunta é do SERVIDOR: sai no lugar do texto do modelo (commit da rodada) e fica gravada para a conferência exata do `shownAt`.
  const prompt = cancelPromptText({ kind, label, serviceName, ...(originalLabel ? { originalLabel } : {}), ...(people > 1 ? { people } : {}) });
  await saveConversationState(ctx, {
    organizationId: args.organizationId,
    conversationId: args.conversationId,
    existing: state,
    // Uma intenção por conversa (a nova substitui a anterior). Só vale depois que a pergunta SAIR (`shownAt`, no commit) e o cliente responder.
    patch: { pendingCancel: { appointmentId: row._id, at: now, code, kind, startTime: row.startTime, expiresAt: now + OFFER_TTL_MS, prompt }, cancelSeq: seq },
    now,
  });
  return outcome(cancelQuestionResult({ code, prompt }), { codes: [code], cancelPrompt: { code, text: prompt } });
}

/** Pessoas do grupo pendente (a linha + os irmãos pendentes do mesmo instante; mesma leitura de `pendingPartySiblings` na porta). */
async function partySizeOf(ctx: MutationCtx, row: AppointmentDoc): Promise<number> {
  const rows = await ctx.db
    .query("schedAppointments")
    .withIndex("by_organization_and_status_and_start", (q) => q.eq("organizationId", row.organizationId).eq("status", "pending_approval").eq("startTime", row.startTime))
    .take(300);
  return Math.max(1, rows.filter((x) => x.partyKey === row.partyKey).length);
}

const ANSWER_ERROR = {
  nao: toolError(
    "cliente_nao_confirmou",
    "A resposta do cliente à pergunta NÃO foi um sim (ele disse não ou quer manter): nada foi cancelado e a confirmação foi encerrada. Diga que o horário continua valendo. NÃO diga que cancelou."
  ),
  vago: toolError(
    "confirmacao_nao_clara",
    "A resposta do cliente não foi um sim claro à pergunta de confirmação: nada foi cancelado e a confirmação foi encerrada. Se ele ainda parece querer cancelar, chame requestCancel e pergunte de novo, de forma direta (sim ou não). NÃO diga que cancelou."
  ),
} as const;

/**
 * LEMBRETE da agenda (`schedNotice.event` = `reminder_*`, só a porta do lembrete grava): NÃO fecha a pergunta de cancelamento. Ele não pergunta
 * nada, e o lembrete que cai com cancelamento pendente vivo sai SEM a pergunta de presença (`conversationBusyForPrompt` → `pendingCancelAlive`,
 * a MESMA condição que a confirmação de presença reconfere ao receber o "sim"), então o "sim" seguinte só pode responder ao cancelamento.
 * Revisão do #259 (P3): só o lembrete. Aviso de mudança (equipe ou `aiAct`, mesmo de OUTRO horário) e "Presença confirmada" fecham a janela
 * como qualquer saída: o cliente pode estar respondendo a eles.
 */
function isReminderNotice(m: Pick<Doc<"messages">, "metadata">): boolean {
  if (!isAgendaNoticeMessage(m as { metadata?: Record<string, unknown> })) return false;
  const event = (m.metadata as { schedNotice?: { event?: unknown } } | undefined)?.schedNotice?.event;
  return typeof event === "string" && event.startsWith("reminder_");
}

/**
 * Janela de UM tiro (revisão do PR #231): as mensagens DEPOIS da pergunta (`shownAt`, o instante do commit dela). Mensagem enviada ao
 * cliente depois dela (IA ou equipe) = a janela fechou; senão, o texto do cliente, junto, para o léxico de sim/não. Até 40 mensagens.
 * Rodada de acertos (simulação de 10/12, X1: 0 de 4 no primeiro "sim"): o LEMBRETE (`isReminderNotice`) não conta como saída.
 */
async function answerSincePrompt(ctx: MutationCtx, conversationId: Id<"conversations">, shownAt: number): Promise<{ closed: boolean; text: string }> {
  const rows = await ctx.db
    .query("messages")
    .withIndex("by_conversation_and_created", (q) => q.eq("conversationId", conversationId).gt("createdAt", shownAt))
    .take(40);
  if (rows.some((m) => m.direction === "outbound" && !m.isInternal && !isReminderNotice(m))) return { closed: true, text: "" };
  const text = rows
    .filter((m) => m.direction === "inbound")
    .map((m) => m.transcriptText ?? m.content)
    .join("\n");
  return { closed: false, text };
}

export async function confirmCancelCore(ctx: MutationCtx, args: ToolArgs): Promise<SchedToolOutcome> {
  const now = Date.now();
  const access = await loadSchedAiAccess(ctx, { ...args, need: "consult" });
  if (!access.ok) return accessError(access.reason);
  if (!access.changePolicy) return outcome(UNAVAILABLE);
  if (changeHold(access, now)) return outcome(ON_HOLD);
  const conversation = access.conversation!;
  const contact = access.contact!;

  const parsed = parseConfirmCancelArgs(args.argsJson);
  if (!parsed.ok) return outcome(toolError(parsed.error, parsed.proximo_passo));
  const state = await loadConversationState(ctx, args.conversationId);
  const intent = pendingCancelOf(state);
  if (!intent || intent.code !== parsed.code) {
    return outcome(toolError("codigo_desconhecido", "Esse código não é da confirmação em aberto nesta conversa. Se o cliente quer cancelar, chame requestCancel e faça a pergunta de novo."));
  }
  const target = await ctx.db.get(intent.appointmentId);
  if (!target || target.organizationId !== args.organizationId || target.contactId !== contact._id) {
    await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: state, patch: { clearPendingCancel: true }, now });
    return outcome(toolError("horario_mudou", "Esse horário não está mais disponível para cancelar. Veja horarios_do_cliente e, se preciso, chame requestHandoff."));
  }
  const label = formatSlotText(target.startTime, now, access.tz);
  const original = intent.kind === "withdraw" && target.rescheduleOfId ? await ctx.db.get(target.rescheduleOfId) : null;
  const originalLabel = original && original.organizationId === args.organizationId ? formatSlotText(original.startTime, now, access.tz) : undefined;
  const changeKind = intent.kind === "cancel" ? ("cancelled" as const) : ("withdrawn" as const);

  // Retry do mesmo ato (o commit da resposta abortou): o cancelamento já feito por esta confirmação devolve o MESMO resultado.
  if (target.status === "cancelled" && target.aiChange?.kind === "cancelled" && target.aiChange.conversationId === args.conversationId && (target.cancelledAt ?? 0) >= intent.at) {
    return outcome(cancelledResult({ kind: intent.kind, label, ...(originalLabel ? { originalLabel } : {}), duplicate: true }), { change: { kind: changeKind, from: target.startTime } });
  }
  if (now >= intent.expiresAt) {
    await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: state, patch: { clearPendingCancel: true }, now });
    return outcome(toolError("confirmacao_vencida", "A confirmação venceu (vale 30 minutos). Se o cliente ainda quer cancelar, chame requestCancel e pergunte de novo. NÃO diga que cancelou."));
  }
  // A pergunta tem de ter SAÍDO e o cliente respondido DEPOIS (mesma prova da oferta): nada de perguntar e cancelar na mesma rodada.
  if (intent.shownAt === undefined || conversation.lastInboundAt === undefined || conversation.lastInboundAt <= intent.shownAt) {
    return outcome(
      toolError(
        "aguarde_resposta_do_cliente",
        "O cliente ainda não respondeu à pergunta de confirmação. Pergunte (com o dia e a hora), espere a resposta e só então, em outra rodada, use confirmCancel. NÃO diga que cancelou."
      )
    );
  }
  const answer = await answerSincePrompt(ctx, args.conversationId, intent.shownAt);
  if (answer.closed) {
    await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: state, patch: { clearPendingCancel: true }, now });
    return outcome(
      toolError(
        "confirmacao_encerrada",
        "Depois da pergunta de confirmação já saiu outra mensagem: a resposta do cliente agora não é mais a essa pergunta e nada foi cancelado. Se ele quer cancelar, chame requestCancel e pergunte de novo. NÃO diga que cancelou."
      )
    );
  }
  const verdict = cancelConfirmAnswer(answer.text, intent.kind);
  if (verdict !== "sim") {
    await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: state, patch: { clearPendingCancel: true }, now });
    return outcome(ANSWER_ERROR[verdict]);
  }
  if (isExpiredProposalRow(target)) {
    // Pedido que venceu pelo prazo sem resposta da equipe: já não segura vaga nem é pedido vivo. Desistir dele = nada a fazer.
    await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: state, patch: { clearPendingCancel: true }, now });
    return outcome(
      toolError(
        "pedido_vencido",
        `O pedido de ${label} já tinha vencido sem resposta da equipe: não está mais valendo e não há nada a retirar. Diga isso ao cliente e, se ele quiser, ofereça consultar outro horário. NÃO diga que cancelou nem que retirou.`
      )
    );
  }
  if (!isActive(target) || target.startTime !== intent.startTime) {
    await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: state, patch: { clearPendingCancel: true }, now });
    return outcome(toolError("horario_mudou", "Esse horário mudou desde a pergunta (foi trocado, cancelado ou aprovado pela equipe). Veja horarios_do_cliente; se o cliente ainda quiser, chame requestCancel de novo. NÃO diga que cancelou."));
  }
  const { activeRows } = await loadContactAgenda(ctx, { organizationId: args.organizationId, contactId: contact._id, now, tz: access.tz });
  const ability = await abilityOf(ctx, access, target, activeRows.some((r) => r._id === target._id) ? activeRows : [...activeRows, target], now);
  // Reconfere no ato: o prazo pode ter passado desde a pergunta; o pedido pode ter sido aprovado (vira cancelar, outra regra).
  if (!ability.cancel.ok || (ability.cancel.kind ?? "cancel") !== intent.kind) {
    await saveConversationState(ctx, { organizationId: args.organizationId, conversationId: args.conversationId, existing: state, patch: { clearPendingCancel: true }, now });
    if (ability.cancel.ok) return outcome(toolError("horario_mudou", "Esse pedido foi decidido pela equipe desde a pergunta. Veja horarios_do_cliente; se o cliente ainda quiser cancelar, chame requestCancel de novo. NÃO diga que cancelou."));
    return await blocked(ctx, access, args.conversationId, "cancelar", ability.cancel.why, { label, ...(ability.cancel.noticeHours !== undefined ? { noticeHours: ability.cancel.noticeHours } : {}) });
  }

  const people = intent.kind === "withdraw" && target.partyKey ? await partySizeOf(ctx, target) : 1;
  // `client`: quem decidiu foi o cliente (a IA só executou, depois da confirmação dele); a porta avalia a política de cancelamento do serviço.
  await cancelAppointmentCore(ctx, {
    appointment: target,
    actor: aiActor(access, args.conversationId),
    byClass: "client",
    reason: intent.kind === "cancel" ? "Cancelado pelo cliente na conversa (confirmado com a IA)" : "Pedido retirado pelo cliente na conversa (confirmado com a IA)",
    now,
  });
  const after = (await ctx.db.get(target._id)) ?? target;
  await notifyAiBooked(ctx, { appointment: after, tz: access.tz, change: { kind: changeKind } });
  // A intenção FICA gravada até a resposta sair (retry idempotente acima); a mensagem seguinte da IA a apaga (janela de um tiro).
  return outcome(cancelledResult({ kind: intent.kind, label, ...(originalLabel ? { originalLabel } : {}), duplicate: false, ...(people > 1 ? { people } : {}) }), {
    change: { kind: changeKind, from: target.startTime },
  });
}
