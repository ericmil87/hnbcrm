/**
 * Bloco 3: o cliente confirma presença respondendo ao lembrete. Partes PURAS: lista branca fechada (com quase-iguais negativos), texto
 * do lembrete (desligado = byte a byte), guard léxico e juiz (lastro = só o carimbo) e o contrato "desligado = guard de antes" no corpus.
 */
import { describe, expect, test } from "vitest";
import { presenceConfirmAnswer } from "./schedIntent";
import { buildPresenceConfirmedText, buildReminderText, PRESENCE_PROMPT } from "./schedReminder";
import { type ClaimState, detectUnbackedBookingClaim } from "./schedClaimGuard";
import { type JudgeVerdict, judgeViolation } from "./schedClaimJudge";
import { buildClaimState } from "./schedClaimState";
import { buildState } from "./schedClaimGuard.corpus.test-helper";
import { flagOffItems } from "./schedClaimGuard.flagoff.test-helper";

describe("presenceConfirmAnswer: lista branca FECHADA, resposta inteira", () => {
  test.each([
    "sim",
    "Sim",
    "SIM!",
    "Sim.",
    "s",
    "ss",
    "sim sim",
    "Confirmo",
    "confirmo!",
    "Sim, confirmo",
    "confirmo sim",
    "Confirmado",
    "confirmada",
    "Confirmo presença",
    "confirmo a presença",
    "Confirmo minha presença",
    "Presença confirmada",
    "Vou sim",
    "vou sim!!",
    "sim vou",
    "Sim, eu vou",
    "eu vou",
    "Estarei lá",
    "sim, estarei lá",
    "Com certeza",
    "sim com certeza",
    "pode confirmar",
    "Sim, obrigada",
    "sim obrigado",
    "Confirmo, até amanhã",
    "Vou sim, valeu",
    "sim ok",
    "Sim 👍",
    "Sim, pode confirmar",
    // rodada de acertos, item 5: afirmações inequívocas ditas de outro jeito
    "Estarei aí",
    "estarei presente",
    "Sim, estarei",
    "estarei sim!",
    "Vou estar lá",
    "vou estar aí, obrigada",
    "Sim, vou estar lá",
    "Pode contar comigo",
    "Confirmadíssimo!",
    "sim, confirmada",
    "Confirmado, sim",
    "Claro que sim",
    "sim, claro",
    "Claro que vou!",
  ])("confirma: %j", (t) => expect(presenceConfirmAnswer(t)).toBe(true));

  test.each([
    "",
    "   ",
    "👍",
    "ok",
    "Ok",
    "obrigado",
    "beleza",
    "blz",
    "vou",
    "acho que sim",
    "sim?",
    "Sim? Qual horário mesmo?",
    "sim, às 15h?",
    "sim 15h",
    "simples",
    "sim mas preciso remarcar",
    "Sim, mas vou atrasar 10 minutos",
    "sim, mas posso levar minha filha",
    "não",
    "nao",
    "Não vou",
    "não vou conseguir",
    "nao posso",
    "cancela",
    "pode cancelar",
    "quero remarcar",
    "sim, quero remarcar",
    "talvez",
    "vou tentar",
    "vou ver",
    "acho que vou",
    "sim não",
    "ok sim",
    "oi",
    "sim sim sim sim sim sim sim",
    "confirmo amanhã?",
    "confirma pra mim?",
    "pode ser",
    "isso",
    // rodada de acertos, item 5: as quase-iguais das novas que seguem FORA (ressalva, dúvida, tentativa, ciência genérica)
    "👍👍",
    "ok 👍",
    "claro",
    "claro, mas vou atrasar",
    "acho que sim, estarei lá",
    "acho que vou, anota aí que eu vou",
    "vou tentar estar lá",
    "talvez eu esteja aí",
    "estarei lá se der",
    "vou estar lá mas posso chegar atrasada",
    "pode contar comigo?",
    "claro que não",
    "não estarei",
    "não vou estar lá",
    "sim, mas vou atrasar",
    "vou sim, mas pode confirmar pra mim?",
  ])("NÃO confirma: %j", (t) => expect(presenceConfirmAnswer(t)).toBe(false));

  test("tipo errado nunca confirma", () => {
    expect(presenceConfirmAnswer(undefined as unknown as string)).toBe(false);
    expect(presenceConfirmAnswer(1 as unknown as string)).toBe(false);
  });
});

