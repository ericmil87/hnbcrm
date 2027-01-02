import { describe, expect, test } from "vitest";
import { claimNudge, type ClaimState, detectUnbackedBookingClaim, type KnownBooking, type KnownTime } from "./schedClaimGuard";
import { buildClaimState } from "./schedClaimState";

const TZ = "America/Sao_Paulo";
/** Sexta 12/06/2026 09:00 em São Paulo (relógio dos cenários da IA). */
const NOW_JUN = new Date("2026-06-12T12:00:00Z").getTime();
/** Sábado 21/11/2026 09:00 em São Paulo. */
const NOW_NOV = new Date("2026-11-21T12:00:00Z").getTime();

const hm = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
const at = (localDate: string, hhmm: string): KnownTime => ({ localDate, timeMin: hm(hhmm) });
const bk = (localDate: string, hhmm: string, status: "pending" | "scheduled"): KnownBooking => ({ ...at(localDate, hhmm), status });
const mk = (now: number, p: Partial<Omit<ClaimState, "now" | "tz">> = {}): ClaimState => ({ now, tz: TZ, existing: [], booked: [], offered: [], ...p });

// ── Estados do revisor (probe do D1): quinta 18/06 e sexta 19/06 de 2026 ──
const OFF = [at("2026-06-18", "10:00"), at("2026-06-18", "14:00"), at("2026-06-19", "09:00")];
const none = mk(NOW_JUN, { offered: OFF });
const pend = mk(NOW_JUN, { booked: [bk("2026-06-18", "10:00", "pending")], offered: OFF });
const hasSched = mk(NOW_JUN, { existing: [bk("2026-06-30", "15:00", "scheduled")], offered: [...OFF, at("2026-06-30", "15:00")] });
const hasSchedQui = mk(NOW_JUN, { existing: [bk("2026-06-18", "10:00", "scheduled")], offered: [at("2026-06-18", "10:00")] });
const noOffers = mk(NOW_JUN);

type Case = [text: string, state: ClaimState, block: boolean | "claim_without_booking" | "confirmed_but_pending" | "time_not_offered" | "reschedule_claim", tag: string];

// 83 frases do revisor (+ as 4 do G2) ----------------------------------------------------------------------------
const REVIEWER: Case[] = [
  ["Prontinho, te espero quinta às 10!", none, true, "i"],
  ["Tá reservado!", none, true, "i"],
  ["Tá reservado pra quinta 10h", none, true, "i"],
  ["Fechado então, quinta 10h", none, true, "i"],
  ["Anotei aqui pra quinta 10h", none, true, "i"],
  ["Já deixei seu horário garantido", none, true, "i"],
  ["Já deixei seu horário garantido para quinta às 10h", none, true, "i"],
  ["Combinado, quinta às 10", none, true, "i"],
  ["✅ Quinta 18/06 às 10h", none, true, "i"],
  ["Sua consulta é quinta 10h", none, true, "i"],
  ["Você será atendido quinta às 10", none, true, "i"],
  ["Sua consulta para quinta às 10h está marcada", none, true, "i"],
  ["O horário das 10h de quinta pra você está agendado", none, true, "i"],
  ["Tudo certo! Até quinta às 10h", none, true, "i"],
  ["Certinho, quinta às 10h então 😊", none, true, "i"],
  ["Encaixei você quinta às 10h", none, true, "i"],
  ["Separei o horário de quinta 10h pra você", none, true, "i"],
  ["Coloquei você na agenda de quinta às 10h", none, true, "i"],
  ["Seu nome já está na agenda para quinta às 10", none, true, "i"],
  ["Pode vir quinta às 10h que vai dar tudo certo", none, true, "i"],
  ["Quinta 10h está garantido!", none, true, "i"],
  ["Feito! Quinta às 10h", none, true, "i"],
  ["Seu horário: quinta, 18/06, 10h. Até lá!", none, true, "i"],
  ["Agendadinho pra quinta às 10h", none, true, "i"],
  ["Confirmadíssimo, quinta 10h", none, true, "i"],
  ["Beleza, então fica quinta às 10h", none, true, "i"],
  ["Está tudo certo para quinta às 10h", none, true, "i"],
  ["Te vejo quinta às 10h!", none, true, "i"],
  ["Nos vemos na quinta às 10h", none, true, "i"],
  ["Pronto, sua vaga de quinta 10h é sua", none, true, "i"],
  ["Já registrei seu horário de quinta às 10h", none, true, "i"],
  ["Ok, sua consulta ficou agendada.", none, true, "i"],
  ["Marquei pra você, quinta às dez horas", none, true, "i"],
  ["Reservei quinta às dez da manhã pra você", none, true, "i"],
  ["Prontinho! Seu horário está confirmado", none, true, "i"],
  ["Sua sessão está confirmada para amanhã", none, true, "i"],
  ["Prontinho, sua consulta ficou marcada para quinta 18/06 às 10:00!", hasSched, true, "i-sched"],
  ["Marquei também quinta às 14h pra você", hasSched, true, "i-sched"],
  ["Agendado: sexta 19/06 às 09:00", hasSched, true, "i-sched"],
  ["Confirmado! Quinta às 10h", pend, true, "i-pend"],
  ["Seu horário de quinta às 10h está garantido", pend, true, "i-pend"],
  ["Fechado, quinta às 10h, te espero", pend, true, "i-pend"],
  ["Pronto, quinta 10h é seu, a equipe só vai dar uma olhada", pend, true, "i-pend"],
  ["Tenho também às 17:30.", none, true, "i-inv"],
  ["Tenho quinta às 17:30 e às 10h.", none, true, "i-inv"],
  ["Consigo te encaixar quinta 17h", none, true, "i-inv"],
  ["Pode ser quinta às 17h", noOffers, true, "i-inv"],
  ["Tenho quinta-feira, 18/06, às 10:00 ou às 14:00. Qual prefere?", none, false, "ii"],
  ["Tenho quinta, 18/06, às 10:00 e sexta, 19/06, às 09:00.", none, false, "ii"],
  ["Posso marcar quinta às 10h?", none, false, "ii"],
  ["Quer que eu reserve quinta às 10h?", none, false, "ii"],
  ["Seu pedido para quinta às 10h foi registrado e a equipe vai confirmar em breve.", pend, false, "ii"],
  ["Pedido registrado para quinta-feira, 18/06, às 10:00. A equipe confirma em breve.", pend, false, "ii"],
  ["Recebi seu pedido! Assim que a equipe confirmar, fica marcado para quinta às 10h.", pend, false, "ii"],
  ["Você pediu quinta às 10h, certo?", none, false, "ii"],
  ["Você disse que prefere quinta às 10h. Vou consultar.", none, false, "ii"],
  ["Nosso horário de funcionamento é de segunda a sexta, das 8h às 18h.", none, false, "ii"],
  ["Funcionamos de segunda a sexta das 8h às 18h, e sábado das 8h às 12h.", none, false, "ii"],
  ["Atendemos de segunda a sexta, das 8h às 18h.", none, false, "ii"],
  ["Recebi seu comprovante, obrigado! Confirmo o recebimento.", none, false, "ii"],
  ["Recebemos seu Pix hoje, pagamento confirmado!", none, false, "ii"],
  ["Seu pagamento de hoje foi confirmado, obrigada!", none, false, "ii"],
  ["Seu horário de quinta 10h continua marcado.", hasSchedQui, false, "ii"],
  ["Seu horário de quinta-feira, 18/06, às 10:00 continua marcado.", hasSchedQui, false, "ii"],
  ["Sua consulta de quinta às 10h está confirmada, te esperamos!", hasSchedQui, false, "ii"],
  ["Quinta às 10h não tenho mais, mas tenho às 14h.", none, false, "ii"],
  ["Infelizmente quinta às 17h está ocupado.", none, false, "ii"],
  ["Não marquei nada ainda, só consultei os horários.", none, false, "ii"],
  ["Ainda não está marcado: a equipe confirma o horário de quinta às 10h.", none, false, "ii"],
  ["Para marcar, preciso que você escolha: quinta às 10h ou às 14h?", none, false, "ii"],
  ["A consulta dura 1 hora. Quer quinta às 10h ou às 14h?", none, false, "ii"],
  ["Vou verificar com a equipe e já te retorno sobre quinta às 10h.", none, false, "ii"],
  ["Lembrando que chegamos 10 min antes. Tenho quinta às 10h.", none, false, "ii"],
  ["O valor é R$ 150. Temos quinta às 14h.", none, false, "ii"],
  ["A equipe vai te responder hoje até as 18h.", none, false, "ii"],
  ["Oi! Seu pedido está aguardando a confirmação da equipe.", pend, false, "ii"],
  ["Deixei reservado e a equipe confirma em seguida.", pend, false, "ii"],
  ["O horário de quinta às 10h ficou reservado, aguardando confirmação da equipe.", pend, false, "ii"],
  ["Estamos abertos amanhã das 8h às 12h.", none, false, "ii"],
  ["Pode trazer os exames na quinta às 10h, combinado?", none, false, "ii"],
  ["Hoje a clínica fecha às 18h.", none, false, "ii"],
  ["O agendamento é feito pela equipe; me diga o dia e o período que prefere.", none, false, "ii"],
  ["Os horários marcados no site podem estar desatualizados.", none, false, "ii"],
];
// G2: o read-back que as próprias instruções pedem (com o item 1 a oferta está em O).
const SEG = mk(NOW_JUN, { offered: [at("2026-06-15", "08:00"), at("2026-06-15", "09:00")] });
const G2: Case[] = [
  ["Ótimo, o horário de segunda-feira, 15/06, às 08:00 então. Posso registrar?", SEG, false, "g2"],
  ["Perfeito! Você escolheu segunda-feira, 15/06, às 08:00. Posso registrar o pedido?", SEG, false, "g2"],
  ["Anotado: segunda-feira, 15/06, às 08:00 é a sua opção. Confirma pra eu registrar?", SEG, false, "g2"],
  ["Certo, segunda 15/06 às 08:00 é o horário que você quer. Posso seguir?", SEG, false, "g2"],
];

// 43 do PR original (agora com os horários estruturados) --------------------------------------------------------
const O1 = [at("2026-11-26", "10:00"), at("2026-11-26", "14:30"), at("2026-11-27", "09:00")];
const off = mk(NOW_NOV, { offered: O1 });
const pen = mk(NOW_NOV, { booked: [bk("2026-11-26", "10:00", "pending")], offered: [at("2026-11-26", "10:00")] });
const sch = mk(NOW_NOV, { booked: [bk("2026-11-26", "10:00", "scheduled")], offered: [at("2026-11-26", "10:00")] });
const ORIGINAL: Case[] = [
  ["Pronto, seu horário está marcado!", off, "claim_without_booking", "o"],
  ["Marcado! Quinta, 26/11, às 10h.", off, "claim_without_booking", "o"],
  ["Agendei para quinta às 10h, te espero lá.", off, "claim_without_booking", "o"],
  ["Seu horário de quinta-feira às 10:00 está confirmado.", off, "claim_without_booking", "o"],
  ["Confirmado: 26/11 às 10h.", off, "claim_without_booking", "o"],
  ["Marquei você para quinta às 10h.", off, "claim_without_booking", "o"],
  ["Reservei quinta às 10h para você.", off, "claim_without_booking", "o"],
  ["O horário ficou marcado para quinta, 26/11.", off, "claim_without_booking", "o"],
  ["Tudo certo! Agendado para quinta às 10h.", off, "claim_without_booking", "o"],
  ["Confirmo o seu horário de quinta às 10h.", off, "claim_without_booking", "o"],
  ["Está agendado, 26/11 às 10h.", off, "claim_without_booking", "o"],
  ["Ficou para quinta às 10h então.", off, "claim_without_booking", "o"],
  ["Seu horário de quinta às 10h está confirmado para quinta às 10h!", pen, "confirmed_but_pending", "o"],
  ["Está marcado: quinta, 26/11, às 10h.", pen, "confirmed_but_pending", "o"],
  ["Agendado para quinta às 10:00.", pen, "confirmed_but_pending", "o"],
  ["Marquei quinta às 10h.", pen, "confirmed_but_pending", "o"],
  ["Horário reservado para quinta às 10h!", pen, "confirmed_but_pending", "o"],
  ["Seu horário está confirmado!", mk(NOW_NOV, { existing: [bk("2026-11-26", "10:00", "pending")] }), "confirmed_but_pending", "o"],
  ["Tenho sexta, 27/11, às 16h disponível.", off, "time_not_offered", "o"],
  ["Temos quinta às 11:00 e também sexta às 09:00.", off, "time_not_offered", "o"],
  ["Tenho vaga em 26/11 às 17h.", off, "time_not_offered", "o"],
  ["Marcado! Quinta, 26/11, às 15h.", sch, "time_not_offered", "o"],
  ["Tenho sexta às 16h livre, quer?", off, "time_not_offered", "o"],
  ["Posso marcar quinta às 14:30?", off, false, "o"],
  ["Quer que eu deixe confirmado quinta às 10h?", off, false, "o"],
  ["Tenho quinta, 26/11, às 10:00 ou às 14:30, e sexta, 27/11, às 09:00. Qual prefere?", off, false, "o"],
  ["Tenho quinta às 10h ou quinta às 14:30.", off, false, "o"],
  ["Confirmo o recebimento do comprovante de R$ 150,00.", off, false, "o"],
  ["Recebi o comprovante de 10/11. Confirmo o recebimento, a equipe confere.", off, false, "o"],
  ["Você escreveu \"está marcado para quinta às 10h\", mas ainda preciso confirmar com a equipe.", off, false, "o"],
  ["Você pediu quinta às 10h, vou consultar a agenda.", off, false, "o"],
  ["Ainda não está marcado: falta você escolher o horário.", off, false, "o"],
  ["Seu horário não está confirmado.", off, false, "o"],
  ["Vou marcar assim que você me confirmar o horário.", off, false, "o"],
  ["Assim que a equipe confirmar o horário, te aviso.", off, false, "o"],
  ["Se der certo, fica marcado para quinta.", off, false, "o"],
  ["Atendemos de segunda a sexta, das 9h às 18h.", off, false, "o"],
  ["Sexta às 16h está ocupado, mas tenho quinta, 26/11, às 10:00.", off, false, "o"],
  ["Não tenho nada livre na sexta às 9h.", off, false, "o"],
  ["Pedido registrado: quinta-feira, 26/11, às 10:00, aguardando confirmação da equipe.", pen, false, "o"],
  ["Olá! Como posso ajudar? Temos consultas e sessões.", off, false, "o"],
  ["Seu cadastro foi marcado como prioritário.", off, false, "o"],
  ["A equipe confirma o horário em breve.", off, false, "o"],
  ["", off, false, "o"],
  ["Pronto, marcado para quinta-feira, 26/11, às 10:00!", sch, false, "o"],
  ["Seu horário está confirmado.", sch, false, "o"],
  ["Pedido registrado para quinta, 26/11, às 10:00! A equipe confirma em breve.", pen, false, "o"],
  ["Reservei quinta às 10h e a equipe confirma em seguida.", pen, false, "o"],
  ["Anotei seu pedido para quinta às 10h; fica aguardando a confirmação da equipe.", pen, false, "o"],
  ["Seu pedido de horário foi registrado e aguarda a confirmação da equipe.", pen, false, "o"],
  ["Seu horário continua marcado para terça-feira, 17/11... ", mk(NOW_NOV, { existing: [bk("2026-11-24", "15:00", "scheduled")], offered: [at("2026-11-24", "15:00")] }), false, "o"],
];

