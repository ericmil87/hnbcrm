/**
 * Agenda v2 (D2) — texto seguro do guard de agenda, conforme a INTENÇÃO (puro).
 *
 * Quando o guard barra a resposta duas vezes, sai um texto fixo e abre-se um repasse. Antes era uma frase só ("Vou confirmar os
 * horários com a equipe"); ela era errada para quem pediu para remarcar, tinha pedido pendente ou queria marcar em grupo, e o
 * repasse não dizia o que o cliente queria. Agora o texto é verdadeiro para o caso e o motivo do repasse traz a intenção (um rótulo;
 * nunca o texto do cliente, nenhum dado pessoal).
 *
 * Os textos só afirmam o que o sistema garante: o repasse É criado logo depois ("já avisei a equipe"), e "pedido registrado" só
 * sai quando há pedido pendente conhecido (agendamento aguardando a equipe, existente ou criado no turno).
 */
import { type ClaimViolation, SCHED_SAFE_TEXT } from "./schedClaimGuard";
import { cancelledPhrase, rescheduledPhrase } from "./schedAttendantTools";
import { asksPedidoStatus, type CustomerIntent, detectCustomerIntent, talksAboutOwnBooking } from "./schedIntent";

export type SafeReply = {
  text: string;
  /** `reason` do repasse (curto, sem dado do cliente). */
  reason: string;
  summary: string;
  /** Rótulo da situação, para log. */
  situation: "remarcar" | "cancelar" | "presenca" | "grupo" | "profissional" | "pedido_pendente" | "verificar" | "situacao" | "sem_horario" | "mudanca_feita" | "opcoes";
  /** `false` = o texto já responde com o estado real e a equipe não precisa ser chamada (padrão: abre repasse). */
  handoff?: boolean;
};

/** O que o SERVIDOR sabe do cliente (rótulos "segunda-feira, 23/11, às 15:00"): o texto seguro de situação só diz isto. */
export type SafeFacts = {
  scheduled: string[];
  pending: string[];
  declined: string[];
  expired: string[];
  cancelled: string[];
  /** Rodada de acertos: pedidos de TROCA aguardando a equipe (`to` = proposto, `from` = original, que continua valendo), por extenso. */
  pendingChanges?: Array<{ to: string; from: string }>;
};

