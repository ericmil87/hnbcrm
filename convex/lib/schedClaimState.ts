/**
 * Agenda v2 (D2) — monta o `ClaimState` do `schedClaimGuard` a partir do que o atendente sabe no turno. PURO.
 *
 * Uma só montagem para a produção e o simulador (a regra do guard não pode divergir entre os dois). O que entra além de
 * E/R/O (agendamentos do contato, reserva da rodada, ofertas): se um repasse foi criado, as horas fixas do CONHECIMENTO da
 * org e os nomes dos recursos (para barrar "terça às 14h com o Léo" quando a oferta não nomeou o Léo).
 */
import { asksToHold, type ClaimCatalog, type ClaimState, knownTime, resourceKey } from "./schedClaimGuard";
import type { SchedCurrentOffer, SchedDecided, SchedUpcoming } from "./schedAttendantTools";
import { extractAiTimes } from "./schedTimeText";

/** "10:22" → 622 (o prazo do sinal vem por extenso no contexto). */
const minutesOfLabel = (label: string) => Number(label.slice(0, 2)) * 60 + Number(label.slice(3, 5));

/** Hora do dia (minutos) de cada horário que o CONHECIMENTO cita (turmas, funcionamento). Faixas ("das 8 às 18h") não entram. */
export function knowledgeTimesOf(knowledge: string | null | undefined): number[] {
  if (!knowledge) return [];
  return [...new Set(extractAiTimes(knowledge.slice(0, 30_000)).map((m) => m.timeMin))].slice(0, 200);
}

export type ClaimTurnState = {
  booked: ReadonlyArray<{ startTime: number; status: "pending" | "scheduled" }>;
  offered: ReadonlyArray<number>;
  /** Horários que o servidor NOMEOU nesta rodada de tools (profissional pedido e honrado). */
  named: ReadonlyArray<{ startTime: number; professional: string }>;
  /**
   * B3: mudanças REAIS desta rodada (`SchedToolOutcome.control.change`). Troca feita / cancelamento / desistência tiram o horário antigo dos
   * existentes (o contexto foi lido antes da tool); cancelamento/desistência viram decididos "a pedido do cliente"; pedido de troca não muda nada
   * aqui (o novo pendente já vem em `booked`, o original continua valendo).
   */
  changes?: ReadonlyArray<{ kind: "rescheduled" | "proposed" | "cancelled" | "withdrawn"; from: number; to?: number }>;
};

