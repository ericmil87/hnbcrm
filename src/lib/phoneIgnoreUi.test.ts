import { describe, expect, it } from "vitest";
import {
  IGNORE_PHONES_CHUNK,
  MAX_IGNORE_PHONES,
  canOfferPhoneIgnore,
  collectPhones,
  defaultIgnoreChannel,
  importSkippedIgnoredNote,
  mergePhonePreviews,
  phoneChunks,
  phoneIgnoreModel,
  phoneResultClean,
  phoneResultLines,
  rowsOutOfCrm,
  summarizePhoneResults,
  type PhonesPreview,
} from "./phoneIgnoreUi";

const prev = (over: Partial<PhonesPreview> = {}): PhonesPreview => ({
  allowed: true,
  channelLabel: "WhatsApp ····5729",
  total: 10,
  invalid: 0,
  alreadyIgnored: 0,
  withConversations: 4,
  conversationsToDelete: 4,
  messageCount: 120,
  openDeals: 0,
  ...over,
});

describe("collectPhones / phoneChunks", () => {
  it("junta os telefones sem repetir, na ordem do arquivo", () => {
    const { phones, cut } = collectPhones([{ phones: ["551", "552"] }, { phones: ["552", "553"] }]);
    expect(phones).toEqual(["551", "552", "553"]);
    expect(cut).toBe(0);
  });
  it("corta no teto da ação e conta o resto", () => {
    const rows = [{ phones: Array.from({ length: MAX_IGNORE_PHONES + 7 }, (_, i) => `55${i}`) }];
    const { phones, cut } = collectPhones(rows);
    expect(phones).toHaveLength(MAX_IGNORE_PHONES);
    expect(cut).toBe(7);
  });
  it("pedaços do teto", () => {
    expect(IGNORE_PHONES_CHUNK).toBe(25);
    const chunks = phoneChunks(Array.from({ length: 120 }, (_, i) => String(i)));
    expect(chunks.map((c) => c.length)).toEqual([25, 25, 25, 25, 20]);
    expect(phoneChunks([])).toEqual([]);
  });
});

describe("mergePhonePreviews", () => {
  it("soma os pedaços", () => {
    const m = mergePhonePreviews([prev(), prev({ total: 5, messageCount: 30, openDeals: 2, conversationsToDelete: 1 })]);
    expect(m).toMatchObject({ allowed: true, total: 15, messageCount: 150, openDeals: 2, conversationsToDelete: 5 });
  });
  it("sem pedaços = carregando; pedaço nulo = indisponível", () => {
    expect(mergePhonePreviews([])).toBeUndefined();
    expect(mergePhonePreviews([prev(), null])).toBeNull();
  });
  it("uma recusa vence e zera as contagens", () => {
    const m = mergePhonePreviews([prev(), prev({ allowed: false, refusal: "Você não pode tirar contatos do CRM neste número." })]);
    expect(m).toMatchObject({ allowed: false, refusal: "Você não pode tirar contatos do CRM neste número.", total: 0, messageCount: 0 });
  });
});

describe("phoneIgnoreModel", () => {
  it("carregando, indisponível e recusado", () => {
    expect(phoneIgnoreModel(undefined, 3).state).toBe("loading");
    expect(phoneIgnoreModel(null, 3)).toMatchObject({ state: "unavailable", message: "Não foi possível carregar." });
    const r = phoneIgnoreModel(prev({ allowed: false, refusal: "Sem permissão." }), 3);
    expect(r).toMatchObject({ state: "refused", message: "Sem permissão.", canConfirm: false });
  });
  it("pronto: totais, avisos só quando verdadeiros, sem '•••'", () => {
    const m = phoneIgnoreModel(prev({ openDeals: 2, invalid: 1, alreadyIgnored: 2 }), 7);
    expect(m.state).toBe("ready");
    expect(m.title).toBe("Tirar 7 contatos do CRM?");
    expect(m.bullets[0]).toBe("7 telefones saem do CRM em WhatsApp ····5729.");
    expect(m.bullets.join(" ")).toContain("4 conversas serão apagadas do CRM, com cerca de 120 mensagens");
    expect(m.warnings).toContain("2 contatos têm negócio aberto. Eles saem do funil.");
    expect(m.skipped).toEqual(["1 telefone não é válido.", "2 telefones já estão fora do CRM neste número."]);
    expect(m.confirmLabel).toBe("Tirar 7 do CRM");
    expect(JSON.stringify(m)).not.toContain("•••");
  });
  it("sem conversa: nada para apagar e sem aviso de apagar", () => {
    const m = phoneIgnoreModel(prev({ conversationsToDelete: 0, withConversations: 0, messageCount: 0 }), 1);
    expect(m.bullets).toContain("Nenhum deles tem conversa neste número ainda: não há nada para apagar agora.");
    expect(m.warnings).toEqual([]);
    expect(m.title).toBe("Tirar 1 contato do CRM?");
    expect(m.confirmLabel).toBe("Tirar do CRM");
  });
  it("tudo inválido ou já fora: nada a fazer", () => {
    const m = phoneIgnoreModel(prev({ total: 3, invalid: 1, alreadyIgnored: 2 }), 3);
    expect(m).toMatchObject({ state: "nothing", canConfirm: false });
    expect(m.skipped).toHaveLength(2);
  });
});

