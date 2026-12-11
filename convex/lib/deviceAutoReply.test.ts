import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  AUTO_REPLY_MIN_CHARS,
  AUTO_REPLY_QUIET_BEFORE_TURN_MS,
  AUTO_REPLY_TURN_SCAN,
  countsAsFirstResponse,
  detectDeviceAutoReply,
  deviceAutoReplyMark,
  findDeviceTurn,
  evaluateStoredDeviceMessage,
  isAutoReplyTurn,
  isDeviceAutoReply,
  isRestampCandidate,
  recomputeFirstResponse,
  type RestampMessage,
} from "./deviceAutoReply";

// Saudação de exatamente 62 caracteres, como a medida em PROD (texto neutro).
const GREETING = "Olá! Recebemos sua mensagem e logo retornaremos. Obrigado!!!!!";
const T0 = 1_780_000_000_000;

const base = {
  channel: "whatsapp",
  isGroup: false,
  contentType: "text",
  content: GREETING,
  sentAt: T0 + 2_000,
  lastInboundAt: T0,
  importedFromHistory: false,
};

describe("detectDeviceAutoReply", () => {
  test("saudação de 62 caracteres 2 s depois do inbound é automática", () => {
    expect(GREETING.length).toBe(62);
    expect(detectDeviceAutoReply(base)).toBe(true);
  });
  test("'ok, pode' 3 s depois não é", () => {
    expect(detectDeviceAutoReply({ ...base, content: "ok, pode", sentAt: T0 + 3_000 })).toBe(false);
  });
  test("texto longo 6 s depois não é", () => {
    expect(detectDeviceAutoReply({ ...base, sentAt: T0 + 6_000 })).toBe(false);
  });
  test("limites: 5 s e 30 caracteres entram; 29 não", () => {
    const thirty = "x".repeat(AUTO_REPLY_MIN_CHARS);
    expect(detectDeviceAutoReply({ ...base, content: thirty, sentAt: T0 + 5_000 })).toBe(true);
    expect(detectDeviceAutoReply({ ...base, content: thirty.slice(1) })).toBe(false);
    expect(detectDeviceAutoReply({ ...base, content: `   ${thirty.slice(1)}   ` })).toBe(false);
  });
  test("tolerância de relógio: até 2 s 'antes' do inbound ainda é automática; 3 s não", () => {
    expect(detectDeviceAutoReply({ ...base, sentAt: T0 - 1_500 })).toBe(true);
    expect(detectDeviceAutoReply({ ...base, sentAt: T0 - 3_000 })).toBe(false);
  });
  test("histórico importado, grupo, outro canal, mídia e conversa sem inbound não são avaliados", () => {
    expect(detectDeviceAutoReply({ ...base, importedFromHistory: true })).toBe(false);
    expect(detectDeviceAutoReply({ ...base, isGroup: true })).toBe(false);
    expect(detectDeviceAutoReply({ ...base, channel: "instagram" })).toBe(false);
    expect(detectDeviceAutoReply({ ...base, contentType: "image" })).toBe(false);
    expect(detectDeviceAutoReply({ ...base, lastInboundAt: undefined })).toBe(false);
  });
});

describe("deviceAutoReplyMark / isDeviceAutoReply", () => {
  test("marca só a automática e o helper lê a marca", () => {
    const conversation = { lastInboundAt: T0, groupChatId: undefined };
    const mark = deviceAutoReplyMark({ channel: "whatsapp", conversation, content: GREETING, sentAt: T0 + 2_000 });
    expect(mark).toEqual({ autoReply: true });
    expect(isDeviceAutoReply({ metadata: { via: "device", ...mark } })).toBe(true);
    expect(deviceAutoReplyMark({ channel: "whatsapp", conversation, content: GREETING, sentAt: T0 + 2_000, metadata: { importedFromHistory: true } })).toEqual({});
    expect(isDeviceAutoReply({ metadata: { via: "device" } })).toBe(false);
    expect(isDeviceAutoReply({})).toBe(false);
  });
});

