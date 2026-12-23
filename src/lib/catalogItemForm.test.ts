import { describe, expect, it } from "vitest";
import * as server from "../../convex/lib/catalogAvailabilityOps";
import { normalizeLink } from "../../convex/lib/catalogItemExtras";
import type { Id } from "../../convex/_generated/dataModel";
import { ITEM_MAX_QUANTITY, noteError, optimisticAvailability, parseQuantity, stepQuantity } from "./catalogItemAvailability";
import { EMPTY_EXTRAS, extrasArgs, linkError, type ItemAttachment } from "./catalogItemExtras";
import { fieldOptions, fieldsFromTexts, fieldTexts } from "./catalogItemFields";
import { instantToText, rangeForms, rangesFromForms, rangeStatus, sameRangeForms, textToInstant, type PriceRangeForm } from "./catalogItemPrices";
import { levelChoices, newItemScope, ownerOptions, scopeArgs, withOwner } from "./catalogItemScope";
import type { CatalogFieldDef } from "./catalogListFields";

describe("quantidade e disponibilidade", () => {
  it("o que a tela mostra antes da resposta é o que o servidor grava", () => {
    const states = [
      { availability: "available", quantity: 1 }, { availability: "unavailable", quantity: 0 }, { availability: "reserved", quantity: 3 },
      { availability: "unavailable" }, { availability: "on_request", quantity: 0, availabilityNote: "até sexta" },
    ] as const;
    const patches = [{ quantity: 0 }, { quantity: 2 }, { quantity: null }, { reopen: true, quantity: 4 }, { availability: "reserved" }, { note: "  novo   texto " }, { note: "" }] as const;
    for (const state of states) for (const patch of patches) {
      expect(optimisticAvailability(state, patch), JSON.stringify([state, patch])).toEqual(server.planAvailabilityChange(state, patch).next);
    }
  });
  it("o contador para em 0 e no teto do servidor", () => {
    expect(ITEM_MAX_QUANTITY).toBe(server.MAX_QUANTITY);
    expect(stepQuantity(0, -1)).toBe(0);
    expect(stepQuantity(1, -1)).toBe(0);
    expect(stepQuantity(ITEM_MAX_QUANTITY, 1)).toBe(ITEM_MAX_QUANTITY);
  });
  it("quantidade digitada: vazio tira o controle; o resto é inteiro na faixa", () => {
    expect(parseQuantity(" ")).toEqual({ quantity: null });
    expect(parseQuantity("12")).toEqual({ quantity: 12 });
    for (const bad of ["-1", "1,5", "abc", "1000000"]) expect(parseQuantity(bad), bad).toHaveProperty("error");
    expect(noteError("x".repeat(server.MAX_NOTE_LENGTH))).toBeNull();
    expect(noteError("x".repeat(server.MAX_NOTE_LENGTH + 1))).not.toBeNull();
  });
});

describe("link, anexos e o que vai ao servidor", () => {
  it("o link segue a regra do servidor", () => {
    for (const link of ["", "https://x.test/a?b=1", "http://x.test", "https://banco.test@golpe.test", "https://a b", "x.test", `https://x.test/${"a".repeat(2000)}`]) {
      let refused = false;
      try { normalizeLink(link); } catch { refused = true; }
      expect(linkError(link) !== null, link.slice(0, 40)).toBe(refused);
    }
  });
  it("só vai o que a pessoa mudou", () => {
    const file: ItemAttachment = { fileId: "f1" as Id<"files">, name: "planta.pdf", mimeType: "application/pdf", size: 10, url: null };
    const initial = { quantity: "3", note: "ok", link: "", attachments: [file] };
    expect(extrasArgs(initial, initial)).toEqual({ ok: true, args: {} });
    expect(extrasArgs({ ...initial, quantity: "", attachments: [] }, initial)).toEqual({ ok: true, args: { quantity: null, attachments: [] } });
    expect(extrasArgs({ ...EMPTY_EXTRAS, attachments: [file] })).toEqual({ ok: true, args: { attachments: [{ fileId: "f1", name: "planta.pdf" }] } });
    const bad = extrasArgs({ ...initial, quantity: "x", link: "ftp://x" }, initial);
    expect(!bad.ok && Object.keys(bad.errors).sort()).toEqual(["link", "quantity"]);
  });
});

