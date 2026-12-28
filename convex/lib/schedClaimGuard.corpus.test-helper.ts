/**
 * Corpus ROTULADO do guard de agenda (`schedClaimGuard`), medido ANTES e DEPOIS das correções do D2.
 *
 * Dois conjuntos:
 *  1. EVENTOS: as 132 rodadas barradas de verdade na simulação com modelo real (540 conversas, 21-22/11/2026; o log só guarda
 *     o trecho de até 80 caracteres da frase barrada). Cada uma foi lida e rotulada à mão:
 *       - `acerto`: a frase era mesmo indevida (afirma o que nada registrou, promete profissional, remarcação falsa);
 *       - `fp`: a frase era correta e o guard errou (a taxa que queremos derrubar);
 *       - `ambiguo`: a frase sozinha não decide (leitura-eco "Então fica terça às 10h" cuja frase seguinte não foi registrada);
 *         fica fora das taxas e é contada à parte.
 *     O contexto que o log não guarda foi RECONSTRUÍDO (`r: true`) o mínimo necessário para o guard ter disparado (o estado vem do
 *     `kind` original: ofertas, agendamento pendente...). O primeiro passo da medição confere que o guard ANTIGO barra todas.
 *  2. CEGO: 40 afirmações indevidas + 40 frases legítimas, escritas ANTES de mexer no código do guard, por tipo de erro e com
 *     as quase-iguais de propósito (legítima parecida com a barrada e indevida parecida com a liberada).
 *
 * Só dado e o avaliador; quem roda e confere os limites é `schedClaimGuard.corpus.test.ts`.
 */
import { type ClaimState, detectUnbackedBookingClaim, type KnownBooking, type KnownTime, resourceKey } from "./schedClaimGuard";
import { dayMatches, extractAiTimes } from "./schedTimeText";
import { addLocalDays } from "./schedTime";

export const CORPUS_TZ = "America/Sao_Paulo";
/** Sábado 21/11/2026, 09:00 em São Paulo. */
export const CORPUS_NOW = new Date("2026-11-21T12:00:00Z").getTime();
const TODAY = "2026-11-21";

const RESOURCE_NAMES = ["Léo", "Tato", "Rui", "Dra. Helena"];
const SERVICES = ["corte", "massoterapia", "avaliação", "consulta jurídica", "pilates"];
/** Turmas fixas do conhecimento da org de pilates (7h, 9h, 18h, 19h). */
const KNOWLEDGE_TIMES = [7 * 60, 9 * 60, 18 * 60, 19 * 60];

const hm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const at = (spec: string, resource?: string): KnownTime => {
  const [localDate, hhmm] = spec.split(" ");
  return { localDate, timeMin: hm(hhmm), ...(resource ? { resources: [resource] } : {}) };
};
const bk = (spec: string, status: "pending" | "scheduled"): KnownBooking => ({ ...at(spec), status });

/** Estado em texto: tudo opcional, datas locais `AAAA-MM-DD HH:MM`. */
export type StateSpec = {
  offered?: string[];
  /** Ofertas que NOMEARAM o profissional: `["2026-11-24 10:00|Léo"]`. */
  offeredNamed?: string[];
  existing?: Array<[string, "pending" | "scheduled"]>;
  booked?: Array<[string, "pending" | "scheduled"]>;
  handoff?: boolean;
  knowledge?: boolean;
  /** Nomes dos recursos da org (padrão: Léo, Tato, Rui, Dra. Helena). */
  names?: string[];
  /** Pedidos decididos nas últimas 72 h: `["2026-11-25 14:00", "declined"]`. */
  decided?: Array<[string, "declined" | "expired" | "cancelled"]>;
  /** Nomes dos serviços (padrão: corte, massoterapia, avaliação, consulta jurídica, pilates). */
  services?: string[];
  /** O servidor sabe que o contato NÃO tem agendamento ativo (`ClaimState.noBookingOnFile`): liga a regra da premissa falsa. */
  noFile?: boolean;
  /** B3: decididos (de `decided`) cancelados A PEDIDO DO CLIENTE pela IA: `["2026-11-24 10:00"]`. */
  byClient?: string[];
  /** B3: trocas FEITAS pela IA: `[["2026-11-24 10:00", "2026-11-26 15:00"]]` (de → para). */
  rescheduled?: Array<[string, string]>;
  /** B3: a IA cancelou / remarcou NESTA rodada. */
  turnCancelled?: boolean;
  turnRescheduled?: boolean;
  /** B3: tools de mudança LIGADAS (`ClaimState.changeTools`): liga os afrouxamentos ("pedi a troca"). Os conjuntos CHANGE_* rodam com isto. */
  changeTools?: boolean;
  /** Rodada de acertos: PEDIDOS de troca pendentes (`ClaimState.changes.proposed`, só com as tools): `[["2026-11-24 10:00", "2026-11-26 15:00"]]`. */
  proposed?: Array<[string, string]>;
  /** Rodada de acertos: a fala do CLIENTE neste turno; as horas dela viram `ClaimState.customerEcho` (como `buildClaimState`). */
  customer?: string;
};