describe("recomputeFirstResponse", () => {
  let seq = 0;
  const msg = (p: Partial<RestampMessage>): RestampMessage => ({
    _id: `m${++seq}` as Id<"messages">,
    direction: "outbound",
    senderType: "human",
    content: "",
    contentType: "text",
    createdAt: T0,
    isInternal: false,
    ...p,
  });

  test("pula a saudação do aparelho e carimba pela IA que veio depois", () => {
    const greeting = msg({ content: GREETING, createdAt: T0 + 2_000, metadata: { via: "device" } });
    const r = recomputeFirstResponse(T0, [
      msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 }),
      greeting,
      msg({ senderType: "ai", content: "Oi! Como posso ajudar?", createdAt: T0 + 14_000 }),
    ]);
    expect(r).toEqual({ firstResponseAt: T0 + 14_000, firstResponderType: "ai", newlyDetectedAutoReplyIds: [greeting._id] });
  });
  test("saudação ordenada ANTES do inbound (relógios) também é reconhecida", () => {
    const greeting = msg({ content: GREETING, createdAt: T0 - 500, metadata: { via: "device" } });
    const r = recomputeFirstResponse(T0, [
      greeting,
      msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 }),
    ]);
    expect(r).toEqual({ newlyDetectedAutoReplyIds: [greeting._id] });
  });
  test("resposta humana rápida e curta continua sendo a primeira resposta; nota interna não conta", () => {
    const r = recomputeFirstResponse(T0, [
      msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 }),
      msg({ direction: "internal", content: "nota", createdAt: T0 + 1_000, isInternal: true }),
      msg({ content: "ok, pode", createdAt: T0 + 3_000, metadata: { via: "device" } }),
    ]);
    expect(r).toEqual({ firstResponseAt: T0 + 3_000, firstResponderType: "human", newlyDetectedAutoReplyIds: [] });
  });
  test("mensagem já marcada é pulada sem reentrar na lista de novas", () => {
    const r = recomputeFirstResponse(T0, [
      msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 }),
      msg({ content: GREETING, createdAt: T0 + 2_000, metadata: { via: "device", autoReply: true } }),
    ]);
    expect(r).toEqual({ newlyDetectedAutoReplyIds: [] });
  });
  test("histórico importado nunca é avaliado (vale como resposta, como no ingest)", () => {
    const r = recomputeFirstResponse(T0, [
      msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 }),
      msg({ content: GREETING, createdAt: T0 + 2_000, metadata: { via: "device", importedFromHistory: true } }),
    ]);
    expect(r.firstResponseAt).toBe(T0 + 2_000);
    expect(r.newlyDetectedAutoReplyIds).toEqual([]);
  });
  test("aviso da agenda e template manual não contam (como ao vivo); template de campanha conta", () => {
    const inb = msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 });
    const r = recomputeFirstResponse(T0, [
      inb,
      msg({ content: "Lembrete: amanhã 10h", createdAt: T0 + 1_000, metadata: { schedNotice: { event: "reminder_24h" }, scheduled: true } }),
      msg({ content: "[template] boas_vindas", createdAt: T0 + 2_000, metadata: { template: { name: "boas_vindas" } } }),
      msg({ senderType: "ai", content: "Oi!", createdAt: T0 + 20_000 }),
    ]);
    expect(r).toEqual({ firstResponseAt: T0 + 20_000, firstResponderType: "ai", newlyDetectedAutoReplyIds: [] });
    const camp = recomputeFirstResponse(T0, [
      inb,
      msg({ content: "Promo", createdAt: T0 + 3_000, metadata: { template: { name: "promo" }, campaign: { campaignId: "c1" } } }),
    ]);
    expect(camp.firstResponseAt).toBe(T0 + 3_000);
  });
  test("rajada: 60 caracteres 3 s depois do último inbound (9 s do início do turno) é resposta, não automática", () => {
    const reply = msg({ content: "x".repeat(60), createdAt: T0 + 9_000, metadata: { via: "device" } });
    const r = recomputeFirstResponse(T0, [
      msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 }),
      msg({ direction: "inbound", senderType: "contact", content: "tudo bem?", createdAt: T0 + 3_000 }),
      msg({ direction: "inbound", senderType: "contact", content: "quero preço", createdAt: T0 + 6_000 }),
      reply,
    ]);
    expect(r).toEqual({ firstResponseAt: T0 + 9_000, firstResponderType: "human", newlyDetectedAutoReplyIds: [] });
  });
  test("mensagem anterior à leitura (`before`) a 30 s do turno impede a marca; incompleto também", () => {
    const list = [
      msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 }),
      msg({ content: GREETING, createdAt: T0 + 2_000, metadata: { via: "device" } }),
    ];
    const prior = { _id: "p1" as Id<"messages">, direction: "outbound" as const, isInternal: false, createdAt: T0 - 30_000 };
    expect(recomputeFirstResponse(T0, list, { truncated: false, before: [prior], beforeComplete: true }).firstResponseAt).toBe(T0 + 2_000);
    expect(recomputeFirstResponse(T0, list, { truncated: false, before: [{ ...prior, createdAt: T0 - 180_000 }], beforeComplete: false }).newlyDetectedAutoReplyIds).toEqual([list[1]._id]);
    expect(recomputeFirstResponse(T0, list, { truncated: false, before: [], beforeComplete: false }).firstResponseAt).toBe(T0 + 2_000);
  });
  test("marca falsa: listada; com unmarkFalse vira resposta; a verdadeira continua pulada", () => {
    const greeting = msg({ content: GREETING, createdAt: T0 + 2_000, metadata: { via: "device", autoReply: true } });
    const wrong = msg({ content: "x".repeat(60), createdAt: T0 + 27_000, metadata: { via: "device", autoReply: true } });
    const list = [
      msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 }),
      greeting,
      msg({ direction: "inbound", senderType: "contact", content: "a", createdAt: T0 + 20_000 }),
      msg({ direction: "inbound", senderType: "contact", content: "b", createdAt: T0 + 24_000 }),
      wrong,
    ];
    expect(recomputeFirstResponse(T0, list)).toEqual({ newlyDetectedAutoReplyIds: [], falseAutoReplyIds: [wrong._id] });
    expect(recomputeFirstResponse(T0, list, { truncated: false, unmarkFalse: true })).toEqual({
      firstResponseAt: T0 + 27_000, firstResponderType: "human", newlyDetectedAutoReplyIds: [], falseAutoReplyIds: [wrong._id],
    });
  });
  test("marca inconclusiva fica (inconclusiveMarkIds); mensagem colada no fim da leitura cortada também", () => {
    const g = msg({ content: GREETING, createdAt: T0 + 1_000, metadata: { via: "device", autoReply: true } });
    const photos = Array.from({ length: 9 }, (_, i) => msg({ direction: "inbound", senderType: "contact", contentType: "image", createdAt: T0 - 3_000 + i * 375 }));
    const album = recomputeFirstResponse(T0 - 3_000, [...photos, g], { truncated: false, unmarkFalse: true });
    expect(album).toEqual({ newlyDetectedAutoReplyIds: [], inconclusiveMarkIds: [g._id] });

    // (d) a última das lidas, com leitura cortada: um inbound logo depois pode ter ficado de fora.
    const wrongLooking = msg({ content: GREETING, createdAt: T0 + 30_000, metadata: { via: "device", autoReply: true } });
    const list = [msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 }), msg({ senderType: "ai", content: "Oi!", createdAt: T0 + 10_000 }), wrongLooking];
    expect(recomputeFirstResponse(T0, list, { truncated: true, unmarkFalse: true }).inconclusiveMarkIds).toEqual([wrongLooking._id]);
    expect(recomputeFirstResponse(T0, list, { truncated: false, unmarkFalse: true }).falseAutoReplyIds).toEqual([wrongLooking._id]);
  });
  test("leitura cortada sem resposta é inconclusiva; completa sem resposta limpa", () => {
    const only = [msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 })];
    expect(recomputeFirstResponse(T0, only, { truncated: true })).toEqual({ inconclusive: true, newlyDetectedAutoReplyIds: [] });
    expect(recomputeFirstResponse(T0, only, { truncated: false })).toEqual({ newlyDetectedAutoReplyIds: [] });
  });
});

