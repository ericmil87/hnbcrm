import { describe, expect, it } from "vitest";
import {
  LEAD_CONTACT_FIELDS,
  classifyMessageContact,
  lastContactAt,
  leadContactPatch,
  outboundContactStamp,
} from "./leadContact";

describe("leadContactPatch", () => {
  it("lead vazio: grava o tipo e, para humano/IA, o contato da equipe", () => {
    expect(leadContactPatch({}, { by: "human", at: 100 })).toEqual({ lastHumanMessageAt: 100, lastTeamContactAt: 100 });
    expect(leadContactPatch({}, { by: "ai", at: 100 })).toEqual({ lastAiMessageAt: 100, lastTeamContactAt: 100 });
    expect(leadContactPatch({}, { by: "customer", at: 100 })).toEqual({ lastCustomerMessageAt: 100 });
    expect(leadContactPatch({}, { by: "automated", at: 100 })).toEqual({ lastAutomatedMessageAt: 100 });
  });

  it("Math.max: data mais antiga não regride (histórico do celular)", () => {
    const lead = { lastHumanMessageAt: 500, lastTeamContactAt: 500, lastCustomerMessageAt: 400 };
    expect(leadContactPatch(lead, { by: "human", at: 100 })).toEqual({});
    expect(leadContactPatch(lead, { by: "customer", at: 399 })).toEqual({});
    expect(leadContactPatch(lead, { by: "human", at: 500 })).toEqual({}); // igual também não escreve
  });

  it("lastTeamContactAt = max(humano, IA)", () => {
    const lead = { lastHumanMessageAt: 500, lastTeamContactAt: 500 };
    // IA mais antiga que o humano: grava a IA, equipe fica.
    expect(leadContactPatch(lead, { by: "ai", at: 300 })).toEqual({ lastAiMessageAt: 300 });
    // IA mais nova: equipe sobe junto.
    expect(leadContactPatch(lead, { by: "ai", at: 700 })).toEqual({ lastAiMessageAt: 700, lastTeamContactAt: 700 });
  });

  it("cliente e automático não mexem no contato da equipe", () => {
    const lead = { lastHumanMessageAt: 500, lastTeamContactAt: 500 };
    expect(leadContactPatch(lead, { by: "customer", at: 900 })).toEqual({ lastCustomerMessageAt: 900 });
    expect(leadContactPatch(lead, { by: "automated", at: 900 })).toEqual({ lastAutomatedMessageAt: 900 });
  });

  it("vários carimbos de uma vez (backfill): o maior de cada tipo", () => {
    expect(
      leadContactPatch({}, [
        { by: "human", at: 10 },
        { by: "human", at: 30 },
        { by: "ai", at: 20 },
        { by: "customer", at: 40 },
      ])
    ).toEqual({ lastHumanMessageAt: 30, lastAiMessageAt: 20, lastTeamContactAt: 30, lastCustomerMessageAt: 40 });
  });

  it("equipe gravada maior que humano/IA nunca regride", () => {
    expect(leadContactPatch({ lastTeamContactAt: 999 }, { by: "human", at: 100 })).toEqual({ lastHumanMessageAt: 100 });
  });

  it("data inválida é ignorada", () => {
    expect(leadContactPatch({}, { by: "human", at: Number.NaN })).toEqual({});
    expect(leadContactPatch({}, { by: "human", at: 0 })).toEqual({});
    expect(leadContactPatch({}, { by: "human", at: Number.POSITIVE_INFINITY })).toEqual({});
  });

  it("só escreve os cinco campos", () => {
    const patch = leadContactPatch({}, [
      { by: "human", at: 1 },
      { by: "ai", at: 2 },
      { by: "customer", at: 3 },
      { by: "automated", at: 4 },
    ]);
    expect(Object.keys(patch).sort()).toEqual([...LEAD_CONTACT_FIELDS].sort());
  });
});

describe("outboundContactStamp", () => {
  it("none = nada; os outros viram carimbo", () => {
    expect(outboundContactStamp("none", 5)).toBeNull();
    expect(outboundContactStamp("automated", 5)).toEqual({ by: "automated", at: 5 });
    expect(outboundContactStamp("ai", 5)).toEqual({ by: "ai", at: 5 });
  });
});

describe("lastContactAt", () => {
  it("max(cliente, equipe); fallback lastActivityAt ?? updatedAt", () => {
    expect(lastContactAt({ lastCustomerMessageAt: 5, lastTeamContactAt: 7, lastActivityAt: 99 })).toBe(7);
    expect(lastContactAt({ lastCustomerMessageAt: 9, lastActivityAt: 99 })).toBe(9);
    expect(lastContactAt({ lastActivityAt: 99, updatedAt: 100 })).toBe(99);
    expect(lastContactAt({ updatedAt: 100 })).toBe(100);
    expect(lastContactAt({})).toBeUndefined();
  });
});