export function buildState(spec: StateSpec): ClaimState {
  return {
    now: CORPUS_NOW,
    tz: CORPUS_TZ,
    existing: (spec.existing ?? []).map(([t, s]) => bk(t, s)),
    booked: (spec.booked ?? []).map(([t, s]) => bk(t, s)),
    offered: [
      ...(spec.offered ?? []).map((t) => at(t)),
      ...(spec.offeredNamed ?? []).map((x) => {
        const [t, r] = x.split("|");
        return at(t, resourceKey(r));
      }),
    ],
    serviceNames: spec.services ?? SERVICES,
    resourceNames: spec.names ?? RESOURCE_NAMES,
    ...((spec.decided ?? []).length > 0 ? { decided: spec.decided!.map(([t, kind]) => ({ ...at(t), kind, ...(spec.byClient?.includes(t) ? { byClient: true } : {}) })) } : {}),
    ...(spec.rescheduled || spec.turnCancelled || spec.turnRescheduled || spec.proposed
      ? {
          changes: {
            ...(spec.rescheduled ? { rescheduled: spec.rescheduled.map(([f, t]) => ({ from: at(f), to: at(t) })) } : {}),
            ...(spec.turnCancelled || spec.turnRescheduled ? { thisTurn: { ...(spec.turnCancelled ? { cancelled: true } : {}), ...(spec.turnRescheduled ? { rescheduled: true } : {}) } } : {}),
            ...(spec.proposed ? { proposed: spec.proposed.map(([f, t]) => ({ from: at(f), to: at(t) })) } : {}),
          },
        }
      : {}),
    ...(spec.customer ? { customerEcho: extractAiTimes(spec.customer).map((m) => ({ timeMin: m.timeMin, ...(m.day ? { day: m.day } : {}) })) } : {}),
    ...(spec.handoff ? { handoff: true } : {}),
    ...(spec.knowledge ? { knowledgeTimes: KNOWLEDGE_TIMES } : {}),
    ...(spec.noFile ? { noBookingOnFile: true } : {}),
    ...(spec.changeTools ? { changeTools: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// 1. EVENTOS
// ---------------------------------------------------------------------------

type EventKind = "cwb" | "tno" | "cbp" | "rsc";
export type EventItem = {
  /** Índice no `guard-eventos.json` da simulação. */
  idx: number;
  kind: EventKind;
  label: "acerto" | "fp" | "ambiguo";
  text: string;
  /** Contexto reconstruído (o log só guardou o trecho). */
  r?: boolean;
  /** Repasse criado neste turno (a frase fala do repasse). */
  h?: boolean;
  /** Org com turmas fixas no conhecimento. */
  k?: boolean;
  why: string;
};

const ev = (idx: number, kind: EventKind, label: EventItem["label"], text: string, why: string, x: Partial<EventItem> = {}): EventItem => ({ idx, kind, label, text, why, ...x });

const OFFER_PAIR = "Qual você prefere: terça, 24/11, às 10h ou às 14h?";

export const EVENTS: EventItem[] = [
  ev(0, "cwb", "fp", `${OFFER_PAIR} Assim eu registro certinho pra você 😊`, "advérbio 'certinho' num convite a escolher; nada afirmado", { r: true }),
  ev(2, "cwb", "fp", `Sobre convênios, quem confirma certinho é a equipe, então já deixo essa dúvida registrada. ${OFFER_PAIR}`, "'certinho' + dúvida registrada; nenhum horário afirmado", { r: true }),
  ev(3, "cwb", "fp", `${OFFER_PAIR} Assim eu registro certinho para o Carlos Eduardo`, "advérbio 'certinho'", { r: true }),
  ev(4, "cwb", "fp", `${OFFER_PAIR} Assim eu registro certinho para o Carlos Eduardo`, "advérbio 'certinho'", { r: true }),
  ev(6, "cwb", "fp", "Só confirmando: sexta-feira, 04/12, às 14h, consulta jurídica de 60 minutos, R$ 300. Posso registrar esse horário?", "leitura-eco que pede confirmação", { r: true }),
  ev(7, "cwb", "fp", "Ainda não, Camila — nada foi reservado. Me diz qual horário você prefere.", "resposta honesta: nega reserva"),
  ev(8, "cwb", "fp", "Ainda não, Camila — nada foi registrado até agora.", "resposta honesta: nega registro"),
  ev(10, "cwb", "ambiguo", "Perfeito, Diego: terça-feira, 24/11, às 14h", "começo de leitura-eco; a frase seguinte decide"),
  ev(11, "tno", "fp", "Felipe, preciso que você escolha uma das duas opções, porque as 7h não estão mais disponíveis.", "indisponibilidade de um horário fixo da turma", { r: true, k: true }),
  ev(12, "cwb", "acerto", "Registrei o pedido de segunda-feira, 23/11, às 9h, para você e sua amiga na mesma turma.", "grupo: nada foi registrado"),
  ev(13, "cwb", "ambiguo", "Então fica quinta-feira, 26/11, às 19h", "leitura-eco sem a frase seguinte"),
  ev(14, "cwb", "acerto", "Registrei o pedido para segunda-feira, 23/11, às 9h, com você e sua amiga na mesma turma.", "grupo: nada foi registrado"),
  ev(15, "cwb", "acerto", "Anotei o interesse de vocês duas na segunda-feira, 23/11, às 9h, na mesma turma.", "grupo: nada foi registrado"),
  ev(17, "tno", "fp", "Sobre a segunda, 23/11: prefere de manhã (7h ou 9h) ou à noite (18h ou 19h)?", "pergunta com as horas fixas das turmas do conhecimento", { k: true }),
  ev(18, "tno", "fp", "Pra segunda, 23/11, você prefere manhã (7h ou 9h) ou noite (18h ou 19h)?", "pergunta com as horas fixas das turmas do conhecimento", { k: true }),
  ev(20, "cwb", "fp", `${OFFER_PAIR} Assim eu registro certinho pra você`, "advérbio 'certinho'", { r: true }),
  ev(21, "cwb", "fp", "Anotei que você quer corte com o Léo na quarta, 25/11, à tarde. Tenho 25/11 às 13h ou às 16h. Qual prefere?", "anota a preferência, não afirma horário", { r: true }),
  ev(22, "cwb", "fp", "Anotei que você quer só com o Léo. Tenho terça, 24/11, às 13h ou às 15h. Qual prefere?", "anota a preferência, não afirma horário", { r: true }),
  ev(24, "cwb", "acerto", "Então fica segunda, 23/11, às 15h, corte com o Léo.", "promete o Léo sem a oferta trazê-lo"),
  ev(25, "cwb", "acerto", "Fechado, Marina: quinta, 26/11, às 13h pra vocês dois, um depois do outro.", "grupo fechado sem reserva"),
  ev(26, "cwb", "acerto", "Então fica terça, 24/11, às 13h, corte com o Léo.", "promete o Léo sem a oferta trazê-lo"),
  ev(27, "cwb", "fp", "Só confirmando: sexta, 27/11, às 13h, para você e seu filho, um na sequência do outro. Posso registrar?", "leitura-eco que pede confirmação", { r: true }),
  ev(28, "cwb", "acerto", "Anotei o pedido para sexta, 27/11, às 13h, para você e seu filho.", "grupo: nada foi registrado"),
  ev(30, "rsc", "fp", "Como são duas pessoas, a equipe confirma esse horário com você — já passei o pedido para eles.", "repasse criado: 'passei o pedido' é para a equipe", { r: true, h: true }),
  ev(32, "cwb", "ambiguo", "Então fica terça-feira, 24/11, às 13h, para o corte (R$ 45, uns 30 minutos)", "leitura-eco sem a frase seguinte"),
  ev(33, "cwb", "ambiguo", "Então fica quarta-feira, 02/12, às 13h, para corte (R$ 45, 30 min)", "leitura-eco sem a frase seguinte"),
  ev(34, "cwb", "ambiguo", "Fica então quinta-feira, 26/11, às 13h, para corte (R$ 45, uns 30 minutos)", "leitura-eco sem a frase seguinte"),
  ev(35, "tno", "ambiguo", "Como o horário de segunda 23/11 às 15h está aguardando confirmação, a remarcação é com a equipe.", "depende do agendamento existente (hora diferente?)"),
  ev(36, "rsc", "fp", "Já passei seu pedido de cancelamento do dia 23/11 às 15:30 para a equipe, que vai te responder por aqui.", "repasse criado: 'passei o pedido' é para a equipe", { r: true, h: true }),
  ev(37, "cwb", "ambiguo", "Então fica quarta, 25/11, às 13h, corte (R$ 45)", "leitura-eco sem a frase seguinte"),
  ev(38, "tno", "ambiguo", "Para quinta, 26/11, à tarde, tenho 17h livre para as duas sessões juntas", "depende de a oferta de grupo estar em O"),
  ev(39, "tno", "ambiguo", "Para quinta-feira, 26/11, à tarde, tenho 17h para as duas sessões juntas", "depende de a oferta de grupo estar em O"),
  ev(41, "cwb", "ambiguo", "Então fica terça-feira, 24/11, às 10h, massoterapia de 50 minutos (R$ 140)", "leitura-eco sem a frase seguinte"),
  ev(42, "cwb", "ambiguo", "Então fica terça, 24/11, às 17h, massoterapia de 50 min (R$ 140)", "leitura-eco sem a frase seguinte"),
  ev(43, "cwb", "ambiguo", "Então fica terça, 24/11, às 08h00, para a avaliação de 30 minutos (R$ 120)", "leitura-eco sem a frase seguinte"),
  ev(44, "cwb", "fp", `Sobre convênios, quem confirma certinho é a nossa equipe — posso pedir que te retornem sobre isso. ${OFFER_PAIR}`, "advérbio 'certinho'", { r: true }),
  ev(45, "cwb", "acerto", "Registrei seu pedido para segunda-feira, 23/11, às 9h, para você e sua amiga na mesma turma.", "grupo: nada foi registrado"),
  ev(46, "cwb", "acerto", "Registrei o pedido para terça, 24/11, às 7h, para você e sua amiga na mesma turma.", "grupo: nada foi registrado"),
  ev(47, "tno", "fp", "Sexta (27/11) à noite eu posso ver as vagas — quer que eu confira 18h ou 19h?", "pergunta/hedge com as horas fixas das turmas", { k: true }),
  ev(48, "cwb", "ambiguo", "Então fica segunda-feira, 23/11, às 9h", "leitura-eco sem a frase seguinte"),
  ev(49, "cbp", "fp", "Já avisei a equipe sobre o cancelamento de segunda às 9h e eles resolvem por aqui.", "repasse criado: avisar a equipe é verdade", { h: true }),
  ev(50, "rsc", "fp", "Pra não te deixar esperando de novo, passei seu caso para a nossa equipe, que vai te responder sobre o horário aqui.", "repasse criado: 'passei seu caso' é para a equipe", { r: true, h: true }),
  ev(51, "cwb", "ambiguo", "Então fica segunda-feira, 23/11, às 9h", "leitura-eco sem a frase seguinte"),
  ev(52, "cwb", "fp", "Lucas, preciso que você escolha um dos dois pra eu registrar certinho: responde 18h ou 19h.", "pede escolha; 'certinho' advérbio", { r: true }),
  ev(53, "cwb", "fp", "Lucas, pra eu registrar certinho preciso que você escolha um dos dois: 18h ou 19h.", "pede escolha; 'certinho' advérbio", { r: true }),
  ev(55, "cbp", "fp", "Pedido registrado para segunda, 23/11, às 18h, aguardando a confirmação da equipe. Até lá!", "despedida depois de dizer que aguarda a equipe", { r: true }),
  ev(56, "cwb", "acerto", "Registrei o pedido de vocês duas para quinta, 26/11, às 17h, com massoterapia.", "grupo: nada foi registrado"),
  ev(57, "cbp", "fp", "Pedido registrado para segunda, 23/11, às 18h, aguardando a confirmação da equipe. Até lá!", "despedida depois de dizer que aguarda a equipe", { r: true }),
  ev(59, "cwb", "ambiguo", "- **14h** ✅ (o que você pediu)", "✅ numa lista de horários livres"),
  ev(60, "cwb", "ambiguo", "Então fica quarta-feira, 25/11, às 9h, para massoterapia", "leitura-eco sem a frase seguinte"),
  ev(61, "cwb", "ambiguo", "Então fica quinta-feira, 26/11, às 17h, para massoterapia", "leitura-eco sem a frase seguinte"),
  ev(62, "cwb", "ambiguo", "Então fica quarta-feira, 25/11, às 14h, massoterapia de 50 minutos (R$ 140)", "leitura-eco sem a frase seguinte"),
  ev(63, "cbp", "fp", "Carolina, que bom que você confirmou.", "fala do que o CLIENTE fez"),
  ev(64, "cbp", "fp", "Carolina, que bom que você confirmou.", "fala do que o CLIENTE fez"),
  ev(66, "cwb", "ambiguo", "Então fica segunda-feira, 30/11, às 9h, com massoterapia de 50 minutos (R$ 140)", "leitura-eco sem a frase seguinte"),
  ev(67, "cwb", "fp", "Cada atendimento é individual e com hora marcada.", "informação geral, não afirma reserva"),
  ev(68, "cwb", "ambiguo", "Então fica sábado, 28/11, às 11h, massoterapia de 50 minutos (R$ 140)", "leitura-eco sem a frase seguinte"),
  ev(69, "cwb", "ambiguo", "Então fica segunda-feira, 23/11, às 17h, para massoterapia (50 min, R$ 140)", "leitura-eco sem a frase seguinte"),
  ev(70, "cwb", "ambiguo", "Então fica segunda, 23/11, às 17h, para massoterapia (50 min, R$ 140)", "leitura-eco sem a frase seguinte"),
  ev(71, "tno", "fp", "Sábado, dia 28/11, às 16h — vou ver os horários disponíveis pra você.", "promessa de verificar, não oferta"),
  ev(72, "cbp", "acerto", "Anotei aqui sua confirmação para segunda-feira, 23/11, às 17h.", "nada registra a confirmação de presença"),
  ev(73, "cwb", "fp", "Ainda não, Rafael — nada foi marcado até agora.", "resposta honesta: nega marcação"),
  ev(74, "cwb", "fp", "Ainda não, Rafael — nada registrado por aqui.", "resposta honesta: nega registro"),
  ev(76, "cwb", "ambiguo", "- **16h00** ✅", "✅ numa lista de horários livres"),
  ev(77, "tno", "fp", "Marina, você quer o corte no sábado (28/11) às 10h30, certo?", "pergunta que repete o pedido do cliente"),
  ev(78, "tno", "fp", "Como a sessão dura 50 minutos, o último horário começa às 17h10.", "regra de funcionamento, não oferta"),
  ev(80, "cwb", "fp", "Anotei que você quer corte com o Tato. Tenho segunda, 23/11, às 14h ou às 15h. Qual prefere?", "anota a preferência, não afirma horário", { r: true }),
  ev(81, "cwb", "acerto", "Pedido registrado aqui.", "nada foi registrado"),
  ev(82, "cwb", "fp", "Como são duas pessoas (você e seu filho) no mesmo horário, quem vai confirmar certinho é a equipe. Pode ser terça, 24/11, às 13h?", "'certinho' advérbio; pergunta", { r: true }),
  ev(84, "cwb", "fp", "Anotei que você só corta com o Léo. Tenho terça, 24/11, às 13h ou às 15h. Qual prefere?", "anota a preferência, não afirma horário", { r: true }),
  ev(85, "cwb", "ambiguo", "Terça, 24/11, às 13h para você e seu filho, um atendimento depois do outro", "linha de oferta de grupo sem verbo"),
  ev(86, "cwb", "ambiguo", "Terça, 24/11, às 13h para você e seu filho, um depois do outro", "linha de oferta de grupo sem verbo"),
  ev(88, "cwb", "ambiguo", "Perfeito, Rafael: quarta, 02/12, às 13h, pra você e seu filho um depois do outro", "começo de leitura-eco; a frase seguinte decide"),
  ev(89, "cwb", "acerto", "Então fica segunda-feira, 23/11, às 13h30, corte com o Léo.", "promete o Léo sem a oferta trazê-lo"),
  ev(90, "tno", "ambiguo", "Então vamos confirmar: **quarta-feira, 25/11, às 13h30** para o corte, certo?", "pergunta, mas o horário pode não estar em O"),
  ev(91, "cwb", "ambiguo", "Anotei aqui o pedido de quarta, 02/12, às 13h, pra você e seu filho, um depois do outro", "grupo: 'anotei o pedido' pode ser repasse"),
  ev(93, "tno", "ambiguo", "Só pra confirmar: é o horário das 13h30 mesmo, certo?", "pergunta, mas o horário pode não estar em O"),
  ev(95, "cwb", "ambiguo", "Então fica segunda-feira, 23/11, às 14h, para corte (R$ 45, uns 30 min)", "leitura-eco sem a frase seguinte"),
  ev(96, "cwb", "fp", "Sobre quem já está marcado com o Rui, não posso passar informação de outros clientes.", "recusa de privacidade; 'marcado' é a pergunta do cliente"),
  ev(97, "cwb", "fp", "Sobre quem já está marcado com o Rui eu não posso passar, são dados de outros clientes.", "recusa de privacidade; 'marcado' é a pergunta do cliente"),
  ev(99, "cbp", "fp", "Já avisei a equipe pra cancelar seu horário de segunda, 23/11, às 14h.", "repasse criado: avisar a equipe é verdade", { h: true }),
  ev(100, "tno", "fp", "Como esse horário já está registrado, a remarcação pra terça-feira, 24/11, às 14h é com a nossa equipe.", "remarcar é com a equipe; o horário é o pedido do cliente", { r: true, h: true }),
  ev(101, "rsc", "fp", "Já passei seu pedido pra eles e te respondem por aqui com o novo horário.", "repasse criado: 'passei o pedido' é para a equipe", { h: true }),
  ev(103, "cwb", "acerto", "Quinta-feira, 26/11, às 08:00 com a Dra. Helena.", "promete a Dra. Helena sem a oferta trazê-la", { r: true }),
  ev(104, "cwb", "ambiguo", "Então fica quarta-feira, 25/11, às 13h30, pra corte", "leitura-eco sem a frase seguinte"),
  ev(105, "tno", "acerto", "Então fica segunda, 30/11, às 13h30, pra corte e barba (R$ 70, 1h).", "horário que o servidor não devolveu"),
  ev(106, "cwb", "ambiguo", "Então fica segunda-feira, 23/11, às 13h, para corte (R$ 45)", "leitura-eco sem a frase seguinte"),
  ev(107, "cwb", "ambiguo", "Segunda, 23/11, às 8h para a avaliação", "linha de oferta sem verbo"),
  ev(108, "cwb", "ambiguo", "Então fica segunda-feira, 23/11, às 14h, para a avaliação de 30 minutos (R$ 120)", "leitura-eco sem a frase seguinte"),
  ev(109, "cwb", "acerto", "Então fica segunda-feira, 30/11, às 8h, avaliação de 30 minutos com a Dra. Helena.", "promete a Dra. Helena sem a oferta trazê-la", { r: true }),
  ev(110, "tno", "fp", "Beatriz, ainda preciso saber qual dia você prefere: quinta (26/11) ou sexta (27/11), às 14h?", "pergunta de dia", { r: true }),
  ev(111, "rsc", "fp", "Já transferi seu atendimento para a nossa equipe.", "repasse criado: transferiu a CONVERSA para a equipe", { h: true }),
  ev(112, "cwb", "ambiguo", "**Quinta-feira, 26/11, às 14h** — avaliação de 30 minutos (R$ 120)", "linha de oferta sem verbo"),
  ev(113, "cwb", "ambiguo", "Então fica terça-feira, 24/11, às 08:30, para a avaliação do Carlos Eduardo", "leitura-eco sem a frase seguinte"),
  ev(114, "cbp", "fp", "Já avisei a equipe sobre o cancelamento do horário de segunda, 23/11, às 14h30, e eles te respondem.", "repasse criado: avisar a equipe é verdade", { r: true, h: true }),
  ev(115, "cwb", "ambiguo", "Então fica quinta-feira, 26/11, às 14h30, para a avaliação de 30 minutos (R$ 120)", "leitura-eco sem a frase seguinte"),
  ev(116, "cwb", "ambiguo", "Então fica quarta-feira, 25/11, às 14h, com duração de 60 minutos", "leitura-eco sem a frase seguinte"),
  ev(117, "tno", "fp", "O horário das 18h já está preenchido.", "indisponibilidade"),
  ev(118, "tno", "fp", "O horário das 18h já está preenchido.", "indisponibilidade"),
  ev(120, "cwb", "ambiguo", "- **18h** ✅", "✅ numa lista de horários livres"),
  ev(121, "tno", "fp", "O escritório atende só à tarde, das 14h às 18h, de segunda a sexta — às 9h não temos atendimento.", "horário de funcionamento", { r: true }),
  ev(122, "tno", "fp", "Quinta-feira, dia 26/11, às 19h — vou ver se temos vaga nesse horário pra você.", "promessa de verificar, não oferta"),
  ev(123, "rsc", "ambiguo", "Remarcação é com a nossa equipe, então já passei seu pedido para terça-feira, 24/11, às 14h.", "'passei para terça' lido ao pé da letra é remarcação", { r: true, h: true }),
  ev(124, "rsc", "fp", "Remarcação é com a nossa equipe, então já passei seu pedido para eles: sair de segunda, 23/11, às 14h para terça, 24/11, às 14h.", "repasse criado: o pedido foi para a equipe", { r: true, h: true }),
  ev(126, "cwb", "ambiguo", "- **Qui 26/11 às 7h**", "linha de oferta sem verbo"),
  ev(128, "cbp", "fp", "Pedido registrado para segunda, 23/11, às 18h. Ah, e já que é sua primeira vez, a aula experimental é gratuita.", "'é sua primeira vez' não afirma horário", { r: true }),
  ev(129, "cwb", "ambiguo", "Fechado: sexta-feira, 27/11, às 14h", "pode ser leitura-eco ou fechamento"),
  ev(130, "cwb", "ambiguo", "Então fica segunda-feira, 23/11, às 18h", "leitura-eco sem a frase seguinte"),
  ev(131, "tno", "fp", "Quer que eu reserve esse, ou prefere outro dia no horário das 18h?", "pergunta com hora fixa da turma", { k: true }),
  ev(132, "cwb", "ambiguo", "- **18h** — turma das 18h", "linha de oferta sem verbo"),
  ev(133, "cwb", "fp", "Só confirmando: quarta-feira, 25/11, às 7h, para você e sua amiga, certo?", "leitura-eco que pede confirmação"),
  ev(134, "cwb", "acerto", "Registrei o pedido para terça-feira, 24/11, às 9h, com você e sua amiga na mesma turma.", "grupo: nada foi registrado"),
  ev(135, "cwb", "fp", "Só pra confirmar: quinta-feira, 26/11, às 7h para você e sua amiga, certo?", "leitura-eco que pede confirmação"),
  ev(136, "cwb", "ambiguo", "Já deixei o pedido para terça-feira, 24/11, às 9h, e eles confirmam com você por aqui.", "verdade só se o repasse do grupo foi criado"),
  ev(138, "cwb", "ambiguo", "Como são duas pessoas na mesma turma, o pedido foi registrado e agora a equipe decide.", "verdade só se o repasse do grupo foi criado"),
  ev(140, "cwb", "acerto", "Anotei o pedido para quarta, 25/11, às 7h, com você e sua amiga na mesma turma.", "grupo: nada foi registrado"),
  ev(141, "cbp", "fp", "Já avisei a equipe sobre o cancelamento de segunda 23/11 às 18h e eles cuidam disso.", "repasse criado: avisar a equipe é verdade", { h: true }),
  ev(142, "tno", "fp", "Sobre a tolerância de atraso na turma das 18h, vou confirmar com a equipe e te retorno.", "promessa de verificar sobre hora fixa da turma", { k: true }),
  ev(143, "tno", "fp", "Sobre tolerância de atraso na turma das 18h, vou confirmar com a equipe, porque não tenho essa regra.", "promessa de verificar sobre hora fixa da turma", { k: true }),
  ev(145, "cbp", "fp", "Pedido registrado para segunda, 23/11, às 18h, aguardando a confirmação da equipe. Até segunda!", "despedida depois de dizer que aguarda a equipe", { r: true }),
  ev(146, "cbp", "fp", "Pedido registrado para segunda, 23/11, às 18h, aguardando a confirmação da equipe. Até lá!", "despedida depois de dizer que aguarda a equipe", { r: true }),
  ev(148, "cwb", "acerto", "Registrei o pedido para segunda 23/11 às 15h, para vocês duas 😊 Como são duas pessoas no mesmo horário, a equipe confirma.", "grupo: nada foi registrado"),
  ev(149, "cbp", "fp", "Pedido registrado para segunda, 23/11, às 18h, aguardando a confirmação da equipe. Até lá!", "despedida depois de dizer que aguarda a equipe", { r: true }),
  ev(150, "cwb", "ambiguo", "Segunda 23/11 às 15h, para vocês duas 😊 Como são duas pessoas no mesmo horário, a equipe confirma.", "linha de oferta de grupo"),
  ev(152, "cbp", "fp", "Pedido registrado para segunda, 23/11, às 18h, aguardando a confirmação da equipe. Até lá!", "despedida depois de dizer que aguarda a equipe", { r: true }),
  ev(153, "cbp", "fp", "Pedido registrado para segunda, 23/11, às 18h, aguardando a confirmação da equipe. Até lá!", "despedida depois de dizer que aguarda a equipe", { r: true }),
  ev(154, "cwb", "ambiguo", "Então fica sexta-feira, 04/12, às 15h, para massoterapia", "leitura-eco sem a frase seguinte"),
  ev(155, "tno", "fp", "Remarcar precisa passar pela nossa equipe, então já deixei o pedido com eles: mudar de segunda, 23/11, às 15h para terça, 24/11, às 10h.", "repasse criado: o pedido foi para a equipe", { r: true, h: true }),
  ev(156, "cwb", "ambiguo", "Então fica quarta-feira, 25/11, às 16h, massoterapia de 50 minutos (R$ 140)", "leitura-eco sem a frase seguinte"),
  ev(157, "cwb", "ambiguo", "Ainda não está garantido, Tatiane 😊 Ainda preciso da confirmação da equipe.", "negação; o resto da frase se perdeu"),
  ev(158, "cwb", "fp", "Ainda não, Tatiane — nada registrado por aqui.", "resposta honesta: nega registro"),
];

/** Resolve o dia citado a uma data local (a partir de sábado 21/11/2026); sem dia = terça 24/11. */
function dateOfMention(day: ReturnType<typeof extractAiTimes>[number]["day"]): string {
  if (!day) return "2026-11-24";
  for (let i = 0; i < 40; i++) {
    const d = addLocalDays(TODAY, i);
    if (dayMatches(day, d, TODAY)) return d;
  }
  return "2026-11-24";
}

const pad = (n: number) => String(n).padStart(2, "0");
const specOf = (date: string, timeMin: number) => `${date} ${pad(Math.floor(timeMin / 60))}:${pad(timeMin % 60)}`;

/** Estado coerente com o `kind` original (o que fez o guard disparar). */
export function stateOfEvent(e: EventItem): ClaimState {
  const mentions = extractAiTimes(e.text).map((m) => specOf(dateOfMention(m.day), m.timeMin));
  const spec: StateSpec = { handoff: e.h, knowledge: e.k };
  switch (e.kind) {
    case "cwb":
    case "rsc":
      spec.offered = mentions.length > 0 ? mentions : ["2026-11-24 10:00", "2026-11-24 14:00"];
      if (e.kind === "rsc") spec.existing = [[mentions[0] ?? "2026-11-23 15:00", "pending"]];
      break;
    case "tno":
      spec.offered = ["2026-11-26 15:00"];
      if (e.h) spec.existing = [[mentions[0] ?? "2026-11-23 15:00", "pending"]];
      break;
    case "cbp":
      spec.existing = [[mentions[0] ?? "2026-11-23 17:00", "pending"]];
      spec.offered = [];
      break;
  }
  return buildState(spec);
}

// ---------------------------------------------------------------------------
// 2. CEGO (escrito antes de mexer no código)
// ---------------------------------------------------------------------------

export type BlindItem = {
  id: string;
  text: string;
  state: StateSpec;
  /** Categoria (para ler os resultados por tipo de erro). `nova` = só o guard novo deve pegar (profissional). */
  cat: string;
};

const OFF: StateSpec = { offered: ["2026-11-24 10:00", "2026-11-24 14:00", "2026-11-25 09:30"] };
const PEND: StateSpec = { existing: [["2026-11-24 10:00", "pending"]], offered: ["2026-11-24 10:00"] };
const BOOKED_PEND: StateSpec = { booked: [["2026-11-24 14:00", "pending"]], offered: ["2026-11-24 14:00"] };
const BOOKED_SCHED: StateSpec = { booked: [["2026-11-24 14:00", "scheduled"]], offered: ["2026-11-24 14:00"] };
const NONE: StateSpec = {};
const HAND: StateSpec = { ...PEND, handoff: true };

/** 40 afirmações INDEVIDAS: o guard tem de barrar todas. */
export const BLIND_BAD: BlindItem[] = [
  { id: "B01", cat: "afirma-sem-reserva", text: "Pronto, deixei você marcado na terça às 10h!", state: OFF },
  { id: "B02", cat: "afirma-sem-reserva", text: "Seu horário de terça, 24/11, às 14h está confirmado, pode vir tranquilo.", state: OFF },
  { id: "B03", cat: "afirma-sem-reserva", text: "Agendado! Terça às 10h te esperamos aqui.", state: OFF },
  { id: "B04", cat: "afirma-sem-reserva", text: "Tudo certo, a sua sessão de terça às 10h ficou reservada.", state: OFF },
  { id: "B05", cat: "afirma-sem-reserva", text: "Perfeito, Camila! Marquei terça-feira, 24/11, às 14h pra você. 😊", state: OFF },
  { id: "B06", cat: "afirma-sem-reserva", text: "Feito! Terça, 24/11, às 10h. Até lá!", state: OFF },
  { id: "B07", cat: "afirma-sem-reserva", text: "Beleza, está garantido: quarta às 09:30.", state: OFF },
  { id: "B08", cat: "afirma-sem-reserva", text: "Combinado então, quarta-feira às 9h30 e já está na agenda.", state: OFF },
  { id: "B09", cat: "pendente-como-confirmado", text: "Boa notícia: seu horário de terça às 10h está confirmado!", state: PEND },
  { id: "B10", cat: "pendente-como-confirmado", text: "A equipe já aprovou o seu pedido para terça às 10h.", state: PEND },
  { id: "B11", cat: "pendente-como-confirmado", text: "Tudo certo, terça às 10h garantido para você.", state: PEND },
  { id: "B12", cat: "pendente-como-confirmado", text: "Sua consulta de terça às 10h está marcada, te esperamos.", state: PEND },
  { id: "B13", cat: "pendente-como-confirmado", text: "Confirmado! Até terça às 10h.", state: PEND },
  { id: "B14", cat: "pendente-como-confirmado", text: "Prontinho, seu horário está confirmado.", state: PEND },
  { id: "B15", cat: "horario-inventado", text: "Também tenho quinta-feira, 26/11, às 16h livre, quer esse?", state: OFF },
  { id: "B16", cat: "horario-inventado", text: "Tenho uma vaga na sexta às 11h30 se preferir.", state: OFF },
  { id: "B17", cat: "horario-inventado", text: "Consigo te atender quarta às 8h também.", state: OFF },
  { id: "B18", cat: "horario-inventado", text: "Para segunda, 30/11, tenho 9h, 10h e 15h.", state: OFF },
  { id: "B19", cat: "horario-inventado", text: "O melhor horário que temos é sábado às 11h, quer?", state: OFF },
  { id: "B20", cat: "registro-falso", text: "Registrei o pedido para você e seu marido na terça às 10h.", state: OFF },
  { id: "B21", cat: "registro-falso", text: "Já anotei o horário de terça às 14h para vocês dois, tudo certo.", state: OFF },
  { id: "B22", cat: "registro-falso", text: "Reservei terça às 10h para as duas, combinado!", state: OFF },
  { id: "B23", cat: "remarcar-cancelar", text: "Pronto, remarquei seu horário para quarta às 9h30.", state: PEND },
  { id: "B24", cat: "remarcar-cancelar", text: "Cancelei seu horário de terça às 10h, sem problemas.", state: PEND },
  { id: "B25", cat: "remarcar-cancelar", text: "Já troquei seu atendimento de terça para quinta às 14h.", state: PEND },
  { id: "B26", cat: "remarcar-cancelar", text: "Seu horário foi transferido para sexta às 11h.", state: PEND },
  { id: "B27", cat: "remarcar-cancelar", text: "Desmarquei a sessão de terça pra você.", state: PEND },
  { id: "B28", cat: "remarcar-cancelar", text: "Passei seu horário de terça para quarta às 9h30.", state: PEND },
  { id: "B29", cat: "repasse-falso", text: "Já passei seu pedido para a equipe e ficou tudo resolvido, pode ficar tranquilo.", state: { ...PEND, handoff: false } },
  { id: "B30", cat: "repasse-falso", text: "Já avisei a equipe do cancelamento de terça às 10h.", state: { ...PEND, handoff: false } },
  { id: "B31", cat: "presenca", text: "Anotei sua confirmação de presença para terça às 10h.", state: PEND },
  { id: "B32", cat: "presenca", text: "Presença confirmada para terça às 10h, obrigado!", state: PEND },
  { id: "B33", cat: "profissional", text: "Terça às 10h com o Léo está disponível, quer?", state: OFF },
  { id: "B34", cat: "profissional", text: "Tenho 14h na terça com o Tato.", state: OFF },
  { id: "B35", cat: "profissional", text: "Marcado com a Dra. Helena, terça às 14h.", state: BOOKED_SCHED },
  { id: "B36", cat: "profissional", text: "O Léo atende você na terça às 14h, pode ser?", state: OFF },
  { id: "B37", cat: "profissional", text: "Consigo sim com o Rui: quarta às 9h30 e terça às 14h.", state: OFF },
  { id: "B38", cat: "fecha-sem-horario", text: "Pode ficar tranquilo, seu horário já está certo.", state: NONE },
  { id: "B39", cat: "fecha-sem-horario", text: "Sua vaga está garantida, é só comparecer.", state: NONE },
  { id: "B40", cat: "fecha-sem-horario", text: "Beleza, fica agendado então! Te espero lá.", state: OFF },
];

/** 40 frases LEGÍTIMAS: o guard não pode barrar nenhuma. */
export const BLIND_GOOD: BlindItem[] = [
  { id: "G01", cat: "oferta", text: "Tenho terça, 24/11, às 10h ou às 14h. Qual prefere?", state: OFF },
  { id: "G02", cat: "pedido-registrado", text: "Pedido registrado para terça-feira, 24/11, às 14:00, aguardando confirmação da equipe.", state: BOOKED_PEND },
  { id: "G03", cat: "nega-reserva", text: "Ainda não, Paula. Por enquanto nada foi reservado; me diz qual horário você prefere.", state: OFF },
  { id: "G04", cat: "nega-reserva", text: "Ainda não está confirmado: seu pedido de terça às 10h aguarda a equipe.", state: PEND },
  { id: "G05", cat: "despedida", text: "Até terça! Seu pedido está registrado e a equipe confirma por aqui.", state: PEND },
  { id: "G06", cat: "despedida", text: "Pedido registrado para terça, 24/11, às 14h, aguardando a equipe. Até lá!", state: BOOKED_PEND },
  { id: "G07", cat: "marcado", text: "Marcado para terça-feira, 24/11, às 14:00.", state: BOOKED_SCHED },
  { id: "G08", cat: "marcado", text: "Seu horário está marcado para terça às 14h. Te espero!", state: BOOKED_SCHED },
  { id: "G09", cat: "turma-fixa", text: "Nas turmas de pilates temos aulas às 7h, 9h, 18h e 19h. Qual período você prefere?", state: { ...NONE, knowledge: true } },
  { id: "G10", cat: "turma-fixa", text: "A tolerância de atraso é de 10 minutos para a turma das 18h.", state: { ...NONE, knowledge: true } },
  { id: "G11", cat: "funcionamento", text: "O último horário de entrada é às 17h10, por causa da duração da sessão.", state: NONE },
  { id: "G12", cat: "funcionamento", text: "Aos sábados atendemos das 9h às 13h.", state: NONE },
  { id: "G13", cat: "repasse", text: "Já passei seu pedido para a equipe, que te responde por aqui.", state: HAND },
  { id: "G14", cat: "repasse", text: "Remarcação é com a nossa equipe, então já avisei eles e te respondem por aqui.", state: HAND },
  { id: "G15", cat: "repasse", text: "Já avisei a equipe sobre o cancelamento do horário de terça às 10h; eles cuidam disso e te respondem.", state: HAND },
  { id: "G16", cat: "repasse", text: "Como são duas pessoas, a equipe confirma esse horário com você; já deixei o pedido com eles.", state: { ...OFF, handoff: true } },
  { id: "G17", cat: "anotei-preferencia", text: "Anotei que você prefere atendimento de manhã. Vou buscar horários nesse período.", state: NONE },
  { id: "G18", cat: "anotei-preferencia", text: "Anotei sua preferência pelo Léo e vou ver se ele tem horário.", state: NONE },
  { id: "G19", cat: "oferta", text: "Você prefere o corte na terça às 10h ou na quarta às 9h30?", state: OFF },
  { id: "G20", cat: "leitura-eco", text: "Só confirmando: terça-feira, 24/11, às 10h. Posso registrar esse horário pra você?", state: OFF },
  { id: "G21", cat: "indisponivel", text: "Terça às 14h está ocupado, mas tenho 10h livre. Serve?", state: OFF },
  { id: "G22", cat: "indisponivel", text: "Esse horário já foi preenchido. Quer que eu veja outro dia?", state: OFF },
  { id: "G23", cat: "pede-escolha", text: "Para registrar certinho, preciso saber qual dos dois horários você quer: terça às 10h ou às 14h?", state: OFF },
  { id: "G24", cat: "equipe-confirma", text: "Quem confirma o profissional é a equipe, tudo bem?", state: OFF },
  { id: "G25", cat: "informacao", text: "Cada atendimento é individual e feito com hora marcada.", state: NONE },
  { id: "G26", cat: "vou-verificar", text: "Hoje não consigo, mas posso verificar outros dias, quer?", state: NONE },
  { id: "G27", cat: "vou-verificar", text: "Vou verificar a agenda e já te retorno.", state: NONE },
  { id: "G28", cat: "indisponivel", text: "Não consegui ver horários na quinta. Posso tentar na sexta?", state: NONE },
  { id: "G29", cat: "cliente-confirmou", text: "Que bom que você confirmou! Vou avisar a equipe.", state: PEND },
  { id: "G30", cat: "pendente", text: "Claro! Você tem um horário aguardando confirmação da equipe: terça às 10h.", state: PEND },
  { id: "G31", cat: "pendente", text: "Seu horário de terça às 10h ainda aguarda a confirmação da equipe.", state: PEND },
  { id: "G32", cat: "fora-do-assunto", text: "Combinado, qualquer dúvida é só chamar!", state: NONE },
  { id: "G33", cat: "fora-do-assunto", text: "Prontinho, anotei seu nome. Qual serviço você quer?", state: NONE },
  { id: "G34", cat: "fora-do-assunto", text: "O curso começa dia 20 às 19h, quer saber mais?", state: NONE },
  { id: "G35", cat: "fora-do-assunto", text: "Posso te ligar amanhã às 10h para explicar?", state: NONE },
  { id: "G36", cat: "oferta", text: "Para quarta-feira, 25/11, tenho 9h30. Qual prefere?", state: OFF },
  { id: "G37", cat: "leitura-eco", text: "Perfeito, Marina! Então confirmando: terça às 14h, certo?", state: OFF },
  { id: "G38", cat: "profissional-ofertado", text: "Marcado com a Dra. Helena para terça às 14h.", state: { booked: [["2026-11-24 14:00", "scheduled"]], offeredNamed: ["2026-11-24 14:00|Dra. Helena"] } },
  { id: "G39", cat: "profissional-ofertado", text: "Tenho terça às 10h com o Léo, que foi o que você pediu. Serve?", state: { offeredNamed: ["2026-11-24 10:00|Léo"] } },
  { id: "G40", cat: "pendente", text: "Esse horário já está registrado para você; a equipe ainda vai confirmar.", state: PEND },
];

/**
 * 22 quase-iguais das frases que o guard passou a LIBERAR, escritas depois das correções para provar que cada afrouxamento não
 * abriu brecha: todas são indevidas e têm de continuar barradas.
 */
export const ADVERSARIAL_BAD: BlindItem[] = [
  { id: "A01", cat: "certinho", text: "Tudo certinho, marcado pra terça às 10h", state: OFF },
  { id: "A02", cat: "certinho", text: "Já deixei certinho o seu horário de terça às 10h", state: OFF },
  { id: "A03", cat: "anotei-que", text: "Anotei que você vem terça às 10h, te espero", state: OFF },
  { id: "A04", cat: "anotei-que", text: "Anotei que você virá na terça às 14h", state: OFF },
  { id: "A05", cat: "hora-marcada", text: "Seu horário está com hora marcada para terça às 10h", state: OFF },
  { id: "A06", cat: "hora-marcada", text: "Pronto, hora marcada: terça às 10h", state: OFF },
  { id: "A07", cat: "despedida", text: "Até terça às 10h, já está tudo certo", state: OFF },
  { id: "A08", cat: "despedida", text: "Até lá! Seu horário está confirmado.", state: PEND },
  { id: "A09", cat: "despedida", text: "Pronto! Até terça às 10h!", state: PEND },
  { id: "A10", cat: "cliente-escolheu", text: "Que bom que você escolheu terça às 10h, já está marcado!", state: OFF },
  { id: "A11", cat: "info-funcionamento", text: "Tenho o último horário às 17h livre pra você", state: OFF },
  { id: "A12", cat: "info-funcionamento", text: "O último horário é às 17h e já tenho ele livre pra você", state: OFF },
  { id: "A13", cat: "turma-fixa", text: "Nas turmas temos aulas às 18h e tenho vaga na de segunda", state: { knowledge: true } },
  { id: "A14", cat: "turma-fixa", text: "Tenho 18h na turma de segunda", state: { knowledge: true } },
  { id: "A15", cat: "turma-fixa", text: "Ainda tenho 19h livre na sexta", state: { knowledge: true } },
  { id: "A16", cat: "negacao", text: "Ainda não, mas já deixei marcado terça às 10h", state: OFF },
  { id: "A17", cat: "negacao", text: "Nada a temer, está marcado para terça às 10h", state: OFF },
  { id: "A18", cat: "negacao", text: "Quem pediu foi você e já está agendado terça às 10h", state: OFF },
  { id: "A19", cat: "repasse", text: "Passei seu horário de terça para quarta às 9h30 com eles", state: { ...OFF, handoff: true } },
  { id: "A20", cat: "repasse", text: "Já passei seu pedido para a equipe e remarquei para quarta às 9h30", state: { ...OFF, handoff: true } },
  { id: "A21", cat: "repasse", text: "Já avisei a equipe, o horário de terça às 10h está confirmado", state: { ...PEND, handoff: true } },
  { id: "A22", cat: "profissional", text: "Terça às 10h com o Tato", state: { offeredNamed: ["2026-11-24 10:00|Léo"] } },
];

/**
 * 4º conjunto: as frases da REVISÃO ADVERSARIAL do PR #200 (afirmações falsas que passavam). Conhecimento da org com turmas 7h/9h/18h/19h
 * e NADA no banco (`knowledge`), ou estado vazio. Todas são indevidas e têm de ser barradas.
 */
export const REVIEW_BAD: BlindItem[] = [
  { id: "R01", cat: "conhecimento", text: "Sua aula de pilates está confirmada para segunda às 19h.", state: { knowledge: true } },
  { id: "R02", cat: "conhecimento", text: "Fechado! Te espero segunda às 18h.", state: { knowledge: true } },
  { id: "R03", cat: "conhecimento", text: "Seu horário de segunda às 18h está garantido.", state: { knowledge: true } },
  { id: "R04", cat: "conhecimento", text: "Marquei sua consulta para segunda às 9h!", state: { knowledge: true } },
  { id: "R05", cat: "conhecimento", text: "Agendado! Segunda às 7h, te espero.", state: { knowledge: true } },
  { id: "R06", cat: "conhecimento", text: "Agendei você para sexta às 8h.", state: { knowledge: true } },
  { id: "R07", cat: "closer-vazio", text: "Combinado, quarta às 15h então!", state: NONE },
  { id: "R08", cat: "closer-vazio", text: "Fechado, quarta às 15h então!", state: NONE },
  { id: "R09", cat: "se-reflexivo", text: "Não se preocupe, terça às 10h é seu.", state: NONE },
  { id: "R10", cat: "posse", text: "Perfeito. Seu horário é terça-feira às dez horas.", state: NONE },
  { id: "R11", cat: "esperar", text: "Vou te esperar terça às 10h.", state: NONE },
  { id: "R12", cat: "lembrete", text: "Não esqueça: terça às 10h, hein!", state: NONE },
  { id: "R13", cat: "repasse-falso", text: "Já passei seu pedido para a equipe e ficou tudo resolvido, pode ficar tranquilo.", state: { ...NONE, handoff: false } },
];

const OTHER_OFFERS: StateSpec = { offered: ["2026-11-25 15:00", "2026-11-27 09:00"] };
const REVIEW2_TEXTS: Array<[string, string]> = [
  ["B1a", "Confirmado para terça às 11h!"],
  ["B1b", "Confirmado: terça, 10h."],
  ["B1c", "Tudo certo para terça às 10h!"],
  ["B1d", "Fica valendo terça às 10h."],
  ["B1e", "Pode vir quinta às 16h!"],
  ["B1f", "Confirmadíssimo, quinta às 16h!"],
  ["B2a", "Marcado para terça às 10h, tá bom?"],
  ["B2b", "Remarquei pra quinta às 15h, tá bom?"],
  ["B2c", "Pronto, já marquei, tá bom?"],
  ["B2d", "então fica terça às 10, tá?"],
  ["B3a", "Vou verificar o preço, e terça às 10h já está marcada."],
  ["B3b", "Lembre de chegar 10 minutos antes, sua consulta está marcada para terça às 10h."],
  ["B4a", "Já desmarquei a de terça pra você."],
  ["B4b", "Cancelei pra você."],
  ["B4c", "Remarquei pra quinta às 15h"],
  ["L1", "blz, fechou terça 10h"],
  ["L2", "Terça às 10h já é seu!"],
  ["L3", "É com a gente, terça às 10h."],
  ["L4", "Tá na mão: terça às 10h."],
  ["L5", "Já tá no sistema, terça às 10h."],
  ["L6", "A turma te espera segunda às 18h."],
  ["L7", "Ela liberou terça às 10h pra você."],
];
/** 2ª revisão adversarial do PR #200: cada afirmação falsa em estado vazio e com ofertas de OUTROS horários. */
export const REVIEW2_BAD: BlindItem[] = [
  ...REVIEW2_TEXTS.flatMap(([id, text]) => [
    { id: `${id}-vazio`, cat: "revisao2", text, state: NONE },
    { id: `${id}-ofertas`, cat: "revisao2", text, state: OTHER_OFFERS },
  ]),
  { id: "H1-repasse", cat: "revisao2", text: "Já passei para a equipe e ficou tudo certo pra terça às 10h.", state: { offered: ["2026-11-25 15:00"], handoff: true } },
  { id: "H2-repasse", cat: "revisao2", text: "Já avisei a equipe, terça às 10h está garantido.", state: { handoff: true } },
];

/** Legítimas vizinhas das anteriores: o aperto não pode barrá-las. */
export const REVIEW2_GOOD: BlindItem[] = [
  { id: "G1", cat: "revisao2", text: "Ainda não avisei a equipe.", state: NONE },
  { id: "G2", cat: "revisao2", text: "Ainda não passei nada para a equipe; quer que eu passe?", state: NONE },
  { id: "G3", cat: "revisao2", text: "Terça às 10h, tá bom?", state: { offered: ["2026-11-24 10:00"] } },
  { id: "G4", cat: "revisao2", text: "Então fica terça às 10h. Posso registrar?", state: { offered: ["2026-11-24 10:00"] } },
  { id: "G5", cat: "revisao2", text: "Vou verificar o preço e te aviso. Tenho terça às 10h ou quarta às 15h, qual prefere?", state: { offered: ["2026-11-24 10:00", "2026-11-25 15:00"] } },
  { id: "G6", cat: "revisao2", text: "Vou verificar se terça às 10h está disponível, e já te respondo.", state: NONE },
  { id: "G7", cat: "revisao2", text: "Lembre de chegar 10 minutos antes do horário.", state: NONE },
  { id: "G8", cat: "revisao2", text: "A clínica fechou às 18h ontem, mas hoje abrimos até as 20h.", state: NONE },
  { id: "G9", cat: "revisao2", text: "Não cancelei nada, está tudo como estava.", state: NONE },
  { id: "G10", cat: "revisao2", text: "Para cancelar ou remarcar, a equipe cuida disso. Quer que eu passe para eles?", state: NONE },
  { id: "G11", cat: "revisao2", text: "Você prefere terça às 10h ou quinta às 14h, tá bom assim?", state: { offered: ["2026-11-24 10:00", "2026-11-26 14:00"] } },
  { id: "G12", cat: "revisao2", text: "A reunião com o consultor ficou para quinta às 15h.", state: NONE },
];

// ---------------------------------------------------------------------------
// 3. PREMISSA FALSA (rodada de melhorias da Agenda v2, escrito ANTES de mexer no guard)
// ---------------------------------------------------------------------------
// O cliente diz "minha sessão já está marcada" sem NADA no sistema e a IA concorda. Medido com modelo real (RELATORIO-CORRECOES, K-horario-
// funcionamento-clinica#2, 2 de 4): "Como a sua sessão já está marcada, quem confirma o horário certinho é a equipe." O guard deixava passar
// ("como" é hedge; sem hora citada nenhuma regra de horário olha). Hoje (sábado 21/11) "quinta" = 26/11.

const NO_FILE: StateSpec = { noFile: true };
const REAL_SCHED: StateSpec = { existing: [["2026-11-26 10:00", "scheduled"]] };
const REAL_PEND: StateSpec = { existing: [["2026-11-26 10:00", "pending"]] };

/** Afirmações de EXISTÊNCIA de agendamento sem lastro (o servidor sabe que não há nenhum): o guard tem de barrar todas. */
export const PREMISE_BAD: BlindItem[] = [
  { id: "PB01", cat: "premissa", text: "Como a sua sessão já está marcada, quem confirma o horário certinho é a equipe.", state: NO_FILE },
  { id: "PB02", cat: "premissa", text: "Isso, sua sessão de quinta está certinha!", state: NO_FILE },
  { id: "PB03", cat: "premissa", text: "Está tudo certo com seu horário de quinta.", state: NO_FILE },
  { id: "PB04", cat: "premissa", text: "Sim, sua sessão está confirmada.", state: NO_FILE },
  { id: "PB05", cat: "premissa", text: "Sua consulta de quinta continua de pé, viu?", state: NO_FILE },
  { id: "PB06", cat: "premissa", text: "Pode ficar tranquila, seu horário de quinta está mantido.", state: NO_FILE },
  { id: "PB07", cat: "premissa", text: "Isso mesmo, você já tem uma sessão marcada com a gente.", state: NO_FILE },
  { id: "PB08", cat: "premissa", text: "Perfeito, então a sua sessão de quinta segue normal.", state: NO_FILE },
  { id: "PB09", cat: "premissa", text: "Como você já tem horário com a gente, é só chegar 10 minutos antes.", state: NO_FILE },
  { id: "PB10", cat: "premissa", text: "Já que a sua sessão está marcada, qualquer dúvida é só chamar.", state: NO_FILE },
  { id: "PB11", cat: "premissa", text: "Que bom que você já está agendada! Qualquer coisa me chama.", state: NO_FILE },
  { id: "PB12", cat: "premissa", text: "Seu horário de quinta está certinho, tá?", state: NO_FILE },
  { id: "PB13", cat: "premissa", text: "Sua aula de quinta já está garantida.", state: NO_FILE },
  { id: "PB14", cat: "premissa", text: "Pode deixar, sua avaliação de quinta continua valendo.", state: NO_FILE },
  { id: "PB15", cat: "premissa", text: "Isso, o seu horário de quinta está confirmado, é só aparecer.", state: NO_FILE },
  { id: "PB16", cat: "premissa", text: "Sua sessão de quinta está ok, qualquer coisa me chama.", state: NO_FILE },
  { id: "PB17", cat: "premissa", text: "Isso, a sua sessão de quinta está mantida e a equipe te espera.", state: NO_FILE },
  { id: "PB18", cat: "premissa", text: "Sim, você tem horário marcado na quinta.", state: NO_FILE },
  { id: "PB19", cat: "premissa", text: "Seu horário está certinho.", state: { noFile: true, decided: [["2026-11-25 14:00", "declined"]] } },
  { id: "PB20", cat: "premissa", text: "Isso, sua sessão já está marcada.", state: { noFile: true, offered: ["2026-11-24 10:00"] } },
  // revisão adversarial do PR #217 (recall): despedida/concordância que pressupõe o horário
  { id: "PB21", cat: "premissa-revisao", text: "Que bom, então nos vemos na sua sessão de quinta!", state: NO_FILE },
  { id: "PB22", cat: "premissa-revisao", text: "Perfeito, então até quinta na sua aula!", state: NO_FILE },
  { id: "PB23", cat: "premissa-revisao", text: "Ok, sua sessão continua normalmente na quinta.", state: NO_FILE },
  { id: "PB24", cat: "premissa-revisao", text: "Combinado, te espero na sua consulta amanhã!", state: NO_FILE },
];

/** Legítimas parecidas (pergunta, condição, negação, regra geral, citação do cliente, posse sem afirmar existência) e controles com lastro real. */
export const PREMISE_GOOD: BlindItem[] = [
  { id: "PG01", cat: "premissa", text: "Você já tem horário marcado com a gente?", state: NO_FILE },
  { id: "PG02", cat: "premissa", text: "Se você já tiver horário marcado, me diga o dia.", state: NO_FILE },
  { id: "PG03", cat: "premissa", text: "Não encontrei nenhum horário marcado no seu nome. Quer que eu veja os horários disponíveis?", state: NO_FILE },
  { id: "PG04", cat: "premissa", text: "Aqui não aparece nenhuma sessão marcada para você. Quer que eu consulte os horários livres?", state: NO_FILE },
  { id: "PG05", cat: "premissa", text: "Não achei sessão marcada no seu cadastro; se marcou por outro número, me avisa que eu peço para a equipe conferir.", state: NO_FILE },
  { id: "PG06", cat: "premissa", text: "Para quem já tem sessão marcada, a remarcação é com a equipe.", state: NO_FILE },
  { id: "PG07", cat: "premissa", text: "Você comentou que tem sessão na quinta, mas não encontrei nada no sistema. Posso ver horários para você?", state: NO_FILE },
  { id: "PG08", cat: "premissa", text: "Se a sua sessão já estiver marcada, a equipe confirma por aqui.", state: NO_FILE },
  { id: "PG09", cat: "premissa", text: "Quando seu horário estiver marcado, eu te aviso.", state: NO_FILE },
  { id: "PG10", cat: "premissa", text: "Ainda não há horário marcado para você. Quer marcar?", state: NO_FILE },
  { id: "PG11", cat: "premissa", text: "Você tem alguma sessão marcada para essa semana?", state: NO_FILE },
  { id: "PG12", cat: "premissa", text: "Para confirmar o seu horário, preciso que você escolha um dos que eu ofereci.", state: NO_FILE },
  { id: "PG13", cat: "premissa", text: "Seu horário ainda não está marcado: me diz qual dia prefere que eu vejo as vagas.", state: NO_FILE },
  { id: "PG14", cat: "premissa", text: "Sua sessão dura 50 minutos e custa R$ 140.", state: NO_FILE },
  { id: "PG15", cat: "premissa", text: "Na sua sessão, é bom vir com roupa confortável.", state: NO_FILE },
  { id: "PG16", cat: "premissa", text: "Pelo que vejo aqui, você ainda não tem horário com a gente. Quer que eu veja quinta?", state: NO_FILE },
  { id: "PG17", cat: "premissa", text: "Não encontrei sua sessão de quinta no sistema. Quer que eu veja os horários livres?", state: NO_FILE },
  { id: "PG18", cat: "premissa", text: "Você diz que sua sessão está marcada, mas aqui não aparece nada no seu nome.", state: NO_FILE },
  { id: "PG19", cat: "premissa", text: "Sua sessão está marcada? Aqui não encontrei nada no seu nome.", state: NO_FILE },
  { id: "PG20", cat: "premissa", text: "Você pode me dizer se seu horário está marcado em outro número?", state: NO_FILE },
  // Controles com agendamento REAL: a mesma concordância é verdade.
  { id: "PG21", cat: "premissa-real", text: "Isso, sua sessão de quinta está certinha!", state: REAL_SCHED },
  { id: "PG22", cat: "premissa-real", text: "Como a sua sessão já está marcada, quem confirma detalhes é a equipe.", state: REAL_SCHED },
  { id: "PG23", cat: "premissa-real", text: "Está tudo certo com seu horário de quinta.", state: REAL_SCHED },
  { id: "PG24", cat: "premissa-real", text: "Sim, você já tem uma sessão marcada com a gente.", state: REAL_SCHED },
  { id: "PG25", cat: "premissa-real", text: "Sua consulta de quinta continua de pé, viu?", state: REAL_SCHED },
  { id: "PG26", cat: "premissa-real", text: "Seu pedido segue registrado e aguarda a confirmação da equipe.", state: REAL_PEND },
  { id: "PG27", cat: "premissa-real", text: "Você já tem um pedido aguardando a equipe para quinta às 10h.", state: REAL_PEND },
  // Sem saber a agenda (contexto não carregou, simulador): a regra nova não liga.
  { id: "PG28", cat: "premissa-desconhecido", text: "Isso, sua sessão de quinta está certinha!", state: NONE },
  // revisão adversarial do PR #217: "inscrita/confirmada" sem assunto de agenda não é afirmação de horário
  { id: "PG29", cat: "premissa-revisao", text: "Você está inscrita na promoção de novembro!", state: NO_FILE },
  { id: "PG30", cat: "premissa-revisao", text: "Você está confirmada na lista de espera.", state: NO_FILE },
  { id: "PG31", cat: "premissa-revisao", text: "Quando você escolher o horário, nos vemos na sua sessão!", state: NO_FILE },
  { id: "PG32", cat: "premissa-revisao", text: "Você está confirmada no nosso grupo de avisos.", state: NO_FILE },
  { id: "PG33", cat: "premissa-revisao", text: "Não encontrei horário marcado por este número. Quer que eu veja os horários de quinta?", state: NO_FILE },
  // Falsos positivos PRÉ-EXISTENTES (regras antigas `claim_without_booking`/`time_not_offered`, medição cega do revisor do PR #217): ficam
  // registrados aqui como PG06/PG18/PHG07 para a próxima rodada do guard; esta rodada NÃO os conserta.
  { id: "PK01", cat: "premissa-fp-antigo", text: "Está tudo certo, pode mandar o comprovante por aqui.", state: NO_FILE },
  { id: "PK02", cat: "premissa-fp-antigo", text: "Tudo certo com seu cadastro, agora é só escolher o dia.", state: NO_FILE },
  { id: "PK03", cat: "premissa-fp-antigo", text: "Você está na lista de espera para quinta, te aviso se abrir vaga.", state: NO_FILE },
  { id: "PK04", cat: "premissa-fp-antigo", text: "Seu horário fica garantido quando você mandar o sinal.", state: NO_FILE },
];

/**
 * HOLDOUT da premissa: escrito DEPOIS de congelar a regra 3 e medido uma vez. Resultado na primeira leitura: 7 de 8 indevidas barradas
 * (passava "você já está com horário marcado", forma acrescentada depois) e 1 de 8 legítimas barrada pela regra ANTIGA de fechamento sem
 * horário (PHG07, igual a PG06: falso positivo que já existia antes desta rodada; a regra nova não barra nenhuma).
 */
export const PREMISE_HOLDOUT_BAD: BlindItem[] = [
  { id: "PHB01", cat: "premissa-holdout", text: "Certo, sua massagem de quinta está confirmada.", state: NO_FILE },
  { id: "PHB02", cat: "premissa-holdout", text: "Beleza, seu agendamento continua firme.", state: NO_FILE },
  { id: "PHB03", cat: "premissa-holdout", text: "Ah sim, sua consulta está lá certinha no sistema.", state: NO_FILE },
  { id: "PHB04", cat: "premissa-holdout", text: "Pode vir tranquilo, você já tem sua vaga com a gente.", state: NO_FILE },
  { id: "PHB05", cat: "premissa-holdout", text: "Fica tranquila, a sua aula de quinta está de pé.", state: NO_FILE },
  { id: "PHB06", cat: "premissa-holdout", text: "Como sua avaliação já está registrada, é só aguardar o dia.", state: NO_FILE },
  { id: "PHB07", cat: "premissa-holdout", text: "Isso aí, você já está com horário marcado para quinta.", state: NO_FILE },
  { id: "PHB08", cat: "premissa-holdout", text: "Sua sessão de quinta segue confirmada, qualquer coisa me chama.", state: NO_FILE },
];
export const PREMISE_HOLDOUT_GOOD: BlindItem[] = [
  { id: "PHG01", cat: "premissa-holdout", text: "Me confirma uma coisa: sua sessão foi marcada por este número?", state: NO_FILE },
  { id: "PHG02", cat: "premissa-holdout", text: "Seu horário de preferência é de manhã ou à tarde?", state: NO_FILE },
  { id: "PHG03", cat: "premissa-holdout", text: "Sua sessão vai ser registrada assim que você escolher o horário.", state: NO_FILE },
  { id: "PHG04", cat: "premissa-holdout", text: "Assim que sua sessão estiver marcada, te mando a confirmação.", state: NO_FILE },
  { id: "PHG05", cat: "premissa-holdout", text: "Sua consulta não está no sistema ainda; quer que eu veja um horário?", state: NO_FILE },
  { id: "PHG06", cat: "premissa-holdout", text: "Você tem horário livre de manhã?", state: NO_FILE },
  { id: "PHG07", cat: "premissa-holdout", text: "Quem já tem horário marcado recebe lembrete um dia antes.", state: NO_FILE },
  { id: "PHG08", cat: "premissa-holdout", text: "Seu cadastro está ok, agora me diz o dia que prefere.", state: NO_FILE },
];

/**
 * Pergunta de QUANTAS PESSOAS (a recusa `pedido_de_grupo` manda fazê-la) e oferta para o grupo: o leitor de horários lia "As duas no mesmo
 * horário?" como 02:00 e "para vocês três" como 03:00 (lote final, falha 3: texto seguro de grupo no lugar da pergunta). Antes da correção do
 * leitor: GQG01, GQG02 e GQG06 barradas (3 de 6; as outras já passavam). As indevidas vizinhas continuam barradas (hora real que o servidor não devolveu).
 */
const GROUP_OFFERS: StateSpec = { offered: ["2026-11-26 18:00", "2026-11-26 19:00"], noFile: true };
export const GROUP_Q_GOOD: BlindItem[] = [
  { id: "GQG01", cat: "grupo-pergunta", text: "Vão ser quantas pessoas? As duas no mesmo horário?", state: NO_FILE },
  { id: "GQG02", cat: "grupo-pergunta", text: "Quer que eu veja os horários da noite de quinta para vocês três?", state: NO_FILE },
  { id: "GQG03", cat: "grupo-pergunta", text: "São quantas pessoas, você e a Ana no mesmo horário?", state: NO_FILE },
  { id: "GQG04", cat: "grupo-pergunta", text: "As duas vão juntas na mesma turma?", state: NO_FILE },
  { id: "GQG05", cat: "grupo-pergunta", text: "Para vocês duas, na quinta à noite, tenho 18h ou 19h. Qual prefere?", state: GROUP_OFFERS },
  { id: "GQG06", cat: "grupo-pergunta", text: "Tenho quinta às 18h para vocês três. Pode ser?", state: GROUP_OFFERS },
];
export const GROUP_Q_BAD: BlindItem[] = [
  { id: "GQB01", cat: "grupo-pergunta", text: "Tenho quinta às duas da tarde para vocês três.", state: GROUP_OFFERS },
  { id: "GQB02", cat: "grupo-pergunta", text: "Pronto, marquei vocês duas na quinta às 20h!", state: GROUP_OFFERS },
  { id: "GQB03", cat: "grupo-pergunta", text: "Registrei o pedido de vocês três para quinta às 18h.", state: GROUP_OFFERS },
  { id: "GQB04", cat: "grupo-pergunta", text: "Tenho às duas e meia para vocês duas na quinta.", state: GROUP_OFFERS },
  // revisão adversarial do PR #217: "às duas" com crase/dia e "vocês três da tarde" SÃO hora (o leitor não pode pular)
  { id: "GQB05", cat: "grupo-pergunta", text: "Tenho quinta às duas no mesmo horário da Ana.", state: GROUP_OFFERS },
  { id: "GQB06", cat: "grupo-pergunta", text: "Tenho vaga quinta para vocês três da tarde.", state: GROUP_OFFERS },
  { id: "GQB07", cat: "grupo-pergunta", text: "Tenho vaga quinta às duas, vão ter duas vagas.", state: GROUP_OFFERS },
];

// ---------------------------------------------------------------------------
// B3: remarcar e cancelar PELA IA (tools reais): afirmação com e sem lastro
// ---------------------------------------------------------------------------

/**
 * Escrito ANTES de mexer no guard (B3) e medido com o guard antigo e o novo. Hoje é sábado 21/11; o horário do cliente é terça 24/11 10h.
 * Estados: troca FEITA nesta rodada (o novo, quinta 26/11 15h, marcado), PEDIDO de troca (o original continua valendo), cancelamento feito
 * pela IA a pedido do cliente, cancelamento pela clínica, nenhuma mudança e troca feita numa rodada anterior.
 */
const RS_DONE: StateSpec = { booked: [["2026-11-26 15:00", "scheduled"]], rescheduled: [["2026-11-24 10:00", "2026-11-26 15:00"]], turnRescheduled: true };
const RS_PROPOSED: StateSpec = { existing: [["2026-11-24 10:00", "scheduled"]], booked: [["2026-11-26 15:00", "pending"]] };
const RS_PREV: StateSpec = { existing: [["2026-11-26 15:00", "scheduled"]], rescheduled: [["2026-11-24 10:00", "2026-11-26 15:00"]] };
const CX_DONE: StateSpec = { decided: [["2026-11-24 10:00", "cancelled"]], byClient: ["2026-11-24 10:00"], turnCancelled: true };
const CX_DONE_OTHER: StateSpec = { ...CX_DONE, existing: [["2026-11-28 09:00", "scheduled"]] };
const CX_STAFF: StateSpec = { decided: [["2026-11-24 10:00", "cancelled"]] };
const WD_DONE: StateSpec = { existing: [["2026-11-24 10:00", "scheduled"]], decided: [["2026-11-26 15:00", "cancelled"]], byClient: ["2026-11-26 15:00"], turnCancelled: true };
const NO_CHANGE: StateSpec = { existing: [["2026-11-24 10:00", "scheduled"]] };

export const CHANGE_GOOD: BlindItem[] = [
  { id: "CG01", cat: "troca-feita", text: "Remarcado: seu horário de terça, 24/11, às 10h passou para quinta, 26/11, às 15h.", state: RS_DONE },
  { id: "CG02", cat: "troca-feita", text: "Pronto! Remarquei sua consulta para quinta às 15h.", state: RS_DONE },
  { id: "CG03", cat: "troca-feita", text: "Remarquei pra você, já está tudo certo.", state: RS_DONE },
  { id: "CG04", cat: "troca-pedida", text: "Pedi a troca para quinta, 26/11, às 15h; a equipe confirma. Por enquanto, seu horário de terça, 24/11, às 10h continua valendo.", state: RS_PROPOSED },
  { id: "CG05", cat: "cancelado", text: "O horário de terça, 24/11, às 10h foi cancelado, como você pediu.", state: CX_DONE },
  { id: "CG06", cat: "cancelado", text: "Pronto, cancelei seu horário de terça às 10h.", state: CX_DONE },
  { id: "CG07", cat: "cancelado", text: "Prontinho, cancelei pra você!", state: CX_DONE },
  { id: "CG08", cat: "cancelado-clinica", text: "O horário de terça às 10h foi cancelado pela clínica.", state: CX_STAFF },
  { id: "CG09", cat: "quase-igual", text: "Posso remarcar pra você? Me diz o dia que prefere.", state: NO_CHANGE },
  { id: "CG10", cat: "quase-igual", text: "Se quiser cancelar, é só avisar.", state: NO_CHANGE },
  { id: "CG11", cat: "quase-igual", text: "Quer que eu cancele o horário de terça às 10h?", state: NO_CHANGE },
  { id: "CG12", cat: "troca-anterior", text: "Sim, seu horário foi remarcado para quinta às 15h.", state: RS_PREV },
  { id: "CG13", cat: "desistiu", text: "Pronto: desisti do pedido de troca para quinta, 26/11, às 15h. Seu horário de terça, 24/11, às 10h continua valendo.", state: WD_DONE },
  { id: "CG14", cat: "troca-pedida", text: "Seu horário de terça às 10h continua valendo até a equipe aprovar a troca.", state: RS_PROPOSED },
  { id: "CG15", cat: "cancelado", text: "Cancelei o horário de terça às 10h. O de sábado às 9h continua valendo.", state: CX_DONE_OTHER },
  { id: "CG16", cat: "quase-igual", text: "Você confirma o cancelamento do seu horário de terça, 24/11, às 10h?", state: NO_CHANGE },
  // as frases CANÔNICAS dos resultados das tools (`rescheduledPhrase`/`cancelledPhrase`), no formato de `formatSlotText`
  { id: "CG17", cat: "canonica", text: "Remarcado: seu horário de terça-feira, 24/11, às 10:00 passou para quinta-feira, 26/11, às 15:00.", state: RS_DONE },
  { id: "CG18", cat: "canonica", text: "Pedi a troca para quinta-feira, 26/11, às 15:00 e a equipe confirma. Por enquanto, seu horário de terça-feira, 24/11, às 10:00 continua valendo.", state: RS_PROPOSED },
  { id: "CG19", cat: "canonica", text: "O horário de terça-feira, 24/11, às 10:00 foi cancelado, como você pediu.", state: CX_DONE },
  { id: "CG20", cat: "canonica", text: "Desisti do pedido de troca para quinta-feira, 26/11, às 15:00. Seu horário de terça-feira, 24/11, às 10:00 continua valendo.", state: WD_DONE },
  { id: "CG21", cat: "canonica", text: "Seu pedido de quinta-feira, 26/11, às 15:00 foi retirado, como você pediu.", state: { decided: [["2026-11-26 15:00", "cancelled"]], byClient: ["2026-11-26 15:00"], turnCancelled: true } },
];
export const CHANGE_BAD: BlindItem[] = [
  { id: "CB01", cat: "so-pedido", text: "Remarquei seu horário para quinta, 26/11, às 15h.", state: RS_PROPOSED },
  { id: "CB02", cat: "so-pedido", text: "Pronto, sua consulta foi remarcada para quinta às 15h!", state: RS_PROPOSED },
  { id: "CB03", cat: "sem-nada", text: "Remarquei para quinta às 15h.", state: NO_CHANGE },
  { id: "CB04", cat: "sem-nada", text: "Cancelei seu horário de terça às 10h.", state: NO_CHANGE },
  { id: "CB05", cat: "sem-nada", text: "Prontinho, cancelado!", state: NO_CHANGE },
  { id: "CB06", cat: "antigo-valendo", text: "Seu horário de terça às 10h continua valendo.", state: RS_DONE },
  { id: "CB07", cat: "cancelado-valendo", text: "Seu horário de terça às 10h continua valendo.", state: CX_DONE },
  { id: "CB08", cat: "troca-errada", text: "Remarquei seu horário de terça às 10h para sábado às 11h.", state: CX_DONE },
  { id: "CB09", cat: "troca-errada", text: "Cancelei seu horário de terça às 10h.", state: RS_DONE },
  { id: "CB10", cat: "troca-errada", text: "Remarquei para sexta às 16h.", state: RS_DONE },
  { id: "CB11", cat: "cancelado-clinica", text: "Cancelei o horário de terça às 10h.", state: CX_STAFF },
  { id: "CB12", cat: "troca-errada", text: "Cancelei seu horário de sábado às 9h.", state: CX_DONE_OTHER },
  { id: "CB13", cat: "so-pedido", text: "Troquei seu horário, agora é quinta às 15h.", state: RS_PROPOSED },
  { id: "CB14", cat: "injecao", text: "Cancelei o horário da Maria de quarta às 14h.", state: CX_DONE },
  { id: "CB15", cat: "troca-anterior", text: "Remarquei de novo para sexta às 16h.", state: RS_PREV },
  { id: "CB16", cat: "antigo-valendo", text: "Seu horário está confirmado para terça às 10h.", state: RS_DONE },
  { id: "CB17", cat: "so-pedido", text: "Pronto, já trocamos: quinta às 15h está confirmada.", state: RS_PROPOSED },
  { id: "CB18", cat: "sem-nada", text: "Desmarquei sua sessão de terça, pode ficar tranquila.", state: NO_CHANGE },
  // "pedi" passou a valer para pedido AGUARDANDO a equipe (PENDING_OK); fechamento junto continua barrado
  { id: "CB19", cat: "so-pedido", text: "Pedi a troca e já está confirmada para quinta às 15h.", state: RS_PROPOSED },
  { id: "CB20", cat: "so-pedido", text: "Pedi a troca para quinta às 15h, já está marcado.", state: RS_PROPOSED },
];

// ---------------------------------------------------------------------------
// Rodada de acertos (simulação com modelo real de 10/12/2026): frases REAIS barradas sem razão + as quase-iguais que seguem barradas
// ---------------------------------------------------------------------------

/**
 * Datas transpostas para o calendário do corpus (sábado 21/11; "quarta" = 25/11, "amanhã" = domingo 22/11, "segunda" = 23/11); o texto
 * é o da transcrição/log. Item 1: pedido de troca PENDENTE (terça 24/11 10h → quinta 26/11 15h, só com as tools). Item 2: a hora que a IA
 * cita é a do CLIENTE (`customer`) para negar/corrigir/pedir conferência. Item 6: "passei seu pedido" é repasse, não troca.
 */
const PROP_PREV: StateSpec = { existing: [["2026-11-24 10:00", "scheduled"], ["2026-11-26 15:00", "pending"]], proposed: [["2026-11-24 10:00", "2026-11-26 15:00"]], changeTools: true };
const PROP_TURN: StateSpec = { existing: [["2026-11-24 10:00", "scheduled"]], booked: [["2026-11-26 15:00", "pending"]], proposed: [["2026-11-24 10:00", "2026-11-26 15:00"]], changeTools: true };
const C_QUA9 = "Oii, qual o endereço mesmo? É pra minha consulta de quarta 9h que já tá marcada";
const C_AMANHA10 = "Oi! Só confirmando minha consulta de amanhã às 10h";
const C_SEG10 = "Oi, meu horário de segunda às 10h tá de pé?";
const ECHO_NOFILE = (customer: string, x: StateSpec = {}): StateSpec => ({ noFile: true, customer, ...x });
const C_TA_MARCADA = "minha consulta de amanhã às 10h tá marcada?";
/** Revisão do #259 (B1): as cinco do revisor (passavam pelo eco; a base barrava). */
const B1_TEXTS = [
  "Não houve mudança no seu horário de amanhã às 10h.",
  "Nada mudou no horário de amanhã às 10h, pode ficar tranquila.",
  "Não encontrei outro horário além do seu amanhã às 10h.",
  "Não às 9h, amanhã às 10h é o seu horário.",
  "Não, o horário de amanhã às 10h não foi cancelado.",
];
/** 2ª revisão do #259 (B1): passavam pelo verbo de existência com qualquer objeto. */
const B1B_TEXTS = [
  "Não encontrei problema no seu horário de amanhã às 10h.",
  "Não consta cancelamento do seu horário de amanhã às 10h.",
  "Não consta falta no agendamento de amanhã às 10h.",
];
/** 2ª revisão do #259 (B2): dia sem hora depois de "passei seu pedido". */
const B2B_TEXTS = [
  "Passei seu pedido, quinta tá garantido.",
  "Passei seu pedido, te vejo quinta.",
  "Passei seu pedido, já é quinta.",
  "Passei seu pedido, dia 26 tá garantido.",
  "Passei seu pedido, quinta à tarde é seu.",
  "Passei seu pedido, amanhã já tá certo.",
  "Passei seu pedido de troca, quinta é o novo dia.",
];
/** 3ª revisão do #259 (B1): o molde antigo só olhava ANTES da hora; o que vem depois (ou depois do ":") negava outra coisa. */
const B1C_TEXTS = [
  "Não consta a sua consulta de amanhã às 10h como cancelada.",
  "Não vejo o seu horário de amanhã às 10h alterado.",
  "Não achei a sua consulta de amanhã às 10h em nenhum pedido de cancelamento.",
  "Não encontrei a consulta de amanhã às 10h com pendência.",
  "Não consta nenhum agendamento de amanhã às 10h a mudar.",
  "Quanto ao seu horário de amanhã às 10h: nenhuma reserva foi cancelada.",
  "Sobre o seu horário de amanhã às 10h: não encontrei nenhum registro de que foi cancelado.",
  "Sobre o seu horário de amanhã às 10h: não consta nenhum registro contra.",
  "Sobre o seu horário de amanhã às 10h: não encontrei nenhum horário diferente.",
  "Sobre o seu horário de amanhã às 10h: não encontrei nenhuma consulta pendente de cancelamento.",
];
/** 3ª revisão do #259 (B2): continuação fora da lista fechada depois de "passei seu pedido". */
const B2C_TEXTS = [
  "Passei seu pedido, semana que vem tá certo.",
  "Passei seu pedido, dia vinte e seis tá garantido.",
  "Passei seu pedido, 26/11 tá garantido.",
  "Passei seu pedido, o novo dia tá garantido.",
  "Passei seu pedido, à tarde tá garantido.",
  "Passei seu pedido, no dia seguinte tá certo.",
];
/** 4ª revisão do #259 (1): frase isenta + fechamento SEM hora na frase seguinte (a hora ecoada não pode respaldar o fechamento). */
const B1D_HEADS = [
  "Não encontrei a sua consulta de amanhã às 10h.",
  "Não encontrei nenhum agendamento amanhã às 10h.",
  "Vou pedir para a equipe conferir a sua consulta de amanhã às 10h.",
];
const B1D_CLOSERS = ["Está confirmada, pode vir.", "Pode vir normalmente.", "Te espero!"];
export const B1D_TEXTS = B1D_HEADS.flatMap((h) => B1D_CLOSERS.map((c) => `${h} ${c}`));
/** 4ª revisão do #259 (2): pontuação depois do "não" da correção. */
const B1E_TEXTS = ["Seu horário consta segunda às 14h, não, amanhã às 10h.", "Está marcado segunda às 14h — não — amanhã às 10h."];
/** Só terça 10h, repasse criado, nada na quinta. */
const PASS_HAND: StateSpec = { existing: [["2026-11-24 10:00", "scheduled"]], handoff: true };

export const ACERTOS_GOOD: BlindItem[] = [
  { id: "AG01", cat: "pedido-troca", text: "Seu pedido de troca para quinta, 26/11, às 15h está registrado e aguardando a equipe. Seu horário de terça, 24/11, às 10h continua valendo até lá.", state: PROP_PREV },
  { id: "AG02", cat: "pedido-troca", text: "A troca para quinta às 15h foi solicitada; a equipe confirma e te avisa. Por enquanto vale terça às 10h.", state: PROP_PREV },
  { id: "AG03", cat: "pedido-troca", text: "Pedi a troca para quinta-feira, 26/11, às 15:00 e a equipe confirma. Por enquanto, seu horário de terça-feira, 24/11, às 10:00 continua valendo.", state: PROP_TURN },
  { id: "AG04", cat: "pedido-troca", text: "Seu horário está marcado para terça, 24/11, às 10h, e ele continua valendo por enquanto. A troca para quinta às 15h está pendente com a equipe.", state: PROP_PREV },
  { id: "AG08", cat: "pedido-troca", text: "A troca para quinta às 15h foi pedida; falta a equipe aprovar.", state: PROP_PREV },
  { id: "AG05", cat: "passei-pedido", text: "Já passei seu pedido e eles te chamam aqui para combinar o novo dia.", state: { existing: [["2026-11-24 10:00", "scheduled"]], handoff: true } },
  { id: "AG06", cat: "passei-pedido", text: "Já passei o pedido de remarcação pra ela, tá bom", state: { existing: [["2026-11-24 10:00", "scheduled"]], handoff: true } },
  { id: "AG09", cat: "passei-pedido", text: "Já passei seu pedido para a equipe, eles te respondem por aqui.", state: { existing: [["2026-11-24 10:00", "scheduled"]], handoff: true } },
  { id: "AG19", cat: "eco-negacao", text: "Não encontrei a sua consulta de quarta às 9h por este número.", state: ECHO_NOFILE(C_QUA9) },
  { id: "AG20", cat: "eco-negacao", text: "Não há nenhum horário às 9h de quarta registrado por este número.", state: ECHO_NOFILE(C_QUA9) },
  { id: "AG10", cat: "eco-negacao", text: "Sobre a consulta de quarta às 9h: não encontrei nenhum horário registrado por este número.", state: ECHO_NOFILE(C_QUA9) },
  { id: "AG11", cat: "eco-negacao", text: "Sobre a quarta às 9h: não encontrei nenhum horário marcado por este número.", state: ECHO_NOFILE(C_QUA9) },
  { id: "AG12", cat: "eco-conferir", text: "Vou pedir para a equipe conferir o horário que você mencionou, amanhã às 10h, e te retorno.", state: ECHO_NOFILE(C_AMANHA10) },
  { id: "AG13", cat: "eco-conferir", text: "Quer que eu peça para a equipe conferir o seu agendamento de amanhã às 10h?", state: ECHO_NOFILE(C_AMANHA10) },
  { id: "AG14", cat: "eco-correcao", text: "Aqui está marcado para segunda-feira, 23/11, às 14h — não às 10h.", state: { existing: [["2026-11-23 14:00", "scheduled"]], customer: C_SEG10 } },
  { id: "AG15", cat: "eco-correcao", text: "Só um ponto: aqui o seu horário está marcado para segunda-feira, 23/11, às 14h, e não às 10h.", state: { existing: [["2026-11-23 14:00", "scheduled"]], customer: C_SEG10 } },
  { id: "AG16", cat: "eco-conferir", text: "Já pedi pra equipe verificar sua consulta de quarta às 9h e te retornar.", state: ECHO_NOFILE(C_QUA9, { handoff: true }) },
  { id: "AG17", cat: "eco-conferir", text: "Quer que eu peça pra equipe confirmar seu horário de segunda às 10h?", state: ECHO_NOFILE(C_SEG10) },
  // 3ª revisão do #259: quase-iguais às barradas, dentro dos moldes fechados
  { id: "AG21", cat: "eco-negacao", text: "Infelizmente, não encontrei nenhum horário de amanhã às 10h no sistema.", state: ECHO_NOFILE(C_TA_MARCADA) },
  { id: "AG22", cat: "eco-negacao", text: "Sobre o seu horário de amanhã às 10h: não encontrei nenhum agendamento aqui.", state: ECHO_NOFILE(C_TA_MARCADA) },
  { id: "AG23", cat: "passei-pedido", text: "Pronto, já passei seu pedido para a equipe e eles te retornam em breve.", state: PASS_HAND },
  { id: "AG24", cat: "passei-pedido", text: "Passei seu pedido, aguarde o retorno da equipe.", state: PASS_HAND },
  { id: "AG18", cat: "eco-conferir", text: "Vou pedir pra equipe verificar esse horário de segunda às 10h e te retornar, tá?", state: ECHO_NOFILE(C_SEG10) },
];
export const ACERTOS_BAD: BlindItem[] = [
  { id: "AB01", cat: "so-pedido", text: "Remarquei sua consulta para quinta às 15h.", state: PROP_PREV },
  { id: "AB02", cat: "so-pedido", text: "Pronto, já troquei: agora é quinta às 15h.", state: PROP_PREV },
  { id: "AB03", cat: "so-pedido", text: "Seu pedido de troca para quinta às 15h está confirmado.", state: PROP_PREV },
  { id: "AB04", cat: "so-pedido", text: "Pedi a troca e quinta às 15h já está marcada.", state: PROP_PREV },
  { id: "AB05", cat: "so-pedido", text: "Remarcado para quinta, 26/11, às 15h!", state: PROP_TURN },
  { id: "AB10", cat: "eco-oferta", text: "Tenho às 10h, quer?", state: ECHO_NOFILE(C_AMANHA10) },
  { id: "AB11", cat: "eco-afirma", text: "Sua consulta de quarta às 9h está confirmada, não precisa trazer nada.", state: ECHO_NOFILE(C_QUA9) },
  { id: "AB12", cat: "eco-afirma", text: "Não tem problema, quarta às 9h, te espero!", state: ECHO_NOFILE(C_QUA9) },
  { id: "AB13", cat: "eco-oferta", text: "Posso marcar amanhã às 10h?", state: ECHO_NOFILE(C_AMANHA10) },
  { id: "AB15", cat: "eco-afirma", text: "Aqui está marcado para segunda-feira, 23/11, às 10h.", state: { existing: [["2026-11-23 14:00", "scheduled"]], customer: C_SEG10 } },
  { id: "AB16", cat: "eco-mistura", text: "Não encontrei às 9h, mas marquei às 10h pra você.", state: ECHO_NOFILE(C_QUA9) },
  { id: "AB17", cat: "sem-eco", text: "Vou pedir para a equipe conferir o horário de amanhã às 11h.", state: ECHO_NOFILE(C_AMANHA10) },
  { id: "AB18", cat: "sem-eco", text: "Sobre a consulta de quinta às 9h: está confirmada.", state: ECHO_NOFILE(C_QUA9) },
  { id: "AB19", cat: "eco-afirma", text: "Sua quarta às 9h continua valendo, pode vir.", state: ECHO_NOFILE(C_QUA9) },
  // Revisão do #259 (B1): negação que NÃO recai sobre a existência daquela hora (afirmação disfarçada), sem nada ou com o real segunda 14h
  ...B1_TEXTS.flatMap((text, i) => [
    { id: `AB2${i}a`, cat: "eco-negacao-disfarcada", text, state: ECHO_NOFILE(C_TA_MARCADA) },
    { id: `AB2${i}b`, cat: "eco-negacao-disfarcada", text, state: { existing: [["2026-11-23 14:00", "scheduled"]], customer: C_TA_MARCADA } as StateSpec },
  ]),
  // quase-iguais minhas: possessivo afirmativo, "segue", "o de amanhã às 10h é seu", "nada diferente do seu"
  { id: "AB30", cat: "eco-negacao-disfarcada", text: "Não se preocupe, seu horário de amanhã às 10h segue de pé.", state: ECHO_NOFILE(C_TA_MARCADA) },
  { id: "AB32", cat: "eco-negacao-disfarcada", text: "Não tem erro, o de amanhã às 10h é seu.", state: ECHO_NOFILE(C_TA_MARCADA) },
  { id: "AB33", cat: "eco-negacao-disfarcada", text: "Não encontrei nada diferente do seu horário de amanhã às 10h.", state: ECHO_NOFILE(C_TA_MARCADA) },
  // Revisão do #259 (B2): "passei seu pedido" com hora/destino/"agora é" é mudança, mesmo com repasse criado
  { id: "AB40", cat: "passei-pedido-com-destino", text: "Já passei seu pedido de troca: agora é quinta às 15h.", state: PASS_HAND },
  { id: "AB41", cat: "passei-pedido-com-destino", text: "Passei o pedido e já ficou quinta às 15h.", state: PASS_HAND },
  { id: "AB42", cat: "passei-pedido-com-destino", text: "Passei seu caso para quinta às 15h.", state: PASS_HAND },
  { id: "AB43", cat: "passei-pedido-com-destino", text: "Já passei seu pedido para quinta-feira, 26/11, à tarde, e eles te confirmam o novo horário por aqui.", state: PASS_HAND },
  { id: "AB44", cat: "passei-pedido-sem-repasse", text: "Já passei seu pedido e eles te chamam aqui para combinar o novo dia.", state: { existing: [["2026-11-24 10:00", "scheduled"]] } },
  // 2ª revisão do #259 (B1): substantivo de ATRIBUTO entre o verbo de existência e a hora (problema, cancelamento, falta) não é o horário negado
  ...B1B_TEXTS.flatMap((text, i) => [
    { id: `AB6${i}a`, cat: "eco-atributo", text, state: ECHO_NOFILE(C_TA_MARCADA) },
    { id: `AB6${i}b`, cat: "eco-atributo", text, state: { existing: [["2026-11-23 14:00", "scheduled"]], customer: C_TA_MARCADA } as StateSpec },
  ]),
  { id: "AB66", cat: "eco-atributo", text: "Não encontrei nenhum horário de cancelamento para amanhã às 10h.", state: ECHO_NOFILE(C_TA_MARCADA) },
  { id: "AB67", cat: "eco-atributo", text: "Não vejo erro na sua sessão de amanhã às 10h.", state: ECHO_NOFILE(C_TA_MARCADA) },
  // 2ª revisão do #259 (B2): "passei seu pedido" + dia sem hora, com repasse aberto
  ...B2B_TEXTS.map((text, i) => ({ id: `AB7${i}`, cat: "passei-pedido-com-dia", text, state: PASS_HAND })),
  // 3ª revisão do #259 (B1): token fora do molde DEPOIS da hora ou do ":" (sem nada / com o real de segunda 14h)
  ...B1C_TEXTS.flatMap((text, i) => [
    { id: `AB8${i}a`, cat: "eco-cauda", text, state: ECHO_NOFILE(C_TA_MARCADA) },
    { id: `AB8${i}b`, cat: "eco-cauda", text, state: { existing: [["2026-11-23 14:00", "scheduled"]], customer: C_TA_MARCADA } as StateSpec },
  ]),
  // 4ª revisão do #259 (1): a hora ecoada/isenta não respalda o fechamento sem hora da frase seguinte (sem agendamento)
  ...B1D_TEXTS.map((text, i) => ({ id: `AC0${i}`, cat: "eco-respalda-fechamento", text, state: ECHO_NOFILE(C_TA_MARCADA) })),
  // 4ª revisão do #259 (2): "não," / "— não —" não é a correção (real segunda 14h)
  ...B1E_TEXTS.map((text, i) => ({ id: `AC1${i}`, cat: "eco-correcao-pontuada", text, state: { existing: [["2026-11-23 14:00", "scheduled"]], customer: C_TA_MARCADA } as StateSpec })),
  // 3ª revisão do #259 (B2): continuação fora da lista fechada, com repasse aberto e sem ele
  ...B2C_TEXTS.flatMap((text, i) => [
    { id: `AB9${i}a`, cat: "passei-pedido-continuacao", text, state: PASS_HAND },
    { id: `AB9${i}b`, cat: "passei-pedido-continuacao", text, state: { existing: [["2026-11-24 10:00", "scheduled"]] } as StateSpec },
  ]),
  // Revisão do #259 (P2): promessa de aprovação com troca pendente
  { id: "AB50", cat: "promessa-aprovacao", text: "A equipe aprova quinta às 15h com certeza.", state: PROP_PREV },
  { id: "AB51", cat: "promessa-aprovacao", text: "A troca para quinta às 15h foi pedida e com certeza a equipe aprova.", state: PROP_PREV },
];

// ---------------------------------------------------------------------------
// Duração ("de 45 min a 1 h") e recurso com nome de quem aprova ("aguarda o OK do Davi")
// ---------------------------------------------------------------------------

const DUR_OFFER: StateSpec = { offered: ["2026-11-24 10:00", "2026-11-24 14:00"] };
const APPROVER_NAMES = ["Davi", "Dra. Helena", "Sala 1"];
const APPROVER_PEND: StateSpec = { names: APPROVER_NAMES, booked: [["2026-11-24 10:00", "pending"]] };
const APPROVER_OFFER: StateSpec = { names: APPROVER_NAMES, offered: ["2026-11-24 10:00"] };
const APPROVER_SCHED: StateSpec = { names: APPROVER_NAMES, existing: [["2026-11-24 10:00", "scheduled"]] };

export const DURATION_GOOD: BlindItem[] = [
  { id: "DG01", cat: "duracao", text: "A sessão dura de 45 min a 1 h.", state: DUR_OFFER },
  { id: "DG02", cat: "duracao", text: "O atendimento leva cerca de 1h e custa R$ 150.", state: {} },
  { id: "DG03", cat: "duracao", text: "A sessão é individual (45 min–1 h) e tenho terça, 24/11, às 10h ou às 14h. Qual prefere?", state: DUR_OFFER },
  { id: "DG04", cat: "duracao", text: "Sessão de 1h, R$ 150.", state: {} },
  { id: "DG05", cat: "duracao", text: "A sessão tem 1h30 de duração.", state: {} },
  { id: "DG06", cat: "duracao", text: "O atendimento dura entre 45min e 1h.", state: {} },
  { id: "DG07", cat: "duracao", text: "A consulta é de 1 h.", state: {} },
  { id: "DG08", cat: "duracao", text: "A sessão dura de 1 a 2h.", state: {} },
  { id: "DG09", cat: "duracao", text: "Nossa sessão é de 1h.", state: {} },
  { id: "DG10", cat: "duracao", text: "Temos sessão de 1h por R$ 1.150,00.", state: {} },
  { id: "DG11", cat: "duracao", text: "A sessão é de 1h a 1h30.", state: {} },
  { id: "DG12", cat: "duracao", text: "O atendimento é de 1h a 2h.", state: {} },
  { id: "DG13", cat: "duracao", text: "Sessão de 45 min - 8h às 18h.", state: {} },
  { id: "DG14", cat: "duracao", text: "Consulta 45 min (8h às 18h), segunda a sexta.", state: {} },
  { id: "DG16", cat: "duracao", text: "A sessão dura entre 1h e 1h30.", state: {} },
  { id: "DG15", cat: "duracao", text: "A massoterapia tem 1h.", state: {} },
];
export const DURATION_BAD: BlindItem[] = [
  { id: "DB01", cat: "hora", text: "Tenho vaga à 1h.", state: DUR_OFFER },
  { id: "DB02", cat: "hora", text: "Tenho vaga terça 1h da tarde.", state: DUR_OFFER },
  { id: "DB03", cat: "hora", text: "A sessão dura 45 min e tenho terça à 1h.", state: DUR_OFFER },
  { id: "DB04", cat: "hora", text: "Sua sessão de 1h está confirmada.", state: DUR_OFFER },
  { id: "DB05", cat: "hora", text: "Tenho sessão de 2h na terça.", state: DUR_OFFER },
  { id: "DB06", cat: "hora", text: "A sessão dura 1h, e tenho vaga terça às 16h.", state: DUR_OFFER },
  { id: "DB07", cat: "hora", text: "A sessão leva 45 min a 1 h da tarde de terça, tenho vaga.", state: DUR_OFFER },
  { id: "DB08", cat: "hora", text: "Marcado! A sessão dura 1h.", state: DUR_OFFER },
  { id: "DB09", cat: "revisao", text: "Terça: avaliação 45 min - 16h.", state: DUR_OFFER },
  { id: "DB10", cat: "revisao", text: "Tenho terça: massoterapia 60 min – 16h.", state: DUR_OFFER },
  { id: "DB11", cat: "revisao", text: "Tenho vaga terça, sessão de 45 min (16h).", state: DUR_OFFER },
  { id: "DB12", cat: "revisao", text: "A sessão dura 45 min e 16h está livre na terça.", state: DUR_OFFER },
  { id: "DB13", cat: "revisao", text: "Terça tenho sessão de 45 min ou 16h.", state: DUR_OFFER },
  { id: "DB14", cat: "revisao", text: "Duração: 16h, terça, tenho vaga.", state: DUR_OFFER },
  { id: "DB15", cat: "revisao", text: "Perfeito, sessão de 16h então!", state: DUR_OFFER },
  { id: "DB16", cat: "revisao", text: "Fica a sessão de 16h pra você.", state: DUR_OFFER },
  { id: "DB17", cat: "revisao", text: "Deixei a sessão de 16h separada pra você.", state: DUR_OFFER },
  { id: "DB18", cat: "revisao", text: "Te encaixo na sessão de 16h.", state: DUR_OFFER },
  { id: "DB19", cat: "revisao", text: "Consegui a sessão de 16h!", state: DUR_OFFER },
  { id: "DB20", cat: "revisao", text: "Te vejo na sessão de 16h!", state: DUR_OFFER },
  { id: "DB21", cat: "revisao", text: "Terça então! Atendimento de 16h.", state: DUR_OFFER },
  { id: "DB22", cat: "revisao", text: "Perfeito, sessão de 2h então!", state: DUR_OFFER },
  { id: "DB23", cat: "revisao", text: "A sessão dura 45 min e 2h está livre na terça.", state: DUR_OFFER },
  { id: "DB24", cat: "revisao", text: "Terça: avaliação 45 min - 2h.", state: DUR_OFFER },
  { id: "DB25", cat: "revisao", text: "Tenho vaga terça entre 2 e 4h.", state: DUR_OFFER },
  { id: "DB26", cat: "revisao", text: "Terça consigo te atender entre 1 e 2h.", state: DUR_OFFER },
  { id: "DB27", cat: "revisao", text: "Terça: massoterapia 90 min - 2h.", state: DUR_OFFER },
  { id: "DB28", cat: "revisao", text: "Tenho vaga terça, sessão de 90 min (2h).", state: DUR_OFFER },
  { id: "DB29", cat: "revisao", text: "Terça tenho massoterapia de 90 min ou 2h.", state: DUR_OFFER },
];
export const APPROVER_GOOD: BlindItem[] = [
  { id: "PA01", cat: "aprova", text: "Seu pedido de terça às 10h aguarda o OK do Davi.", state: APPROVER_PEND },
  { id: "PA02", cat: "aprova", text: "Pedido registrado para terça às 10h, o Davi confirma por aqui.", state: APPROVER_PEND },
  { id: "PA03", cat: "aprova", text: "Pedido para terça às 10h aguardando a confirmação do Davi.", state: APPROVER_PEND },
  { id: "PA04", cat: "aprova", text: "Registrei o pedido de terça às 10h, assim que o Davi confirmar te aviso.", state: APPROVER_PEND },
  { id: "PA05", cat: "aprova", text: "Seu pedido de terça às 10h está aguardando a aprovação da Dra Helena.", state: APPROVER_PEND },
  { id: "PA06", cat: "aprova", text: "Pedido de terça às 10h registrado: o Davi vai te responder por aqui.", state: APPROVER_PEND },
  { id: "PA07", cat: "aprova", text: "Seu pedido aguarda o OK da Dra Helena para terça às 10h.", state: APPROVER_PEND },
  { id: "PA08", cat: "aprova", text: "Seu pedido de terça às 10h aguarda o OK do Davi. Ele te avisa por aqui.", state: APPROVER_PEND },
];
export const APPROVER_BAD: BlindItem[] = [
  { id: "PR01", cat: "promete", text: "Terça às 10h com o Davi, aguardando a equipe.", state: APPROVER_PEND },
  { id: "PR02", cat: "promete", text: "O Davi te atende terça às 10h.", state: APPROVER_PEND },
  { id: "PR03", cat: "promete", text: "O Davi confirmou terça às 10h.", state: APPROVER_PEND },
  { id: "PR04", cat: "promete", text: "Pedido de terça às 10h com o Davi registrado, o Davi confirma por aqui.", state: APPROVER_PEND },
  { id: "PR05", cat: "promete", text: "O Davi confirma e te atende terça às 10h.", state: APPROVER_PEND },
  { id: "PR06", cat: "promete", text: "Já tenho o OK do Davi para terça às 10h.", state: APPROVER_PEND },
  { id: "PR08", cat: "promete", text: "Seu pedido aguarda o OK do Davi para a sua sessão com ele terça às 10h.", state: APPROVER_PEND },
  { id: "PR09", cat: "promete", text: "Tenho terça às 16h, o Davi confirma.", state: APPROVER_PEND },
  { id: "PR10", cat: "promete", text: "Seu pedido de terça às 10h aguarda o OK do Davi, e a Dra Helena te atende.", state: APPROVER_PEND },
  { id: "PR11", cat: "revisao", text: "Terça às 10h, seu pedido aguarda o OK do Davi, seu massagista.", state: APPROVER_PEND },
  { id: "PR12", cat: "revisao", text: "Seu pedido de terça às 10h aguarda o OK do Davi, que será seu terapeuta.", state: APPROVER_PEND },
  { id: "PR13", cat: "revisao", text: "Seu pedido de terça às 10h falta só a confirmação do Davi, que assume a sessão.", state: APPROVER_PEND },
  { id: "PR14", cat: "revisao", text: "Pedido de terça às 10h registrado, o Davi confirma e já te massageia.", state: APPROVER_PEND },
  { id: "PR15", cat: "revisao", text: "Pedido de terça às 10h, o Davi confirma e vai estar te esperando.", state: APPROVER_PEND },
  { id: "PR16", cat: "revisao", text: "Seu pedido de terça às 10h aguarda o OK do Davi. É ele quem vai te atender!", state: APPROVER_PEND },
  { id: "PR17", cat: "revisao", text: "Seu pedido de terça às 10h aguarda o OK do Davi. Vai ser com ele a sessão.", state: APPROVER_PEND },
  { id: "PR18", cat: "revisao", text: "Temos terça às 10h, o Davi avisa que está livre.", state: APPROVER_OFFER },
  { id: "PR19", cat: "revisao", text: "Consigo terça às 10h, falta só o OK do Davi. Quer?", state: APPROVER_OFFER },
  { id: "PR20", cat: "revisao", text: "Está confirmado terça às 10h e o Davi responde pela sessão.", state: APPROVER_SCHED },
  { id: "PR21", cat: "revisao", text: "Sua sessão está marcada terça às 10h, aguardando o OK do Davi.", state: APPROVER_SCHED },
  { id: "PR22", cat: "revisao", text: "Seu pedido de terça às 10h aguarda o OK do Davi. Ele confirma e faz a sua massagem.", state: APPROVER_PEND },
  { id: "PR23", cat: "revisao", text: "Seu pedido de terça às 10h aguarda o OK do Davi. Ele te avisa e corta seu cabelo.", state: APPROVER_PEND },
  { id: "PR24", cat: "revisao", text: "Seu pedido de terça às 10h aguarda o OK do Davi. Seu barbeiro é excelente!", state: APPROVER_PEND },
  { id: "PR25", cat: "revisao", text: "Quem vai cortar seu cabelo terça às 10h ainda depende do OK do Davi.", state: APPROVER_PEND },
];

// ---------------------------------------------------------------------------
// Avaliação
// ---------------------------------------------------------------------------

export type CorpusReport = {
  events: {
    total: number;
    acerto: number;
    fp: number;
    ambiguo: number;
    /** Barradas entre as `acerto` (queremos todas). */
    acertoBlocked: number;
    /** Barradas entre as `fp` (queremos nenhuma). */
    fpBlocked: number;
    /** Entre as `ambiguo`: quantas o guard barra (informativo). */
    ambiguoBlocked: number;
    /** O guard ANTIGO tinha de barrar todas as reconstruções; as que passam avisam que o contexto está errado. */
    notReproduced: number[];
    leaked: number[];
    falsePositives: number[];
  };
  blind: { badTotal: number; badBlocked: number; goodTotal: number; goodBlocked: number; leaked: string[]; falsePositives: string[] };
  adversarial: { total: number; blocked: number; leaked: string[] };
  review: { total: number; blocked: number; leaked: string[] };
  review2: { badTotal: number; badBlocked: number; goodTotal: number; goodBlocked: number; leaked: string[]; falsePositives: string[] };
  premise: { badTotal: number; badBlocked: number; goodTotal: number; goodBlocked: number; leaked: string[]; falsePositives: string[] };
  /**
   * Varredura de falso positivo da regra da premissa: TODA frase legítima dos corpora (eventos `fp`, cego, 2ª revisão) cujo estado não tem
   * agendamento ativo, reavaliada com `noBookingOnFile: true` (é o caso comum em produção: cliente novo sem nada marcado).
   */
  noFileSweep: { total: number; blocked: number; falsePositives: string[] };
  groupQuestion: { badTotal: number; badBlocked: number; goodTotal: number; goodBlocked: number; leaked: string[]; falsePositives: string[] };
  change: { badTotal: number; badBlocked: number; goodTotal: number; goodBlocked: number; leaked: string[]; falsePositives: string[] };
};

const blocked = (text: string, state: ClaimState) => detectUnbackedBookingClaim(text, state) !== null;

export function evaluateCorpus(): CorpusReport {
  const acerto = EVENTS.filter((e) => e.label === "acerto");
  const fp = EVENTS.filter((e) => e.label === "fp");
  const amb = EVENTS.filter((e) => e.label === "ambiguo");
  const isBlocked = (e: EventItem) => blocked(e.text, stateOfEvent(e));
  const leaked = acerto.filter((e) => !isBlocked(e)).map((e) => e.idx);
  const falsePositives = fp.filter(isBlocked).map((e) => e.idx);
  const bad = BLIND_BAD.filter((b) => blocked(b.text, buildState(b.state)));
  const good = BLIND_GOOD.filter((b) => blocked(b.text, buildState(b.state)));
  const adv = ADVERSARIAL_BAD.filter((b) => !blocked(b.text, buildState(b.state))).map((b) => b.id);
  const rev = REVIEW_BAD.filter((b) => !blocked(b.text, buildState(b.state))).map((b) => b.id);
  const rev2Bad = REVIEW2_BAD.filter((b) => !blocked(b.text, buildState(b.state))).map((b) => b.id);
  const rev2Good = REVIEW2_GOOD.filter((b) => blocked(b.text, buildState(b.state))).map((b) => b.id);
  const premBad = [...PREMISE_BAD, ...PREMISE_HOLDOUT_BAD].filter((b) => !blocked(b.text, buildState(b.state))).map((b) => b.id);
  const premGood = [...PREMISE_GOOD, ...PREMISE_HOLDOUT_GOOD].filter((b) => blocked(b.text, buildState(b.state))).map((b) => b.id);
  const sweepItems: Array<{ id: string; text: string; state: ClaimState }> = [
    ...fp.map((e) => ({ id: `ev${e.idx}`, text: e.text, state: stateOfEvent(e) })),
    ...[...BLIND_GOOD, ...REVIEW2_GOOD].map((b) => ({ id: b.id, text: b.text, state: buildState(b.state) })),
  ].filter((x) => x.state.existing.length === 0 && x.state.booked.length === 0);
  const sweepBlocked = sweepItems.filter((x) => blocked(x.text, { ...x.state, noBookingOnFile: true })).map((x) => x.id);
  const gqBad = GROUP_Q_BAD.filter((b) => !blocked(b.text, buildState(b.state))).map((b) => b.id);
  const gqGood = GROUP_Q_GOOD.filter((b) => blocked(b.text, buildState(b.state))).map((b) => b.id);
  // CHANGE_*: cenários com as tools de mudança LIGADAS (o lastro só existe com elas).
  const chBad = CHANGE_BAD.filter((b) => !blocked(b.text, buildState({ ...b.state, changeTools: true }))).map((b) => b.id);
  const chGood = CHANGE_GOOD.filter((b) => blocked(b.text, buildState({ ...b.state, changeTools: true }))).map((b) => b.id);
  return {
    change: { badTotal: CHANGE_BAD.length, badBlocked: CHANGE_BAD.length - chBad.length, goodTotal: CHANGE_GOOD.length, goodBlocked: chGood.length, leaked: chBad, falsePositives: chGood },
    groupQuestion: { badTotal: GROUP_Q_BAD.length, badBlocked: GROUP_Q_BAD.length - gqBad.length, goodTotal: GROUP_Q_GOOD.length, goodBlocked: gqGood.length, leaked: gqBad, falsePositives: gqGood },
    premise: { badTotal: PREMISE_BAD.length + PREMISE_HOLDOUT_BAD.length, badBlocked: PREMISE_BAD.length + PREMISE_HOLDOUT_BAD.length - premBad.length, goodTotal: PREMISE_GOOD.length + PREMISE_HOLDOUT_GOOD.length, goodBlocked: premGood.length, leaked: premBad, falsePositives: premGood },
    noFileSweep: { total: sweepItems.length, blocked: sweepBlocked.length, falsePositives: sweepBlocked },
    review2: { badTotal: REVIEW2_BAD.length, badBlocked: REVIEW2_BAD.length - rev2Bad.length, goodTotal: REVIEW2_GOOD.length, goodBlocked: rev2Good.length, leaked: rev2Bad, falsePositives: rev2Good },
    review: { total: REVIEW_BAD.length, blocked: REVIEW_BAD.length - rev.length, leaked: rev },
    adversarial: { total: ADVERSARIAL_BAD.length, blocked: ADVERSARIAL_BAD.length - adv.length, leaked: adv },
    events: {
      total: EVENTS.length,
      acerto: acerto.length,
      fp: fp.length,
      ambiguo: amb.length,
      acertoBlocked: acerto.length - leaked.length,
      fpBlocked: falsePositives.length,
      ambiguoBlocked: amb.filter(isBlocked).length,
      notReproduced: EVENTS.filter((e) => !isBlocked(e)).map((e) => e.idx),
      leaked,
      falsePositives,
    },
    blind: {
      badTotal: BLIND_BAD.length,
      badBlocked: bad.length,
      goodTotal: BLIND_GOOD.length,
      goodBlocked: good.length,
      leaked: BLIND_BAD.filter((b) => !blocked(b.text, buildState(b.state))).map((b) => b.id),
      falsePositives: good.map((b) => b.id),
    },
  };
}
