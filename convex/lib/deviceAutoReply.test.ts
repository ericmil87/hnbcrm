import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  AUTO_REPLY_MIN_CHARS,
  countsAsFirstResponse,
  detectDeviceAutoReply,
  deviceAutoReplyMark,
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
  test("leitura cortada sem resposta é inconclusiva; completa sem resposta limpa", () => {
    const only = [msg({ direction: "inbound", senderType: "contact", content: "oi", createdAt: T0 })];
    expect(recomputeFirstResponse(T0, only, { truncated: true })).toEqual({ inconclusive: true, newlyDetectedAutoReplyIds: [] });
    expect(recomputeFirstResponse(T0, only, { truncated: false })).toEqual({ newlyDetectedAutoReplyIds: [] });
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