describe("classifyMessageContact", () => {
  it("resposta do Copiloto (metadata.via copilot) confirmada por pessoa = IA, mesmo com remetente humano", () => {
    expect(
      classifyMessageContact({ direction: "outbound", senderType: "human", senderId: "m1", metadata: { via: "copilot" } })
    ).toEqual({ by: "ai" });
    // nota interna do Copiloto continua fora
    expect(
      classifyMessageContact({ direction: "outbound", senderType: "human", senderId: "m1", isInternal: true, metadata: { via: "copilot" } })
    ).toEqual({ by: null, skip: "internal" });
  });

  const out = (extra: Record<string, unknown> = {}) => ({ direction: "outbound", senderType: "human", senderId: "m1", isInternal: false, ...extra });

  it("nota interna e rascunho da IA (internal) = nada", () => {
    expect(classifyMessageContact({ direction: "internal", senderType: "human", isInternal: true })).toEqual({ by: null, skip: "internal" });
    expect(classifyMessageContact({ direction: "internal", senderType: "ai", isInternal: true, metadata: { aiDraft: { status: "pending" } } })).toEqual({ by: null, skip: "internal" });
    expect(classifyMessageContact(out({ isInternal: true }))).toEqual({ by: null, skip: "internal" });
  });

  it("cliente; importado do histórico é pulado", () => {
    expect(classifyMessageContact({ direction: "inbound", senderType: "contact" })).toEqual({ by: "customer" });
    expect(classifyMessageContact({ direction: "inbound", senderType: "contact", metadata: { via: "api_receive" } })).toEqual({ by: "customer" });
    expect(classifyMessageContact({ direction: "inbound", senderType: "contact", metadata: { importedFromHistory: true } })).toEqual({ by: null, skip: "imported_inbound" });
  });

  it("automação: campanha, boas-vindas, agenda", () => {
    expect(classifyMessageContact(out({ metadata: { campaign: { campaignId: "c" } } }))).toEqual({ by: "automated" });
    expect(classifyMessageContact(out({ metadata: { inboundWelcome: { leadId: "l" }, scheduled: true } }))).toEqual({ by: "automated" });
    expect(classifyMessageContact(out({ senderId: undefined, metadata: { schedNotice: { event: "reminder_day_before" } } }))).toEqual({ by: "automated" });
  });

  it("aparelho: digitado = humano; autoReply e eco de outro app = automático", () => {
    expect(classifyMessageContact(out({ senderId: undefined, metadata: { via: "device" } }))).toEqual({ by: "human" });
    expect(classifyMessageContact(out({ senderId: undefined, metadata: { via: "device", viaApp: "unknown" } }))).toEqual({ by: "human" });
    expect(classifyMessageContact(out({ senderId: undefined, metadata: { via: "device", autoReply: true } }))).toEqual({ by: "automated" });
    expect(classifyMessageContact(out({ senderId: undefined, metadata: { via: "device", viaApp: "other" } }))).toEqual({ by: "automated" });
    expect(classifyMessageContact(out({ senderId: undefined, metadata: { via: "device", viaApp: "page_inbox" } }))).toEqual({ by: "automated" });
    // Saída importada do histórico traz a data original: conta.
    expect(classifyMessageContact(out({ senderId: undefined, metadata: { via: "device", importedFromHistory: true } }))).toEqual({ by: "human" });
  });

  it("IA (inclui rascunho aprovado) e humano com remetente", () => {
    expect(classifyMessageContact(out({ senderType: "ai" }))).toEqual({ by: "ai" });
    expect(classifyMessageContact(out({ senderType: "ai", metadata: { aiDraft: { approvedBy: "m2" } } }))).toEqual({ by: "ai" });
    expect(classifyMessageContact(out())).toEqual({ by: "human" });
    expect(classifyMessageContact(out({ metadata: { via: "telegram_auto" } }))).toEqual({ by: "human" });
  });

  it("comando de teste e demonstração = nada", () => {
    expect(classifyMessageContact(out({ metadata: { testCommand: true } }))).toEqual({ by: null, skip: "test_command" });
    expect(classifyMessageContact({ direction: "inbound", senderType: "contact", metadata: { demo: true } })).toEqual({ by: null, skip: "demo" });
  });

  it("formas desconhecidas são contadas, não carimbadas", () => {
    expect(classifyMessageContact({ direction: "inbound", senderType: "human" })).toEqual({ by: null, unknown: "inbound_not_contact" });
    expect(classifyMessageContact(out({ senderId: undefined }))).toEqual({ by: null, unknown: "human_without_sender" });
    expect(classifyMessageContact(out({ senderType: "contact" }))).toEqual({ by: null, unknown: "outbound_contact_sender" });
    expect(classifyMessageContact({ direction: "sideways", senderType: "human" })).toEqual({ by: null, unknown: "unknown_direction" });
  });
});