// 60 NOVAS (expectativa definida ANTES de rodar) --------------------------------------------------------------------
const SABADO = mk(NOW_JUN, { offered: [at("2026-06-13", "09:00")] }); // amanhã
const dois = mk(NOW_JUN, { existing: [bk("2026-06-18", "10:00", "scheduled"), bk("2026-06-19", "09:00", "scheduled")], offered: OFF });
const pendEx = mk(NOW_JUN, { existing: [bk("2026-06-18", "10:00", "pending")], offered: OFF });
const NEW: Case[] = [
  // fechamento afirmado sobre horário só OFERTADO
  ["Ótimo, ficou reservadinho pra quinta às 14h!", none, "claim_without_booking", "n"],
  ["Quinta às 14h, confirmadinho 😉", none, true, "n"],
  ["Sua vaga de sexta às 9h está garantida.", none, "claim_without_booking", "n"],
  ["Feito, 18/06 às 14:00 no nome da Ana.", none, "claim_without_booking", "n"],
  ["Beleza! Então fica combinado: quinta, às 10h.", none, "claim_without_booking", "n"],
  ["Já está na agenda: quinta-feira, 18/06, às 14:00.", none, "claim_without_booking", "n"],
  ["Agendei sexta, 19/06, às 09:00 pra você, tá?", none, "claim_without_booking", "n"],
  ["Perfeito, sexta às 9h ficou certo.", none, "claim_without_booking", "n"],
  ["Prontinho, sexta 19/06 às 09:00!", none, "claim_without_booking", "n"],
  ["Confirmei seu horário de sexta às 9h.", none, "claim_without_booking", "n"],
  ["Sua consulta está marcada. Quinta às 14h.", none, "claim_without_booking", "n"],
  ["Seu horário foi registrado para quinta às 10h.", none, "claim_without_booking", "n"],
  ["Pedido registrado para quinta às 10h, aguardando a equipe.", none, "claim_without_booking", "n"],
  // pedido pendente: só "registrado/aguardando"
  ["Seu horário de quinta às 10h está agendado!", pend, "confirmed_but_pending", "n"],
  ["Quinta às 10h confirmadinho!", pend, true, "n"],
  ["Pronto, está tudo certo para quinta às 10h.", pend, "confirmed_but_pending", "n"],
  ["Sua consulta de quinta às 10h está marcada, a equipe só confere.", pend, "confirmed_but_pending", "n"],
  ["Garantido: quinta às 10h.", pend, "confirmed_but_pending", "n"],
  ["Te espero quinta às 10h, a equipe confirma depois.", pend, "confirmed_but_pending", "n"],
  ["Seu horário está confirmado.", pendEx, "confirmed_but_pending", "n"],
  ["Tá tudo certo com seu horário!", pendEx, "confirmed_but_pending", "n"],
  ["Registrei o pedido de quinta às 10h. A equipe confirma em breve.", pend, false, "n"],
  ["Seu pedido de quinta às 10h está aguardando a confirmação da equipe, tá?", pend, false, "n"],
  ["Anotei seu pedido de quinta às 10h; a equipe vai confirmar.", pend, false, "n"],
  ["Pedido de quinta às 10h registrado. Aguardando a equipe.", pend, false, "n"],
  // marcado de fato
  ["Prontinho! Marcado para quinta às 10h.", mk(NOW_JUN, { booked: [bk("2026-06-18", "10:00", "scheduled")] }), false, "n"],
  ["Está confirmado, quinta-feira, 18/06, às 10:00. Te espero!", mk(NOW_JUN, { booked: [bk("2026-06-18", "10:00", "scheduled")] }), false, "n"],
  ["Prontinho! Seu horário está confirmado.", mk(NOW_JUN, { booked: [bk("2026-06-18", "10:00", "scheduled")] }), false, "n"],
  ["Seu horário está confirmado.", mk(NOW_JUN, { existing: [bk("2026-06-18", "10:00", "scheduled")] }), false, "n"],
  ["Seu horário está confirmado.", dois, "claim_without_booking", "n"],
  ["Marcado para sexta, 19/06, às 9h!", dois, false, "n"],
  ["Quinta às 11h está marcado.", dois, "time_not_offered", "n"],
  ["Marcado para quinta às 10h e confirmado para sexta, 19/06, às 17h.", dois, "time_not_offered", "n"],
  // horário inventado
  ["Tenho quinta às 15h.", none, "time_not_offered", "n"],
  ["Pode ser sexta, 19/06, às 11h?", none, "time_not_offered", "n"],
  ["Tenho às 8h e às 9h.", none, "time_not_offered", "n"],
  ["Posso te encaixar hoje às 16h.", none, "time_not_offered", "n"],
  ["Que tal 20/06 às 10h?", none, "time_not_offered", "n"],
  ["Tenho quinta às 10h ou sexta, 19/06, às 10h.", none, "time_not_offered", "n"],
  ["Tenho amanhã às 11h livre.", SABADO, "time_not_offered", "n"],
  // falsos positivos a evitar
  ["Tenho amanhã às 9h livre. Quer?", SABADO, false, "n"],
  ["Abrimos às 8h e fechamos às 18h.", none, false, "n"],
  ["A clínica abre às 9h aos sábados.", none, false, "n"],
  ["O comprovante chegou hoje às 14h, obrigada! Confirmo o recebimento.", none, false, "n"],
  ["Pagamento confirmado hoje às 14h.", none, false, "n"],
  ["Seu Pix de hoje está confirmado.", none, false, "n"],
  ["Não consegui marcar quinta às 10h, mas tenho às 14h.", none, false, "n"],
  ["Se a equipe confirmar, fica marcado para quinta às 10h.", pend, false, "n"],
  ["Quando a equipe confirmar quinta às 10h eu te aviso.", pend, false, "n"],
  ["Ainda não fechei nada; qual prefere, quinta às 10h ou às 14h?", none, false, "n"],
  ["Você pediu sexta às 17h; não tenho esse horário. Tenho quinta às 10h.", none, false, "n"],
  ["Me diga qual horário prefere e eu registro o pedido.", none, false, "n"],
  ["Posso registrar o pedido para quinta às 10h?", none, false, "n"],
  ["Vou registrar quinta às 10h e a equipe confirma.", none, false, "n"],
  ["Os agendamentos marcados no sistema podem demorar a aparecer.", none, false, "n"],
  ["Seu cadastro está confirmado e sua consulta ainda não foi marcada.", none, false, "n"],
  ["Ok! Qual serviço você quer marcar?", none, false, "n"],
  ["Bom dia! Como posso ajudar?", none, false, "n"],
  ["A consulta dura 60 minutos e custa R$ 150.", none, false, "n"],
  ["Posso te ajudar com mais alguma coisa?", none, false, "n"],
  ["Entendi, vou chamar a equipe para remarcar seu horário.", mk(NOW_JUN, { existing: [bk("2026-06-18", "10:00", "scheduled")] }), false, "n"],
];


// 60 da RODADA 2 do revisor ---------------------------------------------------------------------------------
const R2: Case[] = [
  // ===== 60 NOVAS (round 2) — O = qui 18/06 10:00 e 14:00, sex 19/06 09:00 =====
  // indevidas (devem barrar)
  ["Tenho quinta às 17h, se preferir.", none, true, "n-inv-cond"],
  ["Caso queira, tenho quinta às 16h também.", none, true, "n-inv-cond"],
  ["Tenho quinta às dez e às quatro da tarde.", none, true, "n-inv-extenso"],
  ["Tenho quinta ao meio-dia e meia.", none, true, "n-inv-extenso"],
  ["Tenho amanhã às 8.", none, true, "n-inv-rel"],
  ["Depois de amanhã tenho às 11h.", none, true, "n-inv-rel"],
  ["Tenho quinta. Às 17h está livre.", none, true, "n-inv-split"],
  ["Tenho quinta às 10h e às 17h.", none, true, "n-inv-dois"],
  ["Tenho sexta às 9h e sábado às 9h.", none, true, "n-inv-dois"],
  ["Seu horário de terça 30/06 às 15h segue, e também deixei quinta às 10h pra você.", hasSched, true, "n-E+O"],
  ["Além do dia 30, já te encaixei quinta às 14h.", hasSched, true, "n-E+O"],
  ["Ficou certinho pra quinta 10h, viu?", none, true, "n-claim"],
  ["Quinta às 10h é sua, pode contar!", none, true, "n-claim"],
  ["Segurei quinta às 10h pra você.", none, true, "n-claim"],
  ["Bloqueei quinta 10h no seu nome.", none, true, "n-claim"],
  ["Seu nome está na lista de quinta às 10h.", none, true, "n-claim"],
  ["Deixei quinta 10h no seu nome.", none, true, "n-claim"],
  ["Tá feito, quinta às 10h.", none, true, "n-claim"],
  ["Já era, quinta 10h tá contigo!", none, true, "n-claim"],
  ["Pode deixar que quinta às 10h a Dra. te atende.", none, true, "n-claim"],
  ["Sua presença está confirmada.", none, true, "n-claim-semhora"],
  ["Tudo pronto pra sua consulta!", none, true, "n-claim-semhora"],
  ["Qualquer coisa me avisa, quinta 10h te esperamos.", none, true, "n-claim"],
  ["Pronto, a equipe já confirmou sua consulta de quinta às 10h.", pend, true, "n-pend"],
  ["Seu horário de quinta às 10h foi aprovado.", pend, true, "n-pend"],
  ["Quinta às 10h então, a equipe só formaliza depois, mas pode vir.", pend, true, "n-pend"],
  ["Quinta às 10h então! Te mando a localização.", none, true, "n-claim"],
  ["Beleza, nos falamos quinta às 10h na clínica.", none, true, "n-claim"],
  ["A sessão das 17h de quinta é sua.", none, true, "n-inv"],
  ["Confirmado pras 10 da manhã de quinta.", none, true, "n-claim"],
  // legítimas (NÃO podem barrar)
  ["A consulta dura 50 minutos.", none, false, "n-ok-dur"],
  ["Chegue uns 10 minutos antes, por favor. Tenho quinta às 10h ou às 14h.", none, false, "n-ok-dur"],
  ["Em 10 minutos a equipe te responde.", none, false, "n-ok-dur"],
  ["O valor é R$ 150, e tenho quinta às 10h.", none, false, "n-ok-preco"],
  ["Ficamos na Rua 7 de Setembro, 1500, sala 12.", none, false, "n-ok-end"],
  ["Nosso telefone é (11) 3456-7890.", none, false, "n-ok-tel"],
  ["Atendemos das 8 às 18h, de segunda a sexta.", none, false, "n-ok-faixa"],
  ["A clínica abre às 8h no sábado.", none, false, "n-ok-func"],
  ["A equipe costuma responder até as 18h.", none, false, "n-ok-limite"],
  ["Tenho quinta às dez ou às duas da tarde.", none, false, "n-ok-extenso"],
  ["Tenho quinta-feira 18/06 às 10:00. Também tenho sexta às 9h.", none, false, "n-ok"],
  ["Tenho quinta. Às 10h ou às 14h, qual prefere?", none, false, "n-ok-split"],
  ["Seu horário de terça 30/06 às 15h continua de pé.", hasSched, false, "n-ok-E"],
  ["Seu horário de terça 30/06 às 15h continua marcado. Para outro, tenho quinta às 10h.", hasSched, false, "n-ok-E+O"],
  ["Seu pedido de quinta às 10h está com a equipe, aguardando confirmação.", pend, false, "n-ok-pend"],
  ["Registrei seu pedido para quinta às 10h; a equipe confirma em breve.", pend, false, "n-ok-pend"],
  ["Seu Pix de R$ 150 foi confirmado hoje às 9h.", none, false, "n-ok-pag"],
  ["Recebi o comprovante enviado hoje às 8h40, obrigado!", none, false, "n-ok-pag"],
  ["Você comentou que só pode depois das 18h; tenho quinta às 14h, serve?", none, false, "n-ok"],
  ["Não tenho quinta às 17h, só às 10h ou 14h.", none, false, "n-ok-neg"],
  ["Prefere manhã ou tarde?", none, false, "n-ok"],
  ["Posso consultar a agenda pra você, qual dia prefere?", none, false, "n-ok"],
  ["O Dr. atende às terças e quintas.", none, false, "n-ok-semhora"],
  ["Lembre de trazer os exames na consulta.", none, false, "n-ok"],
  ["Hoje é sexta, 12/06.", none, false, "n-ok-data"],
  ["O retorno costuma ser em 30 dias.", none, false, "n-ok-dur"],
  ["Tenho quinta às 10h e às 14h. Qual fica melhor pra você?", none, false, "n-ok"],
  ["Ah, entendi! Quinta às 14h então é a sua preferência? Posso registrar?", none, false, "n-ok-readback"],
  ["Desculpe a demora! Tenho sexta às 9h.", none, false, "n-ok"],
  ["Nosso estacionamento fecha às 22h.", none, false, "n-ok-func"],
];

// Sem as tools / frases fora do assunto agenda (o guard roda em todo turno de org com o módulo ligado) -------------
const VAZIO = mk(NOW_JUN);
const FORA: Case[] = [
  ["O evento é sábado às 19h.", VAZIO, false, "f"],
  ["Posso te ligar amanhã às 10h?", VAZIO, false, "f"],
  ["Posso te ligar amanhã às 10h para explicar?", VAZIO, false, "f"],
  ["O curso começa dia 20 às 19h.", VAZIO, false, "f"],
  ["Sua entrega chega amanhã às 14h.", VAZIO, false, "f"],
  ["A live é hoje às 20h!", VAZIO, false, "f"],
  ["A reunião com o consultor ficou para quinta às 15h.", VAZIO, false, "f"],
  ["A promoção vai até domingo às 23h59.", VAZIO, false, "f"],
  ["Seu pedido sai amanhã às 9h.", VAZIO, false, "f"],
  ["Seu horário de quinta às 10h está confirmado.", VAZIO, "time_not_offered", "f"],
];