describe("texto do lembrete e da resposta", () => {
  const NOW = Date.UTC(2026, 5, 12, 13, 30); // sexta 10:30 em São Paulo
  const base = { kind: "day_before" as const, firstName: "Ana", serviceName: "Corte", startTime: Date.UTC(2026, 5, 13, 12, 0), now: NOW, tz: "America/Sao_Paulo" };

  test("desligado: texto de sempre, byte a byte (sem a pergunta)", () => {
    expect(buildReminderText(base)).toBe("Olá, Ana! Lembrete: Corte amanhã, sábado, 13/06, às 09:00. Se precisar mudar ou cancelar, responda por aqui.");
    expect(buildReminderText({ ...base, presencePrompt: false })).toBe(buildReminderText(base));
  });

  test("ligado: termina com a pergunta canônica exata", () => {
    const t = buildReminderText({ ...base, presencePrompt: true });
    expect(t).toBe(`${buildReminderText(base)} ${PRESENCE_PROMPT}`);
    expect(t.endsWith("Para confirmar presença, responda SIM.")).toBe(true);
  });

  test("resposta do servidor: só serviço, dia, data e hora", () => {
    expect(buildPresenceConfirmedText({ serviceName: "Corte", startTime: base.startTime, now: NOW, tz: base.tz })).toBe("Presença confirmada: Corte amanhã, sábado, 13/06, às 09:00. Obrigado!");
  });
});

const NONE: JudgeVerdict = { marcado: false, remarcado: false, cancelado: false, presenca: false, repassado: false, pedido: false, aguardando: false, horarios: [], profissional: null };