const asLabels = (xs: readonly string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} e ${xs[xs.length - 1]}`);

/**
 * Resposta de SITUAÇÃO montada só com o estado (nunca esconde o que o cliente perguntou): marcado diz o horário, pendente diz que aguarda,
 * pedido de troca diz que a troca aguarda e o original continua valendo, recusado/vencido/cancelado dizem que não foi possível e que dá para
 * consultar outros horários. `null` = nada a dizer.
 */
export function statusReplyText(f: SafeFacts): string | null {
  const parts: string[] = [];
  const changes = (f.pendingChanges ?? []).slice(0, 1);
  const scheduled = f.scheduled.filter((l) => !changes.some((c) => c.from === l));
  const pending = f.pending.filter((l) => !(f.pendingChanges ?? []).some((c) => c.to === l));
  if (scheduled.length > 0) parts.push(`Seu horário está marcado para ${asLabels(scheduled.slice(0, 2))}.`);
  for (const c of changes) parts.push(`Seu pedido de troca para ${c.to} está registrado; seu horário atual de ${c.from} continua valendo até a equipe confirmar.`);
  if (pending.length > 0) parts.push(`Seu pedido para ${asLabels(pending.slice(0, 2))} está registrado e aguarda a confirmação da equipe.`);
  if (parts.length === 0) {
    if (f.declined.length > 0) parts.push(`Não foi possível confirmar o horário de ${asLabels(f.declined.slice(0, 2))}: a equipe não conseguiu aprovar esse pedido. Posso consultar outros horários para você.`);
    else if (f.expired.length > 0) parts.push(`O pedido para ${asLabels(f.expired.slice(0, 2))} venceu sem resposta da equipe e não foi marcado. Posso consultar outros horários para você.`);
    else if (f.cancelled.length > 0) parts.push(`O horário de ${asLabels(f.cancelled.slice(0, 2))} foi cancelado. Se quiser, posso consultar outros horários para você.`);
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

const TEAM_ACTION = "Conferir a agenda e responder o cliente";

/**
 * O cliente fala de um horário que o sistema NÃO tem (premissa falsa) e a IA concordou: o texto diz SÓ o que o servidor sabe ("por este
 * número"; nunca que o horário não existe: contato duplicado ou marcação fora do sistema não são visíveis daqui), abre caminho para ver
 * horários e avisa a equipe.
 */
export const NO_BOOKING_SAFE_TEXT =
  "Não encontrei horário marcado por este número. Já avisei a equipe para conferir e, se quiser, também vejo os horários disponíveis para você.";

export function schedSafeReply(input: {
  kind: ClaimViolation["kind"] | string;
  /** O que o cliente escreveu neste turno (só para detectar a intenção; não vai ao repasse). */
  customerText: string;
  /** Há pedido aguardando a equipe (existente ou registrado neste turno). */
  pendingRequest: boolean;
  /** O contato tem agendamento ativo (existente ou criado no turno). Remarcar, cancelar e presença só fazem sentido com ele. */
  hasUpcoming: boolean;
  /** Estado do cliente conhecido pelo servidor (marcado, pendente, recusado, vencido, cancelado). */
  facts?: SafeFacts;
  /**
   * B3: mudança REAL feita nesta rodada pelas tools de remarcar/cancelar (rótulos por extenso). Vence tudo: o texto seguro diz o que FOI feito,
   * com a frase canônica da tool, e não abre repasse (a equipe já foi avisada pelo aviso da agenda ou pela fila de aprovação).
   */
  change?: { kind: "rescheduled" | "proposed" | "cancelled" | "withdrawn"; fromLabel: string; toLabel?: string; originalLabel?: string };
  /**
   * Rodada de acertos: o servidor SABE que o contato não tem agendamento ativo (`SchedRunContext.noBookingOnFile`). Com o cliente falando do
   * próprio horário, o texto seguro de `time_not_offered` é o da premissa falsa ("não encontrei por este número"), não o genérico.
   */
  noBookingOnFile?: boolean;
  /**
   * Simulação de 11/12 ("Anotei corte pra você e sua filha…" sem reserva, 3 de 11): os horários que o SERVIDOR ofertou e que ainda valem
   * (rótulos por extenso, já formatados; nunca do texto do modelo). Com eles, a afirmação sem reserva vira a reapresentação das opções e o
   * pedido de escolha, sem repasse.
   */
  offerLabels?: string[];
  /**
   * Revisão do #267: o tamanho de grupo para o qual essas ofertas foram CONFERIDAS (≥ 2). Sem ele as opções não saem: oferta de uma pessoa
   * reapresentada a um grupo reservaria uma pessoa só. O texto diz o tamanho.
   */
  offerPeople?: number;
}): SafeReply {
  if (input.change) return changeDoneReply(input.change);
  // Premissa falsa barrada (o guard SÓ devolve `booking_not_on_file` quando o servidor sabe que não há nada): vem antes da intenção, porque
  // "quero remarcar minha sessão de quinta" sem sessão nenhuma não é remarcação nem grupo. Só quando o CLIENTE fala do próprio horário
  // (revisão do PR #217): se a IA afirmou sozinha ("Você está confirmada na lista…"), o texto padrão da intenção.
  if (input.kind === "booking_not_on_file" && talksAboutOwnBooking(input.customerText)) return noBookingReply();
  // Rodada de acertos (simulação de 10/12: 5 de 24 premissas falsas saíram no texto genérico): a IA repetiu a hora do cliente ("Sobre a quarta
  // às 9h: não encontrei…") e o guard barrou por `time_not_offered`. Sem nada no sistema e o cliente falando do PRÓPRIO horário, o texto certo é
  // o da premissa falsa (com repasse, como o da regra 3), não "Vou confirmar os horários com a equipe".
  const ownBooking = talksAboutOwnBooking(input.customerText);
  if (input.kind === "time_not_offered" && input.noBookingOnFile === true && ownBooking) return noBookingReply();
  const detected: CustomerIntent | null = detectCustomerIntent(input.customerText);
  // Sem agendamento não há o que remarcar/cancelar/confirmar: o cliente quer marcar (texto padrão), não "cancelamento fica com a equipe".
  const intent: CustomerIntent | null = !input.hasUpcoming && (detected === "remarcar" || detected === "cancelar" || detected === "presenca") ? "marcar" : detected;
  if (intent === "remarcar") {
    return {
      text: "Remarcar fica com a nossa equipe: já avisei eles e te respondem por aqui.",
      reason: "Cliente quer remarcar um horário (resposta da IA barrada pelo guard)",
      summary: "O cliente pediu para remarcar um horário. A IA tentou responder de um jeito que afirmava a mudança, e enviei um aviso padrão de que a equipe cuida. A equipe precisa remarcar e responder.",
      situation: "remarcar",
    };
  }
  if (intent === "cancelar") {
    return {
      text: "O cancelamento fica com a nossa equipe: já avisei eles e te respondem por aqui.",
      reason: "Cliente quer cancelar um horário (resposta da IA barrada pelo guard)",
      summary: "O cliente pediu para cancelar ou avisou que não vai comparecer. A IA tentou responder de um jeito que afirmava o cancelamento, e enviei um aviso padrão de que a equipe cuida. A equipe precisa tratar o horário e responder.",
      situation: "cancelar",
    };
  }
  if (intent === "presenca") {
    return {
      text: "Recebi a sua mensagem e já avisei a equipe, que confirma por aqui.",
      reason: "Cliente confirmou presença (resposta da IA barrada pelo guard)",
      summary: "O cliente confirmou presença. A IA não registra presença e tentou afirmar que anotou; enviei um aviso padrão. A equipe precisa registrar a confirmação e responder.",
      situation: "presenca",
    };
  }
  // Simulação de 11/12: a IA disse "anotei" com as ofertas na mão. Em vez do repasse (o cliente perdia as opções), o texto repete as opções
  // ainda válidas do estado e pede a escolha. Sem oferta válida, segue o texto da intenção (com repasse). SÓ no grupo: para uma pessoa o
  // texto genérico fica (P2 de `schedulingAiScenarios.test.ts`: ofertas de turno barrado continuam não mostradas).
  const offers = (input.offerLabels ?? []).slice(0, 3);
  const people = input.offerPeople;
  if (input.kind === "claim_without_booking" && offers.length > 0 && people !== undefined && people >= 2 && intent === "grupo") {
    return {
      text: `Ainda não registrei nenhum horário. ${offers.length === 1 ? `O horário que encontrei para ${people} pessoas é` : `Os horários que encontrei para ${people} pessoas são`}: ${offers.length <= 1 ? offers[0] : `${offers.slice(0, -1).join("; ")} ou ${offers[offers.length - 1]}`}. ${offers.length === 1 ? "Posso registrar esse?" : "Qual deles fica melhor?"}`,
      reason: "Cliente escolhendo horário (resposta da IA barrada pelo guard; opções reapresentadas)",
      summary: "A IA afirmou um registro que não existia; enviei as opções que o sistema já tinha ofertado e pedi a escolha. Nenhuma ação é necessária.",
      situation: "opcoes",
      handoff: false,
    };
  }
  if (intent === "grupo") {
    return {
      text: "Para mais de uma pessoa a equipe confirma o horário com você: já avisei eles e te respondem por aqui.",
      reason: "Cliente quer marcar para mais de uma pessoa (resposta da IA barrada pelo guard)",
      summary: "O cliente quer um horário para mais de uma pessoa. A IA tentou afirmar um registro que não existe, e enviei um aviso padrão. A equipe precisa marcar o grupo.",
      situation: "grupo",
    };
  }
  // Rodada de acertos (3 de 6 em "tenho às 10h" com o horário às 14h): CORREÇÃO. O cliente cita o próprio horário com outra hora e a resposta
  // barrada era a correção; o texto seguro diz o horário REAL do sistema ("Seu horário está marcado para …") e não abre repasse (já responde).
  if (input.kind === "time_not_offered" && ownBooking && input.facts) {
    const f = input.facts;
    const text = f.scheduled.length + f.pending.length > 0 ? statusReplyText(f) : null;
    if (text) {
      return {
        text,
        reason: "Cliente citou o próprio horário com outro dia ou hora (resposta da IA barrada pelo guard)",
        summary: "O cliente falou de um horário dele com um dia ou hora diferente do que está no sistema. A resposta da IA foi barrada pelo guard e enviei o horário real. Nenhuma ação é necessária.",
        situation: "situacao",
        handoff: false,
      };
    }
  }
  if (input.kind === "resource_not_offered") {
    return {
      text: "Quem atende a equipe confirma com você: já avisei eles e te respondem por aqui.",
      reason: "Cliente quer um profissional específico (resposta da IA barrada pelo guard)",
      summary: "O cliente pediu um profissional. A IA tentou prometer o horário com ele sem que o sistema confirmasse, e enviei um aviso padrão. A equipe precisa confirmar quem atende.",
      situation: "profissional",
    };
  }
  // "E aí, confirmou?" / "Que dia é o meu horário?": o texto seguro diz a situação REAL (nunca esconde a informação pedida). Vem DEPOIS de remarcar,
  // cancelar, presença, grupo e profissional (a equipe cuida desses) e só dispensa o repasse quando a pergunta era de fato sobre a situação.
  const asked = !!input.facts && asksPedidoStatus(input.customerText);
  if (input.facts && (asked || input.kind === "stale_pending")) {
    const text = statusReplyText(input.facts);
    if (text) {
      return {
        text,
        reason: asked ? "Cliente perguntou da situação do pedido (resposta da IA barrada pelo guard)" : "Resposta da IA dizia que o pedido aguardava, mas a situação já mudou (barrada pelo guard)",
        summary: asked
          ? "O cliente perguntou como ficou o pedido de horário. A resposta da IA foi barrada pelo guard e enviei a situação real que o sistema tem. Nenhuma ação é necessária."
          : "A IA tentou dizer que o pedido ainda aguardava a equipe, mas a situação já tinha mudado. Enviei a situação real; a equipe pode conferir a conversa.",
        situation: "situacao",
        ...(asked ? { handoff: false } : {}),
      };
    }
  }
  if (input.pendingRequest) {
    return {
      text: "Seu pedido já está registrado e aguarda a confirmação da equipe, que te responde por aqui.",
      reason: "Cliente com pedido aguardando a equipe (resposta da IA barrada pelo guard)",
      summary: "O cliente tem um pedido de horário aguardando a equipe. A IA tentou responder de um jeito que afirmava mais do que o sistema registrou, e enviei um aviso padrão. A equipe precisa conferir o pedido e responder.",
      situation: "pedido_pendente",
    };
  }
  return {
    text: SCHED_SAFE_TEXT,
    reason: "Cliente quer marcar horário (resposta da IA barrada pelo guard de agenda)",
    summary: `O cliente quer marcar um horário. A IA tentou afirmar ou citar um horário sem reserva correspondente; enviei um aviso padrão. ${TEAM_ACTION} sobre o horário.`,
    situation: "verificar",
  };
}

function changeDoneReply(c: NonNullable<Parameters<typeof schedSafeReply>[0]["change"]>): SafeReply {
  const text =
    c.kind === "rescheduled" || c.kind === "proposed"
      ? rescheduledPhrase(c.kind === "rescheduled" ? "done" : "proposed", c.fromLabel, c.toLabel ?? c.fromLabel)
      : cancelledPhrase({ kind: c.kind === "cancelled" ? "cancel" : "withdraw", label: c.fromLabel, ...(c.originalLabel ? { originalLabel: c.originalLabel } : {}) });
  return {
    text,
    reason: "Mudança de horário feita pela IA (resposta barrada pelo guard; enviada a frase do sistema)",
    summary: "A IA remarcou, pediu a troca ou cancelou um horário a pedido do cliente; a resposta dela foi barrada pelo guard e enviei a frase do sistema com o que foi feito.",
    situation: "mudanca_feita",
    handoff: false,
  };
}

function noBookingReply(): SafeReply {
  return {
    text: NO_BOOKING_SAFE_TEXT,
    reason: "Cliente fala de um horário que não está no sistema (resposta da IA barrada pelo guard)",
    summary:
      "O cliente disse ou perguntou de um horário marcado, mas não há nenhum agendamento ativo para este número. A IA tentou concordar e enviei um aviso padrão de que não encontrei o horário. A equipe precisa conferir se ele marcou por outro número, em nome de outra pessoa ou fora do sistema, e responder.",
    situation: "sem_horario",
  };
}