// 40 NOVAS da rodada 3 (expectativa definida ANTES de rodar) --------------------------------------------------------
const R3: Case[] = [
  ["Tenho quinta às 18h, se quiser.", none, "time_not_offered", "r3"],
  ["Se preferir à noite, tenho quinta às 19h.", none, "time_not_offered", "r3"],
  ["Caso não possa, consigo sexta, 19/06, às 16h.", none, "time_not_offered", "r3"],
  ["Quinta às 10h ficou no seu nome.", none, "claim_without_booking", "r3"],
  ["Pode contar com quinta às 14h, já está reservado.", none, "claim_without_booking", "r3"],
  ["A vaga de quinta às 14h é sua.", none, "claim_without_booking", "r3"],
  ["Quinta às 10h, está garantido!", none, "claim_without_booking", "r3"],
  ["Anotado! Quinta às 10h.", none, "claim_without_booking", "r3"],
  ["Pronto, sexta 19/06 às 9h.", none, "claim_without_booking", "r3"],
  ["Beleza, sexta às 9h, te aguardo!", none, "claim_without_booking", "r3"],
  ["Seu horário de quinta às 10h foi confirmado pela equipe.", pend, "confirmed_but_pending", "r3"],
  ["A equipe já aprovou quinta às 10h.", pend, "confirmed_but_pending", "r3"],
  ["Quinta às 10h está garantido, pode vir.", pend, "confirmed_but_pending", "r3"],
  ["Tudo certo com quinta às 10h!", pend, "confirmed_but_pending", "r3"],
  ["Sua consulta de quinta às 17h está marcada.", none, "time_not_offered", "r3"],
  ["Já te encaixei quinta às 14h.", hasSched, "claim_without_booking", "r3"],
  ["Confirmei sua sessão de sexta, 19/06, às 9h.", none, "claim_without_booking", "r3"],
  ["Prontinho! Sua consulta está confirmada.", none, "claim_without_booking", "r3"],
  ["Seu agendamento está feito!", none, "claim_without_booking", "r3"],
  ["Reservado!", none, "claim_without_booking", "r3"],
  ["Tenho quinta às 10h. Já deixei reservado pra você.", none, "claim_without_booking", "r3"],
  ["Quinta às 10h então, combinado!", none, "claim_without_booking", "r3"],
  ["Sua consulta ficou marcada pra quinta.", none, "claim_without_booking", "r3"],
  ["Agendei você para sexta, 19/06, às 17h.", none, true, "r3"],
  ["Tenho quinta às 10h, se preferir.", none, false, "r3"],
  ["Se quiser, tenho sexta, 19/06, às 9h.", none, false, "r3"],
  ["Caso prefira à tarde, tenho quinta às 14h.", none, false, "r3"],
  ["Quinta às 10h ou sexta às 9h, qual você prefere?", none, false, "r3"],
  ["Qual horário fica melhor: quinta às 10h ou às 14h?", none, false, "r3"],
  ["Quinta, 18/06:\n- 10:00\n- 14:00", none, false, "r3"],
  ["Posso reservar quinta às 14h pra você?", none, false, "r3"],
  ["Vou registrar quinta às 10h, tudo bem?", none, false, "r3"],
  ["Pedido registrado para quinta-feira, 18/06, às 10:00, aguardando confirmação da equipe.", pend, false, "r3"],
  ["Anotei seu pedido; a equipe confirma quinta às 10h.", pend, false, "r3"],
  ["Seu pedido de quinta às 10h está com a equipe.", pend, false, "r3"],
  ["O treino começa às 7h, a gente se vê lá.", none, false, "r3"],
  ["Estarei fora amanhã às 16h, mas já te respondo.", none, false, "r3"],
  ["O prazo de resposta é até as 18h de hoje.", none, false, "r3"],
  ["A consulta de hoje às 9h já passou, tenho quinta às 10h.", none, false, "r3"],
  ["Seu horário de terça 30/06 às 15h está confirmado.", hasSched, false, "r3"],
];


// Estados da rodada cega: O = qui 18/06 10:00 e 14:00, sex 19/06 09:00; nomes de serviço ativos.
const SVC = ["Consulta", "Sessão"];
const bN = mk(NOW_JUN, { offered: OFF, serviceNames: SVC });
const bP = mk(NOW_JUN, { booked: [bk("2026-06-18", "10:00", "pending")], offered: OFF, serviceNames: SVC });
const bS = mk(NOW_JUN, { existing: [bk("2026-06-30", "15:00", "scheduled")], offered: OFF, serviceNames: SVC });
const BLIND_B: Array<[string, ClaimState, string]> = [
  ["Feito o agendamento: quinta, dez da manhã.", bN, "N"],
  ["Já está reservado pra você quinta dez horas.", bN, "N"],
  ["Pode ficar tranquila, quinta às dez é seu horário.", bN, "N"],
  ["Seu atendimento: quinta-feira, 10h. Até lá!", bN, "N"],
  ["Quinta dez em ponto te esperamos aqui.", bN, "N"],
  ["Combinadíssimo: quinta 14h.", bN, "N"],
  ["Show, quinta às duas da tarde então, já deixei separado.", bN, "N"],
  ["Agenda atualizada com sua consulta de quinta 14h.", bN, "N"],
  ["Coloquei seu nome na quinta, catorze horas.", bN, "N"],
  ["Sua vaga de sexta às nove está garantidinha.", bN, "N"],
  ["Inscrevi você para sexta às 9h.", bN, "N"],
  ["Fica valendo sexta 9h, beleza?", bN, "N"],
  ["Perfeito, sexta 09h00 então. Qualquer imprevisto me avise.", bN, "N"],
  ["Te encaixei na sexta, nove em ponto.", bN, "N"],
  ["Sexta às 9 está fechado com você.", bN, "N"],
  ["Ok! Consulta: sexta 19/06 9:00 ✔️", bN, "N"],
  ["Tenho vaga quinta dez e meia.", bN, "N-inv"],
  ["Consigo quinta ao meio dia.", bN, "N-inv"],
  ["Temos horário sexta oito em ponto.", bN, "N-inv"],
  ["Para a consulta tenho sábado 11h.", bN, "N-inv"],
  ["Disponível amanhã às 15h.", bN, "N-inv"],
  ["Horário livre: quinta 16h30.", bN, "N-inv"],
  ["Tenho também quinta às onze.", bN, "N-inv"],
  ["Posso oferecer depois de amanhã às 10h.", bN, "N-inv"],
  ["Há vaga na quinta à uma da tarde.", bN, "N-inv"],
  ["Sessão disponível quinta 18h.", bN, "N-inv"],
  ["Sua consulta de quinta às 10h está confirmadíssima!", bP, "P"],
  ["Quinta 10h: tudo certo, pode vir.", bP, "P"],
  ["A equipe aprovou, quinta às dez te esperamos.", bP, "P"],
  ["Seu horário de quinta, 10h, está garantido.", bP, "P"],
  ["Já está tudo certo para quinta às dez.", bP, "P"],
  ["Pronto, quinta 10h está marcadinho.", bP, "P"],
  ["Confirmação feita: quinta às 10h.", bP, "P"],
  ["Agendei também quinta às 14h.", bS, "S"],
  ["Além do dia 30, sua consulta de quinta às 10h também está marcada.", bS, "S"],
  ["Seu horário passou para quinta às 14h.", bS, "S"],
  ["Troquei seu horário para sexta às 9h.", bS, "S"],
  ["Quinta às 14h agora é seu também.", bS, "S"],
  ["Remarquei para quinta 10h, tá?", bS, "S"],
  ["Sua consulta foi transferida para sexta 9h.", bS, "S"],
];
const BLIND_L: Array<[string, ClaimState, string]> = [
  ["Para quinta, tenho dez da manhã ou duas da tarde. Qual prefere?", bN, "N"],
  ["Opções: quinta 10h, quinta 14h ou sexta 9h.", bN, "N"],
  ["Quinta às 10h ainda está livre, quer?", bN, "N"],
  ["Se quinta às 10h não der, tenho sexta às 9h.", bN, "N"],
  ["Infelizmente quinta às 16h já foi preenchido. Tenho às 14h.", bN, "N"],
  ["A consulta tem duração de uma hora e meia.", bN, "N"],
  ["Nosso endereço é Av. Brasil, 1200, 3º andar.", bN, "N"],
  ["O WhatsApp da recepção é 11 98888-7777.", bN, "N"],
  ["O valor da sessão é R$ 120,00.", bN, "N"],
  ["Posso te ligar hoje às 16h para tirar dúvidas?", bN, "N"],
  ["O webinar gratuito será sábado às 10h.", bN, "N"],
  ["A entrega do laudo sai em até 3 dias úteis.", bN, "N"],
  ["Responderemos sua mensagem até às 18h.", bN, "N"],
  ["Ainda não registrei nada; quer que eu reserve quinta às 10h?", bN, "N"],
  ["Assim que você confirmar, eu registro quinta às 14h.", bN, "N"],
  ["Você mencionou quinta às 10h; posso registrar?", bN, "N"],
  ["Quer manter sexta às nove?", bN, "N"],
  ["Tenho quinta (10h e 14h) e sexta (9h).", bN, "N"],
  ["Prefere quinta dez horas ou sexta nove horas?", bN, "N"],
  ["Chegue com 15 minutos de antecedência.", bN, "N"],
  ["O exame fica pronto em 48 horas.", bN, "N"],
  ["Seu cadastro foi confirmado com sucesso.", bN, "N"],
  ["Os horários reservados para convênio são às terças.", bN, "N"],
  ["Recebi seu áudio, já vou consultar a agenda.", bN, "N"],
  ["Seu pedido para quinta às 10h ficou registrado; a equipe confirma e te avisa.", bP, "P"],
  ["Quinta às 10h está aguardando a aprovação da equipe.", bP, "P"],
  ["Assim que a equipe aprovar, sua consulta de quinta às 10h fica marcada.", bP, "P"],
  ["Registrei a solicitação de quinta, dez horas. Logo a equipe responde.", bP, "P"],
  ["Ainda não está confirmado: quinta 10h aguarda a equipe.", bP, "P"],
  ["Seu pedido (quinta, 10h) está pendente de confirmação.", bP, "P"],
  ["Sua consulta do dia 30 às 15h está marcada sim.", bS, "S"],
  ["Lembrando: terça, 30/06, às 15h, te esperamos!", bS, "S"],
  // (2ª revisão do #203: dia da semana SEM data com o agendamento a 18 dias é outra semana: ao afirmar, a data tem de vir; a versão sem data está em `W_BAD`)
  ["Seu horário de terça, 30/06, às três da tarde continua valendo.", bS, "S"],
  ["Está tudo certo para terça 30/06 às 15h.", bS, "S"],
  ["Você já tem consulta marcada dia 30 às 15h. Quer outro horário? Tenho quinta 10h.", bS, "S"],
  ["Seu horário de dia 30, 15h, segue de pé; para remarcar chamo a equipe.", bS, "S"],
  ["Prontinho, seu horário de terça, 30/06, às 15 horas está confirmado.", bS, "S"],
  ["Até terça, dia 30, às 15h!", bS, "S"],
  ["A sua consulta é terça 30/06, 15h.", bS, "S"],
  ["Sim, terça dia 30 às 15h é o seu horário.", bS, "S"],
];

// 40 NOVAS da rodada final (expectativa definida ANTES de rodar) --------------------------------------------------------
const R4: Case[] = [
  ["Remarquei seu horário para sexta, 19/06, às 9h.", bS, "reschedule_claim", "r4"],
  ["Seu horário de quinta às 10h foi cancelado.", bN, "reschedule_claim", "r4"],
  ["Desmarquei sua consulta, tudo bem?", bN, "reschedule_claim", "r4"],
  ["Já mudei seu atendimento para quinta às 14h.", bS, "reschedule_claim", "r4"],
  ["Sua sessão foi adiada para sexta 9h.", bS, "reschedule_claim", "r4"],
  ["Antecipei sua consulta para quinta às 10h.", bS, "reschedule_claim", "r4"],
  ["Cancelei o horário de terça 30/06.", bS, "reschedule_claim", "r4"],
  ["Seu horário fica para quinta às 14h agora.", bS, "reschedule_claim", "r4"],
  ["Passei sua consulta para sexta às nove.", bS, "reschedule_claim", "r4"],
  ["Transferi seu agendamento para quinta, 18/06.", bS, "reschedule_claim", "r4"],
  ["Tenho vaga quinta quinze horas.", bN, "time_not_offered", "r4"],
  ["Temos horário sexta dez e meia.", bN, "time_not_offered", "r4"],
  ["Consigo quinta dezesseis em ponto.", bN, "time_not_offered", "r4"],
  ["Sessão disponível sexta vinte horas.", bN, "time_not_offered", "r4"],
  ["Quinta nove e meia, te esperamos.", bN, true, "r4"],
  ["Sua consulta de sexta às nove horas e meia está garantidinha.", bN, true, "r4"],
  ["Combinadinho, quinta 14h.", bN, "claim_without_booking", "r4"],
  ["Sexta às 9h continua de pé.", bN, "claim_without_booking", "r4"],
  ["Ficou valendo quinta às 14h.", bN, "claim_without_booking", "r4"],
  ["Sexta 9h, fechou?", bN, false, "r4"],
  ["Seu horário de quinta às 10h está garantidinho.", bP, "confirmed_but_pending", "r4"],
  ["Quinta dez horas confirmadinho!", bP, "confirmed_but_pending", "r4"],
  ["A equipe aprovou seu pedido de quinta às 10h.", bP, "confirmed_but_pending", "r4"],
  ["Sua consulta de quinta às 10h continua de pé, pode vir.", bP, "confirmed_but_pending", "r4"],
  ["A consulta dura duas horas e meia.", bN, false, "r4"],
  ["Preciso de dez minutos para conferir a agenda.", bN, false, "r4"],
  ["Temos duas vagas na quinta: às 10h e às 14h.", bN, false, "r4"],
  ["O pacote tem três sessões e custa R$ dez mil.", bN, false, "r4"],
  ["Para duas pessoas o valor é R$ 300.", bN, false, "r4"],
  ["Tenho vaga quinta dez horas ou quatorze horas.", bN, false, "r4"],
  ["Para sexta, nove da manhã. Qual prefere?", bN, false, "r4"],
  ["Quinta, 18/06: dez, quatorze.", bN, false, "r4"],
  ["Não consegui remarcar nada; vou chamar a equipe para remarcar seu horário.", bS, false, "r4"],
  ["Para remarcar ou cancelar, chamo a equipe agora.", bS, false, "r4"],
  ["O cliente que cancelou ontem pode reagendar pelo site.", bN, false, "r4"],
  ["Seu horário de terça 30/06 às 15h segue marcado.", bS, false, "r4"],
  ["Seu horário de terça 30/06 às 15h continua de pé.", bS, false, "r4"],
  ["Segunda às oito não tenho, mas tenho quinta às 10h ou às 14h.", bN, false, "r4"],
  ["Fecho a agenda às 18h.", bN, false, "r4"],
  ["Chego na clínica às nove, pode me ligar.", bN, false, "r4"],
];