describe("findDeviceTurn / isAutoReplyTurn (início do turno + silêncio antes)", () => {
  let seq = 0;
  const tm = (direction: "inbound" | "outbound" | "internal", createdAt: number) => ({
    _id: `t${++seq}` as Id<"messages">,
    direction,
    isInternal: direction === "internal",
    createdAt,
  });
  const decide = (neighbors: ReturnType<typeof tm>[], sentAt: number, complete = true) =>
    isAutoReplyTurn(sentAt, findDeviceTurn(neighbors, { sentAt, complete }));

  test("saudação 2 s depois do primeiro inbound, conversa nova: automática", () => {
    const turn = findDeviceTurn([tm("inbound", T0)], { sentAt: T0 + 2_000, complete: true });
    expect(turn).toEqual({ status: "found", turn: { turnStartAt: T0, lastInboundAt: T0 } });
    expect(isAutoReplyTurn(T0 + 2_000, turn)).toBe(true);
  });
  test("rajada: 3 s depois do ÚLTIMO de três inbounds espaçados (turno começou 40 s antes) não é", () => {
    const n = [tm("inbound", T0), tm("inbound", T0 + 20_000), tm("inbound", T0 + 40_000)];
    expect(findDeviceTurn(n, { sentAt: T0 + 43_000, complete: true })).toMatchObject({ turn: { turnStartAt: T0 } });
    expect(decide(n, T0 + 43_000)).toBe(false);
  });
  test("inbound duplo rápido (0 s e 1,5 s) + saudação a 2,5 s do primeiro: automática", () => {
    expect(decide([tm("inbound", T0), tm("inbound", T0 + 1_500)], T0 + 2_500)).toBe(true);
  });
  test("nota interna no meio não quebra o turno", () => {
    const n = [tm("inbound", T0 - 30_000), tm("internal", T0 - 10_000), tm("inbound", T0)];
    expect(findDeviceTurn(n, { sentAt: T0 + 2_000, complete: true })).toMatchObject({ turn: { turnStartAt: T0 - 30_000 } });
    expect(decide(n, T0 + 2_000)).toBe(false);
  });
  test("saída real no meio quebra o turno (e conta como mensagem anterior)", () => {
    const n = [tm("inbound", T0 - 130_000), tm("outbound", T0 - 125_000), tm("inbound", T0)];
    expect(findDeviceTurn(n, { sentAt: T0 + 2_000, complete: true })).toEqual({ status: "found", turn: { turnStartAt: T0, lastInboundAt: T0, previousAt: T0 - 125_000 } });
    expect(decide(n, T0 + 2_000)).toBe(true);
    expect(decide(n.filter((m) => m.direction !== "outbound"), T0 + 2_000)).toBe(false);
  });
  test("silêncio antes do turno: anterior 30 s antes não; 3 min antes sim; limite em 120 s", () => {
    expect(decide([tm("outbound", T0 - 30_000), tm("inbound", T0)], T0 + 2_000)).toBe(false);
    expect(decide([tm("outbound", T0 - 180_000), tm("inbound", T0)], T0 + 2_000)).toBe(true);
    expect(decide([tm("outbound", T0 - AUTO_REPLY_QUIET_BEFORE_TURN_MS), tm("inbound", T0)], T0 + 2_000)).toBe(true);
    expect(decide([tm("outbound", T0 - AUTO_REPLY_QUIET_BEFORE_TURN_MS + 1), tm("inbound", T0)], T0 + 2_000)).toBe(false);
  });
  test("relógios: inbound gravado até 2 s 'depois' da saudação entra; saída posterior à mensagem é ignorada", () => {
    expect(decide([tm("inbound", T0)], T0 - 1_500)).toBe(true);
    expect(findDeviceTurn([tm("inbound", T0)], { sentAt: T0 - 3_000, complete: true })).toEqual({ status: "none" });
    // Outra mensagem do aparelho com carimbo posterior (gravada fora de ordem) não quebra o turno.
    expect(decide([tm("inbound", T0), tm("outbound", T0 + 1_000)], T0 + 500)).toBe(true);
  });
  test("sem inbound na cauda: não automática", () => {
    expect(findDeviceTurn([], { sentAt: T0, complete: true })).toEqual({ status: "none" });
    expect(findDeviceTurn([tm("inbound", T0 - 4_000), tm("outbound", T0 - 1_000)], { sentAt: T0 + 1_000, complete: false })).toEqual({ status: "none" });
    expect(decide([tm("inbound", T0 - 4_000), tm("outbound", T0 - 1_000)], T0 + 1_000)).toBe(false);
  });
  test("turno do tamanho do lote é inconclusivo (não automática); conversa inteira no lote vale o silêncio", () => {
    const burst = Array.from({ length: AUTO_REPLY_TURN_SCAN }, (_, i) => tm("inbound", T0 + i * 300));
    const sentAt = T0 + (AUTO_REPLY_TURN_SCAN - 1) * 300 + 1_000;
    expect(findDeviceTurn(burst, { sentAt, complete: true })).toEqual({ status: "inconclusive" });
    const smaller = burst.slice(0, AUTO_REPLY_TURN_SCAN - 1);
    expect(decide(smaller, sentAt, true)).toBe(true);
    expect(decide(smaller, sentAt, false)).toBe(false);
    expect(findDeviceTurn(smaller, { sentAt, complete: false })).toEqual({ status: "inconclusive" });
  });

  // Par saudação + ausência do WhatsApp Business (mesmo segundo ou 1 s depois).
  const dev = (createdAt: number, content = GREETING, extra: Record<string, unknown> = {}) => ({
    ...tm("outbound", createdAt),
    content,
    contentType: "text",
    metadata: { via: "device", ...extra },
  });
  test("par no mesmo segundo: a irmã é transparente e as duas recebem o mesmo veredito", () => {
    const inbound = tm("inbound", T0 + 300);
    const g = dev(T0);
    const a = dev(T0, "Estamos fora do horário. Retornamos amanhã às 8h, obrigado!");
    expect(isAutoReplyTurn(T0, findDeviceTurn([inbound, g, a], { sentAt: T0, complete: true, selfId: a._id }))).toBe(true);
    expect(isAutoReplyTurn(T0, findDeviceTurn([inbound, g, a], { sentAt: T0, complete: true, selfId: g._id }))).toBe(true);
    // Já marcada também é transparente.
    expect(decide([inbound, dev(T0, GREETING, { autoReply: true })], T0)).toBe(true);
  });
  test("par com a ausência 1 s depois: transparente; sem silêncio antes, as duas são rejeitadas igual", () => {
    const inbound = tm("inbound", T0 + 300);
    const g = dev(T0);
    expect(decide([inbound, g], T0 + 1_000)).toBe(true);
    const busy = [tm("outbound", T0 - 30_000), inbound, g];
    expect(decide(busy, T0 + 1_000)).toBe(false);
    expect(decide(busy.filter((m) => m !== g), T0)).toBe(false);
  });
  test("irmã não vale para resposta curta, para texto anterior ao turno nem para mensagem a mais de 5 s", () => {
    // Curta do aparelho é resposta real: quebra o turno.
    expect(decide([tm("inbound", T0 + 300), dev(T0 - 500, "ok")], T0 + 1_000)).toBe(false);
    // Texto longo 3 s ANTES do inbound do turno (fora da folga de 2 s): é mensagem anterior, não irmã.
    expect(findDeviceTurn([tm("inbound", T0), dev(T0 - 3_000)], { sentAt: T0 + 1_500, complete: true })).toEqual({
      status: "found", turn: { turnStartAt: T0, lastInboundAt: T0, previousAt: T0 - 3_000 },
    });
    // A mais de 5 s da mensagem avaliada: não é irmã.
    expect(findDeviceTurn([tm("inbound", T0 - 8_000), dev(T0 - 6_000)], { sentAt: T0 + 500, complete: true })).toEqual({ status: "none" });
  });
});

