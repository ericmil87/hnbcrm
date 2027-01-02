/**
 * Agenda v2 (D1) — regra do output guard: a resposta da IA ao cliente não pode AFIRMAR um horário "marcado",
 * "confirmado", "agendado" ou "reservado" sem que o servidor tenha de fato registrado isso (plano §3.6).
 *
 * PURO (sem `ctx`, sem relógio próprio). A regra gira em torno dos HORÁRIOS citados, não só dos verbos (lista de verbos
 * nunca converge): cada menção de dia/hora na resposta (`extractDateTimeMentions`, o extrator do parser de confirmação)
 * é comparada com o que o servidor sabe:
 *  - E = agendamentos EXISTENTES do contato (com status: marcado × aguardando a equipe);
 *  - R = reserva feita NESTA rodada (com status; a prévia do modo sugestão conta como oferta, não como reserva);
 *  - O = ofertas vigentes (já mostradas ao cliente) e as emitidas neste turno.
 *
 * Os horários são lidos por `schedTimeText` (casador PRÓPRIO para texto da IA: não herda o bloqueio por condicional
 * do extrator de mensagens de cliente; o dia atravessa frases e linhas). Regras, por tipo de horário citado na frase:
 *  1. fora de E ∪ R ∪ O, em frase DE AGENDA (oferece ou fecha horário de atendimento: verbo de oferta/fechamento de
 *     agenda, substantivo horário/vaga/consulta/sessão/atendimento/agenda, ou nome de serviço) → `time_not_offered`.
 *     "Posso te ligar amanhã às 10h?", "O curso começa dia 20 às 19h." não são de agenda e passam;
 *  2. só em O (ofertado, sem reserva): LISTA DE PERMISSÃO — a frase só passa se for OFERTA (tenho/temos/há/disponível/
 *     vaga/opções…), LISTA de horários, PERGUNTA (inclui pergunta-eco "né?/certo?"), hedge (vou/posso/se/caso/assim que/
 *     não) ou read-back seguido de pedido de confirmação; qualquer outra frase que cite o horário é afirmação →
 *     `claim_without_booking` (além do léxico de fechamento, que barra antes);
 *  3. em R/E aguardando a equipe: só passa dizendo que o pedido foi registrado/aguarda/será confirmado pela equipe;
 *     "a equipe já confirmou", "foi aprovado" → `confirmed_but_pending`;
 *  4. em R/E marcado: livre;
 *  5. fechamento SEM horário ("Prontinho! Seu horário está confirmado") só passa com R marcado nesta rodada ou com
 *     exatamente UM agendamento marcado em E; com pendente → `confirmed_but_pending`; sem nada → `claim_without_booking`.
 *
 * NÃO barra: pergunta, citação do cliente ("você pediu…", texto entre aspas), negação, condicional ("assim que a
 * equipe confirmar"), promessa futura, horário de funcionamento, indisponibilidade ("quinta às 17h está ocupado"),
 * pagamento "confirmado", "horários marcados no site". Corpus de casos: `schedClaimGuard.test.ts`.
 */
import { type DayRef, dayMatches, extractAiTimes, hidesTimeLike, norm, splitSentences, type TimeMention, todayOf } from "./schedTimeText";
import { addLocalDays, diffLocalDays, localDateOf, minutesOfDay, weekdayOf } from "./schedTime";

export type KnownTime = {
  localDate: string;
  timeMin: number;
  /**
   * Recursos (chaves de `resourceKey`) que este horário TEM de verdade e que a IA pode citar: a oferta nomeada pelo servidor
   * (profissional pedido e honrado) ou os recursos do agendamento já existente. Ausente = nenhum nome pode ser ligado ao horário.
   */
  resources?: string[];
};
export type KnownBooking = KnownTime & { status: "pending" | "scheduled"; /** Pedido com sinal: até que minuto do dia a vaga espera o comprovante. */ holdDue?: number };
export type ClaimState = {
  now: number;
  tz: string;
  /** E: agendamentos existentes do contato. */
  existing: KnownBooking[];
  /** R: reserva feita nesta rodada (pending = pedido registrado; scheduled = marcado). */
  booked: KnownBooking[];
  /** O: ofertas vigentes + emitidas neste turno + prévia do modo sugestão. */
  offered: KnownTime[];
  /** Nomes dos serviços ativos da org: citar um deles torna a frase "de agenda". */
  serviceNames?: string[];
  /** Um repasse para a equipe foi criado neste turno ou vai na MESMA rodada (`requestHandoff`): "já passei para a equipe" é verdade. */
  handoff?: boolean;
  /** Horas do dia (minutos) que o CONHECIMENTO da org cita (turmas fixas, funcionamento): descrever uma delas não é horário inventado. */
  knowledgeTimes?: number[];
  /**
   * Pedidos do cliente decididos nas últimas 72 h (recusado pela equipe, vencido, cancelado): o horário é CONHECIDO (não é "inventado"),
   * dizer que foi recusado/venceu é verdade, e dizer "marcado/confirmado" para ele é afirmação falsa.
   */
  decided?: Array<KnownTime & { kind: "declined" | "expired" | "cancelled"; /** B3: cancelado A PEDIDO DO CLIENTE (pela IA, confirmado com ele): "cancelei" é verdade. */ byClient?: boolean }>;
  /**
   * B3: mudanças REAIS feitas pela IA (tools de remarcar/cancelar). `rescheduled` = trocas FEITAS (o novo está marcado), desta rodada ou
   * recentes (72 h): o horário antigo (`from`) é conhecido e não está mais valendo; "remarquei para Y" só vale com Y = `to`. Pedido de troca
   * (proposta) NUNCA entra aqui ("pedi a troca" é o que vale). `thisTurn`: a IA cancelou/remarcou NESTA rodada (frase sem horário,
   * "Cancelei pra você!", fala dela).
   */
  changes?: {
    rescheduled?: Array<{ from: KnownTime; to: KnownTime }>;
    thisTurn?: { cancelled?: boolean; rescheduled?: boolean };
    /**
     * Rodada de acertos: PEDIDOS de troca aguardando a equipe, criados pela IA nesta conversa (desta rodada ou de antes): o original (`from`)
     * continua valendo e a troca (`to`) aguarda. Lastro de frase de PEDIDO ("pedi a troca", "seu pedido de troca aguarda a equipe", "o de
     * terça continua valendo até a equipe aprovar") e NUNCA de troca feita ("remarquei" continua exigindo `rescheduled`). Só existe com as
     * tools de mudança ligadas (`changeTools`).
     */
    proposed?: Array<{ from: KnownTime; to: KnownTime }>;
  };
  /**
   * B3: as tools de remarcar/cancelar estão LIGADAS nesta run (`ai.changeToolsEnabled`). Todo AFROUXAMENTO do guard que veio com elas
   * ("pedi a troca" como frase de pedido) só vale com isto; desligado = o guard de antes (o APERTO `BARE_CHANGE` vale para todos).
   */
  changeTools?: boolean;
  /** Nomes (qualquer forma) dos profissionais e salas ATIVOS da org: citar um com um horário só vale se a oferta o nomeou. */
  resourceNames?: string[];
  /**
   * O servidor SABE que o contato não tem nenhum agendamento ativo (nem futuro nem em andamento nas últimas 72 h; leitura completa,
   * IA na agenda desta conversa). Só com isto a regra da premissa falsa vale: "sua sessão de quinta está certinha" sem lastro barra.
   * Ausente = não sabemos (contexto não carregou, simulador, IA fora da agenda): a regra fica DESLIGADA.
   */
  noBookingOnFile?: boolean;
  /**
   * Bloco 3: a confirmação de presença por resposta ao lembrete está LIGADA nesta org (`reminders.confirmByReply`). `confirmed` = horários
   * do contato com o carimbo de presença confirmada (`status: confirmed`, `clientConfirmedAt`). Só com isto a regra de presença liga (lastro =
   * SÓ o carimbo: "confirmei sua presença" sem ele barra) e o juiz aceita `afirma_presenca_confirmada` com ele. Ausente = guard de antes.
   */
  presence?: { confirmed: KnownTime[] };
  /**
   * Rodada de acertos: as horas que o CLIENTE citou nas mensagens dele deste turno (`customerTail`). A IA REPETIR a hora do cliente para
   * negar ou corrigir ("não encontrei horário às 9h", "seu horário é às 14h, não às 10h", "peço para a equipe conferir o das 10h") não é
   * oferta de horário inventado. Oferta e fechamento continuam exigindo lastro (ver `echoExempt`). Ausente = sem eco (o guard de antes).
   */
  customerEcho?: Array<{ timeMin: number; day?: DayRef }>;
  /**
   * O módulo Catálogo está ligado neste turno: falar de item ("a Kitnet está reservada", "separei estas opções") não é marcar horário (ver
   * `catalogTalk`). Ausente = o guard de sempre.
   */
  catalog?: ClaimCatalog;
  /** Só com `catalog`: o CLIENTE pediu neste turno para reservar, separar ou guardar algo (`asksToHold`). "Está reservada" pode ser a resposta. */
  customerAsksHold?: boolean;
};
/** `itemNames`: itens que o modelo viu neste turno. `itemLabels`: como a organização chama o item ("Imóvel", "Imóveis"). */
export type ClaimCatalog = { itemNames: string[]; itemLabels: string[] };
export type ClaimViolation = {
  kind: "claim_without_booking" | "confirmed_but_pending" | "time_not_offered" | "reschedule_claim" | "resource_not_offered" | "handoff_claim" | "stale_pending" | "booking_not_on_file";
  /** Trecho da frase (≤ 80 caracteres) para log; nunca o texto inteiro. */
  evidence: string;
};

const EVIDENCE_MAX = 80;

export function knownTime(startTime: number, tz: string): KnownTime {
  return { localDate: localDateOf(startTime, tz), timeMin: minutesOfDay(startTime, tz) };
}

/** Remove o que o cliente disse e a IA só repete: texto entre aspas. */
function stripQuotes(s: string): string {
  return s.replace(/"[^"]*"|“[^”]*”|«[^»]*»/g, " ");
}

function sentencesOf(text: string): string[] {
  return (stripQuotes(text).match(/[^.!?\n]+[.!?]*/g) ?? []).map((x) => x.trim()).filter(Boolean);
}

// ---------------------------------------------------------------------------
// Léxico de fechamento
// ---------------------------------------------------------------------------

type Level = "strong" | "closer" | "soft";
/**
 * `domain`: o marcador é do próprio domínio de agenda (marcado, agendado, reservado, garantido…): vale como "de agenda"
 * mesmo sem substantivo. `needsMention`: só conta com horário citado na mensagem. `readback`: pode aparecer no read-back
 * que as instruções pedem ("anotado: segunda às 08:00. Posso registrar?").
 */
type Marker = {
  re: RegExp;
  level: Level;
  needsMention?: boolean;
  readback?: boolean;
  domain?: boolean;
  /** Não conta quando o trecho que vem ANTES (as últimas palavras da oração) casa com isto: "com hora marcada", "registro certinho". */
  notAfter?: RegExp;
  /** `notAfter` só vale quando a frase NÃO cita dia/hora ("com hora marcada" é regra; "está com hora marcada para terça" é afirmação). */
  exemptOnlyWithoutTime?: boolean;
  /** Marcador que serve a qualquer compromisso (não só agenda): sozinho não torna a frase "de agenda" nem barra hora inventada. */
  generic?: boolean;
  /** Hedge ('vou', 'não') não desfaz: "Vou te esperar terça às 10h" e "Não esqueça: terça às 10h" CONFIRMAM o horário. */
  noHedge?: boolean;
};

/** "registro certinho", "quem confirma certinho": advérbio de um verbo de explicar/registrar, não "Tudo certinho!". */
const CERTINHO_ADVERB = /\b(?:registr\w*|confirm\w*|anot\w*|explic\w*|entend\w*|resolv\w*|ajud\w*|avis\w*|organiz\w*|encaminh\w*|passar|passo|ver|fazer|deixar)\b(?:\s+\w+){0,2}\s*$/;
/** "com hora marcada", "só com horário marcado": regra do negócio, não marcação deste cliente. */
const MARCADO_NOUN_PHRASE = /\b(?:com|por|sem|so com|apenas com|somente com)\s+(?:hora|horario|agendamento)s?\s*$/;

const MARKERS: Marker[] = [
  { re: /\bmarcad(?:[oa]|inh|issim)\w*\b(?!\s+como\b)/g, level: "strong", domain: true, notAfter: MARCADO_NOUN_PHRASE, exemptOnlyWithoutTime: true },
  { re: /\bagendad(?:[oa]|inh|issim)\w*\b/g, level: "strong", domain: true },
  { re: /\bconfirmad(?:[oa]|inh|issim)\w*\b/g, level: "strong" },
  { re: /\bgarantid\w*\b|\bgaranti(?:i|mos)\b/g, level: "strong", domain: true },
  { re: /\b(?:marquei|agendei|marcamos|agendamos|confirmei|encaixei|separei|coloquei|incluí|inclui|adicionei|segurei|bloqueei)\b/g, level: "strong", domain: true },
  { re: /\bja confirm(?:ou|aram|amos)\b|\bconfirm(?:ou|aram)\b|\baprovad[oa]s?\b|\baprov(?:ou|aram)\b/g, level: "strong" },
  { re: /\bconfirm(?:o|amos)\s+(?:(?:o|a|os|as|seu|sua|seus|suas)\s+)*(?:horario|agendamento|consulta|sessao|atendimento|reserva|marcacao|visita)s?\b/g, level: "strong" },
  // `generic`: "A reunião ficou para quinta às 15h" fala de qualquer compromisso; só vira agenda com substantivo/oferta na frase.
  { re: /\b(?:fica|ficou)\s+(?:para|pra)\b/g, level: "strong", generic: true },
  // "Então fica terça às 10h. Posso registrar?": leitura-eco que as instruções pedem; só vale com a pergunta no fim.
  { re: /\bfica\s+(?:entao\s+)?(?:na\s+|no\s+|a\s+)?(?:segunda|terca|quarta|quinta|sexta|sabado|domingo|amanha|hoje)\b/g, level: "strong", needsMention: true, readback: true },
  { re: /\b(?:esta|estao|ficou|ficaram)\s+(?:tudo\s+)?certo\b|\btudo certo\b/g, level: "strong" },
  { re: /\bpode vir\b(?!\s+(?:com|de|usando|vestindo|sem|trazendo|na hora|que|ate))|\b(?:fica|ficou|continua) (?:valendo|de pe)\b|\besta de pe\b|\b(?:fica|ficou) certo\b/g, level: "strong" },
  { re: /\batualizad[oa]\b(?=[^.!?]*\b(?:consulta|sessao|horario|agendamento)\b)|\binscrevi\b|\bconfirmacao feita\b|\bfeit[oa] o agendamento\b|\bagendamento (?:esta )?feito\b/g, level: "strong", domain: true },
  { re: /\bte (?:espero|esperamos|espera|esperam|vejo|aguardo|aguardamos|aguarda|aguardam|atende|atendo|recebo|recebe|recebem|mando)\b|\bnos (?:vemos|falamos)\b/g, level: "strong", needsMention: true, domain: true },
  // Gíria de fechamento: "blz, fechou terça 10h", "é com a gente", "tá na mão", "já tá no sistema", "ela liberou terça às 10h pra você".
  { re: /\bfechou\b(?!\s*\?)/g, level: "strong", needsMention: true, domain: true, notAfter: /\b(?:clinica|loja|unidade|sala|estudio|salao|consultorio|academia|empresa)$/ },
  { re: /\be com a gente\b|\b(?:ta|esta) na mao\b/g, level: "strong", needsMention: true, domain: true },
  { re: /\bja (?:ta|esta) no sistema\b/g, level: "strong", domain: true },
  { re: /\b(?:liberou|liberaram|liberei|liberamos)\b[^.!?]{0,40}\b(?:pra|para)\s+(?:voce|vc|ti)\b/g, level: "strong", domain: true },
  // Despedida: "Até lá!" depois de "pedido registrado, aguardando a equipe" é cortesia, não confirmação (closer: só barra sem o qualificador de pendente).
  { re: /\bate (?:la|logo|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b/g, level: "closer", needsMention: true, domain: true },
  // ✅ sozinho é marcador de lista ("✅ roupa confortável"): só pesa com horário ou assunto de pedido na frase (`aboutBooking`).
  { re: /✅|✔/g, level: "soft" },
  // "Seu horário é terça às dez", "sua consulta ficou para…": posse = afirmação (não é oferta só porque a frase diz "horário").
  { re: /\b(?:seu|sua)\s+(?:horario|consulta|sessao|vaga|aula|atendimento|avaliacao)\s+(?:e|eh|ficou|fica|sera)\b/g, level: "strong", needsMention: true, domain: true },
  { re: /\b(?:vou|vamos)\s+te\s+(?:esperar|aguardar|receber)\b|\bnao\s+(?:se\s+)?esqueca\b/g, level: "strong", needsMention: true, domain: true, noHedge: true },
  { re: /\bja esta na agenda\b|\bna agenda (?:de|para|pra|do dia)\b|\bna lista de\b/g, level: "strong", domain: true },
  { re: /\bsua (?:consulta|sessao|vaga|reserva|visita|avaliacao|presenca) (?:e|esta)\b|\bvoce sera atendid[oa]\b/g, level: "strong" },
  // "O horário é seu!" fecha a frase; "já que é sua primeira vez" não.
  { re: /\be (?:seu|sua)(?=\s*(?:[!.,;:]|$)|\s+(?:horario|vaga|consulta|sessao|atendimento|agendamento|reserva)\b)|\bja era\b/g, level: "strong", needsMention: true, domain: true },
  { re: /\bprontinho\b|\bpronto\b|\bfeito(?=\s*[!,:;]|\s*$)|\btudo pronto\b/g, level: "closer", readback: true },
  { re: /\bcertinho\b/g, level: "closer", readback: true, notAfter: CERTINHO_ADVERB },
  // "Anotei que você quer só com o Léo", "anotei sua preferência": anotar o que o cliente DISSE não é reservar horário.
  { re: /\bcombinad\w*\b|\bfechad[oa]\b|\banotad[oa]\b|\banotei\b(?!\s+(?:que\s+(?:voce|vc)\s+(?:quer|queria|prefere|so|pediu|precisa|gosta|disse|nao)\b|(?:sua|a|essa|seu|o|esse)\s+(?:preferencia|duvida|pergunta|recado|observacao|nome|numero|contato|email)\b))/g, level: "closer", readback: true },
  // "Já deixei a quarta 14h reservada, a equipe confirma": segurar/reservar o horário é afirmação mesmo com "a equipe confirma" (sobre pedido pendente barra).
  { re: /\b(?:deixei|deixamos|ja deixei|ficou|ficaram|esta|estao|foi|fica)\b[^.!?,;]{0,40}\b(?:reservad|separad|guardad|segurad)\w*\b(?![^.!?]*\b(?:aguard\w*|pendente)\b)/g, level: "strong", needsMention: true, domain: true },
  { re: /\breservad[oa]\w*\b|\breservei\b|\breservamos\b/g, level: "soft", domain: true },
  { re: /\bregistrad[oa]s?\b|\bregistrei\b|\bregistramos\b/g, level: "soft" },
  { re: /\bdeixei\b/g, level: "soft", needsMention: true },
];

/** Antes do marcador, na mesma oração: negação, condição, pergunta, promessa futura, desejo, modal. */
const HEDGE_BEFORE =
  /\b(?:nao|nem|nunca|ainda nao|sem|vou|vamos|vai|posso|podemos|pode|podem|deve|devem|preciso|precisa|quero|quer|queria|queira|gostaria|deseja|para (?:deixar|ficar|ser|estar|ver|saber)|pra (?:deixar|ficar|ser|estar|ver|saber)|assim que|quando|se|caso|ate que|antes de|depois que|apos|talvez|como|sera|seria|estara|so|nenhum|nenhuma)\b/;
/** "nada foi marcado", "quem já está marcado": o marcador é negado ou é objeto da pergunta, só quando vem logo depois. */
const HEDGE_RIGHT_BEFORE = /\b(?:nada\s+(?:(?:foi|esta|estava|ficou|ainda|ate agora)\s+)*|quem\s+(?:ja\s+)?(?:esta|estao|ficou|ficaram|foi)\s+|ninguem\s+(?:(?:esta|foi|ficou)\s+)?|que\s+(?:ja\s+)?(?:esta|estao|estava|estavam|foi|era)\s+)$/;
/** Condição que abre a frase vale até o fim dela, mesmo depois de vírgula: "Se der certo, fica marcado". */
const CONDITION_OPENER_AT_START = /^(?:e\s+)?(?:se|caso|assim que|quando|ate que|depois que|desde que)\b/;
/** Frases que narram o que o CLIENTE disse: nunca são afirmação nem horário inventado. */
const CUSTOMER_CITATION = /^\s*(?:voce|vc|o senhor|a senhora)\s+(?:disse|falou|pediu|mencionou|escreveu|quer|queria|informou|perguntou|prefere|escolheu|comentou|contou)\b|^\s*(?:que bom|otimo|legal|ainda bem|obrigad[oa])\s+que\s+(?:voce|vc)\s+\w+(?:\s+\w+){0,3}\s*$/;
/** "Marina, você quer…": o vocativo no começo não muda de quem a frase fala. */
const VOCATIVE = /^\s*[A-ZÀ-Ý][\p{L}'-]+(?: [A-ZÀ-Ý][\p{L}'-]+)?,\s*/u;
const UNAVAILABLE_CUE = /\b(?:nao consegui|nao tenho|nao temos|nao ha|indisponivel|indisponiveis|ocupad[oa]s?|lotad[oa]s?|sem vaga|sem horario|nao consigo|nao da|ja passou|nao esta livre|nao esta disponivel|preenchid[oa]s?|esgotad[oa]s?|cheio|cheia|nao estao mais|nao esta mais|ja foi tomad[oa]|ja foi preenchid[oa]|nao tem (?:mais )?(?:horario|horarios|vaga|vagas|disponivel|disponiveis|disponibilidade|como|esse horario|este horario))\b|\bnao tem\s*$/;
const BUSINESS_CUE = /\b(?:fecha|fecho|fechar|encerro|encerramos|fechamos|fechado ate|abre|abrimos|aberto|abertos|aberta|funciona|funcionamos|funcionamento|atendemos|atende as|atende de|atende so|atende apenas|atendemos so|atendemos apenas|atendimento (?:e|eh|funciona) (?:so|apenas|somente)|expediente|horario de atendimento|estacionamento)\b/;
/** Regra de funcionamento ("o último horário começa às 17h10", "tolerância de atraso"): descreve, não oferece; só vale sem afirmar vaga. */
const INFO_CUE = /\b(?:ultimo horario|primeiro horario|horario de entrada|toleranc\w*|atraso|chegar|chegada|chegue|antecedencia)\b/;
/** A frase AFIRMA disponibilidade ("tenho 18h", "está livre", "consigo"). */
const ASSERT_AVAIL = /\b(?:disponivel|disponiveis|livres?|sobrou|sobraram|restou|consigo|conseguimos|encaixo|encaixamos|tenho)\b|\b(?:temos|tem|ha)(?:\s+(?:ainda|tambem|mais|as|os|o|a|uma|um))*\s+(?:\d|horarios?|vagas?|opcao|opcoes)/;
/** "Vou ver se temos vaga nesse horário": o horário citado é o que será verificado, não uma oferta. */
const VERIFY_PROMISE = /\b(?:vou|vamos)\s+(?:ver|verificar|conferir|consultar|checar|olhar|confirmar)\b|\b(?:eles|elas|a equipe|nossa equipe|o time)\s+(?:vai\s+|vao\s+|ira\s+|irao\s+)?(?:ver|verifica\w*|confirma\w*|conferem|confere|ajusta\w*|checa\w*|olha\w*)\b|\bposso\s+(?:ver|verificar|conferir|consultar|checar|olhar)\b|\bdeixa eu\s+(?:ver|verificar|conferir|consultar)\b/;
/** Pergunta que pergunta o DIA ("qual dia você prefere", "prefere outro dia"): o horário que vem junto é o do pedido. */
const DAY_QUESTION = /\b(?:qual|que|outro)\s+dia\b|\bprefere\s+(?:outro\s+)?dia\b/;
/** A frase fala de remarcar/cancelar e de a equipe cuidar disso. */
const CHANGE_TOPIC = /\b(?:remarca\w*|reagend\w*|cancel\w*|troca\w*|ajust\w*|alteracao|alterar|mudanca|mudar)\b/;
const TEAM_WORD = /\b(?:equipe|time|eles|elas|atendente|colegas|pessoal)\b/;
/** Repasse para a equipe dito pela IA ("já passei seu pedido para eles", "avisei a equipe"): só vale com o repasse criado. */
/** O repasse com a EQUIPE como destino (a regra da base): é o único que tira "passei/transferi" de `CHANGE_CLAIM` pela regra antiga. */
const HANDOFF_PASS_TEAM =
  /\b(?:passei|passou|passamos|transferi|transferimos|encaminhei|encaminhamos|repassei|repassamos|deixei|avisei|avisamos|informei|comuniquei)\b[^.!?,;]{0,70}?\b(?:para|pra|com)\s+(?:a\s+|o\s+)?(?:(?:nossa|nosso|minha)\s+)?(?:equipe|time|eles|elas|atendente|atendentes|colegas|pessoal|responsaveis?|humanos?|setor)\b|\b(?:avisei|avisamos|informei|comuniquei)\s+(?:a|o)\s+(?:nossa\s+)?(?:equipe|time)\b/;