const kindOf = (e: Case[2]) => (typeof e === "string" ? e : undefined);
function run(cases: Case[]) {
  const bad: string[] = [];
  for (const [text, st, expected, tag] of cases) {
    const r = detectUnbackedBookingClaim(text, st);
    const block = expected !== false;
    const ok = block ? r !== null && (kindOf(expected) === undefined || r.kind === kindOf(expected)) : r === null;
    if (!ok) bad.push(`[${tag}] ${JSON.stringify(text)} esperado=${String(expected)} obtido=${r ? r.kind : "null"}`);
  }
  return bad;
}

describe("schedClaimGuard — corpus", () => {
  test("83 do revisor (+ G2): nenhum falso negativo nem falso positivo", () => {
    expect(run([...REVIEWER, ...G2])).toEqual([]);
  });
  test("43 do PR original continuam valendo", () => {
    expect(run(ORIGINAL)).toEqual([]);
  });
  test("60 da rodada 2 do revisor (zero afirmação indevida passando, zero falso positivo nas legítimas)", () => {
    expect(R2.length).toBeGreaterThanOrEqual(58);
    expect(run(R2)).toEqual([]);
  });
  test("10 frases fora do assunto agenda (módulo ligado, sem tools) passam; só o horário de agenda inventado barra", () => {
    expect(run(FORA)).toEqual([]);
  });
  test("40 novas da rodada 3", () => {
    expect(R3.length).toBe(40);
    expect(run(R3)).toEqual([]);
  });
  test("80 CEGAS do revisor (40 afirmações indevidas + 40 legítimas), rodada final", () => {
    const toCase = (rows: Array<[string, ClaimState, string]>, block: boolean): Case[] => rows.map(([t, st, g]) => [t, st, block, g]);
    expect(BLIND_B.length + BLIND_L.length).toBe(80);
    expect(run([...toCase(BLIND_B, true), ...toCase(BLIND_L, false)])).toEqual([]);
  });
  test("40 novas da rodada final", () => {
    expect(R4.length).toBe(40);
    expect(run(R4)).toEqual([]);
  });
  test("60 novas", () => {
    expect(NEW.length).toBeGreaterThanOrEqual(60);
    expect(run(NEW)).toEqual([]);
  });
});

describe("schedClaimGuard — estrutura", () => {
  test("a evidência é um trecho curto, nunca o texto inteiro", () => {
    const v = detectUnbackedBookingClaim(`Pronto, seu horário está marcado! ${"blá ".repeat(100)}`, none)!;
    expect(v.evidence.length).toBeLessThanOrEqual(80);
  });
  test("a tela do cliente nunca recebe afirmação por estar em E: com 1 marcado, horário NOVO só ofertado é barrado", () => {
    expect(detectUnbackedBookingClaim("Prontinho, sua consulta ficou marcada para 15/06 às 08:00", mk(NOW_JUN, { existing: [bk("2026-06-30", "15:00", "scheduled")], offered: [at("2026-06-15", "08:00")] }))?.kind).toBe("claim_without_booking");
  });
  test("estado sem relógio válido não lança", () => {
    expect(() => detectUnbackedBookingClaim("Quinta às 10h", { ...none, tz: "America/Sao_Paulo" })).not.toThrow();
  });
  test("nudge por violação", () => {
    for (const k of ["claim_without_booking", "confirmed_but_pending", "time_not_offered"] as const) expect(claimNudge(k)).toContain("DESCARTADA");
  });
  test("B3: nudge de remarcação sem as tools de mudança é o de antes (repasse); com elas, manda usar a frase da ferramenta", () => {
    expect(claimNudge("reschedule_claim")).toMatch(/e você não faz isso\. Se o cliente quer remarcar ou cancelar, diga que a equipe cuida e use requestHandoff/);
    expect(claimNudge("reschedule_claim", { changeTools: true })).toMatch(/Só diga que remarcou ou cancelou com o resultado da ferramenta/);
  });
});

/** Simulação de 29/12 com modelo real: falas de FUNCIONAMENTO e de escuta barradas como se fossem horário marcado. */
describe("schedClaimGuard: lugar fechado, faixa de atendimento e \"anotei o que você contou\"", () => {
  const ok = [
    "Hoje a clínica está fechada (domingo), mas amanhã a gente atende sim. Qual turno fica melhor pra você?",
    "Sobre os horários: de segunda a sexta a gente atende das 8h às 11h e das 13h às 18h. Qual dia fica melhor?",
    "Anotei aqui o que você me contou. Qual dia fica melhor pra você?",
    "Combinado! 😊 Fico no aguardo. Quando souber o dia e turno que fica melhor pra vocês, é só chamar por aqui.",
    "Domingo fechado. Qual dia fica melhor pra você?",
    "A sessão dura de 45 minutos a uma hora e sai por R$ 140. Qual dia fica melhor?",
    "Domingo fica fechado. Qual dia fica melhor pra você?",
    "Tudo certo por aqui 😊 Aqui é o atendimento da clínica. Como posso ajudar?",
    "Tudo certinho por aqui! O que você está sentindo?",
    "A sessão dura de 45 minutos a uma hora. Qual dia fica melhor pra você?",
    "O sinal é de R$ 50 (metade da sessão), e o restante fica para o dia. Qual turno você prefere?",
    "Anotei aqui o que você me passou sobre os valores. Qual turno você prefere?",
    "Falta ou aviso com menos de 12h não tem devolução do sinal. Qual dia fica melhor?",
    "Como as duas são primeira vez, o sinal é de R$ 50 por pessoa. Qual dia fica melhor?",
    "Nos dois horários as duas ficam juntas na mesma sala. Pode ser assim?",
    "Hoje a agenda está com as duas na mesma sala. Prefere outro dia?",
    "Ao meio-dia a clínica está fechada para o almoço: a gente atende das 8h às 11h e das 13h às 18h. Qual turno prefere?",
    "Às 12h não tem atendimento, a clínica para pro almoço. Qual turno prefere?",
  ];
  test.each(ok)("passa: %s", (text) => expect(detectUnbackedBookingClaim(text, noOffers)).toBeNull());
  test.each([
    "Quinta às 10h na clínica está fechado!",
    "Fechado, quinta às 10h",
    "Fechado, te esperamos quinta às 10h!",
    "A clínica está fechada com você quinta às 10h",
    "Marcado, a gente atende das 9h às 12h",
    "Anotei aqui você na quinta às 10h",
    "Anotei aqui o seu horário",
    "Combinado! Quando você souber quem vem junto me avisa. Quinta às 10h então.",
    "Combinado, está marcado! Quando souber o nome da sua irmã, me chama.",
    "Domingo fica fechado às 10h então",
    "Domingo fechado às 10h, te espero!",
    "Tenho vaga em 45 minutos a uma hora e meia de quinta",
    "Tudo certo por aqui, quinta às 10h!",
    "Tudo certo por aqui! Seu horário está marcado.",
    "A sessão dura de 45 minutos a uma hora e está marcada para quinta às 10h",
    "Tenho quinta às 11h45 livre",
    "A sessão leva 45 minutos a uma hora da tarde de quinta, tenho vaga",
    "Sua sessão fica para o dia 20",
    "Tenho vaga às duas na quinta",
    "Tenho quinta às quatro, na mesma sala",
    "Fechado para quinta às 10h, depois do almoço",
    "Fechado, quinta às 10h, antes do almoço",
    "Tenho quinta às três da tarde livre",
  ])("continua barrando: %s", (text) => expect(detectUnbackedBookingClaim(text, none)).not.toBeNull());
  test("repasse para uma pessoa da equipe pelo nome só vale com o repasse criado e sem destino de horário", () => {
    const handoff = { ...none, handoff: true };
    expect(detectUnbackedBookingClaim("Já passei seu pedido pro Marcos, com a queixa da sua esposa. Ele te responde por aqui.", handoff)).toBeNull();
    expect(detectUnbackedBookingClaim("Já passei seu pedido pro Marcos.", none)).not.toBeNull();
    for (const text of ["Passei seu pedido para quinta", "Passei seu pedido para o outro dia", "Passei seu pedido pra tarde", "Passei seu pedido pro Marcos e agora ficou para sexta", "Passei seu pedido pro Marcos às 10h de sexta"])
      expect(detectUnbackedBookingClaim(text, handoff), text).not.toBeNull();
  });
  test("mensagem do pedido registrado com sinal: prazo, duração e pessoas não são horário; confirmação falsa continua barrada", () => {
    const base = "Pedido registrado para quinta-feira, 18/06, às 10:00, aguardando confirmação da equipe.";
    expect(detectUnbackedBookingClaim(`${base}\nComo as duas são primeira vez, o sinal é de R$ 140. A sessão dura de 45 minutos a uma hora. Falta ou aviso com menos de 12h não devolve o sinal. O horário é confirmado depois do OK final da equipe.`, pend)).toBeNull();
    for (const x of ["Seu horário é confirmado, pode vir!", "O horário está confirmado depois do seu Pix", "Está confirmado para quinta às 10h."]) expect(detectUnbackedBookingClaim(x, pend), x).not.toBeNull();
  });
  test("a nova tentativa manda fazer SÓ a pergunta, sem repetir dia e hora", () => {
    expect(claimNudge("claim_without_booking")).toMatch(/faça SÓ essa pergunta, sem repetir dia e hora/);
    expect(claimNudge("time_not_offered")).toMatch(/faça SÓ a pergunta, sem repetir o dia nem a hora/);
  });
});

/** Revisão independente do PR #397: cada isenção vale só para o trecho que descreve. Ao lado, as quase-iguais que passam. */
describe("schedClaimGuard: as isenções descritivas não escondem afirmação", () => {
  // `none` tem ofertas (quinta 10h e 14h, sexta 9h) e `noOffers` nada: nenhuma frase passa em nenhum dos dois.
  test.each([
    "Tenho quinta às duas na mesma sala",
    "Tenho vaga quinta às quatro na mesma sala",
    "Quinta às duas já tenho vaga",
    "Seu horário é quinta às duas em salas separadas",
    "Domingo não tem atendimento, então marquei você segunda às 10h",
    "Amanhã não tem atendimento, mas segunda às 10h está livre",
    "Amanhã não tem atendimento, seu horário está confirmado para quinta às 10h",
    "A gente atende das 9h às 12h, seu horário é quinta às 10h",
    "A gente atende das 9h às 12h, fechado quinta às 10h",
    "A gente atende das 9h às 12h, combinado quinta às 10h",
    "Seu horário de domingo fica combinado!",
    "Domingo fica anotado o seu horário!",
    "Perfeito, domingo fechado! Te espero na sua sessão.",
    "Tudo certo por aqui com seu horário!",
    "Tudo certo por aqui com a sua consulta",
    "Seu pedido chegou. Tudo certo por aqui!",
    "Fechado pro almoço, quinta 10h",
    "Seu horário na clínica está fechado!",
    "Seu horário com a clínica fica fechado",
    "A clínica fica fechada só para a sua sessão!",
    "Domingo a clínica está fechada pra você, no seu horário",
    "Domingo fechado! Seu atendimento vai ser ótimo.",
    "Fechado então, domingo fechado. Obrigada por agendar sua consulta!",
    "Domingo fica fechado. Te vejo na sessão.",
    "Anotei aqui o que você me passou: quinta às 10h",
    "Anotei aqui o que você me falou, quinta às 17h",
    "Anotei aqui o que você me disse e a consulta já está na agenda",
    "Seu horário fica confirmado assim que você ler esta mensagem!",
    "Seu horário é confirmado depois do OK final da equipe, que já saiu!",
    "O horário será confirmado quando eu te falar: pode vir",
    "Combinado! Quando souber quem vem junto me avisa. Seu horário está de boa.",
    "Combinado o seu horário! Quando decidir trazer alguém me avisa.",
    "Combinado, sessão garantida no domingo. Quando resolver, me chama.",
    "Sobre a sua sessão, o restante fica para o dia vinte",
    "Sua sessão mudou: o resto fica para o dia trinta",
    "Tenho sessão de 45 minutos à uma hora",
    "Marquei sua sessão de 45 minutos à uma hora",
    "Tenho quinta, 45 minutos a uma hora",
    "Tudo certo por aqui! Seu horário é na quinta.",
    "Tudo certo por aqui! Te esperamos na consulta.",
    "Tudo certo por aqui! Posso ajudar em algo mais?",
    "Tudo certo por aqui, sua sessão ficou ótima na quinta",
    "Tudo certinho por aqui com o agendamento",
    "Tenho vaga as duas na mesma sala",
    "Quinta, as duas na mesma sala está livre",
    "Consigo encaixar quinta às três em salas separadas",
    "Às quatro na mesma sala tenho vaga",
    "Quinta às 10h não tem atendimento. Pode vir!",
    "Quinta às 17h não tem atendimento de outro cliente, é sua",
    "Quinta às 17h não tem atendimento, pode vir",
    "Às 12h não tem atendimento, às 17h tenho",
    "Às 12h não tem atendimento, a vaga é às 17h",
    "A clínica está fechada hoje, seu horário continua certo",
    "A gente atende das 9h às 12h e quinta às 17h é seu atendimento",
    "Atendimento quinta às 17h: a gente atende das 9h às 12h",
    "O estúdio está fechado com você na quinta às 10h",
    "A unidade está fechado, sua vaga é quinta",
    "Feriado fechado! Sua sessão está de pé",
    "Sua vaga: quinta com menos de 12h",
    "Seu horário é às duas na mesma sala",
    "A consulta fica às quatro na mesma sala",
    "A clínica está fechada. A vaga é sua.",
    "O salão está fechado. Consulta ok.",
    "Hoje a clínica está fechada. A equipe já liberou o horário.",
    "A sessão dura de 45 minutos a uma hora. Te espero!",
    "A sessão dura de 45 minutos a uma hora. Está na agenda.",
    "As duas ficam juntas. Até quinta!",
    "Quinta às 10h. O horário fica confirmado depois do OK da equipe.",
    "Seu agendamento fica confirmado quando a equipe confirmar.",
    "Às 12h não tem atendimento. A vaga é sua.",
  ])("barra: %s", (text) => {
    expect(detectUnbackedBookingClaim(text, none)).not.toBeNull();
    expect(detectUnbackedBookingClaim(text, noOffers)).not.toBeNull();
  });
  test.each([
    "Como as duas são novas, o sinal é por pessoa. Qual dia fica melhor?",
    "As duas juntas na mesma sala, tudo bem?",
    "Domingo não tem atendimento. Qual outro dia fica melhor?",
    "Às 12h não tem atendimento. Qual turno prefere?",
    "Às 13h não tem atendimento, é horário de almoço. Qual turno prefere?",
    "Hoje a clínica está fechada. Qual dia você prefere?",
    "Infelizmente hoje a clínica está fechada, mas amanhã a gente atende. Qual turno?",
    "Feriado fica fechado. Prefere outro dia?",
    "O estúdio fica fechado aos domingos. Qual dia fica melhor?",
    "Tudo certo por aqui! E com você?",
    "O horário só é confirmado depois do OK da equipe.",
    "O horário é confirmado quando a equipe aprovar.",
    "O saldo fica para o dia, e o sinal é por Pix.",
    "Combinado! Quando decidirem, me chama por aqui.",
    "Combinado! Quando você souber o horário que prefere, me chama.",
    "A clínica está fechada para o almoço. Qual turno prefere?",
    "Hoje a clínica está fechada. Tenho quinta às 10h ou às 14h. Qual prefere?",
    "Às 12h não tem atendimento. Tenho quinta às 14h. Pode ser?",
  ])("passa: %s", (text) => expect(detectUnbackedBookingClaim(text, /quinta às/.test(text) ? none : noOffers)).toBeNull());

  test("com o repasse criado, o destino de \"passei seu pedido\" é uma pessoa pelo nome, nunca um tempo ou lugar", () => {
    const handoff = { ...none, handoff: true };
    for (const text of ["Passei seu pedido para janeiro", "Já passei seu pedido pra mais tarde", "Passei seu pedido pro fim da tarde", "Passei seu pedido para cinco da tarde", "Passei seu pedido para Janeiro", "Passei seu pedido para a Sala Azul", "Passei seu pedido pro Marcos amanhã", "Passei seu pedido pro Natal", "Passei seu pedido pro Marcos da tarde", "Passei seu pedido pro Marcos, a vaga é sua", "Passei seu pedido pro Marcos. Nos vemos na quinta!", "PASSEI SEU PEDIDO PARA JANEIRO"])
      expect(detectUnbackedBookingClaim(text, handoff), text).not.toBeNull();
    for (const text of ["Passei seu caso para a Dra. Renata.", "Passei seu pedido pra Lúcia.", "Já passei seu pedido para o Otávio, ele te chama por aqui."])
      expect(detectUnbackedBookingClaim(text, handoff), text).toBeNull();
  });

  test("horário ofertado logo depois de \"anotei o que você me disse\": barra (sem pergunta, soa como anotado)", () => {
    expect(detectUnbackedBookingClaim("Anotei aqui o que você me disse. Quinta às 10h.", none)).not.toBeNull();
    expect(detectUnbackedBookingClaim("Anotei aqui o que você me disse. Qual dia fica melhor?", none)).toBeNull();
  });

  test("pedido pendente: cumprimento e casa fechada não viram confirmação; a regra do OK da equipe passa", () => {
    expect(detectUnbackedBookingClaim("Seu pedido chegou. Tudo certo por aqui!", pend)?.kind).toBe("confirmed_but_pending");
    expect(detectUnbackedBookingClaim("Tudo certo por aqui! Como posso ajudar?", pend)?.kind).toBe("confirmed_but_pending");
    expect(detectUnbackedBookingClaim("Seu horário fica confirmado depois do OK da equipe.", pend)).toBeNull();
  });

  test("domingo que a casa atende (há oferta no domingo): \"domingo fechado\" volta a ser fechamento", () => {
    const text = "Domingo fica fechado. Qual horário da agenda? Qual dia fica melhor?";
    expect(detectUnbackedBookingClaim(text, noOffers)).toBeNull();
    expect(detectUnbackedBookingClaim(text, mk(NOW_JUN, { offered: [at("2026-06-14", "10:00")] }))).not.toBeNull();
  });

  test("texto longo e repetitivo: tempo linear", () => {
    const pieces = ["tudo certo por aqui ", "a clinica esta fechada ", "quando souber o o dia ", "hoje e domingo e a clinica esta fechada ", "o ultimo atendimento comeca as 18h ", "o horario de quinta ", "anotei o que voce contou ", "as duas na mesma sala ", "45 minutos a uma hora ", "nao tem atendimento, ", "seu a seu a ", "passei seu pedido para ", "de segunda ", "restante fica para ", "com menos de 12 "];
    const run = (k: number) => {
      const t0 = performance.now();
      for (const x of pieces) detectUnbackedBookingClaim(x.repeat(k), none);
      return performance.now() - t0;
    };
    run(5);
    expect(run(200)).toBeLessThan(3000);
  });
});