describe("evaluateStoredDeviceMessage (três estados)", () => {
  let seq = 0;
  const mk = (direction: "inbound" | "outbound", createdAt: number, extra: Partial<RestampMessage> = {}): RestampMessage => ({
    _id: `e${++seq}` as Id<"messages">, direction, senderType: direction === "inbound" ? "contact" : "human",
    content: direction === "inbound" ? "oi" : GREETING, contentType: "text", createdAt, isInternal: false,
    ...(direction === "outbound" ? { metadata: { via: "device", autoReply: true } } : {}), ...extra,
  });
  test("álbum de 9 fotos em 3 s + saudação a +1 s: inconclusiva (a marca fica)", () => {
    const photos = Array.from({ length: 9 }, (_, i) => mk("inbound", T0 + i * 375, { contentType: "image", content: "" }));
    const g = mk("outbound", T0 + 3_000 + 1_000);
    expect(evaluateStoredDeviceMessage(g, [...photos, g], true)).toBe("inconclusive");
  });
  test("rejeição definitiva: curta, sem turno, fora da janela, sem silêncio", () => {
    const inb = mk("inbound", T0);
    expect(evaluateStoredDeviceMessage(mk("outbound", T0 + 1_000, { content: "ok" }), [inb], false)).toBe("rejected");
    expect(evaluateStoredDeviceMessage(mk("outbound", T0 + 9_000), [inb], true)).toBe("rejected");
    expect(evaluateStoredDeviceMessage(mk("outbound", T0 + 2_000), [mk("outbound", T0 - 30_000, { content: "x", metadata: {} }), inb], true)).toBe("rejected");
    expect(evaluateStoredDeviceMessage(mk("outbound", T0 + 2_000), [inb], true)).toBe("auto");
  });
});