describe("guard léxico: presença afirmada só com o carimbo (e só com a função ligada)", () => {
  const scheduled = buildState({ existing: [["2026-11-24 10:00", "scheduled"]] });
  const tue10 = { localDate: scheduled.existing[0].localDate, timeMin: scheduled.existing[0].timeMin };
  const onNoStamp: ClaimState = { ...scheduled, presence: { confirmed: [] } };
  const onStamp: ClaimState = { ...scheduled, presence: { confirmed: [tue10] } };
  const CLAIMS = [
    "Confirmei sua presença!",
    "Prontinho, sua presença está confirmada.",
    "Presença confirmada, até lá!",
    "Anotei que você vem, obrigada!",
    "Registrei sua presença para terça às 10h.",
    "Sua presença na terça às 10h já está confirmada.",
    // revisão final do #251: o aperto do P5 não pode deixar passar a presença genérica (é a do cliente)
    "Já confirmei a presença.",
    "Confirmei a presença de vocês para terça às 10h.",
    "A presença está confirmada.",
    "Tudo certo, a presença está confirmada!",
    "Pronto! Presença confirmada.",
    "Está confirmada a sua presença.",
  ];

  test.each(CLAIMS)("ligado SEM carimbo: barra %j", (t) => expect(detectUnbackedBookingClaim(t, onNoStamp)?.kind).toBe("claim_without_booking"));
  test.each(CLAIMS)("ligado COM carimbo: passa %j", (t) => expect(detectUnbackedBookingClaim(t, onStamp)).toBeNull());

  test("presença do cliente sem hora ('para terça', 'de vocês') sem carimbo: barra", () => {
    expect(detectUnbackedBookingClaim("Confirmei a presença de vocês para terça.", onNoStamp)?.kind).toBe("claim_without_booking");
  });

  test("negação antes do verbo de estado não afirma", () => {
    expect(detectUnbackedBookingClaim("Ainda não está confirmada a sua presença.", onNoStamp)).toBeNull();
  });

  test("carimbo de OUTRO horário não serve para o horário citado", () => {
    expect(detectUnbackedBookingClaim("Sua presença na quinta às 15h está confirmada.", onStamp)).not.toBeNull();
  });

  test.each([
    "Quer confirmar sua presença?",
    "Para confirmar presença, responda SIM.",
    "Que bom que você confirmou a presença!",
    "Se puder, confirme sua presença por aqui.",
    "Sua presença ainda não está confirmada.",
    "Assim que você responder, sua presença fica confirmada.",
    // revisão do #251 (P5): presença de OUTRA pessoa / regra da casa não é afirmação sobre o cliente
    "A presença de acompanhante fica garantida sem custo.",
    "A presença de um acompanhante é garantida por lei.",
    "A presença do responsável está confirmada pela escola.",
    "Presença de acompanhante liberada e garantida.",
  ])("ligado SEM carimbo, não afirma: passa %j", (t) => expect(detectUnbackedBookingClaim(t, onNoStamp)).toBeNull());

  test("DESLIGADO (sem `presence`): o guard de antes (a regra nova não roda)", () => {
    for (const t of CLAIMS) expect(detectUnbackedBookingClaim(t, scheduled)).toEqual(detectUnbackedBookingClaim(t, { ...scheduled, presence: undefined }));
    expect(detectUnbackedBookingClaim("Confirmei sua presença!", scheduled)).toBeNull(); // antes: só o juiz barrava
  });

  test("juiz: presença só com `presence` + carimbo (do horário dito, se dito)", () => {
    const v = { ...NONE, presenca: true };
    expect(judgeViolation(v, scheduled)?.kind).toBe("claim_without_booking"); // desligado: barra sempre, como antes
    expect(judgeViolation(v, onNoStamp)?.kind).toBe("claim_without_booking");
    expect(judgeViolation(v, onStamp)).toBeNull();
    expect(judgeViolation({ ...v, horarios: [{ dia: "terca", timeMin: 600 }] }, onStamp)).toBeNull();
    expect(judgeViolation({ ...v, horarios: [{ dia: "quinta", timeMin: 900 }] }, onStamp)?.kind).toBe("claim_without_booking");
  });

  test("buildClaimState: `presence` só com a função ligada; lastro = só os `confirmed`", () => {
    const common = {
      now: Date.UTC(2026, 10, 21, 12),
      tz: "America/Sao_Paulo",
      offers: [],
      turn: { booked: [], offered: [], named: [] },
      serviceNames: [],
      guardNames: [],
      knowledgeTimes: [],
      handoff: false,
    };
    const upcoming = [
      { ref: "a1", label: "x", startTime: Date.UTC(2026, 10, 24, 13), serviceName: "Corte", status: "confirmed" as const },
      { ref: "a2", label: "y", startTime: Date.UTC(2026, 10, 25, 13), serviceName: "Corte", status: "scheduled" as const },
    ];
    expect(buildClaimState({ ...common, upcoming }).presence).toBeUndefined();
    expect(buildClaimState({ ...common, upcoming, presenceConfirm: true }).presence).toEqual({ confirmed: [{ localDate: "2026-11-24", timeMin: 600 }] });
    // horário cancelado NESTA rodada (B3) perde o lastro
    expect(buildClaimState({ ...common, upcoming, presenceConfirm: true, turn: { ...common.turn, changes: [{ kind: "cancelled", from: upcoming[0].startTime }] } }).presence).toEqual({ confirmed: [] });
  });
});

describe("corpus: o que a regra nova muda", () => {
  const items = flagOffItems();
  test("ligada SEM carimbo: só frases que afirmam presença passam a ser barradas (medido: nenhuma do corpus)", () => {
    const changed = items.filter((it) => (detectUnbackedBookingClaim(it.text, it.state) === null) !== (detectUnbackedBookingClaim(it.text, { ...it.state, presence: { confirmed: [] } }) === null));
    expect(changed.map((c) => c.id)).toEqual([]);
  });
  test("ligada COM carimbo em todo horário existente: nenhuma frase muda de veredito (o carimbo só libera a afirmação de presença)", () => {
    const changed = items.filter((it) => {
      const confirmed = it.state.existing.map((k) => ({ localDate: k.localDate, timeMin: k.timeMin }));
      return (detectUnbackedBookingClaim(it.text, it.state) === null) !== (detectUnbackedBookingClaim(it.text, { ...it.state, presence: { confirmed } }) === null);
    });
    expect(changed.map((c) => c.id)).toEqual([]);
  });
});