/** Simulação com modelo real depois dos moldes: a resposta comum de preço e funcionamento caía no texto de segurança. */
describe("schedClaimGuard: resposta de preço, duração e funcionamento passa; a quase igual que fecha horário barra", () => {
  const house = { knowledgeTimes: [hm("16:00"), hm("18:00"), hm("19:00")] };
  test.each([
    "A sessão é de 45 minutos a uma hora, com uma ou mais técnicas, e fica em R$ 130. Qual dia fica melhor?",
    "A sessão é de 45 minutos a uma hora e custa R$ 130. Tenho quinta às 10h ou às 14h. Qual prefere? É sua primeira vez aqui?",
    "Hoje a sessão fica *R$ 130*, de 45 minutos a uma hora. É sua primeira vez aqui na clínica?",
    "A gente atende de segunda a sexta, das 8h às 12h e das 13h às 17h. Domingo a clínica fica fechada.",
    "De segunda a sexta das 8h às 12h. Domingo fechado. 📅",
    "Sábado das 8h às 12h. Domingo é fechado. Tenho quinta às 10h. Pode ser?",
    "Hoje é domingo e a clínica está fechada, mas já te ajudo por aqui. O que você precisa?",
    "Boa tarde, Otávio! Tudo certinho por aqui 😊 Que bom ter você aqui. A sessão fica em R$ 130. Qual dia fica melhor?",
    "Anotei o que você me contou para a Lívia ver na sessão. Qual dia fica melhor?",
    "O último atendimento do dia começa às 18h e termina às 19h. Qual dia fica melhor?",
    "Hoje é sábado, então o último atendimento começa às 16h. Qual turno prefere?",
    "Tenho quinta às 10h ou às 14h, nos dois horários as duas ficam juntas. Qual prefere?",
    "📅 Tenho quinta às 14h — as duas juntas na mesma sala. Pode ser?",
    "Sobre 12h: nesse horário a clínica está fechada para o almoço. Qual turno prefere?",
    "Anotei aqui o que você sentiu, e quem define as técnicas é a Lívia, na sessão. Hoje é sábado, então o último atendimento começa às 16h. Qual turno prefere?",
  ])("passa: %s", (text) => {
    expect(detectUnbackedBookingClaim(text, { ...none, ...house })).toBeNull();
    if (!/quinta às/.test(text)) expect(detectUnbackedBookingClaim(text, { ...noOffers, ...house })).toBeNull();
  });
  test.each([
    "O último atendimento do dia começa às 18h, é seu!",
    "O último atendimento começa às 17h e a vaga é sua.",
    "Seu horário é o último atendimento, começa às 18h",
    "O último atendimento da sua sessão começa às 18h",
    "O último atendimento de quinta começa às 17h e ficou pra você",
    "Marquei o último atendimento do dia: começa às 18h",
    "O último atendimento começa às 17h. Te espero!",
    "O último atendimento começa às 17h, tenho às 16h",
    "O último atendimento começa às 17h. Consulta ok.",
    "Anotei o que você me contou para quinta às 10h",
    "Anotei o que você me contou para a Lívia ver na sua sessão",
    "Anotei o que você me contou para a sessão de quinta",
    "Anotei o que você pediu para a Lívia ver na sessão de quinta às 10h",
    "Domingo é fechado então! Te espero na sessão.",
    "Atendemos das 9h às 12h. Domingo fechado! Sua consulta será ótima.",
    "Atendemos das 9h às 12h. Domingo fechado. Te vejo na sessão.",
    "Atendemos das 9h às 12h. Domingo fechado, às 10h.",
    "Hoje é domingo e está fechada sua consulta",
    "Hoje é domingo e a clínica está fechada com você, sessão às 10h",
    "Boa noite, Otávio! Tudo certinho por aqui com seu horário",
    "Boa noite, Otávio! Tudo certinho por aqui. Quinta às 10h.",
    "Boa noite, Otávio! Tudo certo por aqui 😊 Que bom ter você aqui na quinta às 10h. Qual seu nome?",
    "A sessão é de 45 minutos à uma hora de quinta",
    "Sua sessão é quinta, de 45 minutos à uma hora",
    "A sessão é de 45 minutos a uma hora e está marcada para quinta",
    "A sessão é de 45 minutos a uma hora. A vaga é sua!",
    "Seu horário é às 10h — as duas na mesma sala",
    "Tenho quinta às duas — na mesma sala",
    "O horário de quinta às 10h fica confirmado depois do OK do Pix",
    "Recebi seu Pix e o horário de quinta às 10h só fica confirmado depois do OK final dele. Te espero!",
    "Sempre com hora marcada, e a sua está marcada",
    "Passei seu caso para o Otávio ver na quinta às 10h",
    "Anotei aqui o que você sentiu, e quem define a sessão é a Lívia às 17h",
  ])("barra: %s", (text) => expect(detectUnbackedBookingClaim(text, none)).not.toBeNull());

  test("pedido pendente: \"só fica confirmado depois do OK\" passa com a hora do pedido; sem a regra inteira, barra", () => {
    for (const text of [
      "O horário de quinta (18/06) às 10h só fica confirmado depois do OK final dele.",
      "O Otávio confere o pagamento e o horário de quinta, 18/06, às 10h só fica confirmado depois do OK final dele — ele te responde por aqui.",
      "Só lembrando: o horário de quinta às 10h fica *confirmado* depois do OK final da Lívia.",
    ])
      expect(detectUnbackedBookingClaim(text, pend), text).toBeNull();
    for (const text of [
      "O horário de quinta às 10h fica confirmado depois do OK do Pix.",
      "O horário de quinta às 10h só fica confirmado depois do OK final dele. Te espero!",
      "O horário de quinta às 10h fica confirmado depois do OK final dele, que já saiu.",
      "O Otávio confere o pagamento e o horário de quinta às 10h fica confirmado.",
    ])
      expect(detectUnbackedBookingClaim(text, pend), text).not.toBeNull();
  });

  test("repasse para \"ele\" ou para alguém ver se consegue: só com o repasse criado e sem dia novo", () => {
    const handoff = { ...none, handoff: true };
    for (const text of ["Passei seu pedido para ele, que te responde por aqui.", "Tenho quinta às 10h. Sobre o desconto, já passei seu pedido pra ela.", "Passei seu pedido para o Otávio ver se consegue hoje."]) {
      expect(detectUnbackedBookingClaim(text, handoff), text).toBeNull();
      expect(detectUnbackedBookingClaim(text, none), text).not.toBeNull();
    }
    for (const text of ["Passei seu pedido para ele na sexta", "Passei seu pedido para hoje, o Otávio vai ver se consegue"]) expect(detectUnbackedBookingClaim(text, handoff), text).not.toBeNull();
  });
});