describe("countsAsFirstResponse", () => {
  const out = { direction: "outbound" as const, isInternal: false };
  test("mesmo critério do caminho ao vivo", () => {
    expect(countsAsFirstResponse({ ...out })).toBe(true);
    expect(countsAsFirstResponse({ ...out, metadata: { via: "device" } })).toBe(true);
    expect(countsAsFirstResponse({ ...out, metadata: { forwarded: true } })).toBe(true);
    expect(countsAsFirstResponse({ ...out, metadata: { inboundWelcome: {}, scheduled: true } })).toBe(true);
    expect(countsAsFirstResponse({ ...out, metadata: { template: {}, campaign: {} } })).toBe(true);
    expect(countsAsFirstResponse({ ...out, metadata: { template: {} } })).toBe(false);
    expect(countsAsFirstResponse({ ...out, metadata: { schedNotice: { event: "presence_confirmed" } } })).toBe(false);
    expect(countsAsFirstResponse({ ...out, metadata: { via: "device", autoReply: true } })).toBe(false);
    expect(countsAsFirstResponse({ direction: "internal", isInternal: true })).toBe(false);
    expect(countsAsFirstResponse({ direction: "inbound", isInternal: false })).toBe(false);
  });
});

describe("isRestampCandidate", () => {
  const c = {
    channel: "whatsapp" as const,
    groupChatId: undefined,
    firstInboundAt: T0,
    firstResponseAt: T0 + 2_000,
    firstResponderType: "human" as const,
  };
  test("só 1 a 1 de WhatsApp, humano, menos de 10 s", () => {
    expect(isRestampCandidate(c)).toBe(true);
    expect(isRestampCandidate({ ...c, firstResponseAt: T0 + 10_000 })).toBe(false);
    expect(isRestampCandidate({ ...c, firstResponderType: "ai" })).toBe(false);
    expect(isRestampCandidate({ ...c, channel: "instagram" })).toBe(false);
    expect(isRestampCandidate({ ...c, groupChatId: "g1" as Id<"groupChats"> })).toBe(false);
    expect(isRestampCandidate({ ...c, firstResponseAt: undefined })).toBe(false);
  });
});