describe("campos do ramo no formulário", () => {
  const def = (key: string, type: CatalogFieldDef["type"], over: Partial<CatalogFieldDef> = {}) =>
    ({ key, label: key, type, order: 0, required: false, ...over }) as CatalogFieldDef;
  const DEFS = [def("area", "number", { unit: "m²" }), def("mobiliado", "boolean"), def("bairro", "select", { options: ["Centro"], required: true }), def("lazer", "multiselect", { options: ["Piscina", "Quadra"] }), def("velho", "text", { archivedAt: 1 })];

  it("campo intocado não vai: o número guardado não é relido do texto", () => {
    const stored = { area: 1234.567, bairro: "Porto", velho: "x" };
    const texts = fieldTexts(DEFS, stored);
    expect(texts).toEqual({ area: "1234,567", mobiliado: "", bairro: "Porto", lazer: [] });
    expect(fieldsFromTexts(DEFS, texts, stored)).toEqual({ ok: true, input: {} });
    expect(fieldsFromTexts(DEFS, { ...texts, area: "", mobiliado: "nao", lazer: ["Quadra"] }, stored)).toEqual({ ok: true, input: { area: null, mobiliado: false, lazer: ["Quadra"] } });
  });
  it("obrigatório e valor inválido apontam o campo", () => {
    const result = fieldsFromTexts(DEFS, { ...fieldTexts(DEFS), area: "grande" });
    expect(!result.ok && Object.keys(result.errors).sort()).toEqual(["area", "bairro"]);
  });
  it("opção retirada da lista continua para quem já a tinha", () => {
    expect(fieldOptions(DEFS[2], "Porto")).toEqual(["Centro", "Porto"]);
    expect(fieldOptions(DEFS[2], undefined)).toEqual(["Centro"]);
  });
});

describe("preço agendado", () => {
  const TZ = "America/Sao_Paulo";
  const range = (over: Partial<PriceRangeForm>): PriceRangeForm => ({ id: "a", price: "90,00", startsAt: "2027-01-10T00:00", endsAt: "2027-01-20T00:00", label: "", ...over });

  it("a data digitada é no fuso da organização, ida e volta", () => {
    const at = textToInstant("2027-01-10T08:30", TZ)!;
    expect(new Date(at).toISOString()).toBe("2027-01-10T11:30:00.000Z");
    expect(instantToText(at, TZ)).toBe("2027-01-10T08:30");
    expect(textToInstant("2027-02-31T08:30", TZ)).toBeNull();
    expect(textToInstant("", TZ)).toBeNull();
  });
  it("faixas que se encostam valem; sobrepostas ou sem fim no meio, não", () => {
    const next = range({ id: "b", startsAt: "2027-01-20T00:00", endsAt: "" });
    const ok = rangesFromForms([next, range({ label: " Verão " })], "fixed", TZ);
    expect(ok.ok && ok.ranges.map((r) => [r.priceCents, r.label, r.endsAt === undefined])).toEqual([[9000, "Verão", false], [9000, undefined, true]]);
    const overlap = rangesFromForms([range({}), range({ id: "b", startsAt: "2027-01-19T00:00" })], "fixed", TZ);
    expect(!overlap.ok && overlap.message).toMatch(/se sobrepõem/);
    const open = rangesFromForms([range({ endsAt: "" }), next], "fixed", TZ);
    expect(!open.ok && open.message).toMatch(/não tem fim/);
    const backwards = rangesFromForms([range({ endsAt: "2027-01-01T00:00" })], "fixed", TZ);
    expect(!backwards.ok && backwards.message).toMatch(/depois do início/);
  });
  it("aponta o campo da faixa e o limite de cinco", () => {
    const bad = rangesFromForms([range({ price: "0", startsAt: "" })], "fixed", TZ);
    expect(!bad.ok && Object.keys(bad.rows.a).sort()).toEqual(["price", "startsAt"]);
    const many = Array.from({ length: 6 }, (_, i) => range({ id: `${i}`, startsAt: `2027-0${i + 1}-01T00:00`, endsAt: `2027-0${i + 1}-02T00:00` }));
    const over = rangesFromForms(many, "fixed", TZ);
    expect(!over.ok && over.message).toMatch(/no máximo 5/);
  });
  it("situação de cada faixa e detecção de mudança", () => {
    const forms = rangeForms([{ priceCents: 100, startsAt: 10, endsAt: 20 }], TZ);
    expect(sameRangeForms(forms, rangeForms([{ priceCents: 100, startsAt: 10, endsAt: 20 }], TZ))).toBe(true);
    expect(sameRangeForms(forms, [])).toBe(false);
    expect([5, 10, 20].map((now) => rangeStatus({ startsAt: 10, endsAt: 20 }, now))).toEqual(["upcoming", "active", "ended"]);
  });
});