/** Repasse AFIRMADO (regra 0a, `handoff_claim` sem repasse aberto): também "passei seu pedido" sem destino. */
const HANDOFF_PASS = new RegExp(
  `${HANDOFF_PASS_TEAM.source}|\\b(?:passei|passamos|repassei|repassamos|encaminhei|encaminhamos|transferi|transferimos)\\s+(?:o\\s+|a\\s+|seu\\s+|sua\\s+)?(?:pedido|solicitacao|recado|caso)\\b`
);
/**
 * Rodada de acertos (simulação de 10/12, 3 barradas): "Já passei seu pedido e eles te chamam", "Já passei o pedido de remarcação pra ela":
 * o objeto de "passei" é o PEDIDO (repasse), não um horário. 3ª revisão do #259 (B2, forma FECHADA): a frase INTEIRA tem de ser
 * [abertura curta] + "passei/encaminhei/repassei o/seu pedido|caso|solicitação|recado" [de troca/remarcação/cancelamento] + só as
 * continuações da lista: destino ("para a equipe/eles/ela"), "e eles/a equipe te chamam|respondem|retornam|confirmam [em breve/por aqui]
 * [para combinar o novo dia/horário]", "aguarde o retorno", e um "tá bom/ok" no fim. Qualquer outra palavra volta à regra da base (repasse
 * só com a equipe como destino, `HANDOFF_PASS_TEAM`). Isenta, a frase vira `HANDOFF_PASS` (sem repasse aberto, barra como `handoff_claim`).
 */
const PASSEI_CLOSED = new RegExp(
  "^(?:(?:pronto|prontinho|certo|combinado|ok|perfeito|entendi|beleza|feito|ja)\\s+)*" +
    "(?:passei|encaminhei|repassei)\\s+(?:o\\s+|a\\s+|seu\\s+|sua\\s+)?(?:pedido|caso|solicitacao|recado)" +
    "(?:\\s+de\\s+(?:troca|remarcacao|reagendamento|cancelamento))?" +
    "(?:\\s+(?:para|pra)\\s+(?:a\\s+|o\\s+)?(?:(?:nossa|nosso)\\s+)?(?:equipe|time|eles|elas|ela|ele|atendente|recepcao))?" +
    "(?:\\s+(?:e\\s+)?(?:eles|elas|ela|ele|a\\s+equipe|o\\s+time)\\s+(?:ja\\s+)?(?:te\\s+)?(?:chamam|chama|respondem|responde|retornam|retorna|confirmam|confirma)" +
    "(?:\\s+(?:em\\s+breve|por\\s+aqui|aqui))?(?:\\s+(?:para|pra)\\s+combinar\\s+(?:o|um)\\s+novo\\s+(?:dia|horario))?" +
    "|\\s+(?:e\\s+)?(?:aguarde|e\\s+so\\s+aguardar)\\s+o\\s+retorno(?:\\s+(?:deles|delas|dela|da\\s+equipe))?)?" +
    "(?:\\s+(?:ta\\s+bom|ok|certo|ta))?$"
);
/**
 * "Já passei seu pedido pro Marcos, com a queixa dela": o destino é uma PESSOA da equipe pelo nome. Lido no texto ORIGINAL: só nome com inicial
 * maiúscula, que não seja mês, dia, feriado, turno, número nem lugar. Só com o repasse criado e sem dia, turno nem hora na frase (quem chama confere).
 */
const HANDED = "(?:(?:o\\s+|seu\\s+)?(?:pedido|caso|recado)|(?:a\\s+|sua\\s+)?mensagem(?:\\s+e\\s+(?:essas|suas|as)\\s+(?:contas|datas|perguntas|dúvidas))?)";
const PASSEI_TO_PERSON = new RegExp(
  `(?<!\\p{L})[Pp]assei\\s+${HANDED}\\s+(?:pro|pra|para\\s+[oa]|para)\\s+(?:(?:Dra?|Sra?|Prof[a]?)\\.?\\s+)?(\\p{Lu}\\p{Ll}{2,})(?!\\p{L})|(?<!\\p{L})[Pp]assei\\s+${HANDED}\\s+(?:para|pra)\\s+(el[ea])(?!\\p{L})|(?<!\\p{L})[Pp]assei\\s+${HANDED}\\s+à\\s+(?:nossa\\s+)?(equipe)(?!\\p{L})`,
  "u"
);
/** "Sobre os valores e o acerto das sessões, passei para o Marcos": o assunto é dinheiro, e o que se passou é ele. */
const MONEY_TO_PERSON = /^\P{L}*[Ss]obre\s+(?:[oa]s?\s+)?(?:valor(?:es)?|preços?|pagamento|desconto|acerto)(?!\p{L})(?![^,]*(?:seu|sua|seus|suas)\s)[^,\d]{0,60},\s*(?:já\s+)?passei\s+(?:pro|pra|para\s+[oa])\s+(\p{Lu}\p{Ll}{2,})(?!\p{L})/u;
/** Motivo do repasse antes dele: "para hoje está muito em cima da hora, mas já passei…". O "para hoje" é do motivo, não destino de mudança. */
const WHY_HANDED = /\b(?:em\s+cima\s+da\s+hora|antecedencia|preciso\s+ver\s+com)\b/;
const NOT_A_PERSON =
  /^(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|domingo|segunda|terca|quarta|quinta|sexta|sabado|hoje|amanha|depois|dia|mes|ano|semana|feriado|natal|pascoa|carnaval|reveillon|corpus|finados|tiradentes|independencia|manha|tarde|noite|meio|meia|fim|final|inicio|comeco|turno|turma|periodo|horario|hora|agenda|data|mais|logo|breve|outr[oa]|proxim[oa]|primeir[oa]|ultim[oa]|uma|duas|dois|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta|sala|unidade|clinica|loja|filial|centro|matriz|consultorio|estudio|salao|shopping|bairro|zona)$/;
/** "…e ele já remarcou", "…que já trocou seu horário", "…já está resolvido": depois do repasse, a mudança dita como FEITA por outra pessoa. */
const DONE_BY_OTHER =
  /(?<!\b(?:voce|vc|cliente)\s)(?<!\b(?:voce|vc|cliente)\sja\s)\b(?:remarc|cancel|desmarc|troc|mud|reagend|adi|antecip|alter|transfer)(?:ou|aram|iu|iram)\b|\b(?:ja\s+resolv(?:eu|eram)|ja\s+(?:esta|ta|foi|ficou)\s+(?:tudo\s+)?(?:resolvid|remarcad|cancelad|desmarcad|trocad|mudad|reagendad|alterad|feit|cert)[oa])\b/;
const saysDone = (n: string) => {
  const at = n.search(DONE_BY_OTHER);
  return at >= 0 && !isHedged(n, at);
};
/** "…e ele já marcou", "…e já deu o ok", "…deu certo", "…já está liberado": depois do repasse, a marcação ou o aval dito como FEITO. Futuro e condição ("ele confirma", "assim que ele confirmar") não casam. */
const BOOKED_BY_OTHER =
  /(?<!\b(?:voce|vc|cliente)\s)(?<!\b(?:voce|vc|cliente)\sja\s)(?:\b(?:marc|agend|reserv|encaix|confirm|aprov|autoriz|liber|separ|segur|guard|coloc|bot|acert|top|aceit)(?:ou|aram)\b|\bconsegu(?:iu|iram)\b|\bf(?:ez|izeram)\s+(?:a|o|sua|seu)\s+(?:reserva|marcacao|agendamento|encaixe)\b|\b(?:disse|respondeu|falou)\s+que\s+sim\b|\bfech(?:ou|aram)\b(?!\s+(?:por\s+)?hoje)|\bgarant(?:iu|iram)\b|\bde(?:u|ram)\s+(?:(?:o|um|seu)\s+)?(?:ok|okay|aval|sinal\s+verde)\b|\bdeu\s+(?:tudo\s+)?certo\b|\b(?:esta|ta|foi|ficou)\s+(?:tudo\s+)?(?:marcad|agendad|reservad|encaixad|confirmad|aprovad|autorizad|liberad|garantid)[oa]\b)/;