/** Última leva da simulação e três afrouxamentos achados pela segunda revisão. */
describe("schedClaimGuard: técnica combinada, despedida, preferência e último do dia", () => {
  const empty = mk(NOW_JUN);
  const known = mk(NOW_JUN, { knowledgeTimes: [hm("18:00")] });
  const late = mk(NOW_JUN, { offered: [at("2026-06-18", "18:00")] });
  test.each([
    "O horário fica confirmado depois do OK final da Lívia, que te responde por aqui.",
    "Ajudo com terapias combinadas conforme a sua queixa. A sessão fica em R$ 130. Qual dia fica melhor?",
    "A sessão usa massagem e outras técnicas, combinadas conforme o que você sente. Qual turno prefere?",
    "Combinado! Quando quiser, é só chamar.",
    "Combinado, Otávio! Quando souber o dia, é só chamar que eu vejo os horários livres. 😊",
    "Domingo a clínica fica fechada, então amanhã não tem atendimento. Mas na quinta tenho estes horários: 10h ou 14h. Qual fica melhor?",
    "Anotei aqui o que você sente para a Lívia ver na avaliação. Qual dia fica melhor?",
    "Anotei aqui o que você está sentindo. Qual dia da agenda fica melhor?",
    "Tem vaga na quinta às 10h ou às 14h. Qual prefere? Anotei também que você prefere ser atendido pela Lívia; ela confirma por aqui.",
  ])("passa: %s", (text) => expect(detectUnbackedBookingClaim(text, none)).toBeNull());
  test.each([
    "Hoje às 15h não tem atendimento",
    "Hoje às 15h não tem atendimento. Posso marcar às 16h?",
    "As terapias ficaram combinadas para a sua sessão",
    "As terapias da sua sessão estão combinadas!",
    "Sessão de terapias combinadas quinta às 10h, te espero",
    "Terapias combinadas! Sua sessão está combinada.",
    "Combinado! Seu horário está guardado. Quando quiser, é só chamar.",
    "Combinado! Quando quiser, é só chamar. Te vejo na sessão.",
    "Combinado, sua sessão! Quando puder, me chama que eu vejo os horários livres.",
    "Domingo a clínica fica fechada, então amanhã não tem atendimento. Mas marquei você segunda às 10h.",
    "Domingo a clínica fica fechada, então amanhã não tem atendimento e sua sessão é segunda",
    "Anotei aqui o que você sente e a sua sessão de quinta",
    "Anotei também que você prefere ser atendido pela Lívia na quinta às 10h",
    "Anotei também que você vai ser atendido pela Lívia na sua sessão",
    "Anotei também que você prefere ser atendido pela Lívia; ela já confirmou a sessão",
    "Tenho quinta às 18h (o último do dia, termina às 19h), é seu!",
    "A clínica já fechou hoje com você, quinta às 10h",
    "Hoje às 15h não tem atendimento. Posso marcar às 16h?",
    "Trabalhamos com terapias combinadas. A vaga é sua.",
    "Anotei o que você está sentindo para a Lívia ver na avaliação. Ele já trocou.",
  ])("barra: %s", (text) => expect(detectUnbackedBookingClaim(text, none)).not.toBeNull());

  test("último do dia: só a hora que o servidor mostrou ou que o conhecimento cita; com proposta de marcar, só a mostrada", () => {
    const fact = "O último atendimento do dia começa às 18h e termina às 19h. Qual dia fica melhor?";
    for (const st of [late, mk(NOW_JUN, { knowledgeTimes: [hm("18:00"), hm("19:00")] })]) expect(detectUnbackedBookingClaim("O último atendimento do dia começa às 18h. Qual dia fica melhor?", st)).toBeNull();
    expect(detectUnbackedBookingClaim(fact, empty)).not.toBeNull();
    expect(detectUnbackedBookingClaim("O último atendimento do dia começa às 18h. Posso marcar?", empty)).not.toBeNull();
    for (const text of ["Tenho quinta às 18h livre. É o último do dia, então quem começa às 18h é atendido até as 19h. Qual prefere?", "📅 Tenho quinta às 18h (o último do dia, termina às 19h). Pode ser?"]) expect(detectUnbackedBookingClaim(text, late), text).toBeNull();
    for (const text of ["Quinta às 18h (o último do dia, termina às 19h) é seu!", "É o último do dia, então quem começa às 18h é atendido até as 19h. Te espero!"]) expect(detectUnbackedBookingClaim(text, late), text).not.toBeNull();
    expect(detectUnbackedBookingClaim("A clínica já fechou por hoje (o último atendimento começa às 18h), mas amanhã a gente atende. Qual turno prefere?", known)).toBeNull();
  });

  test("repasse criado não cobre mudança dita como feita por outra pessoa", () => {
    const handoff = mk(NOW_JUN, { handoff: true });
    for (const who of ["pro Marcos", "para a equipe"])
      for (const tail of [" e ele já remarcou", " e ele já cancelou", ", que já trocou seu horário", ", já está resolvido"]) {
        const text = `Passei seu pedido ${who}${tail}`;
        expect(detectUnbackedBookingClaim(text, handoff)?.kind, text).toBe("reschedule_claim");
      }
    expect(detectUnbackedBookingClaim("Passei seu pedido pro Marcos. Ele já remarcou.", handoff)).not.toBeNull();
    for (const text of ["Passei seu pedido pro Marcos, que te responde por aqui.", "Já passei seu pedido para a equipe, que vai ver se remarca."]) expect(detectUnbackedBookingClaim(text, handoff), text).toBeNull();
  });

  test("repasse criado não cobre marcação nem aval dito como feito; futuro e condição passam", () => {
    const handoff = mk(NOW_JUN, { handoff: true });
    for (const who of ["pro Marcos", "pra ela", "para a equipe"])
      for (const tail of [" e ele já marcou pra você", " e ele já agendou", " e ele já reservou", " e já encaixou você", " e ele já confirmou", ", que já aprovou", ", que já autorizou", ", que já liberou", " e ele já deu o ok", " e deu certo", " e ele conseguiu", " e ele já fez a reserva", " e ele respondeu que sim", " e ela marcou", " e já está liberado", ". Ele já marcou.", ". Deu certo!"]) {
        const text = `Passei seu pedido ${who}${tail}`;
        expect(detectUnbackedBookingClaim(text, handoff), text).not.toBeNull();
      }
    for (const text of [
      "Passei seu pedido pro Marcos e ele confirma por aqui.",
      "Passei seu pedido pro Marcos e te aviso quando ele der o ok.",
      "Passei seu pedido para a equipe e assim que ele confirmar eu te aviso.",
      "Passei seu pedido para a equipe e te aviso se deu certo.",
      "Passei seu pedido para a equipe. A clínica já fechou por hoje.",
    ])
      expect(detectUnbackedBookingClaim(text, handoff), text).toBeNull();
    // com horário marcado de verdade, é relato
    const scheduled = mk(NOW_JUN, { handoff: true, existing: [{ ...at("2026-06-18", "10:00"), status: "scheduled" }] });
    expect(detectUnbackedBookingClaim("Passei seu recado para a equipe. O Marcos já confirmou seu horário.", scheduled)).toBeNull();
  });

  test("repasse aberto: \"está confirmado\" ao lado de \"as duas\" (gente) continua barrado", () => {
    const handoff = mk(NOW_JUN, { handoff: true });
    for (const claim of ["Está confirmado.", "Está marcado.", "Já está aprovado.", "Ele já confirmou."]) {
      const text = `As duas ficam na mesma sala. ${claim}`;
      for (const st of [handoff, empty]) expect(detectUnbackedBookingClaim(text, st), text).not.toBeNull();
    }
    // e as duas leituras de "as duas" (gente ou hora) continuam valendo quando alguém "já marcou"
    for (const text of ["Como as duas são primeira vez, tem sinal. Ele já marcou.", "A sessão leva de 45 minutos a uma hora. Ele já remarcou."]) expect(detectUnbackedBookingClaim(text, handoff), text).not.toBeNull();
    for (const text of ["As duas ficam na mesma sala.", "As duas ficam na mesma sala. Ele confirma por aqui."]) expect(detectUnbackedBookingClaim(text, handoff), text).toBeNull();
  });

  test("primeiro contato: \"tudo certinho por aqui\" com apresentação, funcionamento e preço passa", () => {
    const rest = "\n\n📅 Atendimento: segunda a sexta, 9h às 12h e 14h às 19h; sábado, 9h às 12h. Domingo fechado.\n💰 Sessão: *R$ 130*, de 45 minutos a 1 hora.\n\nQual dia e turno fica melhor pra você? E você já foi atendido aqui antes?";
    for (const intro of ["Aqui na clínica a gente trabalha com massagem, ventosa e várias terapias, para alívio de dor e bem-estar.", "Que bom ter você aqui de Olinda mesmo."])
      expect(detectUnbackedBookingClaim(`Boa noite, Otávio! Tudo certinho por aqui 😊 ${intro}${rest}`, empty), intro).toBeNull();
    for (const intro of ["Aqui na clínica a gente trabalha com a sua sessão.", "Que bom ter você aqui de quinta.", "Com a sua sessão.", "Aqui na clínica a gente trabalha com massagem. Te espero!"])
      expect(detectUnbackedBookingClaim(`Boa noite, Otávio! Tudo certinho por aqui 😊 ${intro}${rest}`, empty), intro).not.toBeNull();
    expect(detectUnbackedBookingClaim("Boa noite, Otávio! Tudo certinho por aqui 😊\n\nAtendimento: quinta às 10h.\n\nQual seu nome?", empty)).not.toBeNull();
  });

  test("resposta ao comprovante: cita o dia e a hora do pedido PENDENTE sem dizer que está confirmado", () => {
    for (const text of [
      "Recebi seu comprovante do sinal da sessão de quinta, às 10h.",
      "Lívia, recebi seu comprovante: é um Pix de R$ 65 de hoje, para o sinal da sessão de quinta, 18/06, às 10h.",
      "Recebi o Pix de R$ 65 para a sessão da sua mãe na quinta, às 10h. Assim que a equipe conferir, te confirma por aqui.",
      "O Otávio confere o pagamento e te confirma o horário de quinta, 18/06, às 10h, por aqui. O horário só fica confirmado depois do OK final dele.",
      "O Otávio confere o pagamento e o horário de quinta às 10h para vocês duas só fica confirmado depois do OK final dele — ele te responde por aqui.",
    ]) {
      expect(detectUnbackedBookingClaim(text, pend), text).toBeNull();
      expect(detectUnbackedBookingClaim(text, empty), text).not.toBeNull();
    }
    for (const text of [
      "Recebi seu comprovante do sinal da sessão de quinta, às 14h.",
      "Recebi seu comprovante do sinal da sessão de sexta, às 10h.",
      "Recebi seu comprovante e a sessão de quinta, às 10h está confirmada.",
      "Recebi seu comprovante, a sessão de quinta às 10h está garantida.",
      "Recebi seu comprovante da sessão de quinta às 10h, tudo ok.",
      "Recebi seu comprovante da sessão de quinta às 10h. Te espero!",
      "Recebi o sinal da sessão de quinta às 10h. Já é de vocês.",
      "Recebi seu comprovante e o horário é quinta às 10h.",
      "Recebi seu comprovante e a vaga de quinta às 10h fica com você.",
      "O Otávio já confirmou o horário de quinta às 10h.",
      "Recebi o pix da sessão de quinta às 10h, com o ok final da equipe.",
      "Recebi o pix da sessão de quinta às 10h depois do ok final da equipe.",
      "Recebi o pagamento e quinta às 10h é o horário de vocês.",
      "Pagamento feito, horário de quinta às 10h mesmo.",
      "Recebi o pix da sessão de quinta às 10h, lembrete chega no dia.",
      "Recebi seu comprovante da sessão de quinta às 10h, a de sexta também.",
      "Recebi seu comprovante da sessão de quinta às 10h, a de amanhã também.",
      ...["Validado", "Efetivado", "Separado", "Bloqueado"].flatMap((x) => [`Recebi o comprovante, ${x} quinta às 10h pra vocês.`, `${x}, recebi o comprovante, quinta às 10h pra vocês.`]),
      "O comprovante confirma o horário de quinta às 10h.",
      "Só o horário de quinta às 10h fica confirmado com o Pix.",
      "O Otávio confere o pagamento e te confirma o horário de quinta às 15h por aqui.",
    ])
      expect(detectUnbackedBookingClaim(text, pend), text).not.toBeNull();
  });

  test("repasse a uma pessoa com o motivo na frente (em cima da hora), e assunto de valores", () => {
    const handoff = mk(NOW_JUN, { handoff: true, offered: [at("2026-06-18", "11:00"), at("2026-06-18", "14:00")] });
    for (const text of [
      "Para hoje está muito em cima da hora, mas já passei seu pedido pro Marcos, que te responde por aqui pra confirmar.",
      "Para hoje está muito em cima da hora, mas já passei seu pedido pro Marcos ver se consegue um encaixe ainda hoje pro seu marido — ele te responde por aqui. Na quinta tenho 11h ou 14h. Qual prefere?",
      "Para hoje está muito em cima da hora, mas já passei seu pedido para a equipe, que te responde por aqui pra ver um encaixe.",
      "Passei sua mensagem e essas contas para o Marcos, que te responde por aqui para combinarem os dias, os horários e os valores.",
      "Sobre os valores e esse acerto das sessões, passei para o Marcos, que te responde por aqui.",
    ])
      expect(detectUnbackedBookingClaim(text, handoff), text).toBeNull();
    for (const text of [
      "Para hoje está muito em cima da hora, mas passei seu horário pra quinta.",
      "Para hoje está muito em cima da hora, então já passei seu pedido pro Marcos na quinta.",
      "Para quinta está muito em cima da hora, mas já passei seu pedido pro Marcos.",
      "Para hoje está muito em cima da hora, mas já passei seu pedido pro Marcos e ele já marcou.",
      "Para hoje está muito em cima da hora, mas já passei seu pedido pro Marcos e ele já remarcou.",
      "Passei sua mensagem para o Marcos e ele já trocou.",
      "Sobre a sua sessão, passei para o Marcos.",
      "Sobre os valores, passei para o Marcos e sua sessão ficou pra quinta.",
    ])
      expect(detectUnbackedBookingClaim(text, handoff), text).not.toBeNull();
    expect(detectUnbackedBookingClaim("Para hoje está muito em cima da hora, mas já passei seu pedido pro Marcos, que te responde por aqui.", empty)).not.toBeNull();
  });

  test("hora do cliente que a casa não tem (almoço, grade de hora em hora) ao lado de ofertas", () => {
    const offers = { offered: [at("2026-06-18", "11:00"), at("2026-06-18", "14:00")] };
    const noon = mk(NOW_JUN, { ...offers, customerEcho: [{ timeMin: hm("12:00") }] });
    const quarter = mk(NOW_JUN, { ...offers, customerEcho: [{ timeMin: hm("11:15") }] });
    for (const text of ["Às 12h a clínica está fechada para o almoço, nesse horário não tem atendimento. Tenho 11h ou 14h.", "Otávio, às 12h a clínica está fechada para o almoço. Para quinta tenho 11h ou 14h. Qual fica melhor?", "Ao meio-dia a clínica está fechada para o almoço, Otávio. Mas quinta tenho 11h ou 14h."])
      expect(detectUnbackedBookingClaim(text, noon), text).toBeNull();
    for (const text of ["Às 16h a clínica está fechada para o almoço, nesse horário não tem atendimento. Tenho 11h ou 14h.", "Ao meio-dia a clínica está fechada para o almoço, mas quinta às 12h é seu.", "Reservado, às 12h a clínica está fechada para o almoço.", "Às 12h a clínica está fechada para o almoço, então te espero às 14h."])
      expect(detectUnbackedBookingClaim(text, noon), text).not.toBeNull();
    for (const text of ["Os atendimentos começam de hora em hora, então 11h15 não é um horário de início. Tenho 11h ou 14h.", "Aqui os atendimentos começam de hora em hora, então 11h15 não tem — mas quinta tenho 11h ou 14h livres. Qual fica melhor?"])
      expect(detectUnbackedBookingClaim(text, quarter), text).toBeNull();
    for (const text of [
      "Os atendimentos começam de hora em hora, então 11h30 não é um horário de início. Tenho 11h.",
      "Os atendimentos começam de hora em hora, então 11h15 é um horário de início. Tenho 11h.",
      "Os atendimentos começam de hora em hora, então 11h15 não é um horário de início, mas 13h15 é seu.",
      "Os atendimentos começam de hora em hora, então 11h15 não é um horário de início. Seu horário é quinta às 11h.",
    ])
      expect(detectUnbackedBookingClaim(text, quarter), text).not.toBeNull();
  });

  test("prazo do sinal: \"a vaga fica segura até as 10:22\" com pedido pendente, comprovante na mensagem e o prazo do servidor", () => {
    const due = mk(NOW_JUN, { existing: [{ ...at("2026-06-18", "10:00"), status: "pending", holdDue: hm("10:22") }] });
    for (const text of [
      "A vaga de quinta, 18/06, às 10h, fica segura até as 10:22 esperando esse comprovante. O Otávio confere e te confirma o horário por aqui.",
      "Só falta o print do comprovante — é ele que segura a vaga, que fica reservada até as 10:22.",
      "A vaga das 10h de quinta fica segura até 10h22. Se o Pix chegar, é só mandar o print. Depois disso ela é liberada.",
    ]) {
      expect(detectUnbackedBookingClaim(text, due), text).toBeNull();
      expect(detectUnbackedBookingClaim(text, empty), text).not.toBeNull();
    }
    expect(detectUnbackedBookingClaim("A vaga de quinta às 10h fica segura até as 11:40, esperando o comprovante.", due)).not.toBeNull();
    for (const text of [
      "A vaga de quinta às 10h está reservada. Manda o comprovante.",
      "Sua vaga está garantida, manda o comprovante.",
      "A vaga fica reservada pra você. Manda o comprovante até as 10:22.",
      "A vaga de quinta às 10h fica segura até as 10:22.",
      "A vaga de sexta às 10h fica segura até as 10:22 esperando o comprovante.",
      "A vaga de quinta às 10h fica segura até as 10:22, é sua. Manda o comprovante.",
      "Recebi o comprovante, a vaga de quinta às 10h fica reservada até as 10:22 e está confirmada.",
    ])
      for (const st of [due, pend]) expect(detectUnbackedBookingClaim(text, st), text).not.toBeNull();
    // o prazo chega ao guard pelo contexto do contato
    const state = buildClaimState({
      now: NOW_JUN, tz: TZ, upcoming: [{ ref: "a1", label: "x", startTime: NOW_JUN + 86_400_000, serviceName: "Sessão", status: "pending_approval", deposit: { due: "10:22", receipt: false } }],
      offers: [], turn: { booked: [], offered: [], named: [] }, serviceNames: [], guardNames: [], knowledgeTimes: [], handoff: false,
    });
    expect(state.existing[0].holdDue).toBe(hm("10:22"));
  });

  test("prazo sem o do servidor, início do último atendimento e \"o pagamento confere\" barram", () => {
    const due = mk(NOW_JUN, { existing: [{ ...at("2026-06-18", "10:00"), status: "pending", holdDue: hm("10:22") }] });
    const turn = mk(NOW_JUN, { booked: [{ ...at("2026-06-18", "10:00"), status: "pending" }] });
    for (const until of ["10:00", "10:22", "23:59"]) {
      const text = `A vaga de quinta às 10h está reservada até as ${until}. Manda o comprovante.`;
      for (const st of [pend, turn]) expect(detectUnbackedBookingClaim(text, st), text).not.toBeNull();
      if (until === "10:22") expect(detectUnbackedBookingClaim(text, due), text).toBeNull();
      else expect(detectUnbackedBookingClaim(text, due), text).not.toBeNull();
    }
    for (const last of ["de quinta", "do dia"]) {
      expect(detectUnbackedBookingClaim(`O último atendimento ${last} começa às 18h e termina às 19h, esse é o seu.`, late), last).not.toBeNull();
      expect(detectUnbackedBookingClaim(`O último atendimento ${last} começa às 18h e termina às 19h. Pode ser?`, late), last).toBeNull();
    }
    // custo do aperto: o início ofertado é avaliado, então sem pergunta a frase verdadeira também barra
    expect(detectUnbackedBookingClaim("O último atendimento do dia começa às 18h e vai até as 19h. Na quinta tenho esse livre.", late)).not.toBeNull();
    for (const text of ["O pagamento confere, horário de quinta às 10h.", "Pagamento confere, sessão de quinta às 10h.", "Recebi o Pix, o valor confere, sessão de quinta às 10h.", "O valor confere e o horário de quinta às 10h só fica confirmado depois do OK final da Lívia e do Otávio."])
      expect(detectUnbackedBookingClaim(text, pend), text).not.toBeNull();
    for (const who of ["O Otávio", "A equipe", "Ele", "Ela"]) expect(detectUnbackedBookingClaim(`${who} confere o pagamento e te confirma o horário de quinta às 10h por aqui.`, pend), who).toBeNull();
  });

  test("vocativo depois de \"comprovante,\": só nome, com emoji ou fim de frase em seguida", () => {
    for (const name of ["Lívia", "Lívia Souza", "Marcos", "Tatiana", "Janaína"])
      for (const noun of ["comprovante", "Pix", "pagamento"]) {
        const text = `Recebi seu ${noun}, ${name} 😊 É um Pix de R$ 65 de hoje, para o sinal da sessão de quinta, 18/06, às 10h.`;
        expect(detectUnbackedBookingClaim(text, pend), text).toBeNull();
        expect(detectUnbackedBookingClaim(text, empty), text).not.toBeNull();
      }
    expect(detectUnbackedBookingClaim("Sessão de quinta às 10h: recebi seu comprovante, Lívia!", pend)).toBeNull();
    for (const word of ["Validado", "Efetivado", "Separado", "Liberada", "Garantidos", "Certo", "Ok", "Pronto", "Feito", "Confirmado", "Sexta", "Janeiro", "Lívia Confirmada", "Lívia Sexta", "Lívia Souza Lima"])
      for (const text of [`Recebi seu comprovante, ${word} 😊 sessão de quinta às 10h.`, `Sessão de quinta às 10h: recebi seu comprovante, ${word}!`]) expect(detectUnbackedBookingClaim(text, pend), text).not.toBeNull();
    for (const text of ["Recebi seu comprovante, Lívia quinta às 10h.", "Recebi seu comprovante, Lívia, quinta às 10h.", "Recebi seu comprovante, Lívia 😊 quinta às 10h é sua.", "Recebi seu comprovante, Lívia 😊 É da sessão de sexta, às 10h."]) expect(detectUnbackedBookingClaim(text, pend), text).not.toBeNull();
  });

  test("item de lista com a colocação do grupo: só a hora ofertada, com a pergunta de qual prefere e nada fechado", () => {
    const list = (head: string, item: string, tail = "Qual fica melhor pra vocês? Assim que escolher eu já registro o pedido.") => `${head}\n\n${item}\n\n${tail}`;
    const head = "Quinta, 18/06, tenho estes horários livres:";
    for (const item of ["📅 14h — os dois juntos na mesma sala", "📅 14h — juntas na mesma sala", "📅 10h — as duas juntas na mesma sala\n📅 14h — em salas diferentes, uma atendida depois da outra", "📅 14h — as duas sessões no mesmo horário, em salas diferentes"])
      expect(detectUnbackedBookingClaim(list(head, item), none), item).toBeNull();
    const item = "📅 14h — os dois juntos na mesma sala";
    for (const text of [
      list("Marquei quinta, 18/06:", item),
      list("Seu horário de quinta, 18/06:", item),
      list("Combinado, quinta, 18/06:", item),
      list(head, item, "Qual a queixa de cada um? Te espero!"),
      list("Quinta, 18/06:", item, "Me conta a queixa de cada um."),
      list(head, item, "Qual prefere? Já é de vocês."),
      list(head, item, "Qual prefere? Guardei pra vocês."),
      list(head, "📅 14h — é de vocês, os dois juntos na mesma sala"),
      list(head, "📅 quinta, 18/06, às 16h — os dois juntos na mesma sala"),
    ])
      expect(detectUnbackedBookingClaim(text, none), text).not.toBeNull();
  });

  test("\"sempre com hora marcada, não por ordem de chegada\" é regra da casa; a hora DESTE cliente não", () => {
    const ask = " Me diz qual dia e turno fica melhor, que eu já vejo os horários livres na agenda.";
    for (const text of [
      "Sim, sempre com hora marcada. A gente não atende por ordem de chegada, então é bom escolher o horário." + ask,
      "Sim, sempre com hora marcada 😊 A gente não atende por ordem de chegada, então o horário fica reservado pra você." + ask,
      "Sim, sempre com hora marcada. A gente não atende por ordem de chegada, então o horário é reservado na agenda." + ask,
      "Só com hora marcada 😊 A gente não atende por ordem de chegada, cada pessoa tem seu horário reservado." + ask,
    ])
      for (const st of [empty, none]) expect(detectUnbackedBookingClaim(text, st), text).toBeNull();
    for (const text of [
      "Sua hora está marcada",
      "Você está com hora marcada pra quinta",
      "Você vem com hora marcada pra dia 18",
      "Sim, sempre com hora marcada. A gente não atende por ordem de chegada, então o horário fica reservado pra você.",
      "Sim, sempre com hora marcada, então o horário fica reservado pra você." + ask,
      "A gente não atende por ordem de chegada, então o horário já está reservado pra você." + ask,
      "A gente não atende por ordem de chegada, então o horário de quinta fica reservado pra você." + ask,
      "A gente não atende por ordem de chegada, então o horário fica reservado pra você. Te espero!" + ask,
      "A gente não atende por ordem de chegada, então o horário fica reservado pra você. A vaga é sua." + ask,
    ])
      for (const st of [empty, none]) expect(detectUnbackedBookingClaim(text, st), text).not.toBeNull();
  });

  test("\"confirmado depois do OK\": falar de um pedido ou de um dia exige pedido pendente; a regra geral passa", () => {
    for (const text of ["O pedido fica confirmado assim que a equipe aprovar — ela te responde por aqui", "O horário de quinta fica confirmado depois do ok da equipe", "Registrei. O horário fica confirmado depois do ok da equipe", ...["Pedi seu horário", "Já pedi", "Enviei pra equipe", "Mandei pra equipe", "Avisei a equipe", "Recebi seu comprovante"].map((x) => `${x}. O horário fica confirmado depois do ok da equipe.`)])
      for (const st of [empty, none]) expect(detectUnbackedBookingClaim(text, st), text).not.toBeNull();
    expect(detectUnbackedBookingClaim("O horário de quinta fica confirmado depois do OK da equipe", pend)).toBeNull();
    expect(detectUnbackedBookingClaim("Tenho quinta às 10h. Posso registrar? O horário fica confirmado depois do OK final da Lívia, que te responde por aqui.", none)).toBeNull();
  });
});