describe("resultado", () => {
  const results = [
    { phoneLast4: "••• 1111", status: "ignored" as const },
    { phoneLast4: "••• 2222", status: "already" as const },
    { phoneLast4: "••• 3333", status: "invalid" as const },
    { phoneLast4: "••• 4444", status: "refused" as const, refusal: "Você não pode tirar contatos do CRM neste número." },
    { phoneLast4: "••• 5555", status: "refused" as const, refusal: "Você não pode tirar contatos do CRM neste número." },
    { phoneLast4: "••• 6666", status: "ignored" as const },
  ];
  it("resume por situação, com os motivos agrupados", () => {
    const s = summarizePhoneResults(results);
    expect(s).toMatchObject({ ignored: 2, already: 1, invalid: 1, refused: 2, notProcessed: 0 });
    expect(phoneResultLines(s)).toEqual([
      "2 telefones tirados do CRM.",
      "1 já estava fora do CRM.",
      "1 telefone inválido.",
      "2 recusados: Você não pode tirar contatos do CRM neste número.",
    ]);
    expect(phoneResultClean(s)).toBe(false);
  });
  it("limpo e com telefones sem resposta", () => {
    expect(phoneResultClean(summarizePhoneResults([results[0]]))).toBe(true);
    const s = summarizePhoneResults([results[0]], 50);
    expect(phoneResultClean(s)).toBe(false);
    expect(phoneResultLines(s)).toContain("50 telefones não foram processados. Tente de novo.");
  });
  it("recusa sem texto ganha um motivo padrão", () => {
    const s = summarizePhoneResults([{ phoneLast4: "••• 1", status: "refused" }]);
    expect(s.refusals[0].text).toBe("Não foi possível tirar este telefone do CRM.");
  });
});

describe("rowsOutOfCrm", () => {
  const rows = [
    { key: "a", phones: ["1", "2"] },
    { key: "b", phones: ["3"] },
    { key: "c", phones: ["4"] },
  ];
  it("linha com telefone tirado ou já fora sai da importação; recusado e sem resposta ficam", () => {
    const out = rowsOutOfCrm(rows, ["1", "2", "3", "4"], [
      { phoneLast4: "x", status: "refused" },
      { phoneLast4: "x", status: "ignored" },
      { phoneLast4: "x", status: "refused" },
    ]);
    expect(out).toEqual(["a"]);
    expect(rowsOutOfCrm(rows, ["3", "4"], [{ phoneLast4: "x", status: "already" }, { phoneLast4: "x", status: "invalid" }])).toEqual(["b"]);
  });
});

describe("entradas", () => {
  it("canOfferPhoneIgnore", () => {
    expect(canOfferPhoneIgnore({ moduleOn: true, canReply: true, numbers: 1 })).toBe(true);
    expect(canOfferPhoneIgnore({ moduleOn: false, canReply: true, numbers: 1 })).toBe(false);
    expect(canOfferPhoneIgnore({ moduleOn: true, canReply: false, numbers: 1 })).toBe(false);
    expect(canOfferPhoneIgnore({ moduleOn: true, canReply: true, numbers: 0 })).toBe(false);
  });
  it("número padrão só quando é um", () => {
    expect(defaultIgnoreChannel(["a"])).toBe("a");
    expect(defaultIgnoreChannel(["a", "b"])).toBe("");
    expect(defaultIgnoreChannel([])).toBe("");
  });
  it("nota dos pulados", () => {
    expect(importSkippedIgnoredNote("WhatsApp ····5729")).toBe("Quem já está fora do CRM em WhatsApp ····5729 foi pulado e entra em “sem mudança”.");
    expect(importSkippedIgnoredNote(null)).toBeNull();
  });
});