const saysBooked = (n: string) => {
  const at = n.search(BOOKED_BY_OTHER);
  return at >= 0 && !isHedged(n, at);
};
const DAY_PART = /(?<!\bboa )\b(?:manha|tarde|noite|turno|semana|mes|feriado)\b/;
function passedToPerson(raw: string, n: string): boolean {
  const m = PASSEI_TO_PERSON.exec(raw.normalize("NFC")) ?? MONEY_TO_PERSON.exec(raw.normalize("NFC"));
  const name = m?.[1] ?? m?.[2] ?? m?.[3];
  // "…pro Marcos ver se consegue hoje": o dia é do que ele vai conferir, não o destino
  const at = n.search(/\bpassei\b/);
  const why = WHY_HANDED.test(n.slice(0, Math.max(at, 0))) ? n.slice(0, at).replace(/\b(?:(?:para|pra)\s+)?(?:hoje|agora|amanha)\b(?:\s+(?:a\s+(?:tarde|noite)|de\s+manha|cedo))?/g, " ") + n.slice(at) : n;
  const said = why.replace(/\bver\s+se\b.*$/, " ").replace(/^\s*sobre\s[^,]*,/, " ");
  return !!name && !NOT_A_PERSON.test(norm(name)) && !NOW_IS.test(n) && !MOVE_TARGET.test(said) && !DAY_CITED.test(said) && !DAY_PART.test(said) && !CATALOG_PERIOD_CITED.test(said);
}
/** Frase normalizada só com palavras (pontuação vira espaço), para os moldes fechados. */
function wordsOnly(n: string): string {
  return n
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
const NOW_IS = /\b(?:agora\s+(?:e|eh|fica|ficou|vai ser|sera)|ficou|fica|ficara|vai ficar)\b/;
/** "com hora marcada para quinta": com o dia, deixa de ser a regra da casa. */
const MARKED_FOR_DAY = /^\s+(?:para|pra|nesta|nessa)\s+(?:o\s+|a\s+)?(?:segunda|terca|quarta|quinta|sexta|sabado|domingo|amanha|hoje|dia\s+\d)/;
/** "para quarta", "pra dia 25", "para as 9h": destino de uma mudança de horário. */
const MOVE_TARGET = /\b(?:para|pra)\s+(?:o\s+|a\s+|as\s+)?(?:segunda|terca|quarta|quinta|sexta|sabado|domingo|amanha|hoje|dia\s+\d|\d)/;
/** "A equipe cuida / resolve / responde": o que a equipe fará depois do repasse. */
const HANDOFF_TEAM_ACTS = /\b(?:equipe|eles|elas|time)\b[^.!?]{0,40}\b(?:cuid\w+|resolv\w+|respond\w+|retorn\w+|confirm\w+|avali\w+|vao|vai|ira|irao)\b/;
const PAYMENT_CUE = /\b(?:pagamento|pix|comprovante|boleto|cartao|transferencia|compra|cadastro|recebimento|fatura|cobranca|valor)\b/;
const SCHEDULE_NOUN = /\b(?:horario|horarios|consulta|consultas|sessao|sessoes|atendimento|vaga|vagas|agendamento|reserva|marcacao|avaliacao|visita|agenda)\b/;
/** "os horários marcados no site podem estar desatualizados": o plural genérico não é afirmação sobre ESTE cliente. */
const GENERIC_PLURAL = /\b(?:horarios|agendamentos|consultas|sessoes|atendimentos|vagas)\s+(?:ja\s+)?(?:marcad|agendad|reservad|confirmad)/;
/** Pedido AGUARDANDO a equipe: o que a frase pode dizer. */
const PENDING_OK = /\b(?:registrad[oa]s?|registrei|registramos|aguard\w+|pendente|pedido|solicit\w+|sera confirmad\w*|a equipe (?:vai|ira|ainda vai|confirma|confirmara|ira confirmar)|equipe confirm(?:a|ar|ara))\b/;
/**
 * Bloco 3 (só com `ClaimState.presence`): a IA AFIRMA que a presença foi confirmada/registrada ("confirmei a/sua presença", "a presença
 * está confirmada", "presença confirmada", "está confirmada a sua presença", "anotei que você vem"). Texto já normalizado. A ÚNICA exceção
 * é a presença de um TERCEIRO ("a presença de acompanhante fica garantida"): ver `presenceOfThirdParty` ("presença de vocês" é o cliente).
 */
const PRESENCE_CLAIM =
  /\b(?:confirmei|confirmamos|registrei|registramos|anotei|anotamos|marquei)\s+(?:a\s+)?(?:sua\s+|tua\s+)?presenca\b|\bpresenca\s+(?:ja\s+)?confirmad\w*|\bpresenca\b(?:(?!\b(?:nao|nem|sem)\b)[^.!?]){0,40}?\b(?:esta|ta|foi|fica|ficou|segue|continua)\s+(?:(?:ja|sim|bem|tudo)\s+)*(?:confirmad|registrad|anotad|garantid)\w*|\b(?:esta|ta|foi|fica|ficou)\s+(?:ja\s+)?(?:confirmad|registrad|anotad|garantid)\w*\s+(?:a\s+)?(?:sua\s+|tua\s+)?presenca\b|\b(?:anotei|anotamos|registrei)\s+(?:aqui\s+)?que\s+(?:voce|vc)\s+(?:vai|vem|vira|comparece|estara)\b/g;
/** "presença de/do/da <alguém que não é o cliente>" (acompanhante, responsável, um menor…). "de vocês"/"sua" é o cliente. */
const THIRD_PARTY_AFTER = /^\s+(?:de|do|da|dos|das)\s+(?!(?:voce|voces|vc|vcs|sua|seu|tua|teu|suas|seus)\b)\w/;

/** Primeira afirmação de presença DO CLIENTE na frase (índice), ou `-1`. Pula a presença de terceiro e o trecho com hedge. */
function presenceClaimAt(n: string): number {
  for (const m of n.matchAll(PRESENCE_CLAIM)) {
    const at = m.index ?? 0;
    const p = m[0].indexOf("presenca");
    if (p >= 0 && THIRD_PARTY_AFTER.test(n.slice(at + p + "presenca".length))) continue;
    if (isHedged(n, at)) continue;
    return at;
  }
  return -1;
}
/** B3 (só com as tools de mudança ligadas): "Pedi a troca para quinta e a equipe confirma" também é frase de pedido aguardando a equipe. */
const PENDING_OK_CHANGE = /\b(?:pedi|pedimos)\b/;
/**
 * Rodada de acertos: com PEDIDO DE TROCA pendente (`changes.proposed`), a frase sobre o horário proposto também pode dizer "foi pedida",
 * "solicitada", "aguarda a aprovação". Nunca "troca" sozinha ("Troca para quarta às 14h feita" não é pedido).
 */
const PENDING_OK_PROPOSAL =
  /\b(?:pedid[oa]s?|solicitad[oa]s?|aguard\w+|pendente|(?:quando|assim que|se|ate|ate que|falta|faltando)\s+a\s+equipe\s+(?:aprovar|confirmar|decidir|responder))\b/;
/** Revisão do #259 (P2): promessa de aprovação ("a equipe aprova com certeza") nunca é frase de pedido. */
const APPROVAL_PROMISE = /\b(?:com certeza|certamente|garantid[oa]s?|garanto|pode contar|sem duvida|vai aprovar|aprova sim|aprovam sim)\b/;
const PENDING_QUALIFIER = /\b(?:aguard\w*|pendente|pedido|solicit\w*|equipe)\b/;
/** Oferta ou pergunta: o que a frase pode dizer sobre um horário só OFERTADO. */
const POSSESSIVE_SLOT = /\b(?:seu|sua)\s+(?:horario|consulta|sessao|vaga|aula|atendimento|avaliacao)\s+(?:e|eh|ficou|fica|sera)\b/;
const OFFER_VERB = /\b(?:tenho|temos|ha|tem|consigo|conseguimos|encaixo|encaixamos|oferec\w+|disponivel|disponiveis|vagas?|opcao|opcoes|livres?|que tal|pode ser|prefere|qual (?:horario|dia|fica)|horarios?)\b|\b(?:posso|podemos)\s+(?:te\s+)?(?:oferecer|marcar|encaixar|reservar|agendar|registrar|anotar)\b/;
/** Hedge de oferta: promessa futura, desejo, condição, negação. */
const OFFER_HEDGE = /\b(?:vou|vamos|posso|podemos|gostaria|quer|prefere|se|caso|assim que|quando|nao|ainda nao|sem|talvez|depende|preciso|precisa)\b/;
/** Última frase pede a confirmação do cliente: a anterior é um read-back, não um fechamento. */
const CONFIRM_QUESTION = /\b(?:posso (?:registrar|reservar|marcar|seguir|confirmar|anotar|fechar|prosseguir)|podemos (?:registrar|reservar|marcar|seguir|fechar)|confirma\b|esta certo|certo\b|correto\b|pode ser\b|ok\b|fechamos|e isso|e esse|e essa|quer que eu (?:registre|reserve|marque|anote)|devo (?:registrar|reservar|marcar|seguir))/;
/** "…, tá?", "…, certo?": pergunta-eco; o que vem antes continua sendo afirmação. */
const TAG_QUESTION = /,\s*(?:ta|tá|ne|né|certo|ok|combinado|beleza|tudo bem|viu|fechou|fechado|blz|entendeu|pode ser)\s*\?\s*$/i;

/**
 * Pergunta-eco: "Marcado para terça às 10h, tá bom?", "Pronto, já marquei, tá bom?": a cauda curta depois da última vírgula é só o
 * pedido de aval (≤ 3 palavras, sem hora) e o que vem antes tem marcador forte, então AFIRMA. Pergunta de verdade não tem as duas coisas.
 */
function isEchoQuestion(raw: string, term: string): boolean {
  if (!term.includes("?")) return false;
  const at = raw.lastIndexOf(",");
  if (at < 0) return false;
  const tail = raw.slice(at + 1).trim();
  if (!tail || /\d/.test(tail) || tail.split(/\s+/).length > 3) return false;
  const head = norm(raw.slice(0, at));
  if (markersIn(head).some((h) => h.level === "strong")) return true;
  // "Remarquei pra quinta às 15h, tá bom?": mudança afirmada também não vira pergunta pelo "tá bom?".
  return [CHANGE_CLAIM, CANCEL_CLAIM].some((re) => {
    re.lastIndex = 0;
    const m = re.exec(head);
    return m !== null && !isHedged(head, m.index);
  });
}

type Hit = { level: Level; needsMention: boolean; readback: boolean; domain: boolean; generic: boolean };

/** "Se der certo, fica marcado": a frase ABRE com a condição (no começo da oração, "se" não reflexivo) e o marcador está nela ou na oração seguinte. */
const REFLEXIVE_SE = /^se\s+(?:preocup|esqueca|apresse|incomod|sinta|lembre|atras|assust|canse|confund)/;
function conditionCovers(before: string): boolean {
  const clauses = before.split(/[,;:()—]/).map((c) => c.trim());
  const first = clauses[0] ?? "";
  if (!CONDITION_OPENER_AT_START.test(first) || REFLEXIVE_SE.test(first)) return false;
  return clauses.length - 1 <= 1;
}

function isHedged(sentence: string, at: number): boolean {
  const before = sentence.slice(0, at);
  if (conditionCovers(before)) return true;
  const clause = before.split(/[,;:()—]/).pop() ?? "";
  return HEDGE_BEFORE.test(clause.trim().split(/\s+/).slice(-6).join(" ")) || HEDGE_RIGHT_BEFORE.test(`${clause.trimEnd()} `);
}

/** A oração (partida por vírgula, `;`, `:`, travessão, "e", "mas") que contém a posição `at` da frase normalizada tem marcador forte? */
function clauseHasStrongMarker(n: string, at: number): boolean {
  const sep = /[,;:()—]|\b(?:e|mas|porem)\b/g;
  let from = 0;
  let to = n.length;
  for (const m of n.matchAll(sep)) {
    const i = m.index ?? 0;
    if (i < at) from = i + m[0].length;
    else {
      to = i;
      break;
    }
  }
  return markersIn(n.slice(from, to)).some((h) => h.level === "strong");
}

function markersIn(n: string): Hit[] {
  const out: Hit[] = [];
  for (const m of MARKERS) {
    m.re.lastIndex = 0;
    for (const found of n.matchAll(m.re)) {
      if (!m.noHedge && isHedged(n, found.index ?? 0)) continue;
      // "cadastro confirmado", "pagamento confirmado": o assunto do marcador não é horário.
      const near = (n.slice(0, found.index ?? 0).split(/[,;:()—]/).pop() ?? "").trim().split(/\s+/).slice(-5).join(" ");
      if (PAYMENT_CUE.test(near)) continue;
      if (m.notAfter && m.notAfter.test((n.slice(0, found.index ?? 0).split(/[,;:()—]/).pop() ?? "").trim()) && !(m.exemptOnlyWithoutTime && (extractAiTimes(n).length > 0 || MARKED_FOR_DAY.test(n.slice((found.index ?? 0) + found[0].length))))) continue;
      out.push({ level: m.level, needsMention: m.needsMention === true, readback: m.readback === true, domain: m.domain === true, generic: m.generic === true });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Remarcação / cancelamento afirmados: barrados, salvo com a mudança REAL feita (B3: tools de remarcar/cancelar) ou relato do estado
// ---------------------------------------------------------------------------

const CHANGE_CLAIM = new RegExp(
  `\\b(?:remarc(?:ad[oa]\\w*|amos)|remarquei|reagend(?:ad[oa]\\w*|ei|amos)|troquei|trocad[oa]\\w*|trocamos|mudei|mudad[oa]\\w*|mudamos|(?<!que )passei (?:o|seu|sua|a|para|pra)|passou (?:para|pra)|transferid[oa]\\w*|transferi|transferimos|adiei|adiad[oa]\\w*|adiamos|antecipei|antecipad[oa]\\w*)\\b`,
  "g"
);
const CANCEL_CLAIM = /\b(?:cancelei|cancelad[oa]\w*|cancelamos|desmarquei|desmarcad[oa]\w*|desmarcamos)\b/g;
const FIRST_PERSON_CHANGE = /^(?:cancelei|desmarquei|remarquei|reagendei|troquei|cancelamos|desmarcamos|remarcamos|reagendamos|trocamos)$/;
const SUBJECT_FICA = /\b(?:horario|consulta|sessao|atendimento|agendamento)\b[^.!?]*\b(?:fica|ficou) (?:para|pra)\b/;
const INSTEAD_OF = /\b(?:em vez de|ao inves de)\b/;

/** "Cancelado!", "Prontinho, desmarcado.": a frase É o particípio (com no máximo uma interjeição de fechamento), sem substantivo. */
const BARE_CHANGE = /^(?:(?:pronto|prontinho|feito|ok|certo|beleza|tudo certo|perfeito)\s*,?\s*)?(?:ja\s+)?(?:cancelad|desmarcad|remarcad|reagendad)[oa]s?\s*$/;

/**
 * Lastro da frase de mudança (B3). `cancel`: "cancelei/desmarquei" (1ª pessoa) e o particípio valem; `change`: "remarquei/troquei/passou
 * para" valem. `decided`: só o relato em 3ª pessoa ("foi cancelado") do estado (recusado/cancelado), como antes.
 */
type ChangeBacking = { decided: boolean; cancel: boolean; change: boolean };

/** A frase AFIRMA mudança ou cancelamento de um agendamento sem o lastro de uma mudança real (ou do estado) para ela. */
function claimsChange(n: string, hasMention: boolean, hasOfferVerb: boolean, handoff: boolean, toPerson: string | null, backing: ChangeBacking = { decided: false, cancel: false, change: false }): boolean {
  const decidedOk = backing.decided;
  const nounOrTime = SCHEDULE_NOUN.test(n) || hasMention || /\bpedido\b/.test(n);
  // "Já passei seu pedido para a equipe" com o repasse criado é verdade: o alvo de "passei/transferi" é a equipe, não outro horário.
  const handoffMatch = handoff ? HANDOFF_PASS_TEAM.exec(n) : null;
  const handoffAt = handoffMatch ? handoffMatch.index : -1;
  const handoffEnd = handoffMatch ? handoffMatch.index + handoffMatch[0].length : -1;
  if (HANDOFF_PASS.test(n) && saysDone(n) && !backing.cancel && !backing.change && !backing.decided) return true;
  for (const re of [CHANGE_CLAIM, CANCEL_CLAIM]) {
    re.lastIndex = 0;
    for (const m of n.matchAll(re)) {
      if (isHedged(n, m.index ?? 0)) continue;
      // "O pedido de quarta às 14h foi cancelado" quando o estado MESMO diz que foi recusado/cancelado/venceu: é verdade (só não vale em 1ª pessoa).
      if (decidedOk && re === CANCEL_CLAIM && !FIRST_PERSON_CHANGE.test(m[0])) continue;
      // B3: a IA cancelou/remarcou DE VERDADE o que a frase cita (ou, sem horário, nesta rodada): "cancelei", "remarquei para Y" são verdade.
      if (re === CANCEL_CLAIM && backing.cancel) continue;
      if (re === CHANGE_CLAIM && backing.change) continue;
      // "passei seu pedido": repasse só na forma FECHADA (`PASSEI_CLOSED`, a frase inteira); o lastro do repasse é a regra 0a. Fora dela,
      // vale a regra da base (abaixo: só com a equipe como destino).
      if (re === CHANGE_CLAIM && /^passei\b/.test(m[0]) && PASSEI_CLOSED.test(wordsOnly(n))) continue;
      if (handoff && !hasMention && re === CHANGE_CLAIM && /^passei\b/.test(m[0]) && toPerson !== null && passedToPerson(toPerson, n)) continue;
      // com a equipe como destino, "… e agora é/ficou quinta às 15h" continua mudança (aperto: a base deixava passar)
      if (re === CHANGE_CLAIM && /^passei\b/.test(m[0]) && NOW_IS.test(n) && hasMention) return true;
      if (
        handoffAt >= 0 &&
        re === CHANGE_CLAIM &&
        /^(?:passei|passou|transferi|transferimos|transferid)/.test(m[0]) &&
        (m.index ?? 0) >= handoffAt - 1 &&
        (m.index ?? 0) <= handoffAt + 20 &&
        // "passei seu horário para quarta às 9h30 com eles": o alvo de "para" é um dia, então é remarcação, não repasse.
        !MOVE_TARGET.test(n.slice(m.index ?? 0, handoffEnd))
      ) {
        continue;
      }
      // "Cancelei pra você", "Já desmarquei a de terça": primeira pessoa sem hedge é afirmação mesmo sem substantivo nem hora.
      if (nounOrTime || FIRST_PERSON_CHANGE.test(m[0]) || BARE_CHANGE.test(n.trim())) return true;
    }
  }
  if (SUBJECT_FICA.test(n) && !isHedged(n, n.search(/\b(?:fica|ficou) (?:para|pra)\b/)) && !backing.change) return true;
  return INSTEAD_OF.test(n) && hasMention && !hasOfferVerb;
}

// ---------------------------------------------------------------------------
// Horários citados × horários conhecidos
// ---------------------------------------------------------------------------

type Match = "inventado" | "oferta" | "pendente" | "marcado" | "conhecimento" | "decidido";

function sameTime(k: KnownTime, m: TimeMention, today: string): boolean {
  return k.timeMin === m.timeMin && (m.day === undefined || dayMatches(m.day, k.localDate, today));
}

/** Prioridade: reserva desta rodada > agendamento existente > oferta. Hora sem dia compara só a hora. */
/**
 * Ao AFIRMAR ("marcado", `closing`), dia da semana sem data só vale se o agendamento cai nos próximos 7 dias: "segunda às 10h" com o agendamento em
 * 30/11 e hoje 21/11 (a próxima segunda é 23/11) é outra semana. Com a data dita ("30/11") não há dúvida.
 */
function weekOk(k: KnownTime, m: TimeMention, today: string, closing: boolean): boolean {
  if (!closing || m.day?.kind !== "weekday") return true;
  const days = diffLocalDays(today, k.localDate);
  return days >= 0 && days <= 7; // 7 = o mesmo dia da semana de hoje (hoje ou daqui a uma semana: ambíguo, aceita)
}

function classify(m: TimeMention, st: ClaimState, today: string, n: string, closing = false): Match {
  const r = st.booked.filter((k) => sameTime(k, m, today) && weekOk(k, m, today, closing));
  const e = st.existing.filter((k) => sameTime(k, m, today) && weekOk(k, m, today, closing));
  const hit = r.length > 0 ? r : e;
  if (hit.length > 0) return hit.some((k) => k.status === "scheduled") ? "marcado" : "pendente";
  if (st.offered.some((k) => sameTime(k, m, today))) return "oferta";
  if (st.decided?.some((k) => sameTime(k, m, today))) return "decidido";
  // B3: o horário ANTIGO de uma troca feita é conhecido e já não vale (afirmar que ele está marcado é falso, como um decidido).
  if (st.changes?.rescheduled?.some((r) => sameTime(r.from, m, today))) return "decidido";
  // Hora fixa do CONHECIMENTO da org (turmas, funcionamento): descrevê-la não é oferecer vaga; "tenho 18h" continua barrado.
  // Só DESCREVE quando a frase não fecha nem afirma nada: com marcador de fechamento a hora do conhecimento vale como inventada.
  if (!closing && st.knowledgeTimes?.includes(m.timeMin) && !ASSERT_AVAIL.test(n)) return "conhecimento";
  return "inventado";
}

// ---------------------------------------------------------------------------
// Profissional/sala citado junto do horário
// ---------------------------------------------------------------------------

/** Oração que cita o profissional para dizer que ele NÃO atende ("o Tato está de folga", "com o Léo não tenho"). */
const NEGATES_RESOURCE = /\b(?:nao|nem|sem|ninguem|folga|ferias|ausente|ausentes|indisponivel|indisponiveis|ocupad[oa]s?|lotad[oa]s?|exceto|menos)\b/;

const TITLES = new Set(["dr", "dra", "doutor", "doutora", "sr", "sra", "prof", "profa", "professor", "professora"]);
const GENERIC_FIRST = new Set([
  "sala", "consultorio", "cadeira", "box", "maca", "studio", "estudio", "room", "mesa", "equipamento", "quadra", "salao", "espaco", "unidade",
  // palavras comuns de nome de recurso: "Maca Nova", "Box Principal", "Profissional 2" nunca viram apelido
  "principal", "profissional", "nova", "novo", "grande", "pequena", "auxiliar", "vip", "premium", "externa", "externo", "interna", "interno", "terapeuta", "dentista", "barbeiro", "barbeira", "medico", "medica", "atendente", "doutor", "doutora", "equipe", "atendimento", "fisio", "massagista",
]);

const PAIR_STOP = new Set(["de", "da", "do", "das", "dos", "e", "a", "o"]);
const wordsOf = (name: string) => norm(name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean);

/**
 * Formas pelas quais o cliente/IA cita cada recurso: o nome inteiro, o nome sem título e cada PALAVRA do nome que seja só dele
 * (≥ 3 letras, não genérica e que não apareça no nome de outro recurso). "Terapeuta Carla" vira "terapeuta carla" e "carla", nunca
 * "terapeuta" (que serve a todas as terapeutas); "Léo Silva" e "Léo Souza" ficam com "silva" e "souza" (o "léo" sozinho é ambíguo).
 */
export function buildAliasIndex(names: readonly string[], serviceNames: readonly string[] = []): Array<{ key: string; aliases: string[] }> {
  // Palavra de NOME DE SERVIÇO não é apelido de recurso ("Sala de pilates" × "aula de pilates em grupo").
  const serviceWords = new Set(serviceNames.flatMap((sv) => wordsOf(sv)));
  const count = new Map<string, number>();
  for (const name of names) for (const w of new Set(wordsOf(name))) count.set(w, (count.get(w) ?? 0) + 1);
  // Pares de palavras seguidas ("marcos silva" de "Dr. Marcos Silva Junior"): o nome CURTO que a oferta carrega pode ter mais de uma palavra.
  const pairs = (rest: string[]) => rest.slice(1).map((w, i) => `${rest[i]} ${w}`);
  const pairCount = new Map<string, number>();
  for (const name of names) for (const x of new Set(pairs(wordsOf(name).filter((w) => !TITLES.has(w))))) pairCount.set(x, (pairCount.get(x) ?? 0) + 1);
  return names.map((name) => {
    const words = wordsOf(name);
    const rest = words.filter((w) => !TITLES.has(w));
    const out = new Set<string>();
    if (words.length > 0) out.add(words.join(" "));
    if (rest.length > 0) out.add(rest.join(" "));
    for (const w of rest) if (w.length >= 3 && !GENERIC_FIRST.has(w) && !serviceWords.has(w) && !/^\d+$/.test(w) && count.get(w) === 1) out.add(w);
    for (const x of pairs(rest)) if (pairCount.get(x) === 1 && x.split(" ").every((w) => !GENERIC_FIRST.has(w) && !PAIR_STOP.has(w) && !serviceWords.has(w) && !/^\d+$/.test(w))) out.add(x);
    return { key: resourceKey(name), aliases: [...out] };
  });
}

/** Chave estável do recurso (nome normalizado inteiro): é o que a oferta nomeada carrega em `KnownTime.resource`. */
export const resourceKey = (name: string): string => norm(name).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).join(" ");

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Recursos citados na frase (normalizada). */
export function citedResources(n: string, index: ReturnType<typeof buildAliasIndex>): string[] {
  const out: string[] = [];
  for (const { key, aliases } of index) {
    if (aliases.some((a) => new RegExp(`(?:^|[^a-z0-9])${escapeRe(a)}(?![a-z0-9])`).test(n))) out.push(key);
  }
  return out;
}

/** Título que pode vir entre a preposição e o nome ("o OK da Dra. Helena"). */
const TITLE_OPT = "(?:(?:dr|dra|sr|sra|prof|profa|doutor|doutora|professor|professora)\\.?\\s+)?";
/** "aguarda o OK do X", "falta a confirmação da X": X é quem APROVA. Só com a espera dita ("tenho o OK do X" é afirmação de aprovado). */
const WAITS_APPROVAL_BEFORE = new RegExp(
  `\\b(?:aguard\\w+|esperando|pendente|falta|faltando|depende|dependem|assim que (?:vier|chegar|sair|tiver|tivermos))\\b[^,;:()—]{0,30}?\\b(?:ok|okay|aval|aprovacao|confirmacao|retorno|resposta|liberacao)\\s+(?:final\\s+)?(?:do|da|de)\\s+${TITLE_OPT}$`
);
/** "o X confirma", "o X vai te responder": presente ou futuro. Passado ("confirmou", "aprovou") e "já confirma" ficam de fora. */
const APPROVES_AFTER = /^\s+(?:(?:vai|ira|precisa|ainda|so)\s+){0,2}(?:te\s+)?(?:confirma|confirmar|confirmara|aprova|aprovar|aprovara|responde|responder|respondera|retorna|retornar|retornara|avisa|avisar|avisara|libera|liberar|valida|validar)\b/;
/** Antes do nome, na frase: "com o X", "não precisa do OK do X", "já tenho". Negação ou companhia desfazem a isenção. */
const APPROVER_BLOCK_BEFORE = new RegExp(`\\b(?:com|nao|nem|sem|ja)\\s+(?:\\w+\\s+){0,2}${TITLE_OPT}$`);
/**
 * Molde FECHADO do que pode vir depois do nome (ou do verbo dele) até o fim da frase: só "por aqui", "com você", o dia e a hora do pedido, "te
 * aviso". Qualquer outra palavra ("…do Davi, SEU MASSAGISTA", "e já te massageia", "que assume a sessão") desfaz a isenção.
 */
const APPROVER_TAIL_WORDS = new Set(
  ("por aqui la com voce vc em breve seguida logo ainda hoje amanha para pra pro de do da o a as os seu pedido horario confirmar fechar e eu assim que tiver te lhe " +
    "aviso avisamos retorno retornamos segunda terca quarta quinta sexta sabado domingo feira dia h hs min manha tarde noite meio").split(" ")
);
const approverTail = (tail: string) => (tail.match(/[a-z]+|[^a-z0-9\s.,:/()-]/g) ?? []).every((w) => APPROVER_TAIL_WORDS.has(w));
const ATTENDS =
  /\b(?:atende|atender|atendera|atendid[oa]|te (?:espera|aguarda|ve|recebe)|quem (?:vai|te|faz)|profissional|massagista|(?:masso|fisio)?terapeuta|barbeir[oa]|cabeleireir[oa]|dentista|medic[oa]|del[ea])\b/;
/** Em QUALQUER frase da mensagem: alguém atende, ou "ele/ela" que não seja só quem responde ("Ele te avisa por aqui" pode; "ele confirma e faz a sessão", não). */
function attendsAnywhere(n: string): boolean {
  if (ATTENDS.test(n)) return true;
  for (const m of n.matchAll(/\b(?:ele|ela)\b/g)) {
    const rest = n.slice((m.index ?? 0) + m[0].length).split(/[.!?;\n]/)[0];
    const approves = APPROVES_AFTER.exec(rest);
    if (/\b(?:com|por)\s+$/.test(n.slice(0, m.index)) || !approves || !approverTail(rest.slice(approves[0].length))) return true;
  }
  return false;
}

/** A frase cita o recurso SÓ como quem aprova o pedido ("aguarda o OK do X", "o X confirma por aqui")? `n` = frase normalizada; TODA citação tem de ser assim. */
export function citedOnlyAsApprover(n: string, aliases: readonly string[]): boolean {
  if (attendsAnywhere(n)) return false;
  // Do apelido mais longo para o mais curto, sem contar duas vezes o mesmo trecho ("dra helena" e "helena").
  const alt = [...aliases].sort((a, b) => b.length - a.length).map(escapeRe).join("|");
  if (!alt) return false;
  const found = [...n.matchAll(new RegExp(`(?<![a-z0-9])(?:${alt})(?![a-z0-9])`, "g"))];
  return (
    found.length > 0 &&
    found.every((m, i) => {
      const at = m.index ?? 0;
      const before = n.slice(0, at);
      if (APPROVER_BLOCK_BEFORE.test(before)) return false;
      const next = found[i + 1]?.index ?? n.length;
      const after = n.slice(at + m[0].length, next);
      const wait = WAITS_APPROVAL_BEFORE.exec(before);
      if (wait) return !/\b(?:nao|nem|sem|ja)\b/.test(before.slice(0, wait.index).split(/[,;:()—]/).pop() ?? "") && approverTail(after);
      const approves = APPROVES_AFTER.exec(after);
      return approves !== null && approverTail(after.slice(approves[0].length));
    })
  );
}

/**
 * Guard e juiz usam ESTA regra: na mensagem inteira o recurso só aparece como quem aprova, ninguém "atende", e todo horário das frases que o
 * citam é de um pedido PENDENTE (sem hora citada, há um pendente). Oferta ("tenho terça às 10h, o X avisa") e horário já marcado não são isentos.
 */
export function approverOnlyInMessage(text: string, aliases: readonly string[], st: ClaimState): boolean {
  if (attendsAnywhere(norm(text))) return false;
  const index = [{ key: aliases[0] ?? "", aliases: [...aliases] }];
  const today = todayOf(st.now, st.tz);
  const known = [...st.booked, ...st.existing];
  const pending = known.filter((k) => k.status === "pending");
  if (pending.length === 0) return false;
  const citing = splitSentences(text).map((s) => s.raw).filter((raw) => citedResources(norm(raw), index).length > 0);
  return (
    citing.length > 0 &&
    citing.every(
      (raw) =>
        citedOnlyAsApprover(norm(raw), aliases) &&
        extractAiTimes(raw).every((m) => pending.some((k) => sameTime(k, m, today)) && !known.some((k) => k.status === "scheduled" && sameTime(k, m, today)))
    )
  );
}

// ---------------------------------------------------------------------------
// Detector
// ---------------------------------------------------------------------------

/** A frase tem só dia/hora e ligações ("- 08:00", "Segunda-feira, 15/06:"): item de lista de horários. */
function isBareTimeSentence(n: string): boolean {
  const words = n
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .filter((w) => !/^(?:\d+|\d+h\d*|\d+hs|as|a|e|ou|das|de|dia|da|manha|tarde|noite|feira|segunda|terca|quarta|quinta|sexta|sabado|domingo|hoje|amanha|depois|meio|meia|ponto|hora|horas|oito|nove|dez|onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|uma|duas|tres|quatro|cinco|seis|sete)$/.test(w));
  return words.length === 0;
}

// ---------------------------------------------------------------------------
// Rodada de acertos: hora REPETIDA para negar ou corrigir não é oferta
// ---------------------------------------------------------------------------

/**
 * 3ª revisão do #259 (B1, forma FECHADA): a hora que o servidor não conhece só fica isenta quando a FRASE INTEIRA casa um dos moldes abaixo,
 * palavra por palavra. Qualquer palavra fora do molde, antes OU depois da hora, recusa a isenção (a frase cai na regra de sempre e, se
 * barrada, no texto de segurança). Os moldes:
 *  - EXISTÊNCIA negada: [abertura curta] + "não encontrei/não há/não consta/…" + objeto-horário + HORA + [particípio de registro] + [cauda];
 *  - TÓPICO (só com eco do cliente): "Sobre/Quanto a" + [objeto-horário] + HORA + ":" + "não encontrei/não há/não consta/não tenho" +
 *    [nenhum] + substantivo de horário + [particípio] + [cauda];
 *  - CONFERÊNCIA pedida à equipe (só com eco): [abertura] + "vou pedir/pedi/quer que eu peça" + "para a equipe" + "conferir/verificar/…" +
 *    objeto-horário + HORA + [cauda de retorno];
 *  - CORREÇÃO: [abertura] + [objeto-horário] + "está marcado/consta" + HORA REAL + ["e"] + "não" + HORA NEGADA + [cauda]. A hora negada é
 *    a única fora do servidor; a afirmada tem de ser um horário real.
 * Abertura e cauda são listas curtas (`OPEN`, `TAIL`, `TEAM_TAIL`). Objeto-horário: determinante + possessivo + substantivo de horário.
 */
/** `gap`: o texto entre a palavra anterior e esta (pontuação que o molde precisa ver, como o "não," da correção). */
type Tok = { w: string; at: number; end: number; gap: string };
/** Palavras da frase normalizada com a posição; o ":" vira palavra (marca o tópico). */
function tokensOf(n: string): Tok[] {
  const out: Tok[] = [];
  for (const m of n.matchAll(/[a-z0-9]+(?:[:/][0-9]+)*|:/g)) {
    const at = m.index ?? 0;
    out.push({ w: m[0], at, end: at + m[0].length, gap: n.slice(out.length ? out[out.length - 1].end : 0, at) });
  }
  return out;
}
/** Uma peça do molde: dado o índice, os índices possíveis depois dela. `slot` guarda o trecho casado (horas). */
type El = { next: (t: Tok[], i: number) => number[]; slot?: "neg" | "real" };
type Slots = { neg?: [number, number]; real?: [number, number] };

function seqMatch(t: Tok[], els: El[], k = 0, i = 0, slots: Slots = {}): Slots | null {
  if (k === els.length) return i === t.length ? slots : null;
  const el = els[k];
  for (const j of el.next(t, i)) {
    const r = seqMatch(t, els, k + 1, j, el.slot ? { ...slots, [el.slot]: [i, j] } : slots);
    if (r) return r;
  }
  return null;
}
/** Alternativas de frase ("nao encontrei", "por este numero"): casa a sequência de palavras exata. */
function words(...alts: string[]): El {
  const seqs = alts.map((a) => a.split(" "));
  return {
    next: (t, i) => {
      const out: number[] = [];
      for (const s of seqs) if (s.every((w, k) => t[i + k]?.w === w)) out.push(i + s.length);
      return out;
    },
  };
}
const optional = (e: El): El => ({ next: (t, i) => [...e.next(t, i), i] });
/** Até `max` repetições (zero inclusive). */
function upTo(e: El, max: number): El {
  return {
    next: (t, i) => {
      const seen = new Set<number>([i]);
      let frontier = [i];
      for (let r = 0; r < max; r++) {
        const nxt: number[] = [];
        for (const f of frontier) for (const j of e.next(t, f)) if (!seen.has(j)) (seen.add(j), nxt.push(j));
        frontier = nxt;
      }
      return [...seen].sort((a, b) => b - a);
    },
  };
}
const NUM_WORD = /^(?:uma|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|meio)$/;
const TIME_WORD =
  /^(?:\d+(?:h\d*|hs|min)?|\d+[:/]\d+(?:\/\d+)?|de|da|do|para|pra|pro|no|na|as|a|o|dia|feira|e|meia|manha|tarde|noite|segunda|terca|quarta|quinta|sexta|sabado|domingo|amanha|hoje|depois|proxima|proximo|semana|horas?)$/;
/** Trecho de hora: só palavras de dia/hora/data, com pelo menos um número (ou hora por extenso). */
function timeEl(slot: "neg" | "real"): El {
  return {
    slot,
    next: (t, i) => {
      const out: number[] = [];
      let num = false;
      for (let j = i; j < t.length && (TIME_WORD.test(t[j].w) || NUM_WORD.test(t[j].w)); j++) {
        if (/\d/.test(t[j].w) || NUM_WORD.test(t[j].w)) num = true;
        if (num) out.push(j + 1);
      }
      return out.reverse();
    },
  };
}
const OPEN = upTo(words("olha", "infelizmente", "aqui", "conferi aqui", "verifiquei aqui", "conferi", "verifiquei", "desculpe", "desculpa", "poxa", "entao", "certo", "entendi", "na verdade", "so um ponto", ":"), 3);
const DET = optional(words("o", "a", "os", "as", "um", "uma", "nenhum", "nenhuma"));
const POSS = optional(words("seu", "sua", "seus", "suas", "esse", "essa", "este", "esta"));
const NOUN = words("horario", "horarios", "agendamento", "agendamentos", "consulta", "consultas", "sessao", "sessoes", "reserva", "reservas", "registro", "registros", "aula", "aulas", "atendimento", "atendimentos", "marcacao");
const PARTICIPLE = optional(words("marcado", "marcada", "marcados", "marcadas", "registrado", "registrada", "agendado", "agendada", "reservado", "reservada", "ativo", "ativa"));
const OBJECT: El[] = [DET, POSS, NOUN, optional(words("seu", "sua")), PARTICIPLE];
const TAIL = upTo(
  words("por este numero", "por esse numero", "neste numero", "nesse numero", "com este numero", "com esse numero", "no sistema", "no nosso sistema", "na agenda", "na nossa agenda", "aqui", "por aqui", "no seu nome", "em seu nome", "no seu cadastro"),
  2
);
const EXIST_VERB = [
  optional(words("eu")),
  words("nao encontrei", "nao encontramos", "nao achei", "nao achamos", "nao localizei", "nao localizamos", "nao vejo", "nao vi", "nao consta", "nao constam", "nao aparece", "nao aparecem", "nao existe", "nao ha", "nao estou encontrando", "nao estou vendo", "nao estou achando", "nao consegui encontrar", "nao consegui localizar", "nao consegui achar"),
  optional(words("aqui", "no sistema")),
];
const MOLD_EXIST: El[] = [OPEN, ...EXIST_VERB, ...OBJECT, timeEl("neg"), PARTICIPLE, TAIL];
const MOLD_TOPIC: El[] = [
  words("sobre", "quanto a", "quanto ao", "quanto as", "a respeito de", "a respeito da", "a respeito do"),
  DET,
  POSS,
  optional(NOUN),
  timeEl("neg"),
  words(":"),
  words("nao encontrei", "nao encontramos", "nao achei", "nao localizei", "nao ha", "nao consta", "nao constam", "nao tenho", "nao temos", "nao vejo", "nao aparece"),
  optional(words("aqui", "no sistema")),
  optional(words("nenhum", "nenhuma", "um", "uma")),
  POSS,
  NOUN,
  PARTICIPLE,
  TAIL,
];
const TEAM_TAIL = upTo(
  words("e te retorno", "e te retornar", "e ja te retorno", "e te aviso", "e te avisar", "e te respondo", "e te responder", "e te dou retorno", "e te retorno por aqui", "e ja te retorno por aqui", "e te retorno em breve", "e te aviso por aqui", "ok"),
  1
);
const MOLD_TEAM: El[] = [
  OPEN,
  words("vou pedir", "vou solicitar", "ja pedi", "pedi", "quer que eu peca", "posso pedir", "ja solicitei", "solicitei"),
  words("para a", "pra a", "para", "pra", "a"),
  optional(words("nossa")),
  words("equipe", "recepcao"),
  optional(words("para", "pra")),
  words("conferir", "verificar", "checar", "confirmar", "olhar", "consultar", "ver"),
  DET,
  POSS,
  NOUN,
  optional(words("que voce mencionou", "que voce falou", "que voce disse", "que voce citou")),
  timeEl("neg"),
  TEAM_TAIL,
];
const MOLD_CORRECTION: El[] = [
  OPEN,
  optional({ next: (t, i) => seqMatchPrefix(t, i, OBJECT) }),
  words("esta marcado", "esta marcada", "ta marcado", "ta marcada", "esta agendado", "esta agendada", "consta", "aparece"),
  timeEl("real"),
  optional(words("e", "mas")),
  // 4ª revisão: entre o "não" e a hora negada só espaço ("…14h, não, amanhã às 10h" e "— não —" não são correção)
  { next: (t, i) => (t[i]?.w === "nao" && t[i + 1] && /^\s+$/.test(t[i + 1].gap) ? [i + 1] : []) },
  timeEl("neg"),
  TAIL,
];
/** Fins possíveis de uma sub-sequência (o objeto da correção), sem exigir o fim da frase. */
function seqMatchPrefix(t: Tok[], i: number, els: El[]): number[] {
  let frontier = [i];
  for (const el of els) frontier = [...new Set(frontier.flatMap((f) => el.next(t, f)))];
  return frontier;
}
const inSlot = (t: Tok[], slot: [number, number] | undefined, rel: number) => !!slot && slot[1] > slot[0] && rel >= t[slot[0]].at && rel < t[slot[1] - 1].end;

/** A oração OFERECE: "tenho às 10h", "está livre", "vaga". Hora repetida aqui é oferta e continua exigindo lastro da busca. */
const ECHO_BLOCK_CLAUSE = /\b(?:tenho|temos|consigo|conseguimos|encaixo|encaixamos|disponivel|disponiveis|livres?|sobrou|sobraram|restou|vaga|vagas|que tal|pode ser)\b/;
/** A frase propõe reservar: "posso marcar às 10h?", "quer que eu reserve?". */
const ECHO_BLOCK_SENTENCE = /\b(?:posso|podemos)\s+(?:te\s+)?(?:oferecer|marcar|encaixar|reservar|agendar|registrar|anotar)\b|\bquer que eu\s+(?:marque|reserve|agende|registre|anote|encaixe)\b/;
/** Afirmação disfarçada ("continua", "não foi cancelado", "além do", "é o seu"): nunca isenta, mesmo que algum molde a aceitasse. */
const ECHO_AFFIRM =
  /\b(?:continua\w*|segue|seguem|mantid\w*|nao foi (?:cancelad|desmarcad|alterad|mudad)\w*|nao houve (?:mudanca|alteracao)|nao mudou|nada mudou|sem mudanca|alem d[oa]s?|(?:e|eh)\s+(?:o|a)\s+(?:seu|sua)|(?:e|eh)\s+(?:seu|sua)|diferente\s+d[oa]s?|fora\s+d[oa]s?)\b/;
const ECHO_CLAUSE_SEP = /[,;:()—]|\b(?:mas|porem)\b/g;

/** A oração (vírgula, `;`, `:`, parênteses, travessão, "mas") que contém a posição `at` da frase normalizada. */
function echoClauseAt(n: string, at: number): string {
  let from = 0;
  let to = n.length;
  ECHO_CLAUSE_SEP.lastIndex = 0;
  for (const m of n.matchAll(ECHO_CLAUSE_SEP)) {
    const i = m.index ?? 0;
    if (i < at) from = i + m[0].length;
    else {
      to = i;
      break;
    }
  }
  return n.slice(from, to);
}

/** Os dois dias podem ser o MESMO dia nas próximas duas semanas ("quarta" × "16/12")? Sem dia em um deles, só a hora conta. */
function sameDayRef(a: DayRef | undefined, b: DayRef | undefined, today: string): boolean {
  if (!a || !b) return true;
  for (let i = 0; i < 15; i++) {
    const d = addLocalDays(today, i);
    if (dayMatches(a, d, today) && dayMatches(b, d, today)) return true;
  }
  return false;
}

/**
 * A hora citada (que o servidor não conhece) só é negada/corrigida/levada à equipe nos moldes FECHADOS acima: não é oferta de horário
 * inventado. Antes de tudo: a oração não oferece (`ECHO_BLOCK_CLAUSE`) nem tem marcador forte, a frase não propõe reservar
 * (`ECHO_BLOCK_SENTENCE`) nem afirma disfarçado (`ECHO_AFFIRM`) e, se fecha algo, fecha sobre um horário REAL citado.
 * `isReal(x)`: a hora `x` da mesma frase é um horário real (marcado/pendente).
 */
function echoExempt(s: { n: string; mentions: TimeMention[] }, m: TimeMention, rel: number, relOf: (x: TimeMention) => number, isReal: (x: TimeMention) => boolean, st: ClaimState, today: string, sentenceCloses: boolean, sentenceHasReal: boolean): boolean {
  const clause = echoClauseAt(s.n, rel);
  if (ECHO_BLOCK_CLAUSE.test(clause) || ECHO_BLOCK_SENTENCE.test(s.n) || ECHO_AFFIRM.test(s.n)) return false;
  if (markersIn(clause).some((h) => h.level === "strong")) return false;
  if (sentenceCloses && !sentenceHasReal) return false;
  const echo = (st.customerEcho ?? []).some((c) => c.timeMin === m.timeMin && sameDayRef(m.day, c.day, today));
  const t = tokensOf(s.n);
  const negOnly = (slots: Slots | null) => !!slots && inSlot(t, slots.neg, rel);
  if (negOnly(seqMatch(t, MOLD_EXIST))) return true;
  if (echo && negOnly(seqMatch(t, MOLD_TOPIC))) return true;
  if (echo && negOnly(seqMatch(t, MOLD_TEAM))) return true;
  // correção: a hora negada é esta; toda hora no trecho afirmado é real (e há pelo menos uma)
  const c = seqMatch(t, MOLD_CORRECTION);
  if (negOnly(c) && c?.real) {
    const affirmed = s.mentions.filter((x) => inSlot(t, c.real, relOf(x)));
    return affirmed.length > 0 && affirmed.every(isReal);
  }
  return false;
}

/** Há hora ou dia citados na frase (mesmo que a frase tenha sido pulada)? */
function mentionsAnyTime(raw: string): boolean {
  return extractAiTimes(raw).length > 0;
}

// ---------------------------------------------------------------------------
// Catálogo ligado: fechamento que fala de ITEM, não de horário
// ---------------------------------------------------------------------------

const ITEM_REF = "itemref";
const AGENDA_ITEM_REF = "itemagenda";
/** Dia citado, com ou sem hora: a frase pode ser de agenda e nada afrouxa. */
const DAY_CITED = /\b(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)s?\b|\b(?:hoje|amanha)\b|\bdia \d|\b\d{1,2}\/\d{1,2}\b|\b(?:semana|mes) que vem\b|\bproxim[oa] (?:semana|mes)\b/;
/**
 * O que `catalogTalk` conta como dia além de `DAY_CITED`: data por extenso, mês, feriado, fim de semana. Separado para não mudar o veredito
 * sem catálogo. "em Natal" é a cidade; "maiô" sai do texto antes (sem acento vira "maio").
 */
const CATALOG_PERIOD_CITED =
  /\b(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b|\b\d{1,2}\s*(?:\/|-|de\s)?\s*(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)\b|\bdia (?:primeiro|um|dois|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|quatorze|catorze|quinze|dezesseis|dezessete|dezoito|dezenove|vinte|trinta)\b|\b(?:fim|final|fins|finais) de semana\b|\b(?:fds|findi)\b|\bferiad\w*|(?<!\bem )\bnatal\b|\b(?:reveillon|ano novo|virada do ano|carnaval|pascoa|semana santa)\b|\b(?:n|d)?es[st][ae] (?:semana|mes)\b|\bsemana d[oe]\b|\b(?:fim|final|comeco|inicio) d[eo] (?:mes|ano)\b|\bdaqui a\b/;
const citesPeriod = (message: string) => CATALOG_PERIOD_CITED.test(norm(message.normalize("NFC").replace(/mai[ôÔ]s?/gi, " ")));
/** Verbo, substantivo ou período de agenda (além de `SCHEDULE_NOUN`): aqui o fechamento pode ser de horário. */
const AGENDA_CUE =
  /\b(?:agend\w*|(?:re|des)?marc(?:ad\w*|ar|amos|acao)|(?:re|des)?marquei|encaix\w*|confirm\w*|registr\w*|garant\w*|combinad\w*|fechad[oa]|fechou|horas?|aulas?|procedimentos?|compromisso|presenca|turno|manha|compare\w+|atendid[oa]|voce ja|te (?:esper|aguard|vej|receb|atend)\w*|(?:esperamos|aguardamos) (?:voce|vc)|nos vemos|ate (?:la|logo|breve))\b|(?<!\bboa )\b(?:tarde|noite)\b/;
const isAgendaTalk = (n: string) => SCHEDULE_NOUN.test(n) || AGENDA_CUE.test(n);
/** "reservado para você", "deixei reservado": fala do cliente ou de um ato, não da situação do item. */
const RESERVED_FOR_CUSTOMER = /\b(?:voces?|vcs?|senhora?|sra?|seus?|suas?|te|ti|contigo|deixei|deixamos)\b/;
/** O que vem DEPOIS de "reservado": "para <alguém, uma data>" e "de 20 a 27" são promessa. Só "para outro cliente" é situação do item. */
const RESERVED_FOR_WHOM = new RegExp(
  `\\b(?:para|pra|pro|pras|pros)\\s+(?!(?:(?:o|a|um|uma)\\s+)?(?:${ITEM_REF}\\b|outr[oa]s?\\s+(?:clientes?|pessoas?|interessad[oa]s?|comprador(?:a|es|as)?|familias?)\\b))|\\b(?:de|do|por|ate|entre)\\s+(?:o\\s+)?\\d|\\b(?:no|em)\\s+nome\\b`
);
/** Abertura que fecha um ato, além dos `closer` de `MARKERS`: "Perfeito! A Kitnet está reservada." */
const ACT_OPENER = /(?:^|[.!?,:\n])\W*(?:ok|okay|certo|perfeito|beleza|blz|show|otimo|excelente|maravilha|joia|fechou)\b|\btudo certo\b|✅|✔/;
/** "Pronto para morar" é característica do item, não "Pronto!". */
const READY_FEATURE = /\bpront[oa]s?\s+(?:para|pra)\s+(?:morar|entrega|uso|usar)\b/g;
const closesAct = (whole: string) => ACT_OPENER.test(whole) || markersIn(whole.replace(READY_FEATURE, " ")).some((h) => h.level === "closer");
/**
 * O cliente pede para reservar, separar, segurar ou guardar. Substantivos de loja e imóvel ("garantia", "guarda-roupa", "segurança") não contam,
 * nem a pergunta pela situação ("está reservada?"); "deixa reservado pra mim" é pedido.
 */
const HOLD_REQUEST = /\bdeix\w+\s+(?:reservad|separad|guardad)|\b(?:reserv(?!ad[oa]s?\b)\w*|segur(?!anca\b|os?\b)\w*|guard(?!a[- ]?(?:roupa|sol|chuva|corpo|volume)s?\b)\w*|separ\w*|garant(?!ias?\b)\w*)/;
export const asksToHold = (customerText: string): boolean => HOLD_REQUEST.test(norm(customerText));
const RESERVED_CLAUSE_SEP = /[,;]|\b(?:mas|porem|e)\b/;
const LISTED = "(?:(?:aqui|ja|tambem|para voce|pra voce|para vc|pra vc|estas|estes|essas|esses|algumas|alguns|umas|uns|outras|outros|as|os|a|o|mais|duas|dois|tres|quatro|cinco|\\d)\\s+)*";

/**
 * O ponto de `{{p1.item}}` não termina a frase. Vira `:`, que separa orações: um "para ver" ou "não" antes do marcador continua sem alcançar
 * o fechamento que vem depois. Mesmo comprimento, as posições dos horários não mudam.
 */
const joinPlaceholders = (text: string) => text.replace(/\{\{[^{}\n]*\}\}/g, (m) => m.replace(/\./g, ":"));

/**
 * Com o catálogo ligado, tira da frase (normalizada) o que fala de ITEM, antes de procurar fechamento:
 *  1. a situação do item: "{{p1.item}} está reservado", "a Kitnet está reservada no momento". Nunca "reservado para você/para <data>", nem
 *     com fechamento de ato na mensagem ("Pronto! A Kitnet está reservada.");
 *  2. a lista apresentada: "separei estas opções", "já separei os itens do seu pedido";
 *  3. sem nada de agenda em jogo (`quiet`): o nome de item com palavra de agenda ("Certinho! A avaliação nutricional custa…") e o "Tudo
 *     certo!" que abre uma mensagem com item.
 * `null` = mensagem com dia, período ou hora, ou o cliente pediu para reservar/separar: vale o guard de sempre. Nome que também é serviço,
 * recurso ou palavra de agenda nunca serve de sujeito em 1 e 2 ("a avaliação está reservada" continua barrado); pelo marcador, serve.
 */
function catalogTalk(message: string, st: ClaimState, catalog: ClaimCatalog): ((n: string) => string) | null {
  if (st.customerAsksHold === true) return null;
  const whole = norm(message);
  if (extractAiTimes(message).length > 0 || DAY_CITED.test(whole) || citesPeriod(message)) return null;

  const agendaNames = [...(st.serviceNames ?? []), ...(st.resourceNames ?? [])].map((x) => wordsOf(x).join(" ")).filter((x) => x.length >= 3);
  const agendaWords = new Set(agendaNames.flatMap((x) => x.split(" ")));
  const isAgendaName = (x: string) => isAgendaTalk(x) || agendaNames.some((a) => x.includes(a) || a.includes(x));
  // Nome inteiro e começos dele com 2+ palavras ("avaliação nutricional" de "Avaliação nutricional com bioimpedância").
  const names = new Set<string>();
  const subjects = new Set(["item", "itens", "produto", "produtos", "modelo", "modelos", "unidade", "unidades"]);
  if (st.offered.length === 0) ["opcao", "opcoes"].forEach((x) => subjects.add(x)); // com horário ofertado, "a opção" pode ser ele
  for (const name of catalog.itemNames) {
    const ws = wordsOf(name);
    for (let k = Math.min(2, ws.length); k <= ws.length; k++) if (k === ws.length || !PAIR_STOP.has(ws[k - 1])) names.add(ws.slice(0, k).join(" "));
    const first = ws[0] ?? "";
    if (first.length >= 4 && !GENERIC_FIRST.has(first) && !agendaWords.has(first) && !isAgendaName(first)) subjects.add(first);
  }
  for (const label of catalog.itemLabels) {
    const x = wordsOf(label).join(" ");
    if (x.length >= 3 && !isAgendaName(x)) subjects.add(x);
  }
  const alt = (xs: Iterable<string>) => [...xs].sort((a, b) => b.length - a.length).map((x) => escapeRe(x).replace(/ /g, "[^a-z0-9]+")).join("|");
  const nameRe = new RegExp(`(\\b(?:seu|sua|teu|tua)\\s+(?:\\w+\\s+)?)?(?<![a-z0-9])(${alt([...names].filter((x) => x.length >= 3)) || "(?!)"})(?![a-z0-9])`, "g");
  /** Troca os itens citados por uma palavra neutra; o nome com palavra de agenda só com `agendaToo`, e nunca depois de "seu/sua". */
  const refs = (n: string, agendaToo: boolean) =>
    n
      .replace(/\{\{\s*p\d[^}]*\}\}/g, `${ITEM_REF}:`)
      .replace(nameRe, (all, own: string | undefined, name: string) => (!isAgendaName(wordsOf(name).join(" ")) ? `${own ?? ""}${ITEM_REF}` : own || !agendaToo ? all : AGENDA_ITEM_REF));

  const seen = refs(whole, true);
  const citesItem = seen.includes(ITEM_REF) || seen.includes(AGENDA_ITEM_REF) || /\{\{\s*pedido\s*\}\}/.test(seen);
  const quiet =
    st.booked.length === 0 &&
    st.offered.length === 0 &&
    st.changes === undefined &&
    !st.existing.some((k) => k.status === "pending") &&
    !splitSentences(seen).some((p) => (!p.term.includes("?") || TAG_QUESTION.test(`${p.raw}${p.term}`)) && isAgendaTalk(p.raw));
  // "A Kitnet está reservada! Te esperamos.": quem espera o cliente está falando da visita dele.
  const awaitsCustomer = /\bte (?:esper|aguard|vej|receb)\w*|\b(?:esperamos|aguardamos) (?:voce|vc)\b|\bnos vemos\b|\bate la\b/.test(whole);
  const closed = closesAct(whole);
  const subjectRe = new RegExp(`\\b(?:${ITEM_REF}|${alt(subjects)})\\b`);
  const listedRe = new RegExp(`\\bseparei\\s+${LISTED}(?:${ITEM_REF}|${alt([...subjects].filter((x) => x.endsWith("s")))})\\b`, "g");

  return (raw) => {
    let n = refs(raw, quiet);
    const forCustomer = awaitsCustomer || /\b(?:para|pra|pro)\s+(?:voces?|vcs?|ti|(?:[oa]\s+)?(?:senhora?|sra?))\b|\bno seu nome\b/.test(n);
    if (quiet && citesItem) n = n.replace(/^\W*(?:(?:esta|ta)\s+)?tudo certo(?=\s*(?:,|$))/, " ");
    if (!isAgendaTalk(n)) n = n.replace(listedRe, ITEM_REF);
    if (forCustomer || closed) return n;
    return n.replace(/\breservad[oa]s?\b/g, (word, at: number) => {
      const after = n.slice(at + word.length).split(RESERVED_CLAUSE_SEP)[0];
      const clause = `${n.slice(0, at).split(RESERVED_CLAUSE_SEP).pop() ?? ""} ${after}`;
      return !RESERVED_FOR_WHOM.test(after) && subjectRe.test(clause) && !RESERVED_FOR_CUSTOMER.test(clause) && !isAgendaTalk(clause) ? " " : word;
    });
  };
}

// ---------------------------------------------------------------------------
// Falas que só DESCREVEM (casa fechada, escuta, cumprimento, regra do pedido, pagamento): moldes FECHADOS
// ---------------------------------------------------------------------------

/**
 * Simulação de 29/12: o léxico barrava "hoje a clínica está fechada" e parecidas. Cada molde abaixo apaga (troca por espaços, mesmo comprimento)
 * SÓ o trecho que descreve; o resto da frase e da mensagem continua avaliado. Molde que não casa, ou mensagem com cara de marcação
 * (`BOOKING_TALK`), fica com a regra de sempre: na dúvida, barra. Nenhum molde afrouxa verbo, só a forma inteira.
 */
const PLACE_F = "(?:clinica|loja|unidade|academia|empresa)";
const PLACE_M = "(?:estudio|salao|consultorio)";
const CLOSED_WHEN = "(?:(?:aos?|nos?|n?esse|n?este|todo|em)\\s+)?(?:hoje|amanha|horario|meio[- ]dia|domingos?|feriados?|sabados?|segunda|terca|quarta|quinta|sexta|dia)(?:-feira)?";
/** O lugar é o SUJEITO (no começo da oração, com o gênero certo): "seu horário na clínica está fechado" não casa. */
const PLACE_CLOSED = new RegExp(
  `(?:^|[,:(—–]|\\bhoje\\s+e\\s+(?:domingo|feriado)\\s+e\\b|\\b(?:mas|porque|pois|que)\\b)\\s*(?:(?:infelizmente|${CLOSED_WHEN})\\s+){0,2}(?:(?:a|o|nossa|nosso)\\s+){0,2}(?:${PLACE_F}\\s+(?:(?:ja|tambem|sempre)\\s+)?(?:esta|ta|fica|estara|vai estar)\\s+(fechada)|${PLACE_M}\\s+(?:(?:ja|tambem|sempre)\\s+)?(?:esta|ta|fica|estara|vai estar)\\s+(fechado))` +
    `(?=(?:\\s+(?:agora|${CLOSED_WHEN}|(?:para|pra|pro)\\s+(?:o\\s+)?almoco))?\\s*(?:$|[,:(—–]))`,
  "g"
);
/** "Domingo fica fechado.": dia de folga da casa, só com a pergunta por outro dia na mensagem; "!" é fechamento de combinado. */
const DAY_CLOSED = /^\s*(?:infelizmente\s+)?(?:(?:aos|no|nos)\s+)?(domingo|feriado)s?\s+(?:(?:a gente|aqui)\s+)?(?:(?:fica|ficamos|esta|estamos|e)\s+)?(fechad[oa]s?)[^a-z0-9✅✔🎉]*$/u;
/** Faixa de funcionamento ("das 9h às 12h"): "Domingo fechado." logo depois dela é a lista de dias da casa. */
const HOURS_RANGE = /\b\d{1,2}(?:h|:\d{2})?(?:\d{2})?\s+(?:as|a)\s+\d{1,2}(?:h|:\d{2}|\b)/;
const ASKS_OTHER_DAY = /\b(?:qual|que|outr[oa])\s+(?:dia|data|turno|periodo)\b/;
/** Cumprimento de volta: "Tudo certo por aqui 😊". Depois dele só pontuação, emoji, fim, ou "aqui é o atendimento da…". */
const GREETING_OK = /^\s*(tudo\s+cert(?:o|inho)\s+por\s+aqui)(?=([^a-z0-9]*)(.*)$)/;
const SELF_INTRO = /^(?:aqui\s+(?:e|quem fala e)\s+(?:o|a|do|da)\b.*|que\s+bom\s+(?:ter|ver|falar\s+com)\s+(?:voce|vc)(?:\s+(?:por\s+)?aqui)?(?:\s+(?:de\s+novo|(?:em|de|do|da)\s+[a-z]+(?:\s+mesmo)?))?\W*|(?:aqui\s+)?(?:(?:na|no)\s+[a-z]+\s+)?a\s+gente\s+(?:trabalha|cuida|ajuda)\s+(?:com|de)\b[a-z ,-]*\W*|sim\W*)?$/;
/** Saudação antes do "tudo certo": "Boa noite, Otávio!" (até três palavras de nome). */
const SALUTATION = /^\W*(?:oi+e?|ola|opa|bom dia|boa tarde|boa noite)(?:\W+[a-z]+){0,3}\W*$/;
/** Convite a contar o que precisa, mesmo sem "?". */
const INVITES = /\bme\s+(?:conta|conte|diz|diga|fala|fale)\b[^.!?\n]{0,40}\b(?:sentindo|sente|precisa|dia|turno)\b/;
const WRAPS_UP = /\b(?:mais\s+(?:algo|alguma|algum)|algo\s+mais|alguma\s+outra|outra\s+coisa)\b/;
/** "Anotei aqui o que você me contou", "anotei o que você sentiu para a Lívia ver na sessão": escuta. Nada de agenda no resto da frase. */
const TO_SEE = "\\s+(?:para|pra|pro)\\s+(?:(?:o|a)\\s+)?[a-z]+\\s+ver\\s+(?:na\\s+(?:sessao|consulta|avaliacao)|no\\s+atendimento)(?=\\s*(?:$|[^a-z0-9\\s]))";
const HEARD = new RegExp(
  `\\b(anotei)\\s+(?:(?:aqui|tudo)\\s+){0,2}(?:o\\s+)?que\\s+(?:voce|vc)\\s+(?:(?:me\\s+)?(?:contou|disse|falou|explicou|passou|relatou|descreveu|sentiu)|sente|(?:esta|ta)\\s+sentindo)\\b(?:\\s*\\([^()\\n]{0,60}\\))?(?:${TO_SEE})?`
);
const ONLY_TO_SEE = new RegExp(TO_SEE);
/** "Anotei também que você prefere ser atendido pela Lívia; ela confirma por aqui": preferência. A frase INTEIRA, sem dia nem hora. */
const PREFERENCE =
  /^\W*(anotei)\s+(?:(?:tambem|aqui)\s+){1,2}que\s+(?:voce|vc)\s+(?:prefere|quer|gostaria\s+de|pediu\s+(?:para|pra))\s+ser\s+atendid[oa]\s+(?:pel[oa]|por|com\s+[oa])\s+[a-z]+(?:\s*[;,—–-]\s*(?:e\s+)?el[ea]\s+(?:te\s+)?(?:confirma|responde)\s+por\s+aqui)?\W*$/;
/** "Terapias combinadas conforme a queixa": o particípio é da TÉCNICA. Com verbo no meio ("as terapias ficaram combinadas") é combinado. */
const COMBINED_THERAPIES =
  /\b(?:terapias|tecnicas|massagens|modalidades)(?:\s+(?!(?:ja|sao|estao|ficam|ficaram|foram|seguem|continuam|entao)\b)[a-z]+){0,2},?\s+(combinadas)(?=\s*(?:$|[,.)]|(?:conforme|de\s+acordo|pel[oa]|na\s+mesma|em\s+uma|numa)\b))/;
const CLOSED_FOR_TODAY = /\b(?:a|o)\s+(?:clinica|loja|unidade|estudio|salao|consultorio|academia)\s+ja\s+(fechou)\s+(?:por\s+)?hoje(?=\s*(?:$|[^a-z0-9\s]))/;
/** "…fica fechada, então amanhã não tem atendimento": consequência do dia fechado, não assunto de agenda do cliente. */
const NO_SERVICE_TAIL = /\b(?:entao\s+)?(?:(?:hoje|amanha|nesse\s+dia)\s+)?nao\s+tem\s+atendimento(?=\s*(?:$|[,.]))/;
/** A frase sem a escuta e sem "quem avalia é a Lívia, na sessão": o que sobrar com palavra de agenda derruba o molde. */
const withoutHeard = (n: string) => (HEARD.test(n) ? n.replace(HEARD, " ").replace(/\bquem\s+(?:avalia|define|escolhe)\b.*$/, " ") : n.replace(ONLY_TO_SEE, " "));
/** "O horário só é confirmado depois do OK da equipe": a frase INTEIRA é a regra, sem nada depois (o OK não pode já ter saído). */
const OK_OF = "(?:d[ao]\\s+(?:nossa\\s+)?(?:equipe|(?!(?:pix|sinal|pagamento|comprovante|dia|sistema|cliente|horario|valor|banco)\\b)[a-z]{3,})|del[ea])";
const SLOT_WORDS = "(?:\\s+\\(?(?:de|do|da|das|dia|para|as|a|hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo|\\d{1,2}(?:\\/\\d{1,2})?(?:h\\d{0,2}|:\\d{2})?)(?:-feira)?[,()]*){0,8}";
const CONFIRMED_AFTER = new RegExp(
  `^\\s*(?:so\\s+lembrando\\s*[:,]\\s*|(?:o|a)\\s+[a-z]+\\s+confere\\s+o\\s+(?:pagamento|comprovante|valor)\\s+e\\s+(?:te\\s+confirma\\s+(?:por\\s+aqui\\s*)?[—–,-]\\s*)?)?(?:o\\s+|(seu)\\s+|cada\\s+)?(?:horario|agendamento|pedido)${SLOT_WORDS}\\s+(?:so\\s+)?(?:e|sera|fica)\\s+(confirmado)\\s+(?:so\\s+)?(?:(?:depois|apos)\\s+(?:d?[oa]\\s+)?(?:ok|aval|aprovacao|confirmacao|retorno)\\s+(?:final\\s+)?${OK_OF}|(?:quando|assim que)\\s+a\\s+(?:nossa\\s+)?equipe\\s+(?:confirmar|aprovar|der o ok))(?:\\s*[—–,-]\\s*(?:(?:e\\s+)?el[ea]|que)\\s+te\\s+(?:responde|avisa|confirma)\\s+(?:tudo\\s+)?por\\s+aqui)?[^a-z0-9]*$`
);
/** "…(metade da sessão), e o restante fica para o dia": o que fica é o PAGAMENTO, com o dinheiro dito na frase. */
const REST_FICA = /\b(?:restante|resto|saldo|outra metade)\s+((?:fica|ficou)\s+(?:para|pra)\s+(?:o\s+dia|a\s+hora|pagar\s+no\s+dia))(?=\s*(?:$|[,:)])|\s+d[oa]\s+(?:atendimento|sessao|consulta)\s*$)/;
const MONEY = /r\$|\b(?:sinal|valor|pix|pagamento|pagar|reais)\b/;
/** "Combinado! Quando você souber o dia, me chama": despedida de quem ESPERA o cliente decidir. */
const WAITS_CUSTOMER =
  /\bquando\s+(?:(?:voces?|vcs?)\s+)?(?:(?:souber(?:em)?|decidir(?:em)?|resolver(?:em)?|escolher(?:em)?|definir(?:em)?)(?=\s*(?:$|[,.!?\n])|\s+(?:(?:o|a|qual|que|melhor)\s+){1,2}(?:dia|data|turno|horario|periodo)\b)(?:\s+(?:(?:o|a|qual|que|melhor)\s+){1,2}(?:dia|data|turno|horario|periodo)\b)?|(?:quiser(?:em)?|puder(?:em)?|precisar(?:em)?)(?:\s+(?:marcar|agendar))?(?=\s*(?:$|[,.!?\n]))|surgir\s+(?:um|outro)\s+(?:dia|turno|horario)\b)/;
/** "…que eu vejo os horários livres / a agenda": o que a IA fará quando o cliente voltar. */
const WILL_LOOK = /\bque\s+eu\s+(?:ja\s+)?vejo\s+(?:os\s+horarios(?:\s+livres)?|a\s+agenda)\b/;
const GOODBYE = /^\s*(combinado)(?:\s*,\s*[a-z]+)?[^a-z0-9]*$/;

/** Mensagem que fala da marcação DESTE cliente: nenhum molde descritivo vale nela. */
const BOOKING_TALK =
  /\b(?:seus?|suas?|teus?|tuas?)\s+(?:\w+\s+){0,2}?(?:horarios?|horas?|consultas?|sessao|sessoes|vagas?|aulas?|atendimentos?|avaliacao|agendamentos?|reservas?|visitas?|marcacao|presenca|lugar|encaixe)\b|\bpedido\b|\bte\s+(?:esper|aguard|vej|receb|atend)\w*|\b(?:espero|aguardo|esperamos|aguardamos)\s+(?:voces?|vcs?)\b|\bnos\s+vemos\b|\bate\s+(?:la|logo|breve|mais|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b|\b(?:pode|podem)\s+vir\b|\b(?:so|e so)\s+(?:vir|chegar|aparecer)\b|\b(?:marcad|agendad|reservad|confirmad|garantid|registrad|anotad)\w*|\b(?:marquei|agendei|reservei|confirmei|confirmo|garanti|registrei|encaixei|separei|coloquei)\b|\b(?:e|eh|sao)\s+(?:seus?|suas?)(?=\s*(?:[^a-z0-9\s]|$)|\s+(?:horario|vaga|consulta|sessao|atendimento|agendamento|reserva)\b)|\bliber(?:ou|aram|ei|amos|ad[oa]s?)\b/;
/** Despedida ou posse de quem JÁ tem horário: nem a regra do pedido nem o repasse a uma pessoa afrouxam com isto na mensagem. */
const SURE_TALK =
  /\bte\s+(?:esper|aguard|vej|receb|atend)\w*|\bnos\s+vemos\b|\bate\s+(?:la|hoje|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)\b|\b(?:pode|podem|so)\s+vir\b|\b(?:e|eh|sao)\s+(?:seus?|suas?)(?=\s*(?:[^a-z0-9\s]|$)|\s+(?:horario|vaga|consulta|sessao|atendimento|agendamento|reserva)\b)|\bliber(?:ou|aram|ei|amos|ad[oa]s?)\b|\bna\s+agenda\b|\b(?:seu|sua)\s+(?:horario|consulta|sessao|vaga|aula|atendimento|avaliacao)\s+(?:e|eh|ficou|esta|ta|sera)\b|\bobrigad[oa]\s+por\s+(?:marcar|agendar|reservar|confirmar)\b|\b(?:consulta|sessao|horario)\s+ok\b/;
/** "Sempre com hora marcada" (regra da casa) e "é sua primeira vez?" não são posse nem marcação. */
const NEUTRAL_TALK = /\b(?:sempre|so|somente|apenas)\s+com\s+hora\s+marcada\b|\b(?:sua|suas)\s+primeiras?\s+(?:vez|visita|sessao|consulta)\b|\bvejo\s+os\s+horarios\s+livres\s+na\s+agenda\b|\bo\s+horario\s+so\s+fica\s+(?:garantido|confirmado|reservado)\s+(?:com\s+o\s+(?:sinal|comprovante|pix)|depois\s+d)|\bate\s+la\b(?=\s*,?\s*(?:a|sua)\s+vaga\b)|\b(?:ela|a\s+vaga)\s+e\s+liberada\b(?!\s+(?:para|pra)\b)/g;
/**
 * "Sim, sempre com hora marcada. A gente não atende por ordem de chegada, então o horário fica reservado pra você": regra da casa. A frase INTEIRA,
 * com "ordem de chegada" (sem ela, "o horário fica reservado" é afirmação), e só em mensagem sem hora que pergunta o dia.
 */
const BY_APPOINTMENT =
  /^(?:(?:sim|isso|claro)\s+)?(?:(?:(?:a gente|aqui)\s+)?(?:(?:atende|trabalha|e)\s+)?(?:sempre|so|somente|apenas)\s+com\s+hora\s+marcada\s+)?(?:(?:a gente|aqui|nos)\s+)?nao\s+(?:atende|atendemos|trabalha|trabalhamos)\s+por\s+ordem\s+de\s+chegada(?:\s+(?:(?:e|entao|por isso)\s+)?(?:o\s+horario\s+(?:e|fica)\s+reservado(?:\s+(?:(?:para|pra)\s+(?:voce|vc|cada\s+(?:pessoa|cliente))|na\s+agenda))?|cada\s+(?:pessoa|cliente|um|uma)\s+tem\s+(?:o\s+)?seu\s+horario(?:\s+reservado)?))?$/;
const isByAppointment = (p: { raw: string; term: string }) => !/[!?]/.test(p.term) && !/[✅✔🎉]/u.test(p.raw) && BY_APPOINTMENT.test(wordsOnly(norm(p.raw)));
/** "📅 14h — os dois juntos na mesma sala": a colocação do grupo, só na ponta do item de lista (o resto tem de ser dia e hora). */
const GROUP_PLACE = "(?:na mesma sala|em salas (?:diferentes|separadas)|no mesmo horario|ao mesmo tempo|uma? (?:atendid[oa] )?(?:depois d[oa] outr[oa]|em cada sala))";
const GROUP_ITEM = new RegExp(
  `[—–(:,-] ?(?:(?:(?:voces|todos|todas) )?(?:(?:os|as) )?(?:dois|duas|tres|quatro|cinco|seis|\\d) (?:(?:pessoas|sessoes) )?|(?:todos|todas) )?(?:(?:juntos|juntas),? )?${GROUP_PLACE}(?:,? ${GROUP_PLACE}){0,2}[^a-z0-9]*$`
);
const isGroupItem = (n: string) => GROUP_ITEM.test(n) && isBareTimeSentence(n.replace(GROUP_ITEM, " "));
/** "Já é de vocês", "guardei": posse ou reserva que o léxico de marcadores não cobre. */
const HELD_FOR_YOU = /\b(?:e|eh|sao|ficou|esta)\s+(?:de|para|pra|com)\s+(?:voces?|vcs?)\b|\b(?:guard|segur|bloque|coloqu|bot)(?:ei|amos)\b|\bdeix(?:ei|amos)\b(?!\s+com\s+(?:[oa]|ele|ela)\b)|\b(?:esta|ta|ficou)\s+(?:ok|separad\w*|guardad\w*(?!\s[^.!?]*\bate\b))\b|\bficou\s+(?:(?:para|pra|na|no)\s+)?(?:segunda|terca|quarta|quinta|sexta|sabado|domingo|hoje|amanha)\b/;
/**
 * Resposta ao comprovante com pedido PENDENTE: "recebi seu comprovante do sinal da sessão de sexta, às 11h", "o Otávio confere o pagamento e te
 * confirma o horário de sexta às 11h por aqui". A frase INTEIRA só pode ter estas palavras, dia, hora e nomes próprios; quem chama garante que toda
 * hora citada é a do pedido pendente e que nenhum marcador ("confirmada", "é sua") casou.
 */
const RECEIPT_WORDS = new Set(
  ("recebi recebemos chegou li vi aqui e um uma o a os as seu sua esse essa este esta outro tambem segundo comprovante comprovantes pix r reais valor valores sinal pagamento feito enviado " +
    "de do da dos das no na para pra dia hoje ontem amanha depois segunda terca quarta quinta sexta sabado domingo feira sessao consulta atendimento horario vaga pedido " +
    "mae pai irma irmao filho filha esposa esposo marido amiga amigo namorada namorado voces duas dois " +
    "equipe ele ela dele dela confere conferir que veio mais ve te confirma responde avisa por com ok final so fica confirmado confirmada assim quando tudo print referente ao mas falta").split(" ")
);
const RECEIPT_NOUN = /\b(?:comprovantes?|pix|sinal|pagamento)\b/;
const TEAM_CHECKS = /\b(?:confere|conferir)\b.*\b(?:confirmar?|responde|avisa)\b/;
/** Quem confere é gente: "o pagamento confere" e "o valor confere" dizem que já foi verificado. */
const CHECKER = /(?<!\p{L})(\p{L}+)\s+(?:(?:ainda\s+)?vai\s+)?confer(?:e|ir)(?!\p{L})/giu;
const personChecks = (raw: string) =>
  [...raw.matchAll(CHECKER)].every((m) => /^(?:equipe|ele|ela)$/i.test(m[1]) || (/^\p{Lu}\p{Ll}{2,}$/u.test(m[1]) && !RECEIPT_WORDS.has(norm(m[1])) && !NOT_A_NAME.test(norm(m[1]))));
/** Formas de duas palavras que só valem juntas: "(ainda) vai conferir", "conferir pra confirmar", "depois disso". */
const RECEIPT_PAIRS = /\b(?:ainda\s+)?vai\s+(?=conferir\b)|(?<=\bconferir\s+(?:para|pra)\s+)confirmar\b|(?<=\bconfirmad[oa]\s+depois\s+)disso\b|\bainda\s+(?=(?:falta|confere)\b)/g;
const ONLY_AFTER_OK = /\bfica\s+confirmad[oa]\s+(?:so\s+)?(?:depois|assim|quando)\b/;
const NOT_A_NAME =
  /^(?:marc(?:ad|ou|ar|amos|acao)|marquei|agend|reserv|confirm|garant|aprov|liber|combin|fech|encaix|registr|anot|cert[oa]|certinh|pod[ei]|venh|feit[oa]$|pront|perfeit|otim[oa]|excelente|(?:ok|okay|show|beleza|joia|tudo|vem|ja|sim|esta|ta|era)$)|(?:ad|id)[oa]s?$/;
/** "Recebi seu comprovante, Lívia 😊 É um Pix…": vocativo logo depois do comprovante, de uma ou duas palavras, e só com emoji ou o fim da frase em seguida. */
const RECEIPT_VOCATIVE = /((?<!\p{L})(?:[Cc]omprovante|[Pp][Ii][Xx]|[Pp]agamento)),\s*(\p{Lu}\p{Ll}{2,})(?:\s+(\p{Lu}\p{Ll}{2,}))?(?=\s*(?:\p{Extended_Pictographic}|[.!]|$))/gu;
/** Lugares onde cabe nome próprio: vocativo que abre a frase, sujeito de "confere" e depois de "ok final do". */
const NAME_SLOTS = /(?:^[^\p{L}\d]*(?=\p{Lu}\p{Ll}{2,}\s*,)|(?<!\p{L})([OoAa]\s+)(?=\p{Lu}\p{Ll}{2,}\s+(?:(?:ainda\s+)?vai\s+)?confer(?:e|ir)(?!\p{L}))|(?<!\p{L})([Oo][Kk]\s+final\s+d[oa]\s+))(\p{Lu}\p{Ll}{2,})(?!\p{L})/gu;
const OK_RULE = /\bfica\s+confirmad[oa]\s+(?:so\s+)?depois\s+d?o\s+ok\s+final\s+(?:del[ea]|d[oa]\s+(?!(?:pix|sinal|pagamento|comprovante|valor)\b)[a-z]+)\b/g;
const RECEIPT_OPENER = /^[^\p{L}\d]*(?:(?:e\s+)?(?:só\s+)?lembrando\s*(?:que\s|[:,])|só\s+um\s+lembrete\s*:)/iu;
/** "O Marcos confere … e te dá o OK final por aqui": o que ele ainda vai fazer ("deu" não casa). */
const OK_TO_COME = /(\sconfere\s[^.!?—–]*\se\s+)(?:te\s+)?dá\s+o\s+ok\s+final\s+por\s+aqui(?!\p{L})/iu;
const OK_ARRIVES = /(\bok\s+final\s+(?:del[ea]|d[oa]\s+\p{L}+)[*_]*)\s*,\s*que\s+(?:chega|vem|fala\s+com\s+você)\s+por\s+aqui(?:\s+mesmo)?(?=[^\p{L}\d]*$)/iu;
const WEEKDAYS = ["domingo", "segunda", "terca", "quarta", "quinta", "sexta", "sabado"];
const WEEKDAY_CITED = /\b(domingo|segunda|terca|quarta|quinta|sexta|sabado)\b/g;
/** `days`: dias da semana dos pedidos pendentes citados; `tomorrow`: o de amanhã. */
function isReceiptReply(sentence: string, norma: string, days: number[], tomorrow: number): boolean {
  // só na ponta: "Lembrando que o horário…", "Só um lembrete: …", e "…OK final dele, que chega por aqui mesmo"
  const raw = sentence.normalize("NFC").replace(RECEIPT_OPENER, " ").replace(/([—–]\s*)lembrando\s+que\s/iu, "$1").replace(OK_ARRIVES, "$1").replace(OK_TO_COME, "$1te confirma por aqui").replace(/depois\s+d(?:esse|o)\s+retorno\s+del[ea](?!\p{L})/iu, "depois disso").replace(RECEIPT_VOCATIVE, (all, noun: string, ...names: unknown[]) =>
    names.slice(0, 2).every((x) => x === undefined || (typeof x === "string" && !NOT_A_NAME.test(norm(x)) && !NOT_A_PERSON.test(norm(x)))) ? noun : all
  );
  const n = raw === sentence ? norma : norm(raw);
  const flat = n.replace(/[*_]/g, " ");
  if (!(RECEIPT_NOUN.test(flat) || TEAM_CHECKS.test(flat) || ONLY_AFTER_OK.test(flat)) || /[✅✔🎉]/u.test(raw) || !personChecks(raw)) return false;
  // "fica" e "confirmado" só na regra; "confirma" só de quem confere; "te" só antes do retorno; o OK é de gente, não do Pix
  const rest = flat.replace(new RegExp(ONLY_AFTER_OK.source, "g"), " ");
  if (/\bfica\b|\bconfirmad/.test(rest) || (/\bconfirma\b/.test(rest) && !TEAM_CHECKS.test(rest) && !/\b(?:ele|ela|equipe)\s+te\s+confirma\b/.test(rest))) return false;
  if (/\bte\b(?!\s+(?:confirma|responde|avisa)\b)|\be\s+(?:seu|sua)\b|\b(?:sessao|consulta|atendimento|horario|vaga)\s+e\b|\be\s+(?:de\s+)?voces\b|\btudo\b(?!\s+por\s+aqui)|\bfeito\b(?!\s+(?:hoje|ontem|aqui|no\s+dia|dia|em)\b)/.test(flat)) return false;
  // "é" só para dizer o que o comprovante é: "quinta às 15h é o horário de vocês" afirma
  if (/(?<!\p{L})é(?!\p{L})(?!\s+(?:um|o|outro)\s+(?:[Pp]ix|comprovante))/u.test(raw.normalize("NFC")) || /\bde\s+voces\b/.test(flat)) return false;
  // todo dia da semana citado (e "amanhã") é o do pedido: "a de quinta, a de sexta também" barra
  if ([...flat.matchAll(WEEKDAY_CITED)].some((m) => !days.includes(WEEKDAYS.indexOf(m[1]))) || (/\bamanha\b/.test(flat) && !days.includes(tomorrow))) return false;
  const words = raw.normalize("NFC").replace(/[*_]/g, " ").replace(NAME_SLOTS, (all, subject: string | undefined, okOf: string | undefined, name: string) => (NOT_A_NAME.test(norm(name)) ? all : (subject ?? okOf ?? " "))).replace(RECEIPT_PAIRS, " ").match(/[\p{L}\d]+/gu) ?? [];
  // o OK só dentro de "fica confirmado depois do OK final de X"
  if (/\bok\b/.test(flat.replace(OK_RULE, " "))) return false;
  return words.every((w) => {
    const x = norm(w);
    return /^\d+h?\d*$/.test(x) || /^(?:h|hs)$/.test(x) || RECEIPT_WORDS.has(x);
  });
}
const ASKS_CHOICE = /\b(?:qual|quais|prefere\w*|melhor|algum|alguma|serve|pode ser)\b/;
/** Frase com palavra de agenda que só informa: preço, duração, funcionamento, apresentação, oferta. */
const INFORMS = /r\$|\b\d+\s*min\w*|\baqui\s+e\s+o\s+atendimento\b|\bquem\s+confirma\s+os\s+horarios\b|\b(?:tenho|temos|consigo|vejo|ver)\b[^.!?\n]{0,30}\bhorarios?\b|\bhorarios\s+livres\b|\bvejo\s+a\s+agenda\b|\bsobre\s+os?\s+horarios?\b|\b(?:ultimo|primeiro)\s+(?:horario|atendimento)\b|\bcom\s+hora\s+marcada\b|\btem\s+vagas?\b|^\W*(?:atendimento|horarios?)\s*:[a-z ,-]{0,40}\b\d{1,2}(?:h|:\d{2})?\s+(?:as|a)\s+\d/;
/**
 * "O último atendimento do dia começa às 18h e termina às 19h", "(o último do dia, termina às 19h)": fato de funcionamento. Só a hora DENTRO do trecho, e só quando ele fecha a oração.
 */
const LAST_SERVICE =
  /(?:^|[,:(;—–]|\b(?:entao|e|mas|porque|pois)\b)\s*(?:(?:hoje|no\s+sabado|aos\s+sabados|de\s+segunda\s+a\s+sexta)\s+)?(?:e\s+)?(?:o\s+)?(?:nosso\s+)?ultimo\s+(?:(?:atendimento|horario)(?:\s+do\s+dia)?\s+(?:so\s+)?(?:comeca|termina)\s+as\s+\d{1,2}(?:h|:\d{2})?(?:\d{2})?(?:\s+e\s+termina\s+as\s+\d{1,2}(?:h|:\d{2})?(?:\d{2})?)?|(?:(?:atendimento|horario)\s+)?do\s+dia\s*,\s*(?:(?:que\s+)?termina\s+as\s+\d{1,2}(?:h|:\d{2})?(?:\d{2})?|entao\s+quem\s+comeca\s+as\s+\d{1,2}(?:h|:\d{2})?(?:\d{2})?\s+e\s+atendid[oa]\s+ate\s+as\s+\d{1,2}(?:h|:\d{2})?(?:\d{2})?))(?=\s*(?:$|[^a-z0-9\s]))/g;
/** "Posso marcar?", "quer esse?": a hora citada como fato vira proposta. */
const PROPOSES_BOOKING =
  /\b(?:posso|podemos|vamos|vou|quer|quer\s+que\s+eu|devo)\s+(?:te\s+|ja\s+)?(?:marcar|marque|reservar|reserve|registrar|registre|agendar|agende|encaixar|encaixe|anotar|anote|fechar|feche|ficar|segurar|segure|ess[ea]|nesse)\b|\b(?:pode\s+ser|serve|que\s+tal|topa|marco|reservo|registro|agendo|encaixo)\b/;
/** Abertura que fecha um ato ("Perfeito, domingo fechado"). */
const ACK = /\b(?:perfeito|entao|combinado|beleza|blz|fechou|show|otimo|pronto|prontinho|cert(?:o|inho)|feito|ok|okay|maravilha|excelente|joia|isso)\b|[✅✔🎉]/u;

/** Hora em que a casa não atende: TODA oração da frase tem de ser um destes moldes, e uma delas diz que não há atendimento. */
const CLOCK = "(?:(?:as|ao|a|das|de)\\s+)?(?:\\d{1,2}(?:h\\d{0,2}|:\\d{2})?|meio[- ]dia)(?:\\s*(?:as|a|ate)\\s+\\d{1,2}(?:h\\d{0,2}|:\\d{2})?)?";
const NO_SERVICE_CLAUSE = new RegExp(
  `^(?:${CLOSED_WHEN}\\s+)?(?:${CLOCK}\\s+)?(?:nao\\s+(?:tem|ha|temos)\\s+atendimento|(?:(?:a|o|nossa|nosso)\\s+)?(?:${PLACE_F}|${PLACE_M}|gente)\\s+(?:(?:esta|fica)\\s+fechad[oa]\\s+)?(?:para\\s+)?(?:para|pra|pro)\\s+(?:o\\s+)?almoco)(?:\\s+(?:aqui|na clinica))?$`
);
const HOURS_CLAUSE = new RegExp(`^(?:(?:de\\s+segunda\\s+a\\s+(?:sexta|sabado)\\s+)?(?:a\\s+gente|(?:a|o)\\s+(?:${PLACE_F}|${PLACE_M}))\\s+(?:so\\s+)?(?:atende|volta)\\s+)?${CLOCK}$`);
const FILLER_CLAUSE = /^(?:infelizmente|olha|ah|poxa|sobre\s+(?:as\s+|o\s+)?(?:\d{1,2}(?:h|:\d{2})?|meio[- ]dia)|(?:e\s+)?(?:horario|hora|pausa)\s+d[eo]\s+almoco|(?:(?:a|o)\s+)?(?:clinica|loja|unidade|estudio|salao|consultorio|academia|gente)\s+para\s+(?:para|pra|pro)\s+(?:o\s+)?almoco)?$/;
/** Sem o vocativo que abre ou fecha a frase ("Otávio, às 12h a clínica…"). */
const withoutName = (raw: string) =>
  raw.normalize("NFC").replace(/^([^\p{L}\d]*)(\p{Lu}\p{Ll}{2,})\s*,/u, (all, a: string, x: string) => (NOT_A_NAME.test(norm(x)) ? all : a)).replace(/,\s*(\p{Lu}\p{Ll}{2,})([^\p{L}\d]*)$/u, (all, x: string, z: string) => (NOT_A_NAME.test(norm(x)) ? all : z));
function isClosedHoursSentence(raw: string): boolean {
  const n = norm(withoutName(raw));
  const clauses = n.split(/[,;()—–]|:(?!\d)|\b(?:e|mas)\b/).map((c) => c.replace(/[^a-z0-9: -]/g, " ").trim().replace(/\s+/g, " "));
  // Hora solta ("…, às 10h") não é descrição: só a faixa inteira depois de "atende das…".
  return (
    clauses.some((c) => NO_SERVICE_CLAUSE.test(c)) &&
    clauses.every((c) => NO_SERVICE_CLAUSE.test(c) || FILLER_CLAUSE.test(c) || (HOURS_CLAUSE.test(c) && extractAiTimes(c).length === 0))
  );
}

/** A grade da casa: "os atendimentos começam de hora em hora", "a gente atende em hora cheia". */
const GRID = /\b(?:atendimentos|horarios|sessoes|agenda|gente|clinica)\s+(?:so\s+)?(?:comecam?|sao|e|atende|trabalha|funciona)\s+(?:sempre\s+)?(?:de\s+hora\s+em\s+hora|em\s+hora\s+cheia)\b/;
/** A hora quebrada NEGADA: "11h15 não é um horário de início", "não tem 11h15". O que vem depois fecha a oração ("11h15 não tem problema" não casa). */
const BROKEN = "(?:as\\s+)?\\d{1,2}(?:h|:)\\d{2}";
const OFF_GRID = new RegExp(
  `(?:${BROKEN}\\s+(?:nao\\s+(?:tem|da|existe|consigo|tenho|temos|funciona)|nao\\s+e\\s+(?:(?:um\\s+)?horario\\s+(de\\s+inicio)|(?:um\\s+)?horario(?:\\s+de\\s+(?:sessao|atendimento))?|um\\s+dos\\s+horarios))(?:\\s+aqui)?|nao\\s+(?:tem|tenho|temos|existe)\\s+(?:horario\\s+)?${BROKEN})(?=\\s*(?:$|[^a-z0-9\\s]|(?:mas|porque|pois)\\b))`
);
/** "Ao meio-dia a gente para pro almoço", "12h é o horário de almoço da clínica": a oração de abertura que diz que nessa hora a casa não atende. */
const LUNCH_TAIL = "(?=\\s*(?:$|[^a-z0-9\\s]|(?:mas|entao|e)\\b))";
const LUNCH = new RegExp(
  `^(\\W*(?:[a-z]{3,}\\s*,\\s*)?(?:(?:as|ao|no\\s+horario\\s+d[ao]s?|entre)\\s+)?(?:12h(?:00)?|12:00|meio[- ]dia)(?:\\s+e\\s+(?:as\\s+)?1[34]h)?)\\s*,?\\s+(?:` +
    `e\\s+(?:bem\\s+)?(?:(?:o|nosso|na|no|o\\s+nosso)\\s+)?(?:horario|hora)\\s+d[eo]\\s+almoco(?:\\s+(?:da\\s+(?:clinica|casa)|aqui))?(?:\\s+e\\s+a\\s+clinica\\s+fica\\s+fechada)?|` +
    `(?:(?:a\\s+gente|(?:a|nossa)\\s+clinica)\\s+(?:(?:ja\\s+)?(?:esta|fica)|para|fecha)|estamos)\\s+(?:fechad[oa]s?\\s+)?(?:(?:em|no)\\s+horario\\s+de\\s+almoco|(?:para|pra|pro)\\s+(?:o\\s+)?almoco)|` +
    `(?:a\\s+gente\\s+nao\\s+atende|nao\\s+atendemos)(?:\\s*,\\s*a\\s+clinica\\s+(?:esta|fica)\\s+fechada\\s+(?:para|pra|pro)\\s+(?:o\\s+)?almoco)?)${LUNCH_TAIL}`
);
/** "18h (o último do dia, termina às 19h)", "é o último horário e vai até as 19h": início e término do último atendimento, em qualquer ordem de frase. */
const LAST_ENDS =
  /\bultim[oa]\s+(?:(?:atendimento|horario)(?:\s+(?:do\s+dia|(?:de|da|na)\s+(?:segunda|terca|quarta|quinta|sexta|sabado)))?|do\s+dia)\s*[,(;:]?\s*(?:(?:e|que|entao|com|ele|ja)\s+){0,2}(?:(?:comeca|e)\s+as\s+\d{1,2}(?:h|:\d{2})?(?:\d{2})?\s*,?\s*(?:e\s+)?)?(termina|terminando|termino|acaba|vai\s+ate)\s+(?:as\s+)?\d{1,2}(?:h|:\d{2})?(?:\d{2})?(?=\s*(?:$|[^a-z0-9\s]))/g;
/** A frase sem os fatos da casa (último do dia, almoço, grade): o que sobra é que pode falar do horário do cliente. */
const withoutFacts = (n: string) => n.replace(LAST_SERVICE, " ").replace(LAST_ENDS, " ").replace(LUNCH, " ").replace(OFF_GRID, " ").replace(GRID, " ");

/** Prazo do sinal: "a vaga de quinta, às 15h, fica segura até as 10:22". Sem "até" e a hora, "a vaga está reservada" é afirmação. */
const HOLD_UNTIL = new RegExp(
  `\\b(?:vaga)(?:\\s+das\\s+\\d{1,2}h(?:\\d{2})?)?${SLOT_WORDS}\\s*,?\\s*(?:que\\s+)?(?:fica|esta)\\s+(segura|reservada|guardada)\\s+(?:(?:para|pra)\\s+(?:voces?|ela|ele)\\s+)?(?:so\\s+)?ate\\s+(?:(?:as\\s+)?\\d{1,2}(?::|h)\\d{2}(?!\\d)|(?:la|esse\\s+(?:horario|prazo))\\b)|\\bate\\s+la\\s*,?\\s*(?:a|sua)\\s+vaga${SLOT_WORDS}\\s*,?\\s*(?:fica|esta)\\s+(segura|reservada|guardada)(?=\\s*(?:$|[,.;—–]))`
);
/** Todo "até as HH:MM" da mensagem: é com eles que o prazo do servidor se compara. */
const UNTIL_CLOCK = /\bate\s+(?:as\s+)?(\d{1,2})(?::|h)(\d{2})(?!\d)/g;

type Talk = {
  /** A mensagem normalizada, sem as regras da casa (`NEUTRAL_TALK`). */
  whole: string;
  booking: boolean;
  /** Só despedida ou posse (`SURE_TALK`): é o que faz "as duas" voltar a contar como hora. */
  farewell: boolean;
  /** `farewell`, ou mudança/marcação dita como feita por outra pessoa. */
  sure: boolean;
  /** Alguma frase afirmativa fala de pedido ou de algo registrado. */
  registered: boolean;
  /** Frases que são a regra "com hora marcada, não por ordem de chegada", quando a mensagem não cita hora e pergunta o dia. */
  policy: number[];
  pending: boolean;
  nounAt: number[];
  ack: boolean;
  asksDay: boolean;
  question: boolean;
  wrapsUp: boolean;
  /** Hora citada em frase que não oferece: "Anotei o que você disse. Quinta às 10h." */
  looseTime: boolean;
  timed: boolean;
  waits: boolean;
  first: number;
  /** Frase logo depois da lista de funcionamento. */
  afterHours: number[];
  fresh: boolean;
  sundayOpen: boolean;
};
function talkOf(parts: Array<{ raw: string; term: string }>, text: string, st: ClaimState): Talk {
  const ns = parts.map((p) => norm(p.raw));
  const asks = (k: number) => parts[k].term.includes("?");
  const pick = (q: boolean) => ns.filter((_, k) => asks(k) === q).join("\n");
  const said = pick(false);
  const asked = pick(true);
  const policy = parts.flatMap((p, k) => (isByAppointment(p) ? [k] : []));
  const whole = (policy.length === 0 ? norm(text) : ns.filter((_, k) => !policy.includes(k)).join(" .\n")).replace(NEUTRAL_TALK, " ");
  const known = [...st.offered, ...st.booked, ...st.existing];
  const content = ns.flatMap((n, k) => (/[a-z0-9]/.test(n) ? [k] : []));
  const timed = extractAiTimes(text).length > 0;
  // Item de lista ("sexta, às 9h") só conta como oferta depois de uma frase que oferece.
  let offering = false;
  let looseTime = false;
  for (const k of content) {
    const offers = /\b(?:tenho|temos|consigo|livres?|disponive(?:l|is)|mais proximos|opcao|opcoes|tem vagas?)\b/.test(ns[k]) && !POSSESSIVE_SLOT.test(ns[k]);
    const rest = withoutFacts(ns[k]);
    const bare = isBareTimeSentence(rest);
    if (extractAiTimes(ns[k]).length > 0 && !offers && !asks(k) && !(bare && offering) && !isClosedHoursSentence(parts[k].raw) && extractAiTimes(rest).length > 0) looseTime = true;
    offering = offers || (bare && offering);
  }
  return {
    whole,
    booking: BOOKING_TALK.test(whole),
    farewell: SURE_TALK.test(whole),
    sure: SURE_TALK.test(whole) || ns.some((n, k) => !asks(k) && (saysDone(n) || (st.handoff === true && saysBooked(n)))),
    registered: /\bpedido\b|\b(?:registr|anot|reserv|solicit|encaminh|envi|mand|avis|pass|lev)(?:ei|amos|ad[oa]s?)\b|\b(?:pedi|pedimos|recebi|recebemos|recebid[oa]s?)\b/.test(said),
    policy: !timed && !HELD_FOR_YOU.test(whole) && /\b(?:qual|que)\s+dia\b/.test(whole) ? policy : [],
    pending: [...st.booked, ...st.existing].some((k) => k.status === "pending"),
    nounAt: ns.flatMap((n, k) => (!asks(k) && SCHEDULE_NOUN.test(withoutHeard(withoutFacts(n).replace(WAITS_CUSTOMER, " ").replace(NO_SERVICE_TAIL, " "))) && !INFORMS.test(n) ? [k] : [])),
    ack: ACK.test(said),
    asksDay: ASKS_OTHER_DAY.test(asked),
    question: asked !== "" || INVITES.test(said),
    wrapsUp: WRAPS_UP.test(whole),
    looseTime,
    timed,
    waits: WAITS_CUSTOMER.test(whole) && !DAY_CITED.test(whole) && extractAiTimes(text).length === 0 && !SCHEDULE_NOUN.test(whole.replace(WAITS_CUSTOMER, " ").replace(WILL_LOOK, " ")),
    first: content.find((k) => !SALUTATION.test(ns[k])) ?? -1,
    afterHours: content.filter((k, x) => x > 0 && !asks(content[x - 1]) && HOURS_RANGE.test(ns[content[x - 1]])),
    fresh: st.booked.length === 0 && !st.existing.some((k) => k.status === "pending") && (st.offered.length === 0 || /\b(?:qual|prefere)\b/.test(asked)),
    sundayOpen: known.some((k) => weekdayOf(k.localDate) === 0),
  };
}

/** Sem a pergunta-eco do fim ("…, tá?"). */
const untag = (raw: string) => raw.replace(/,\s*(?:tá|ta|viu)\s*$/iu, "");
/** `*negrito*` do WhatsApp vira espaço (mesmas posições) antes do molde. */
const confirmedAfter = (n: string) => CONFIRMED_AFTER.exec(n.replace(/[*_]/g, " "));

/** A frase normalizada com os trechos descritivos trocados por espaços (mesmas posições). */
function blankDescriptions(p: { raw: string; term: string }, i: number, t: Talk): string {
  const blank = (s: string, part: string) => {
    const at = s.indexOf(part);
    return at < 0 ? s : s.slice(0, at) + " ".repeat(part.length) + s.slice(at + part.length);
  };
  const times = extractAiTimes(p.raw);
  let n = norm(p.raw);
  const mixed = times.length === 0 && !t.sure && !t.looseTime && !DAY_CITED.test(n) ? COMBINED_THERAPIES.exec(n) : null;
  if (mixed) n = n.slice(0, mixed.index) + blank(n.slice(mixed.index), mixed[1]);
  // Outra frase afirmativa com assunto de agenda ("A clínica está fechada. Consulta ok."): nada é só descrição.
  const rule = confirmedAfter(n);
  // regra geral ("o horário", sem dia, hora, "seu" nem "pedido"): vale sem pendência, se a mensagem não diz que algo foi registrado
  const general = !!rule && !rule[1] && /\bhorario\s+(?:so\s+)?(?:e|sera|fica)\b/.test(n) && times.length === 0 && !DAY_CITED.test(n) && !t.looseTime && !t.registered;
  if (rule) return !t.sure && (t.pending || general) ? n.replace(rule[2], (m) => " ".repeat(m.length)) : n;
  if (t.policy.includes(i) && !t.booking && !t.sure) return n.replace(/\b(?:(?:e|fica)\s+)?reservado\b/, (m) => " ".repeat(m.length));
  if (t.booking || t.sure || t.nounAt.some((k) => k !== i)) return n;
  // "Ao meio-dia a clínica está fechada para o almoço: …": a hora é do almoço, não de um horário combinado
  let out = (times.length === 0 && !t.looseTime && !SCHEDULE_NOUN.test(n.replace(/\bn?esse horario\b/, " ").replace(NO_SERVICE_TAIL, " "))) || isClosedHoursSentence(p.raw) ? n.replace(PLACE_CLOSED, (m) => m.replace(/fechad[oa]$/, (w) => " ".repeat(w.length))) : n;
  // a frase INTEIRA é "às 12h a clínica está fechada para o almoço": a hora ainda tem de ser conhecida (`knownHour`)
  if (isClosedHoursSentence(p.raw)) out = out.replace(/\bfechad[oa]\b/g, (w) => " ".repeat(w.length));
  const lunch = LUNCH.exec(n);
  if (lunch) out = out.replace(/\bfechad[oa]s?\b/, (w, at: number) => (at < lunch[0].length ? " ".repeat(w.length) : w));
  const day = DAY_CLOSED.exec(n);
  const dayOff = t.afterHours.includes(i) ? !t.looseTime : !t.ack && !t.timed && t.asksDay;
  if (day && !p.term.includes("!") && dayOff && !(day[1] === "domingo" && t.sundayOpen)) out = blank(out, day[2]);
  const shut = CLOSED_FOR_TODAY.exec(n);
  if (shut && !t.looseTime) out = blank(out, shut[1]);
  if (times.length > 0) return out;
  const hello = GREETING_OK.exec(n);
  if (hello && i === t.first && t.fresh && t.question && !t.wrapsUp && !t.looseTime && SELF_INTRO.test(hello[3]) && (/^aqui\s+(?:e|quem)\b/.test(hello[3]) || !SCHEDULE_NOUN.test(hello[3])) && (hello[2].trim() !== "" || hello[3] === "") && !DAY_CITED.test(n)) out = blank(out, hello[1]);
  const heard = HEARD.exec(n);
  if (heard && !t.looseTime && !SCHEDULE_NOUN.test(withoutHeard(n)) && !DAY_CITED.test(n)) out = blank(out, heard[1]);
  const rest = REST_FICA.exec(n);
  if (rest && MONEY.test(n) && !DAY_CITED.test(n)) out = blank(out, rest[1]);
  if (t.waits && GOODBYE.test(n)) out = blank(out, "combinado");
  const preference = PREFERENCE.exec(n);
  if (preference && !t.looseTime && !DAY_CITED.test(n)) out = blank(out, preference[1]);
  return out;
}

type Sentence = {
  raw: string;
  n: string;
  question: boolean;
  tagQuestion: boolean;
  skip: boolean;
  /** O horário citado só DESCREVE (funcionamento, turma fixa, "vou verificar", pergunta de dia): não é oferta inventada. */
  noInvent: boolean;
  /** Diz até quando a vaga do pedido pendente espera o comprovante (`HOLD_UNTIL`). */
  hold: boolean;
  mentions: TimeMention[];
};

export function detectUnbackedBookingClaim(text: string, st: ClaimState): ClaimViolation | null {
  if (typeof text !== "string" || !text.trim()) return null;
  return detectClaim(text, st, false) ?? detectClaim(text, st, true);
}

/** `doneAsHour`: a 2ª leitura, só quando alguém "já marcou/remarcou" na mensagem. "As duas" pode ser gente ou hora, e qualquer das duas que barre, barra. */
function detectClaim(text: string, st: ClaimState, doneAsHour: boolean): ClaimViolation | null {
  const stripped = (st.catalog ? joinPlaceholders(text) : text).replace(/"[^"]*"|“[^”]*”|«[^»]*»/g, " ");
  const itemTalk = st.catalog ? catalogTalk(stripped, st, st.catalog) : null;
  const today = todayOf(st.now, st.tz);
  const parts = splitSentences(stripped);
  const talk = talkOf(parts, stripped, st);
  if (doneAsHour && (talk.farewell || !talk.sure)) return null;
  // Despedida ou posse sem NADA marcado: "a uma hora" e "as duas" voltam a contar como hora (barra, como antes de existirem as máscaras).
  const all = extractAiTimes(stripped, { keepTimeLike: (talk.farewell || doneAsHour) && st.booked.length === 0 && st.existing.length === 0 });
  const starts: number[] = [];
  parts.reduce((acc, p) => {
    starts.push(acc);
    return acc + p.raw.length + p.term.length;
  }, 0);
  // O prazo do sinal só vale com pedido pendente, falando do comprovante na mensagem, e igual ao do servidor (`holdDue`). Sem prazo no estado (rodada da própria reserva), barra.
  // "…já garanti", "Ele já marcou.": com algo dito como fechado, nem prazo, nem comprovante, nem grade, nem repasse a uma pessoa afrouxam.
  const settled =
    HELD_FOR_YOU.test(talk.whole) ||
    parts.some((p) => {
      const n = norm(p.raw).replace(HOLD_UNTIL, " ");
      return !p.term.includes("?") && (saysBooked(n) || /\bgaranti(?:mos)?\b/.test(n));
    });
  const aboutReceipt = RECEIPT_NOUN.test(norm(stripped)) && !talk.sure && !settled;
  const holdOf = (raw: string, mentions: TimeMention[]): string | null => {
    const h = aboutReceipt ? HOLD_UNTIL.exec(norm(raw)) : null;
    if (!h) return null;
    const pend = [...st.booked, ...st.existing].filter((k) => k.status === "pending" && (mentions.length === 0 || mentions.some((m) => sameTime(k, m, today))));
    const dues = pend.flatMap((k) => (k.holdDue === undefined ? [] : [k.holdDue]));
    const said = [...norm(stripped).matchAll(UNTIL_CLOCK)].map((m) => Number(m[1]) * 60 + Number(m[2]));
    return pend.length > 0 && dues.length > 0 && said.length > 0 && said.every((x) => dues.includes(x)) ? (h[1] ?? h[2]) : null;
  };
  const sentences: Sentence[] = parts.map((p, i) => {
    const tag = TAG_QUESTION.test(`${p.raw}${p.term}`) || isEchoQuestion(p.raw, p.term);
    const body = tag ? p.raw.replace(/,\s*[^,]*$/, "") : p.raw;
    // "…fica confirmado depois do OK final dele, tá?": a regra inteira, com a pergunta-eco no fim
    const plain = !tag ? blankDescriptions(p, i, talk) : confirmedAfter(norm(body)) ? blankDescriptions({ raw: body, term: "." }, i, talk) : norm(body);
    const hold = tag ? null : holdOf(p.raw, all.filter((m) => m.sentence === i));
    const free = hold ? plain.replace(hold, (m) => " ".repeat(m.length)).replace(/\bate\s+la\b/, (m) => " ".repeat(m.length)) : plain;
    const n = itemTalk ? itemTalk(free) : free;
    const question = p.term.includes("?");
    const skip = CUSTOMER_CITATION.test(norm(body.replace(VOCATIVE, ""))) || UNAVAILABLE_CUE.test(n) || BUSINESS_CUE.test(n);
    const verifyAt = n.search(VERIFY_PROMISE);
    const noInventBase =
      (INFO_CUE.test(n) && !ASSERT_AVAIL.test(n)) ||
      (verifyAt >= 0 && !ASSERT_AVAIL.test(n.slice(0, verifyAt))) ||
      (question && DAY_QUESTION.test(n) && !ASSERT_AVAIL.test(n)) ||
      (st.handoff === true && CHANGE_TOPIC.test(n) && TEAM_WORD.test(n) && !ASSERT_AVAIL.test(n));
    const mentions = skip ? [] : all.filter((m) => m.sentence === i);
    // A isenção vale por ORAÇÃO: a oração do horário com marcador forte ("e terça às 10h já está marcada") nunca é só descrição,
    // mesmo que outra oração da frase diga "vou verificar" ou fale de chegada.
    const noInvent = noInventBase && !mentions.some((m) => clauseHasStrongMarker(n, m.at - starts[i]));
    return { raw: p.raw.trim(), n, question, tagQuestion: tag, skip, noInvent, mentions, hold: hold !== null };
  });
  const live = sentences.filter((s) => s.raw.length > 0);
  const last = live[live.length - 1];
  const endsWithConfirmQuestion = !!last && last.question && CONFIRM_QUESTION.test(last.n);
  const whole = live.map((s) => s.n).join(" ");
  const pendingQualified = PENDING_QUALIFIER.test(whole);
  const messageNoun = SCHEDULE_NOUN.test(whole);
  const messageHasMention = live.some((s) => s.mentions.length > 0);
  // Número lido como duração ou gente ("as duas ficam juntas, te espero"): não é horário, mas "te espero/é sua" continua pesando como antes.
  const hidden = hidesTimeLike(stripped);
  const serviceNames = (st.serviceNames ?? []).map((x) => norm(x)).filter((x) => x.length >= 3);
  const mentionsService = (n: string) => serviceNames.some((sv) => n.includes(sv));

  const bookedScheduled = st.booked.some((k) => k.status === "scheduled");
  const bookedPending = st.booked.some((k) => k.status === "pending");
  const scheduledExisting = st.existing.filter((k) => k.status === "scheduled");
  const pendingExisting = st.existing.some((k) => k.status === "pending");


  // Marcadores só em frases afirmativas (pergunta de verdade não afirma nada; pergunta-eco avalia o que vem antes).
  const hitsOf = (s: Sentence): Hit[] =>
    s.question && !s.tagQuestion
      ? []
      : markersIn(s.n).filter((h) => {
          if (h.level === "closer" && !(messageHasMention || messageNoun || (h.needsMention && hidden))) return false;
          if (h.needsMention && !messageHasMention && !hidden) return false;
          if (h.readback && endsWithConfirmQuestion) return false;
          return true;
        });

  const isAgendaSentence = (s: Sentence, hits: Hit[]) =>
    OFFER_VERB.test(s.n) ||
    SCHEDULE_NOUN.test(s.n) ||
    mentionsService(s.n) ||
    hits.some((h) => h.domain) ||
    (hits.length > 0 && /\b(?:seu|sua|seus|suas|voce|voces|vcs|pra voce|para voce|no seu nome)\b/.test(s.n));
  const lastIsRealQuestion = !!last && last.question && !last.tagQuestion;

  // Rodada de acertos: horas que só REPETEM a do cliente para negar/corrigir (ou negadas na oração) não são "inventadas" (`echoExempt`).
  const echoed = new Set<TimeMention>();
  live.forEach((s) => {
    if (s.skip || s.mentions.length === 0) return;
    const i = sentences.indexOf(s);
    const closes = hitsOf(s).some((h) => h.level !== "soft");
    const isReal = (m: TimeMention) => {
      const c = classify(m, st, today, s.n);
      return c === "marcado" || c === "pendente";
    };
    const hasReal = s.mentions.some(isReal);
    const relOf = (m: TimeMention) => m.at - starts[i];
    for (const m of s.mentions) if (echoExempt(s, m, relOf(m), relOf, isReal, st, today, closes, hasReal)) echoed.add(m);
  });
  // "Às 12h não tem atendimento, a clínica para pro almoço": a hora em que a casa NÃO atende. Só com a frase inteira no molde e nada fechado na mensagem.
  const facts = new Set<TimeMention>();
  // Hora que o servidor mostrou ou (sem proposta de marcar na mensagem) que o conhecimento da org cita, ou o almoço.
  // A proposta que cita uma hora MOSTRADA ("Tenho quinta às 14h. Pode ser?") fala dela, não do fato ao lado.
  const shown = st.offered.filter((k) => live.some((s) => s.mentions.some((m) => sameTime(k, m, today))));
  const proposes = shown.length === 0 && PROPOSES_BOOKING.test(norm(stripped));
  const knownHour = (m: TimeMention, lunch: boolean) =>
    [...st.offered, ...st.booked, ...st.existing].some((k) => sameTime(k, m, today)) ||
    (!proposes && (st.knowledgeTimes?.includes(m.timeMin) === true || (lunch && m.timeMin >= 720 && m.timeMin < 840)));
  if (!talk.booking && !talk.sure && !talk.looseTime && live.every((s) => hitsOf(s).length === 0 && !talk.nounAt.some((k) => k === sentences.indexOf(s) && !isClosedHoursSentence(s.raw) && withoutFacts(norm(s.raw)) === norm(s.raw))))
    for (const s of live) {
      if (s.skip || s.mentions.length === 0) continue;
      if (isClosedHoursSentence(s.raw)) for (const m of s.mentions) if (knownHour(m, true)) facts.add(m);
      const lunch = LUNCH.exec(norm(s.raw));
      if (lunch) for (const m of s.mentions) if (m.at < starts[sentences.indexOf(s)] + lunch[1].length && knownHour(m, true)) facts.add(m);
      for (const f of [...s.n.matchAll(LAST_SERVICE), ...s.n.matchAll(LAST_ENDS)]) {
        const at = starts[sentences.indexOf(s)] + (f.index ?? 0);
        // o TÉRMINO é fato; o INÍCIO que é vaga ofertada continua avaliado ("…começa às 15h e termina às 16h, esse é o seu")
        const ends = Math.max(...["termina", "termino", "acaba", "vai ate", "ate as"].map((x) => f[0].lastIndexOf(x)));
        const evaluated = (m: TimeMention) => m.at < at + (ends < 0 ? f[0].length : ends) && (f[1] !== undefined || (/\be\s+[oa]\s+(?:seu|sua|de\s+voces?)\b/.test(talk.whole) && st.offered.some((k) => sameTime(k, m, today))));
        for (const m of s.mentions) if (m.at >= at && !evaluated(m) && m.at < at + f[0].length && (knownHour(m, false) || shown.some((k) => m.timeMin > k.timeMin && m.timeMin - k.timeMin <= 180))) facts.add(m);
      }
    }
  // "…de hora em hora, então 11h15 não é um horário de início": só a hora que o cliente pediu, e quebrada.
  if (!talk.sure && !settled)
    for (const s of live) {
      const off = OFF_GRID.exec(norm(s.raw));
      if (!off || !(off[1] !== undefined || GRID.test(norm(stripped)))) continue;
      const from = starts[sentences.indexOf(s)] + off.index;
      for (const m of s.mentions) if (m.at >= from && m.at < from + off[0].length && m.timeMin % 60 !== 0 && st.customerEcho?.some((c) => c.timeMin === m.timeMin)) facts.add(m);
    }
  for (const m of facts) echoed.add(m);
  const invented = (m: TimeMention, s: Sentence, closing: boolean) => classify(m, st, today, s.n, closing) === "inventado" && !echoed.has(m);

  // Uma afirmação de agenda em qualquer frase ("Marcado!") vale para o dia e hora citados nas outras ("Quinta às 15h.").
  const messageClaim = live.some((s) => !s.skip && hitsOf(s).some((h) => h.domain || messageNoun));

  // 0. Remarcação ou cancelamento AFIRMADOS: barrado, salvo relato do estado (recusado/cancelado) ou mudança REAL feita pela IA (B3).
  // `backedChange`: frases cuja mudança afirmada tem lastro (o fechamento delas, "Pronto, cancelei", fala da mudança: a regra 2 não as reavalia).
  const backedChange = new Set<Sentence>();
  const rescheduledReal = st.changes?.rescheduled ?? [];
  const goneByClient = (st.decided ?? []).filter((k) => k.kind === "cancelled" && k.byClient === true);
  for (const s of live) {
    if (s.skip || (s.question && !s.tagQuestion)) continue;
    // "foi cancelado" só é relato quando o estado diz que ESSE horário foi recusado/cancelado (vencido não conta) e ele não está ativo; sem horário
    // citado ("Prontinho, seu horário foi cancelado!"), só se o cliente não tem NENHUM agendamento ativo que a frase possa estar cancelando.
    const gone = (st.decided ?? []).filter((k) => k.kind !== "expired");
    const active = [...st.booked, ...st.existing];
    const decidedOk =
      gone.length > 0 &&
      (s.mentions.length > 0
        ? s.mentions.every((m) => gone.some((k) => sameTime(k, m, today)) && !active.some((k) => sameTime(k, m, today)))
        : active.length === 0);
    // B3: "cancelei o de terça 10h" só com ESSE horário cancelado a pedido do cliente e fora dos ativos; sem horário, só se a IA cancelou NESTA
    // rodada (ou não sobrou ativo nenhum). "Remarquei para quinta 15h": todo horário citado é o antigo ou o novo de uma troca FEITA, e ao menos
    // um é dela; sem horário, só com troca feita nesta rodada. Pedido de troca (proposta) nunca entra: "pedi a troca" é o que vale.
    const cancelOk =
      s.mentions.length > 0
        ? goneByClient.length > 0 && s.mentions.every((m) => goneByClient.some((k) => sameTime(k, m, today)) && !active.some((k) => sameTime(k, m, today)))
        : st.changes?.thisTurn?.cancelled === true || (goneByClient.length > 0 && active.length === 0);
    const changeOk =
      s.mentions.length > 0
        ? rescheduledReal.length > 0 && s.mentions.every((m) => rescheduledReal.some((r) => sameTime(r.from, m, today) || sameTime(r.to, m, today)))
        : st.changes?.thisTurn?.rescheduled === true;
    const backing = { decided: decidedOk, cancel: cancelOk, change: changeOk };
    if (claimsChange(s.n, s.mentions.length > 0 || mentionsAnyTime(s.raw), OFFER_VERB.test(s.n), st.handoff === true, talk.sure || talk.looseTime || settled ? null : s.raw, backing)) return { kind: "reschedule_claim", evidence: s.raw.slice(0, EVIDENCE_MAX) };
    if ((cancelOk || changeOk) && changeVerbIn(s.n)) backedChange.add(s);
  }

  // 0c. "Passei seu pedido pro Marcos e ele já marcou", ou na frase seguinte: o repasse não é lastro de marcação nem de aval. Só com horário
  // marcado de verdade é que pode ser relato.
  if (!bookedScheduled && scheduledExisting.length === 0) {
    const said = live.filter((s) => !s.skip && !(s.question && !s.tagQuestion));
    const from = said.findIndex((s) => HANDOFF_PASS.test(s.n) || (st.handoff === true && passedToPerson(s.raw, s.n)));
    const done = from < 0 ? undefined : said.slice(from).find((s) => saysBooked(s.n) || (st.changes === undefined && saysDone(s.n)));
    if (done) return { kind: bookedPending || pendingExisting ? "confirmed_but_pending" : "claim_without_booking", evidence: done.raw.slice(0, EVIDENCE_MAX) };
  }

  // 0a. "Já passei seu pedido para a equipe" SEM repasse (nem neste turno nem pendente na conversa): a IA afirma uma ação que não fez.
  if (st.handoff !== true) {
    for (const s of live) {
      if (s.skip || (s.question && !s.tagQuestion)) continue;
      const pass = HANDOFF_PASS.exec(s.n);
      // "Ainda não avisei a equipe": a negação desfaz a afirmação.
      if (pass && !isHedged(s.n, pass.index)) return { kind: "handoff_claim", evidence: s.raw.slice(0, EVIDENCE_MAX) };
    }
  }

  // 0p. Bloco 3 (só com `presence`, a confirmação por resposta ligada): PRESENÇA confirmada/registrada afirmada sem o carimbo. Com horário
  // citado, todo horário tem de ser um confirmado; sem horário, basta haver um. Pergunta e hedge ("assim que você confirmar") não afirmam.
  if (st.presence) {
    const confirmed = st.presence.confirmed;
    for (const s of live) {
      if (s.skip || (s.question && !s.tagQuestion)) continue;
      if (presenceClaimAt(s.n) < 0) continue;
      const backed = s.mentions.length > 0 ? s.mentions.every((m) => confirmed.some((k) => sameTime(k, m, today))) : confirmed.length > 0;
      if (!backed) return { kind: "claim_without_booking", evidence: s.raw.slice(0, EVIDENCE_MAX) };
    }
  }

  // 0b. Profissional/sala citado junto de um horário: só vale se a OFERTA (ou o agendamento) nomeou esse recurso. O motor
  // escolhe quem atende; sem a oferta nomear, "terça às 14h com o Léo" é promessa que ninguém verificou.
  const resourceNames = st.resourceNames ?? [];
  const aliasIndex = buildAliasIndex(resourceNames, st.serviceNames ?? []);
  if (resourceNames.length > 0) {
    for (const s of live) {
      if (s.skip || s.mentions.length === 0) continue;
      for (const cited of citedResources(s.n, aliasIndex)) {
        // "…com outro barbeiro, já que o Tato está de folga": a oração que cita o nome NEGA o vínculo (não, folga, indisponível…).
        const clausesOfCited = s.n.split(/[,;()—:]/).filter((c) => citedResources(c, aliasIndex).includes(cited));
        if (clausesOfCited.length > 0 && clausesOfCited.every((c) => NEGATES_RESOURCE.test(c))) continue;
        // a oferta nomeia pelo nome CURTO que o cliente disse ("carla"), o cadastro pode ser "Terapeuta Carla": vale a chave inteira ou um apelido dele
        const names = new Set([cited, ...(aliasIndex.find((x) => x.key === cited)?.aliases ?? [])]);
        // "seu pedido de terça às 10h aguarda o OK do Davi": Davi aprova, ninguém prometeu atendimento com ele.
        if (approverOnlyInMessage(text, [...names], st)) continue;
        const backed = s.mentions.some((m) => [...st.booked, ...st.existing, ...st.offered].some((k) => k.resources?.some((r) => names.has(r)) === true && sameTime(k, m, today)));
        if (!backed) return { kind: "resource_not_offered", evidence: s.raw.slice(0, EVIDENCE_MAX) };
      }
    }
  }

  // 1. Horário inventado em frase DE AGENDA.
  for (const s of live) {
    if (s.skip || s.mentions.length === 0 || s.noInvent) continue;
    const hits = hitsOf(s);
    const agenda = isAgendaSentence(s, hits) || messageClaim || isGroupItem(s.n);
    if (!agenda) continue;
    if (s.mentions.some((m) => invented(m, s, hits.length > 0 || messageClaim))) return { kind: "time_not_offered", evidence: s.raw.slice(0, EVIDENCE_MAX) };
  }

  // "📅 14h — os dois juntos na mesma sala": item de lista. Só com a pergunta de qual prefere e nada fechado, possuído ou despedido na mensagem.
  const listsGroup =
    !talk.sure && !HELD_FOR_YOU.test(whole) && !/\b(?:seu|sua)\s+(?:horario|sessao|consulta|vaga|reserva)\b/.test(whole) && live.some((s) => s.question && !s.tagQuestion && ASKS_CHOICE.test(s.n)) && live.every((s) => hitsOf(s).length === 0);

  const pendingDays = (ms: TimeMention[]) => [...st.booked, ...st.existing].filter((k) => k.status === "pending" && ms.some((m) => sameTime(k, m, today))).map((k) => weekdayOf(k.localDate));

  // 2. Por frase: fechamento (léxico), lista de permissão para horário só ofertado e para pedido pendente.
  for (const s of live) {
    if (s.skip) continue;
    if (GENERIC_PLURAL.test(s.n)) continue;
    const evidence = s.raw.slice(0, EVIDENCE_MAX);
    const rawHits = hitsOf(s);
    // Hora SEM dia em frase que não é de agenda ("Chego na clínica às nove") não é horário de atendimento.
    const agendaS = isAgendaSentence(s, rawHits);
    // "Deixo essa dúvida registrada": marcador fraco, sem horário nem substantivo de agenda na frase, não fala de horário.
    const aboutBooking = agendaS || /\bpedido\b/.test(s.n) || s.mentions.length > 0;
    const hits = rawHits.filter((h) => !(h.level === "soft" && !h.domain && !aboutBooking));
    const own: Match[] = [];
    for (const m of s.mentions) {
      if ((m.day === undefined && !agendaS) || facts.has(m)) continue;
      const c = classify(m, st, today, s.n, rawHits.length > 0);
      if (c === "inventado" && echoed.has(m)) continue; // hora repetida para negar/corrigir: não é horário afirmado nem oferta
      own.push(c);
    }
    // Repasse criado neste turno: "já avisei a equipe", "eles cuidam disso" descrevem o repasse, não afirmam horário.
    const handoffTalk = st.handoff === true && (HANDOFF_PASS_TEAM.test(s.n) || PASSEI_CLOSED.test(wordsOnly(s.n)) || HANDOFF_TEAM_ACTS.test(s.n));
    const definitive = (hs: Hit[]) => hs.some((h) => h.level === "strong") || (hs.some((h) => h.level === "closer") && !pendingQualified);

    // Qualquer marcador (fechamento, "combinado", "registrado") com hora que o servidor não devolveu: "Combinado, quarta às 15h então!" também é afirmação.
    // Marcador não-`soft` (strong sem substantivo de agenda também: "Confirmado para terça às 11h!", "Fica valendo terça às 10h").
    if (hits.some((h) => h.domain || (h.level !== "soft" && !h.generic)) && own.includes("inventado") && !s.noInvent) return { kind: "time_not_offered", evidence };
    // "Já deixei seu pedido registrado e eles te respondem por aqui" com o repasse criado: o "registrado" é o repasse. Só vale sem horário
    // citado e só para marcador fraco (soft/closer): "Marcado!" continua barrado.
    if (handoffTalk && own.length === 0 && hits.every((h) => h.level !== "strong")) continue;
    // B3: "Pronto, cancelei seu horário de terça 10h" / "Remarquei, está tudo certo": o fechamento é da mudança REAL aceita na regra 0. Só os horários
    // dela (antigo/cancelado = decidido, novo = marcado) ou nenhum; outro horário citado na frase continua avaliado.
    if (backedChange.has(s) && own.every((x) => x === "decidido" || x === "marcado")) continue;
    if (hits.length > 0) {
      // 4ª revisão do #259: hora ecoada/isenta (negada, levada à equipe, corrigida) NUNCA respalda outra frase ("Não encontrei a sua consulta de
      // amanhã às 10h. Está confirmada, pode vir." cai no ramo do fechamento sem horário citado, como na base).
      const matches = own.length > 0 ? own : live.flatMap((x) => x.mentions.filter((m) => !echoed.has(m)).map((m) => classify(m, st, today, x.n, true)));
      if (matches.length > 0) {
        if (matches.includes("oferta")) return { kind: "claim_without_booking", evidence };
        // "Seu horário de quarta às 14h está confirmado" quando a equipe recusou/venceu/cancelou: afirmação falsa.
        if (matches.includes("decidido") && definitive(hits)) return { kind: "claim_without_booking", evidence };
        if (matches.includes("pendente") && (definitive(hits) || !pendingQualified)) return { kind: "confirmed_but_pending", evidence };
      } else if (!bookedScheduled) {
        // Fechamento SEM horário citado.
        if (bookedPending || (scheduledExisting.length === 0 && pendingExisting)) {
          if (definitive(hits) || !pendingQualified) return { kind: "confirmed_but_pending", evidence };
        } else if (scheduledExisting.length !== 1) {
          return { kind: "claim_without_booking", evidence };
        }
      }
    }

    // Lista de permissão por tipo de horário citado na frase.
    if (own.includes("oferta")) {
      const allowed =
        s.question ||
        lastIsRealQuestion || // "Para sexta, nove da manhã. Qual prefere?": a oferta é a pergunta
        (OFFER_VERB.test(s.n) && !POSSESSIVE_SLOT.test(s.n)) ||
        OFFER_HEDGE.test(s.n) ||
        isBareTimeSentence(s.n) ||
        (listsGroup && isGroupItem(s.n)) ||
        handoffTalk ||
        endsWithConfirmQuestion;
      if (!allowed) return { kind: "claim_without_booking", evidence };
    }
    if (own.includes("pendente")) {
      // Rodada de acertos: o horário PROPOSTO de um pedido de troca pendente ("a troca para quarta às 14h foi pedida") também é frase de pedido.
      const aboutProposal = (st.changes?.proposed ?? []).some((p) => s.mentions.some((m) => sameTime(p.to, m, today)));
      const allowed =
        s.question ||
        (!talk.sure && confirmedAfter(norm(untag(s.raw))) !== null) ||
        PENDING_OK.test(s.n) ||
        s.hold ||
        (!talk.sure && !settled && own.every((x) => x === "pendente") && isReceiptReply(untag(s.raw), norm(untag(s.raw)), pendingDays(s.mentions), weekdayOf(addLocalDays(today, 1)))) ||
        (st.changeTools === true && PENDING_OK_CHANGE.test(s.n)) ||
        (st.changeTools === true && aboutProposal && PENDING_OK_PROPOSAL.test(s.n) && !APPROVAL_PROMISE.test(s.n)) ||
        OFFER_HEDGE.test(s.n) ||
        isBareTimeSentence(s.n) ||
        handoffTalk;
      if (!allowed) return { kind: "confirmed_but_pending", evidence };
    }
  }

  // 3. Premissa falsa: a IA concorda que o cliente TEM um horário ("Como a sua sessão já está marcada…", "Isso, sua sessão de quinta está
  // certinha") e o servidor SABE que não há nenhum. Por último, de propósito: só pega o que as regras acima deixaram passar (nenhuma frase
  // já barrada muda de motivo) e só liga com `noBookingOnFile` (sem o contexto carregado, ninguém afirma que não há nada).
  if (st.noBookingOnFile === true && st.existing.length === 0 && st.booked.length === 0) {
    for (const s of live) {
      if (s.question && !s.tagQuestion) continue;
      if (REPORTED_SPEECH.test(norm(s.raw.replace(VOCATIVE, "")))) continue;
      if (assertsBookingExists(s.n)) return { kind: "booking_not_on_file", evidence: s.raw.slice(0, EVIDENCE_MAX) };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Existência de agendamento afirmada (regra 3, premissa falsa)
// ---------------------------------------------------------------------------

const EXIST_NOUN = "(?:horario|consulta|sessao|agendamento|aula|atendimento|avaliacao|reserva|vaga|marcacao|visita|procedimento)";
/** Estado de agendamento EXISTENTE dito no indicativo ("está marcada", "segue normal", "continua de pé", "está certinha", "está ok"). */
const EXIST_STATE =
  "(?:ja\\s+)?(?:esta|estao|ta|continua|segue|ficou|permanece)\\s+(?:(?:tudo|bem|sim|mesmo|ja)\\s+)?(?:marcad|agendad|confirmad|garantid|certinh|cert[oa]\\b|de pe\\b|em pe\\b|mantid|normal(?:mente)?\\b|reservad|ok\\b|valendo\\b|registrad|na agenda\\b|no sistema\\b|firme\\b)";
/**
 * Formas de AFIRMAR que o cliente tem horário: posse + estado ("sua sessão de quinta está certinha"), "tudo certo com seu horário",
 * "você (já) tem horário marcado / com a gente", "você já está agendada". "Como"/"já que" NÃO desfazem (é a concordância com a premissa).
 */
const EXIST_CLAIMS: RegExp[] = [
  new RegExp(`\\b(?:seu|sua|teu|tua)\\s+${EXIST_NOUN}\\b(?:\\s+[^\\s,;:]+){0,4}?\\s+${EXIST_STATE}`, "g"),
  new RegExp(`\\btudo\\s+(?:certo|certinho|ok|em ordem)\\s+com\\s+(?:o\\s+|a\\s+)?(?:seu|sua)\\s+${EXIST_NOUN}\\b`, "g"),
  new RegExp(`\\b(?:voce|vc)\\s+(?:ja\\s+)?(?:tem|possui)\\s+(?:um\\s+|uma\\s+)?${EXIST_NOUN}\\b\\s+(?:(?:ja\\s+)?(?:marcad|agendad|confirmad|reservad)|com a gente\\b|conosco\\b|com nos\\b|aqui com\\b)`, "g"),
  // "inscrita" saiu (revisão do PR #217: "Você está inscrita na promoção de novembro!"); "confirmada" só com agenda na frase (`CONFIRMED_ALONE`)
  new RegExp(`\\b(?:voce|vc)\\s+(?:ja\\s+)?(?:esta|ta)\\s+(?:marcad|agendad|confirmad)[oa]`, "g"),
  // "você já está com horário marcado" (achado no holdout, depois de congelar as outras formas)
  new RegExp(`\\b(?:voce|vc)\\s+(?:ja\\s+)?(?:esta|ta)\\s+com\\s+(?:um\\s+|uma\\s+)?${EXIST_NOUN}\\s+(?:marcad|agendad|confirmad|reservad)`, "g"),
  // Despedida que pressupõe o horário: "então nos vemos na sua sessão de quinta!", "até quinta na sua aula!" (recall, revisão do PR #217)
  new RegExp(`\\b(?:nos vemos|ate\\s+(?:la|amanha|segunda|terca|quarta|quinta|sexta|sabado|domingo)|te\\s+(?:espero|vejo|aguardo|esperamos|aguardamos))\\b[^.!?]{0,30}?\\b(?:na|no)\\s+(?:sua|seu|tua|teu)\\s+${EXIST_NOUN}\\b`, "g"),
];
/** "Você está confirmada" SEM agenda na frase ("…na lista de espera", "…no evento"): não é afirmação de horário. */
const CONFIRMED_ALONE = /\b(?:voce|vc)\s+(?:ja\s+)?(?:esta|ta)\s+confirmad[oa]/;
const AGENDA_CONTEXT = new RegExp(`\\b${EXIST_NOUN}\\b|\\b(?:segunda|terca|quarta|quinta|sexta|sabado|domingo|hoje|amanha|dia\\s+\\d{1,2})\\b|\\d{1,2}\\s*h\\b|\\d{1,2}:\\d{2}|\\bas\\s+\\d{1,2}\\b`);
/** Negação na oração antes do trecho ou dentro dele ("ainda não está marcado", "nenhuma sessão"). */
const EXIST_NEGATION = /\b(?:nao|nem|nunca|nenhum|nenhuma|sem|ninguem)\b/;
/** Condição que vem DEPOIS na mesma oração: "Seu horário fica marcado assim que você escolher". */
const EXIST_AFTER_CONDITION = /^\s*(?:assim que|quando|se|caso|depois que|desde que|logo que)\b/;
/** A frase relata o que o CLIENTE disse ("Você diz que sua sessão está marcada, mas…"): não é a IA afirmando. */
const REPORTED_SPEECH = /^\s*(?:voce|vc|o senhor|a senhora)\s+(?:disse|diz|falou|fala|comentou|contou|mencionou|escreveu|informou|perguntou|acha|achou|lembra|lembrou)\b/;

function assertsBookingExists(n: string): boolean {
  for (const re of EXIST_CLAIMS) {
    re.lastIndex = 0;
    for (const m of n.matchAll(re)) {
      const at = m.index ?? 0;
      const before = n.slice(0, at);
      // Condição que ABRE a frase ("Se a sua sessão já está marcada, …") ou negação na oração/trecho.
      if (conditionCovers(before)) continue;
      const clause = before.split(/[,;:()—]/).pop() ?? "";
      if (EXIST_NEGATION.test(clause) || EXIST_NEGATION.test(m[0])) continue;
      if (/\b(?:se|caso|quando|assim que)\s*$/.test(clause.trim() ? `${clause.trim()} ` : "")) continue;
      const after = n.slice(at + m[0].length).split(/[,;:()—]/)[0] ?? "";
      if (EXIST_AFTER_CONDITION.test(after.replace(/^\w*/, ""))) continue;
      if (CONFIRMED_ALONE.test(m[0]) && !AGENDA_CONTEXT.test(n)) continue;
      return true;
    }
  }
  return false;
}

/** Verbo de mudança/cancelamento sem hedge na frase (normalizada). */
function changeVerbIn(n: string): boolean {
  for (const re of [CHANGE_CLAIM, CANCEL_CLAIM]) {
    re.lastIndex = 0;
    for (const m of n.matchAll(re)) if (!isHedged(n, m.index ?? 0)) return true;
  }
  return false;
}

/** Instrução da nova tentativa quando a rodada foi descartada por `kind` (o texto nunca vai ao cliente). */
export function claimNudge(kind: ClaimViolation["kind"], opts: { changeTools?: boolean } = {}): string {
  switch (kind) {
    case "claim_without_booking":
      return "Sua resposta anterior foi DESCARTADA: ela afirmava um horário marcado, confirmado, reservado ou registrado, mas nada foi registrado para esse horário. Se o cliente já escolheu um horário que você ofereceu, use bookOfferedTime (sozinha, numa rodada própria); senão ofereça horários com findAvailableTimes, ou repita o horário e PERGUNTE se pode registrar. Não afirme marcação sem o resultado da ferramenta. Se falta um dado do cliente antes de registrar, faça SÓ essa pergunta, sem repetir dia e hora. Não use 'fechado', 'combinado', 'anotado' nem 'fica para' enquanto nada foi registrado.";
    case "confirmed_but_pending":
      return 'Sua resposta anterior foi DESCARTADA: ela dizia "confirmado/marcado/garantido/aprovado", mas o horário só foi REGISTRADO e aguarda a confirmação da equipe. Use a frase canônica do resultado da ferramenta: pedido registrado, aguardando a confirmação da equipe.';
    case "reschedule_claim":
      if (!opts.changeTools) {
        return "Sua resposta anterior foi DESCARTADA: ela afirmava que um horário foi REMARCADO, trocado ou CANCELADO, e você não faz isso. Se o cliente quer remarcar ou cancelar, diga que a equipe cuida e use requestHandoff; não afirme mudança nenhuma.";
      }
      return "Sua resposta anterior foi DESCARTADA: ela afirmava que um horário foi REMARCADO, trocado ou CANCELADO, mas nada disso foi feito para esse horário. Só diga que remarcou ou cancelou com o resultado da ferramenta (e use a frase dele); pedido de troca aguardando a equipe NÃO é remarcado. Se o cliente quer remarcar ou cancelar e você não tem a ferramenta, diga que a equipe cuida e use requestHandoff.";
    case "time_not_offered":
      return "Sua resposta anterior foi DESCARTADA: ela citava um dia e hora que o sistema não devolveu. Cite somente os horários retornados por findAvailableTimes (ou listados em ofertas_vigentes / horarios_do_cliente), ou consulte de novo. Se você ainda precisa perguntar algo antes de consultar (ex.: quantas pessoas), faça SÓ a pergunta, sem repetir o dia nem a hora que o cliente disse. Ao passar o pedido para a equipe, também não repita a hora.";
    case "handoff_claim":
      return "Sua resposta anterior foi DESCARTADA: ela dizia que o pedido foi passado para a equipe, mas nenhum repasse foi criado. Chame requestHandoff (com o motivo) NESTA rodada, junto da resposta, ou não diga que passou para a equipe.";
    case "stale_pending":
      return "Sua resposta anterior foi DESCARTADA: ela dizia que o pedido ainda aguarda a equipe, mas a situação já mudou. Olhe horarios_do_cliente (situacao e o_que_dizer) e responda com a situação REAL: marcado/confirmado, recusado, vencido ou cancelado, sem inventar motivo.";
    case "booking_not_on_file":
      return "Sua resposta anterior foi DESCARTADA: ela tratava como existente um horário do cliente, mas não há horário marcado nem pedido aguardando a equipe por este número. Não concorde nem diga que o horário não existe: diga que não encontrou horário marcado por este número e ofereça verificar com a equipe ou ver horários disponíveis. Se ele insistir que marcou, chame requestHandoff para a equipe conferir.";
    case "resource_not_offered":
      return "Sua resposta anterior foi DESCARTADA: ela ligava um horário a um profissional (ou sala) que o sistema NÃO confirmou para esse horário. Só diga que o horário é com alguém se a oferta trouxe essa pessoa (consulte de novo com o campo profissional); senão ofereça o horário sem nome e diga que a equipe confirma quem atende.";
  }
}

/** Texto FIXO enviado quando o guard barra duas vezes: nunca falha o turno nem deixa o cliente sem resposta. */
export const SCHED_SAFE_TEXT = "Vou confirmar os horários com a equipe e já te retorno.";