export function buildClaimState(input: {
  now: number;
  tz: string;
  upcoming: readonly SchedUpcoming[];
  /** Decisões recentes (recusado, vencido, cancelado): horário conhecido que NÃO está marcado. */
  decided?: readonly SchedDecided[];
  offers: readonly SchedCurrentOffer[];
  turn: ClaimTurnState;
  serviceNames: readonly string[];
  guardNames: readonly string[];
  knowledgeTimes: readonly number[];
  handoff: boolean;
  /** O servidor sabe que o contato não tem agendamento ativo (`SchedRunContext.noBookingOnFile`): liga a regra da premissa falsa. */
  noBookingOnFile?: boolean;
  /** B3: tools de remarcar/cancelar ligadas nesta run (`SchedRunContext.tools.change`): liga os afrouxamentos do guard que vieram com elas. */
  changeTools?: boolean;
  /** Bloco 3: confirmação de presença por resposta ao lembrete ligada (`SchedRunContext.presenceConfirm`): liga a regra de presença com o carimbo. */
  presenceConfirm?: boolean;
  /**
   * Rodada de acertos: o que o CLIENTE escreveu neste turno (`customerTail`). Só as HORAS dele entram no estado (`customerEcho`): a IA repetir
   * a hora do cliente para negar/corrigir não é horário inventado. Com `catalog`, também se ele pediu para reservar/separar
   * (`customerAsksHold`). Ausente/vazio = sem eco.
   */
  customerText?: string;
  /** Módulo Catálogo ligado (`CatalogTurn.claimContext`): falar de item não é marcar horário. Ausente = o guard de sempre. */
  catalog?: ClaimCatalog;
}): ClaimState {
  const { tz } = input;
  // Nome ligado a um horário: o das ofertas vigentes e o das desta rodada (a reserva herda o nome da oferta).
  const namedAt = new Map<number, string[]>();
  const addNamed = (startTime: number, professional: string | undefined) => {
    if (!professional) return;
    const list = namedAt.get(startTime) ?? [];
    list.push(resourceKey(professional));
    namedAt.set(startTime, list);
  };
  for (const o of input.offers) addNamed(o.startTime, o.professional);
  for (const n of input.turn.named) addNamed(n.startTime, n.professional);
  const withNames = (startTime: number) => {
    const resources = namedAt.get(startTime);
    return { ...knownTime(startTime, tz), ...(resources ? { resources } : {}) };
  };
  const turnChanges = input.turn.changes ?? [];
  const goneNow = new Set(turnChanges.filter((c) => c.kind !== "proposed").map((c) => c.from));
  const cancelledNow = turnChanges.filter((c) => c.kind === "cancelled" || c.kind === "withdrawn");
  const rescheduled = [
    ...turnChanges.filter((c) => c.kind === "rescheduled" && c.to !== undefined).map((c) => ({ from: knownTime(c.from, tz), to: knownTime(c.to!, tz) })),
    // troca feita PELA IA em rodada anterior (72 h): o novo traz o início do antigo
    ...input.upcoming.filter((u) => u.rescheduledFrom !== undefined && !goneNow.has(u.startTime)).map((u) => ({ from: knownTime(u.rescheduledFrom!, tz), to: knownTime(u.startTime, tz) })),
  ];
  const decided = [
    ...(input.decided ?? []).map((d) => ({ ...knownTime(d.startTime, tz), kind: d.kind, ...(d.byClient ? { byClient: true } : {}) })),
    ...cancelledNow.map((c) => ({ ...knownTime(c.from, tz), kind: "cancelled" as const, byClient: true })),
  ];
  const thisTurn = {
    ...(cancelledNow.length > 0 ? { cancelled: true } : {}),
    ...(turnChanges.some((c) => c.kind === "rescheduled") ? { rescheduled: true } : {}),
  };
  // Rodada de acertos: PEDIDOS de troca pendentes da IA nesta conversa (desta rodada e os que o contexto leu, `proposedFrom`). Só com as tools
  // ligadas (desligadas, o servidor nem cria proposta e o contexto não preenche `proposedFrom`): lastro de frase de pedido, nunca de troca feita.
  const proposed =
    input.changeTools === true
      ? [
          ...turnChanges.filter((c) => c.kind === "proposed" && c.to !== undefined).map((c) => ({ from: knownTime(c.from, tz), to: knownTime(c.to!, tz) })),
          ...input.upcoming
            .filter((u) => u.status === "pending_approval" && u.proposedFrom !== undefined && !goneNow.has(u.startTime) && !goneNow.has(u.proposedFrom))
            .map((u) => ({ from: knownTime(u.proposedFrom!, tz), to: knownTime(u.startTime, tz) })),
        ]
      : [];
  const customerEcho = input.customerText ? extractAiTimes(input.customerText.slice(0, 800)).map((m) => ({ timeMin: m.timeMin, ...(m.day ? { day: m.day } : {}) })) : [];
  return {
    now: input.now,
    tz,
    existing: input.upcoming.filter((u) => !goneNow.has(u.startTime)).map((u) => ({
      ...knownTime(u.startTime, tz),
      ...(u.resourceNames && u.resourceNames.length > 0 ? { resources: u.resourceNames.map(resourceKey) } : {}),
      status: u.status === "pending_approval" ? ("pending" as const) : ("scheduled" as const),
      ...(u.deposit ? { holdDue: minutesOfLabel(u.deposit.due) } : {}),
    })),
    booked: input.turn.booked.map((b) => ({ ...withNames(b.startTime), status: b.status })),
    offered: [...input.offers.map((o) => o.startTime), ...input.turn.offered].map(withNames),
    serviceNames: [...input.serviceNames],
    resourceNames: [...input.guardNames],
    ...(decided.length > 0 ? { decided } : {}),
    ...(rescheduled.length > 0 || Object.keys(thisTurn).length > 0 || proposed.length > 0
      ? {
          changes: {
            ...(rescheduled.length > 0 ? { rescheduled } : {}),
            ...(Object.keys(thisTurn).length > 0 ? { thisTurn } : {}),
            ...(proposed.length > 0 ? { proposed } : {}),
          },
        }
      : {}),
    ...(customerEcho.length > 0 ? { customerEcho } : {}),
    ...(input.handoff ? { handoff: true } : {}),
    ...(input.catalog ? { catalog: input.catalog, ...(asksToHold(input.customerText ?? "") ? { customerAsksHold: true } : {}) } : {}),
    ...(input.knowledgeTimes.length > 0 ? { knowledgeTimes: [...input.knowledgeTimes] } : {}),
    ...(input.noBookingOnFile === true ? { noBookingOnFile: true } : {}),
    ...(input.changeTools === true ? { changeTools: true } : {}),
    // Lastro de "presença confirmada" = SÓ o carimbo (`status: confirmed`); horário cancelado/remarcado nesta rodada sai.
    ...(input.presenceConfirm === true
      ? { presence: { confirmed: input.upcoming.filter((u) => u.status === "confirmed" && !goneNow.has(u.startTime)).map((u) => knownTime(u.startTime, tz)) } }
      : {}),
  };
}