describe("dono e visibilidade", () => {
  const me = "me" as Id<"teamMembers">;
  const other = "ana" as Id<"teamMembers">;
  const memberItems = { enabled: true, allowAdmins: true, allowTeam: true, defaultVisibility: "admins" as const, teamUpdatesAvailability: false };
  const member = { canEditAll: false, memberItems, allowedNewItem: { own: ["team" as const, "admins" as const], company: [] } };
  const editor = { canEditAll: true, memberItems, allowedNewItem: { own: ["team" as const, "admins" as const], company: ["team" as const] } };

  it("item novo começa como o servidor começaria", () => {
    expect(newItemScope(member, me)).toEqual({ owner: me, visibility: "admins" });
    expect(newItemScope({ ...member, allowedNewItem: { own: ["team"], company: [] } }, me)).toEqual({ owner: me, visibility: "team" });
    expect(newItemScope(editor, me)).toEqual({ owner: null, visibility: "team" });
  });
  it("trocar o dono derruba o nível que não existe para ele", () => {
    expect(withOwner(editor, { owner: me, visibility: "admins" }, other, me)).toEqual({ owner: other, visibility: "team" });
    expect(withOwner(editor, { owner: null, visibility: "team" }, me, me)).toEqual({ owner: me, visibility: "team" });
  });
  it("o nível atual do item aparece mesmo que não seja mais permitido", () => {
    const stored = { owner: other, visibility: "admins" as const };
    expect(levelChoices(editor, stored, me, stored)).toEqual(["team", "admins"]);
    expect(levelChoices(editor, { owner: null, visibility: "team" }, me, stored)).toEqual(["team"]);
  });
  it("lista a empresa, a pessoa e a equipe; IA e quem saiu, não", () => {
    const people = [{ _id: other, name: "Ana", type: "human" }, { _id: me, name: "Bia", type: "human" }, { _id: "ia" as Id<"teamMembers">, name: "IA", type: "ai" }, { _id: "x" as Id<"teamMembers">, name: "Saiu", type: "human", removed: true }];
    expect(ownerOptions(people, me).map((o) => o.label)).toEqual(["Empresa (sem responsável)", "Bia (você)", "Ana"]);
    expect(ownerOptions(people, me, { id: "x" as Id<"teamMembers">, name: "Saiu" }).at(-1)).toEqual({ value: "x", label: "Saiu" });
  });
  it("só vai o que mudou; no item novo vai tudo", () => {
    const stored = { owner: null, visibility: "team" as const };
    expect(scopeArgs(stored, stored)).toEqual({});
    expect(scopeArgs({ owner: null, visibility: "admins" }, stored)).toEqual({ visibility: "admins" });
    expect(scopeArgs(stored)).toEqual({ ownerMemberId: null, visibility: "team" });
  });
});