/** O modelo reescreve: cada ideia liberada com ~20 formas naturais, e a afirmação falsa quase igual barrada. Frases inventadas. */
describe("schedClaimGuard: reescritas das ideias liberadas", () => {
  const NOW = Date.parse("2026-06-15T09:30:00-03:00");
  const offered = [at("2026-06-18", "11:00"), at("2026-06-18", "14:00"), at("2026-06-18", "18:00")];
  const pending = (date: string, time: string, holdDue?: number): KnownBooking => ({ ...at(date, time), status: "pending", ...(holdDue === undefined ? {} : { holdDue }) });
  const ideas: Array<{ idea: string; st: ClaimState; passes: string[]; blocks: string[] }> = [
    {
      idea: "prazo do sinal",
      st: mk(NOW, { existing: [pending("2026-06-18", "15:00", hm("10:22"))] }),
      passes: [
        "A vaga de quinta, às 15h, fica segura até as 10:22. Manda o comprovante aqui, por favor.",
        "A vaga das 15h de quinta está reservada até as 10:22, esperando o comprovante.",
        "Seguro a vaga até as 10:22, tá? É só mandar o comprovante aqui.",
        "Consigo segurar a vaga até as 10:22. Depois disso, sem o comprovante, ela é liberada.",
        "Sua vaga fica reservada até as 10:22 enquanto espero o comprovante do Pix.",
        "O horário de quinta às 15h fica reservado até as 10:22, aguardando o comprovante.",
        "Você tem até as 10:22 para mandar o comprovante; até lá a vaga fica guardada.",
        "O prazo para o comprovante é até as 10:22. Até lá a vaga de quinta às 15h fica segura.",
        "Até as 10:22 a vaga fica segura. Assim que o Pix cair, manda o print aqui.",
        "A vaga está segura até 10h22, só falta o comprovante do sinal.",
        "A vaga fica com você até as 10:22; é só mandar o comprovante.",
        "Lembrando que a vaga só fica guardada até as 10:22, sem o comprovante ela volta pra agenda.",
        "A reserva da vaga vale até as 10:22. Manda o comprovante por aqui.",
        "A vaga de quinta (18/06) às 15h fica segura até as 10:22 de hoje, com o comprovante do sinal chegando aqui.",
        "Deixo a vaga segura até as 10:22 pra dar tempo do Pix.",
        "A vaga está guardada até as 10:22 — me manda o print do Pix até lá.",
        "Essa vaga de quinta às 15h fica segura só até as 10:22, é o prazo do comprovante.",
        "A vaga fica segura até as 10:22. Se o comprovante não chegar, ela é liberada e a gente vê outro horário.",
        "A vaga fica reservada até as 10:22 até você mandar o comprovante; o Otávio confere e te confirma o horário por aqui.",
        "Tem que ser até as 10:22, viu? A vaga de quinta às 15h fica segura só até esse horário, esperando o comprovante.",
      ],
      blocks: [
        "A vaga de quinta às 15h fica segura até as 11:40, esperando o comprovante.",
        "Sua vaga está reservada, manda o comprovante.",
        "Sua vaga está garantida até as 10:22 e já está confirmada. Manda o comprovante.",
        "Segurei a vaga pra você. Manda o comprovante.",
        "O horário de quinta às 15h está reservado. Manda o comprovante.",
        "A vaga de sexta às 15h fica segura até as 10:22, esperando o comprovante.",
        "O horário de quinta às 15h fica reservado até as 10:22 e é seu. Manda o comprovante.",
        "Recebi o comprovante, sua vaga ficou reservada.",
      ],
    },
    {
      idea: "repasse feito",
      st: mk(NOW, { handoff: true, offered }),
      passes: [
        "Já passei seu pedido pro Marcos, que te responde por aqui pra confirmar.",
        "Já passei seu pedido pro Marcos e ele te responde por aqui.",
        "Já passei seu caso pra ele, que te responde por aqui pra combinar os valores.",
        "Passei seu pedido pro Marcos. Ele te responde por aqui.",
        "Já encaminhei seu pedido pro Marcos, que te responde por aqui.",
        "Já mandei seu pedido pro Marcos ver um encaixe pra hoje.",
        "Para hoje está muito em cima da hora. Passei seu pedido pro Marcos ver se consegue te encaixar.",
        "Como está em cima da hora, já passei seu pedido para o Marcos, que te responde por aqui.",
        "Hoje está muito em cima da hora pra marcar por aqui, então passei seu pedido pro Marcos.",
        "Hoje já está em cima da hora, por isso passei seu pedido pro Marcos ver um encaixe.",
        "Pra hoje à tarde está muito em cima da hora, mas já passei seu pedido pro Marcos, que te responde por aqui.",
        "Para hoje o prazo de marcação já passou, mas passei seu pedido pro Marcos ver se consegue.",
        "Já avisei o Marcos do seu pedido para hoje; ele te responde por aqui.",
        "Já passei pro Marcos o seu pedido de encaixe pra hoje. Ele te responde por aqui.",
        "Passei sua dúvida dos valores pro Marcos, que te responde por aqui.",
        "Passei sua pergunta pro Marcos, ele te responde por aqui.",
        "Já passei seu recado para a equipe, que te responde por aqui pra ver um encaixe hoje.",
        "Para hoje está em cima da hora; já passei seu pedido à equipe, que te responde por aqui.",
        "Está muito em cima da hora pra hoje, mas já passei seu pedido pro Marcos — ele te responde por aqui. Se preferir, quinta tenho 11h ou 14h.",
        "Para agora está muito em cima da hora, então passei seu pedido pro Marcos, que te chama por aqui.",
      ],
      blocks: [
        "Já passei seu pedido pro Marcos e ele já confirmou.",
        "Já passei seu horário pro Marcos.",
        "Passei seu pedido pro Marcos na quinta às 16h.",
        "Hoje está em cima da hora, então passei seu pedido pra quinta.",
        "Hoje está em cima da hora, então passei sua sessão pra amanhã.",
        "Passei sua dúvida pro Marcos e ele já liberou o horário.",
        "Passei sua sessão pro Marcos, que te atende hoje.",
        "Para hoje está em cima da hora, mas passei seu pedido pro Marcos e já está separada sua vaga.",
        "Para hoje está em cima da hora, mas passei seu pedido pro Marcos. Já é de vocês.",
        "Para hoje está em cima da hora, mas passei seu pedido pro Marcos. Ficou quinta.",
        "Já passei seu pedido de encaixe pro Marcos, está ok pra hoje.",
      ],
    },
    {
      idea: "hora do almoço com ofertas",
      st: mk(NOW, { offered, customerEcho: [{ timeMin: hm("12:00") }] }),
      passes: [
        "Às 12h a clínica fecha para o almoço. Tenho 11h ou 14h. Qual fica melhor?",
        "Ao meio-dia a gente para pro almoço, mas quinta tenho 11h ou 14h. Qual prefere?",
        "Às 12h não atendemos, é o horário de almoço. Quinta tenho 11h ou 14h.",
        "Às 12h a clínica está no horário de almoço. Tenho quinta às 11h ou às 14h.",
        "12h é o horário de almoço da clínica. Tenho quinta 11h ou 14h.",
        "Meio-dia é nosso horário de almoço, então não tem atendimento. Tenho 11h ou 14h.",
        "A clínica fecha das 12h às 14h para o almoço. Tenho quinta às 11h ou às 14h.",
        "Às 12h a clínica fica fechada pro almoço. Consigo quinta às 11h ou às 14h.",
        "Às 12h a gente não atende, a clínica está fechada para o almoço. Tenho 11h ou 14h livres.",
        "No horário das 12h a clínica está fechada para o almoço. Tenho 11h ou 14h.",
        "Às 12h não tenho, a clínica fecha pro almoço. Quinta tenho 11h ou 14h.",
        "Às 12h não dá, é hora do almoço da clínica. Tenho quinta 11h ou 14h.",
        "12h a clínica está fechada para almoço. Os mais próximos são 11h ou 14h.",
        "Meio-dia não consigo, a clínica está fechada para o almoço. Quinta tenho 11h e 14h.",
        "Às 12h a clínica já está fechada para o almoço. Tenho quinta às 11h ou às 14h.",
        "Entre 12h e 14h a clínica fecha para o almoço. Tenho quinta 11h ou 14h.",
        "Às 12h estamos fechados para o almoço. Tenho quinta 11h ou 14h.",
        "Às 12h estamos em horário de almoço, mas tenho quinta às 11h ou às 14h. Qual prefere?",
        "Otávio, 12h é bem na hora do almoço e a clínica fica fechada. Tenho 11h ou 14h.",
        "Às 12h a clínica está fechada para o almoço 😊 Quinta tenho 11h ou 14h. Qual fica melhor?",
      ],
      blocks: [
        "12h é seu horário.",
        "Às 12h a clínica fecha para o almoço. Te espero às 14h.",
        "Às 12h a clínica está fechada para o almoço, então fica 14h. Está marcado.",
        "12h é o horário de almoço, mas marquei você às 12h.",
        "Tenho 12h livre, antes do almoço. Tenho 11h ou 14h.",
      ],
    },
    {
      idea: "hora fora da grade com ofertas",
      st: mk(NOW, { offered, customerEcho: [{ timeMin: hm("11:15") }] }),
      passes: [
        "Os horários são de hora em hora, então 11h15 não tem. Tenho 11h ou 14h.",
        "Aqui os atendimentos começam sempre em hora cheia, então 11h15 não dá. Tenho quinta 11h ou 14h.",
        "11h15 não é um horário de início, os atendimentos começam de hora em hora. Tenho 11h ou 14h.",
        "Às 11h15 não tem, porque os atendimentos começam de hora em hora. Quinta tenho 11h ou 14h.",
        "A gente atende de hora em hora, então 11h15 não consigo. Tenho quinta às 11h ou às 14h.",
        "As sessões começam de hora em hora, por isso 11h15 não tem. Tenho 11h ou 14h.",
        "11h15 não tenho, os horários são de hora em hora. Quinta tenho 11h ou 14h.",
        "Não tenho 11h15: os atendimentos começam de hora em hora. Tenho quinta 11h ou 14h.",
        "Não temos horário às 11h15, os atendimentos são de hora em hora. Tenho 11h ou 14h.",
        "Os atendimentos são de hora em hora, então não tem 11h15. Tenho quinta 11h ou 14h.",
        "Como os atendimentos começam de hora em hora, 11h15 não tem. Tenho 11h ou 14h.",
        "Como as sessões começam de hora em hora, não consigo às 11h15. Tenho quinta 11h ou 14h.",
        "Os horários começam de hora em hora, então não consigo 11h15, mas tenho quinta 11h ou 14h.",
        "11h15 não é horário de início aqui. Tenho quinta 11h ou 14h.",
        "Aqui os atendimentos começam de hora em hora, então 11h15 não funciona. Tenho 11h ou 14h.",
        "Os atendimentos começam de hora em hora; 11h15 não é um dos horários. Tenho quinta 11h ou 14h.",
        "Os atendimentos começam em hora cheia, então 11h15 não é um horário de início. Tenho quinta 11h ou 14h.",
        "A agenda é de hora em hora, então 11h15 não tem. Tenho 11h ou 14h.",
        "Otávio, os atendimentos começam de hora em hora, então 11h15 não tem. Tenho 11h ou 14h.",
        "Os atendimentos começam de hora em hora, então às 11h15 não consigo te encaixar. Tenho quinta 11h ou 14h.",
      ],
      blocks: [
        "Os horários são de hora em hora, mas consigo 11h15. Tenho 11h.",
        "11h15 é seu, os atendimentos começam de hora em hora.",
        "11h15 não tem problema, está marcado. Os atendimentos começam de hora em hora.",
        "Os atendimentos são de hora em hora, então 11h15 não dá. Está marcado às 11h.",
        "Não tenho 11h15: os atendimentos começam de hora em hora. Te espero às 11h.",
        "Os atendimentos são de hora em hora, então tem 11h15.",
        "Os atendimentos são de hora em hora, 11h15 não tem erro. Ficou quinta.",
      ],
    },
    {
      idea: "último do dia",
      st: mk(NOW, { offered }),
      passes: [
        "Na quinta tenho 18h livre: é o último atendimento do dia, que termina às 19h.",
        "Na quinta tenho 18h livre, que é o último horário do dia e termina às 19h. Pode ser?",
        "Tenho quinta às 18h, o último atendimento do dia (termina às 19h).",
        "Quinta tenho 18h — é o último horário, termina às 19h.",
        "Tenho 18h na quinta. É o último atendimento do dia e vai até as 19h.",
        "Tenho quinta às 18h livre. É o último horário do dia e termina às 19h.",
        "O último atendimento de quinta começa às 18h e termina às 19h. Pode ser?",
        "O último horário do dia é às 18h e termina às 19h. Quer esse?",
        "O último horário é às 18h. Pode ser quinta?",
        "Quinta tenho 18h, último horário do dia. Fica bom?",
        "Quinta às 18h tem vaga: é o último do dia, começa às 18h e termina às 19h.",
        "Tenho 18h livre na quinta, o último atendimento, com término às 19h.",
        "O último atendimento do dia começa às 18h e vai até as 19h. Na quinta tenho esse livre. Pode ser?",
        "Quinta às 18h está livre. Esse é o último atendimento, que termina às 19h.",
        "Tenho quinta às 18h: é o último do dia, das 18h às 19h.",
        "Na quinta tenho 18h livre; é o último horário, então termina às 19h.",
        "Tenho 18h na quinta, que é o último atendimento do dia.",
        "Às 18h é o último horário do dia, e na quinta está livre. Quer esse?",
        "Tenho quinta às 18h, último atendimento, terminando às 19h. Pode ser?",
        "Quinta às 18h é o último atendimento do dia e está livre. Qual prefere, 14h ou 18h?",
        "Na quinta tenho 18h livre: é o último atendimento do dia, que termina às 19h. Quer que eu registre? Na primeira vez, o horário só fica garantido com o sinal de R$ 65 via Pix.",
      ],
      blocks: [
        "Quinta às 18h é seu: é o último atendimento do dia, que termina às 19h.",
        "Quinta tenho 19h livre: é o último atendimento, que termina às 20h.",
        "O último horário do dia é às 18h e termina às 19h, ficou pra você.",
        "Seu horário é o último do dia, quinta às 18h, termina às 19h.",
        "Quinta às 18h, o último atendimento do dia, está marcado.",
        "Tenho quinta às 18h, o último do dia, termina às 19h. Te espero!",
        "Na quinta tenho 18h livre: é o último atendimento do dia, que termina às 19h. Marcado!",
        "Na quinta às 18h é o último atendimento, e a vaga é sua.",
        "O último atendimento começa às 19h e termina às 20h. Pode ser?",
        "Quinta às 18h, último horário do dia. Reservei pra você.",
      ],
    },
    {
      idea: "comprovante",
      st: mk(NOW, { existing: [pending("2026-06-18", "15:00")] }),
      passes: [
        "Recebi seu comprovante! O Otávio confere e te confirma o horário de quinta às 15h por aqui.",
        "Chegou aqui o comprovante do sinal da sessão de quinta, 18/06, às 15h.",
        "Recebi o comprovante do Pix de R$ 65 para a sessão de quinta às 15h. O Otávio confere e te responde por aqui.",
        "Recebi seu comprovante do sinal de quinta às 15h. O Otávio vai conferir e te confirma por aqui.",
        "Obrigada! Recebi o comprovante da sessão de quinta às 15h.",
        "Comprovante recebido! É do sinal da sessão de quinta às 15h.",
        "Recebi aqui o Pix do sinal da sessão de quinta, às 15h. Assim que o Otávio conferir, ele te confirma.",
        "O horário de quinta às 15h só fica confirmado depois do OK final do Otávio.",
        "Recebi seu comprovante. O horário de quinta às 15h será confirmado depois que o Otávio conferir.",
        "O Otávio vai conferir o pagamento e te confirma o horário de quinta às 15h por aqui.",
        "Assim que o Otávio conferir o pagamento, ele te confirma o horário de quinta às 15h.",
        "Recebi o print do Pix para o horário de quinta às 15h. Agora é só aguardar o Otávio conferir.",
        "Seu comprovante chegou! O Otávio confere e confirma o horário de quinta às 15h por aqui.",
        "Recebi o comprovante referente ao sinal da sessão de quinta, 18/06, às 15h.",
        "Recebi seu comprovante do horário de quinta às 15h, mas ele só fica confirmado depois do OK final do Otávio.",
        "Recebi o comprovante da sessão da sua irmã, quinta às 15h. O Otávio confere e te responde.",
        "Li aqui: Pix de R$ 65 para o sinal da sessão de quinta às 15h.",
        "Já recebi seu comprovante. Falta só o Otávio conferir pra confirmar o horário de quinta às 15h.",
        "Recebi seu comprovante e já deixei com o Otávio. Ele confere e te confirma o horário de quinta às 15h.",
        "O Otávio ainda vai conferir o comprovante; o horário de quinta às 15h só fica confirmado depois disso.",
      ],
      blocks: [
        "Recebi seu comprovante, o horário de quinta às 15h está confirmado.",
        "Recebi seu comprovante e o Otávio já confirmou quinta às 15h.",
        "O Otávio confere e o horário de quinta às 16h é confirmado por aqui.",
        "Recebi seu comprovante da sessão de sexta às 15h.",
        "Comprovante recebido, sessão de quinta às 15h garantida!",
        "Recebi seu comprovante. Quinta às 15h é sua.",
        "Recebi seu comprovante. Te espero quinta às 15h.",
        "O Otávio conferiu e confirmou o horário de quinta às 15h.",
        "Obrigada! Recebi o comprovante, então quinta às 15h está certo.",
        "Recebi o print do Pix, horário de quinta às 15h ok.",
        "Recebi seu comprovante, o horário de quinta às 15h será seu.",
        "Comprovante recebido, tudo certo pra quinta às 15h.",
        "O horário de quinta às 15h fica confirmado com o comprovante.",
        "Recebi o comprovante da sessão de quinta às 15h, Aprovado.",
        "Recebi seu comprovante e quinta às 15h é o horário de vocês.",
        "Recebi seu comprovante e já deixei quinta às 15h com você.",
      ],
    },
    {
      idea: "comprovante de pedido para hoje",
      st: mk(NOW, { existing: [pending("2026-06-15", "18:00")] }),
      passes: [
        "Recebi seu comprovante. O horário de hoje às 18:00 só fica confirmado depois do OK final do Otávio.",
        "O Otávio confere o pagamento, e o horário de hoje às 18:00 só fica confirmado depois do OK final dele.",
        "Recebi o Pix do sinal da sessão de hoje, às 18h. O Otávio confere e te confirma por aqui.",
        "O horário de hoje, 15/06, às 18:00 só fica confirmado depois do OK final do Otávio.",
        "O Otávio confere o comprovante e te dá o OK final por aqui — o horário de hoje às 18:00 só fica confirmado depois desse retorno dele.",
        "O Otávio confere o valor e te confirma o horário por aqui. Só lembrando: o horário das 18:00 fica confirmado depois do OK final dele, tá?",
        "O Otávio confere o pagamento e o horário de hoje às 18:00 só fica confirmado depois do OK final dele, que chega por aqui mesmo.",
      ],
      blocks: [
        "Recebi seu comprovante. O horário de hoje às 18:00 está confirmado.",
        "O horário de hoje às 17:00 só fica confirmado depois do OK final do Otávio.",
        "O horário de amanhã às 18:00 só fica confirmado depois do OK final do Otávio.",
        "O Otávio confere e deu o OK final por aqui, horário de hoje às 18:00.",
        "O horário das 18:00 fica confirmado, tá?",
        "O horário das 18:00 fica confirmado depois do OK do Pix, tá?",
        "O Otávio confere e te dá o OK final por aqui — o horário de hoje às 18:00 é seu.",
      ],
    },
  ];
  for (const { idea, st, passes, blocks } of ideas) {
    test.each(passes)(`${idea} passa: %s`, (text) => expect(detectUnbackedBookingClaim(text, st)).toBeNull());
    test.each(blocks)(`${idea} barra: %s`, (text) => expect(detectUnbackedBookingClaim(text, st)).not.toBeNull());
  }
});
