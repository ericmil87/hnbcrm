import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import { centsToInput, depositPaidShort, parseMoneyCents } from "./agendaPaid";
import { canShowAllColumns, readPrefs, writePrefs } from "./agendaPrefs";
import { clearsAcceptance, dropsPicked, quickBookArgs, quickErrors, quickFailure, quickMore, quickPin, quickPlaces, quickStart, type QuickForm } from "./agendaQuickBook";
import { zonedAtMinutes } from "./agendaZone";
import type { ServiceLike } from "./bookingFlow";

const service: ServiceLike = { _id: "s1", name: "Sessão", durationMin: 60, requirements: [{ kind: "room" }] };
const form: QuickForm = { name: "  Ana   Prado ", contactId: null, people: 1, others: [], deposit: "", notes: "", serviceId: "s1", variantKey: "", date: "2026-06-16", time: "10:30", resourceId: "r1" };
const ctx = { organizationId: "o1", tz: "America/Sao_Paulo", service, resource: { _id: "r1", kind: "room" }, idempotencyKey: "k1" };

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
    expect([{ name: "Bia" }, { contactId: "c2" }, { contactId: null }, { time: "11:00" }, { people: 2 }, { date: "2026-06-17" }, { resourceId: "" }].map(clearsAcceptance)).toEqual([true, true, true, true, true, true, true]);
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
  it("alternativa aceita vai com o lugar oferecido, também em grupo; 'juntos' é promessa", () => {
    const group = { ...form, people: 2 };
    const pin = { resourceIds: ["r2", "p1"], allowResourceFallback: false };
    expect(quickBookArgs(group, { ...ctx, picked: { resourceIds: ["r2", "p1"], partyPlacement: "together" } })).toMatchObject({ ...pin, requireTogether: true });
    const split = quickBookArgs(group, { ...ctx, picked: { resourceIds: ["r2", "p1"], partyPlacement: "split" } });
    expect(split).toMatchObject(pin);
    expect(split).not.toHaveProperty("requireTogether");
    expect(quickBookArgs(form, { ...ctx, picked: { resourceIds: ["r2", "p1"] } })).toMatchObject(pin);
    expect(quickBookArgs(group, { ...ctx, picked: null })).not.toHaveProperty("resourceIds");
  });
  it("o lugar aceito cai quando muda dia, hora, serviço, duração, pessoas ou sala; nome e sinal não o soltam", () => {
    expect([{ date: "2026-06-17" }, { time: "11:00" }, { serviceId: "s2" }, { variantKey: "" }, { people: 3 }, { resourceId: "" }].every(dropsPicked)).toBe(true);
    expect([{ name: "Bia", contactId: null }, { others: ["Davi"] }, { deposit: "60" }, { notes: "x" }].some(dropsPicked)).toBe(false);
  });
  it("coluna de um recurso que o serviço não usa não é presa", () => {
    expect(quickBookArgs(form, { ...ctx, resource: { _id: "p1", kind: "person" } })).not.toHaveProperty("resourceIds");
  });
  it("incompleto não vira argumento", () => {
    const bad = { ...form, name: " ", serviceId: "", date: "", time: "", deposit: "x" };
    expect(Object.keys(quickErrors(bad)).sort()).toEqual(["date", "deposit", "name", "service", "time"]);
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

describe("dia e hora de quem abre pelo +", () => {
  const tz = "America/Sao_Paulo";
  // 2026-06-16 é terça; salas de segunda a sexta, 09:00-12:00 e 14:00-18:00.
  const shifts = [1, 2, 3, 4, 5].flatMap((weekday) => [{ weekday, startMin: 540, endMin: 720 }, { weekday, startMin: 840, endMin: 1080 }]);
  const room = (id: string, weekly = shifts) => ({ _id: id, kind: "room" as const, name: id, capacity: 1, weekly, sortOrder: 0, active: true });
  const at = (date: string, min: number) => zonedAtMinutes(date, min, tz);
  const base = { view: "dia" as const, date: "2026-06-16", now: at("2026-06-16", 610), tz, service, resources: [room("r1")], closures: [] };

  it("hoje: a próxima meia hora; antes de abrir e no intervalo, a próxima abertura; depois de fechar, a próxima meia hora", () => {
    const minuteAt = (min: number) => quickStart({ ...base, now: at("2026-06-16", min) }).minute;
    expect([610, 400, 725, 1100].map(minuteAt)).toEqual([630, 540, 840, 1110]);
  });
  it("outro dia, futuro ou passado: fica no dia da tela, na abertura", () => {
    expect(quickStart({ ...base, date: "2026-06-18" })).toEqual({ date: "2026-06-18", minute: 540 });
    expect(quickStart({ ...base, date: "2026-06-12" })).toEqual({ date: "2026-06-12", minute: 540 });
  });
  it("dia fechado: não pula de dia e usa a abertura de costume; sem expediente nenhum, 08:00", () => {
    expect(quickStart({ ...base, date: "2026-06-18", closures: [{ localDate: "2026-06-18", mode: "closed" }] })).toEqual({ date: "2026-06-18", minute: 540 });
    expect(quickStart({ ...base, date: "2026-06-20" })).toEqual({ date: "2026-06-20", minute: 480 });
  });
  it("horário especial e bloqueio do dia valem", () => {
    const d = "2026-06-18";
    expect(quickStart({ ...base, date: d, closures: [{ localDate: d, mode: "custom", intervals: [{ startMin: 660, endMin: 900 }] }] }).minute).toBe(660);
    expect(quickStart({ ...base, date: d, closures: [{ localDate: d, mode: "block", intervals: [{ startMin: 540, endMin: 600 }] }] }).minute).toBe(600);
  });
  it("Todas = a primeira sala a abrir; sala escolhida = a abertura dela", () => {
    const resources = [room("r1"), room("r2", [{ weekday: 4, startMin: 420, endMin: 1080 }])];
    expect(quickStart({ ...base, date: "2026-06-18", resources }).minute).toBe(420);
    expect(quickStart({ ...base, date: "2026-06-18", resources, resourceId: "r1" }).minute).toBe(540);
  });
  it("sala 24 h com profissional: vale quando os dois estão abertos; só a sala 24 h não sugere meia-noite", () => {
    const always = room("r1", [{ weekday: 4, startMin: 0, endMin: 1440 }]);
    const person = { ...room("p1", [{ weekday: 4, startMin: 600, endMin: 1080 }]), kind: "person" as const };
    const both = { ...service, requirements: [{ kind: "room" }, { kind: "person" }] };
    expect(quickStart({ ...base, date: "2026-06-18", resources: [always, person], service: both }).minute).toBe(600);
    expect(quickStart({ ...base, date: "2026-06-18", resources: [always] }).minute).toBe(480);
  });
  it("Semana: hoje se ela o contém; senão o primeiro dia em que se atende. Mês: o dia selecionado", () => {
    expect(quickStart({ ...base, view: "semana", date: "2026-06-19" })).toEqual({ date: "2026-06-16", minute: 630 });
    expect(quickStart({ ...base, view: "semana", date: "2026-06-25", closures: [{ localDate: "2026-06-22", mode: "closed" }] })).toEqual({ date: "2026-06-23", minute: 540 });
    expect(quickStart({ ...base, view: "mes", date: "2026-06-19" }).date).toBe("2026-06-19");
  });
  it("lugares que o serviço aceita", () => {
    const only = { ...service, requirements: [{ kind: "room", resourceIds: ["r2"] }] };
    expect(quickPlaces([room("r1"), room("r2")], only).map((r) => r._id)).toEqual(["r2"]);
  });
  it("Mais opções leva o que está na folha; hora só sugerida não vai; dia passado ou vazio vira hoje sem hora", () => {
    const today = "2026-06-16";
    expect(quickMore({ date: "2026-06-18", time: "10:30" }, { today })).toEqual({ date: "2026-06-18", minute: 630 });
    expect(quickMore({ date: "2026-06-18", time: "09:00" }, { today, suggestedTime: "09:00" })).toEqual({ date: "2026-06-18" });
    expect(quickMore({ date: "2026-06-18", time: "09:30" }, { today, suggestedTime: "09:00" })).toEqual({ date: "2026-06-18", minute: 570 });
    expect(["2026-06-12", ""].map((date) => quickMore({ date, time: "10:30" }, { today }))).toEqual([{ date: today }, { date: today }]);
  });
});
