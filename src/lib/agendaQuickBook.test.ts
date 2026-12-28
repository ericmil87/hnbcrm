import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import { centsToInput, depositPaidShort, parseMoneyCents } from "./agendaPaid";
import { canShowAllColumns, readPrefs, writePrefs } from "./agendaPrefs";
import { clearsAcceptance, quickBookArgs, quickErrors, quickFailure, quickPin, type QuickForm } from "./agendaQuickBook";
import type { ServiceLike } from "./bookingFlow";

const service: ServiceLike = { _id: "s1", name: "Sessão", durationMin: 60, requirements: [{ kind: "room" }] };
const form: QuickForm = { name: "  Ana   Prado ", contactId: null, people: 1, others: [], deposit: "", notes: "", serviceId: "s1", variantKey: "", time: "10:30" };
const ctx = { organizationId: "o1", date: "2026-06-16", tz: "America/Sao_Paulo", service, resource: { _id: "r1", kind: "room" }, idempotencyKey: "k1" };

describe("valor do sinal", () => {
  it("lê o que a pessoa digita", () => {
    expect(["60", "60,5", "60.50", "R$ 1.200,00", "1.200", "0,01"].map(parseMoneyCents)).toEqual([6000, 6050, 6050, 120000, 120000, 1]);
    expect(parseMoneyCents("  ")).toBeUndefined();
    expect(["abc", "0", "-5", "1,234", "10,5,5", "999999999"].map(parseMoneyCents)).toEqual([null, null, null, null, null, null]);
  });
  it("volta para o campo e para o bloco da grade", () => {
    expect([centsToInput(6050), centsToInput(undefined)]).toEqual(["60,50", ""]);
    expect([depositPaidShort(6000), depositPaidShort(6050)].map((s) => s.replace(/\s/g, " "))).toEqual(["R$ 60", "R$ 60,50"]);
  });
});

describe("argumentos da marcação rápida", () => {
  it("só o nome: liga pelo nome, prende a sala da coluna", () => {
    expect(quickBookArgs(form, ctx)).toEqual({
      organizationId: "o1", serviceId: "s1", startTime: Date.UTC(2026, 5, 16, 13, 30), guestName: "Ana Prado", linkByName: true,
      resourceIds: ["r1"], allowResourceFallback: false, idempotencyKey: "k1",
    });
  });
  it("sala que o serviço não usa não prende (a folha avisa em vez de dizer a sala errada)", () => {
    const only = { ...service, requirements: [{ kind: "room" as const, resourceIds: ["r2"] }] };
    expect([quickPin(1, ctx.resource, only), quickPin(1, ctx.resource, service), quickPin(2, ctx.resource, service)]).toEqual([[], ["r1"], []]);
  });
  it("aviso aceito cai quando muda quem, quando ou o quê; observação e sinal não mudam a regra", () => {
    expect([{ name: "Bia" }, { contactId: "c2" }, { contactId: null }, { time: "11:00" }, { people: 2 }].map(clearsAcceptance)).toEqual([true, true, true, true, true]);
    expect([{ notes: "x" }, { deposit: "60" }, { others: ["Davi"] }].map(clearsAcceptance)).toEqual([false, false, false]);
  });
  it("contato escolhido não manda nome nem ligação", () => {
    const a = quickBookArgs({ ...form, contactId: "c1" }, ctx)!;
    expect(a.contactId).toBe("c1");
    expect(a).not.toHaveProperty("guestName");
    expect(a).not.toHaveProperty("linkByName");
  });
  it("grupo não prende sala; quem não tem nome vira Acompanhante N; nome a mais é ignorado", () => {
    const a = quickBookArgs({ ...form, people: 3, others: ["Davi", " ", "Sobra"], deposit: "80", notes: " oi " }, ctx)!;
    expect(a.companions).toEqual([{ guestName: "Davi" }, { guestName: "Acompanhante 3" }]);
    expect(a).not.toHaveProperty("resourceIds");
    expect(a).toMatchObject({ depositPaidCents: 8000, notes: "oi" });
  });
  it("coluna de um recurso que o serviço não usa não é presa", () => {
    expect(quickBookArgs(form, { ...ctx, resource: { _id: "p1", kind: "person" } })).not.toHaveProperty("resourceIds");
  });
  it("incompleto não vira argumento", () => {
    const bad = { ...form, name: " ", serviceId: "", time: "", deposit: "x" };
    expect(Object.keys(quickErrors(bad)).sort()).toEqual(["deposit", "name", "service", "time"]);
    expect(quickBookArgs(bad, ctx)).toBeNull();
  });
});

describe("recusa por regra", () => {
  const err = (violations: unknown[]) => new ConvexError({ code: "sched_rules", violations, alternatives: [] } as never);
  const at = { tz: "America/Sao_Paulo", now: 0 };
  it("só avisos: aceita exatamente os mostrados, somados aos já aceitos", () => {
    const f = quickFailure(err([{ code: "OUTSIDE_HOURS", severity: "warn", message: "", detail: { resourceId: "r1" } }]), { ...at, accepted: ["PAST_START"] })!;
    expect(f.accept).toEqual(["PAST_START", "OUTSIDE_HOURS:r1"]);
  });
  it("sala cheia não oferece marcar mesmo assim; outro erro não é regra", () => {
    expect(quickFailure(err([{ code: "CAPACITY_EXCEEDED", severity: "warn", message: "" }]), { ...at, accepted: [] })!.accept).toEqual([]);
    expect(quickFailure(new Error("rede"), { ...at, accepted: [] })).toBeNull();
  });
});

describe("todas as colunas no celular", () => {
  it("só com 2 ou 3; a escolha fica lembrada e pode ser desfeita", () => {
    expect([1, 2, 3, 4].map(canShowAllColumns)).toEqual([false, true, true, false]);
    const mem = new Map<string, string>();
    const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
    writePrefs("o1", { allColumns: true }, storage);
    expect(readPrefs("o1", storage).allColumns).toBe(true);
    writePrefs("o1", { allColumns: null }, storage);
    expect(readPrefs("o1", storage)).not.toHaveProperty("allColumns");
  });
});
