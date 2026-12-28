/// <reference types="vite/client" />
/** Importação única da agenda: simular não grava, rodar de novo não duplica, capacidade nunca se força. Nomes fictícios. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import * as O from "./opsSchedImport";
import schema from "./schema";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { parseImportTime } from "./lib/schedImportOps";
import { identityOf, seedAgenda } from "./lib/schedTestSeed.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = new Date("2026-06-15T15:00:00Z").getTime(); // segunda, 12:00 em São Paulo
const at = (h: number, day = 16) => Date.UTC(2026, 5, day, h + 3);
const D = "2026-06-16";
const DAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 9 * 60, endMin: 18 * 60 }));
type Item = { data: string; hora: string; nomes: string[]; sinalPago?: number; observacao?: string; bloqueio?: boolean; ate?: string };

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => vi.useRealTimers());

/** Salas 2 e 3 individuais, sala 1 dupla só do mesmo grupo, serviço que aceita dividir. */
async function seed() {
  const s = await seedAgenda(t);
  const ids = await t.run(async (ctx) => {
    await ctx.db.patch(s.contactId, { searchText: "cliente" });
    const room = (name: string, capacity: number, sortOrder: number, extra = {}) =>
      ctx.db.insert("schedResources", { organizationId: s.orgId, kind: "room", name, capacity, weekly: DAYS, sortOrder, active: true, createdAt: NOW, updatedAt: NOW, ...extra });
    const dois = await room("Sala Dois", 1, 1);
    const tres = await room("Sala Três", 1, 2);
    const um = await room("Sala Um", 2, 3, { sharedOnlyWithinParty: true });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.orgId, name: "Sessão", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, requirements: [{ role: "Sala", kind: "room" }],
      splitParty: true, sortOrder: 0, active: true, createdAt: NOW, updatedAt: NOW,
    });
    return { um, dois, tres, serviceId };
  });
  return { ...s, ...ids };
}
type Seed = Awaited<ReturnType<typeof seed>>;
const run = async (s: Seed, itens: Item[], dryRun?: boolean) => {
  const out = await t.action(internal.opsSchedImport.internalImportAgenda, { organizationId: s.orgId, serviceId: s.serviceId, operator: "teste", itens, ...(dryRun === undefined ? {} : { dryRun }) });
  assertMatchesReturns(out, O.internalImportAgenda);
  return out;
};
const appts = () => t.run((ctx) => ctx.db.query("schedAppointments").collect());
const one = (hora: string, ...nomes: string[]): Item => ({ data: D, hora, nomes });

describe("importação da agenda", () => {
  test("simular (padrão) não grava nada e devolve o mesmo relatório da real", async () => {
    const s = await seed();
    const itens: Item[] = [one("10:00", "Ana"), one("10:00", "Davi"), one("10:00", "Lia", "Rui"), one("10:00", "Bia"), { data: D, hora: "12:00", nomes: [], bloqueio: true, observacao: "Fechado" }];
    const before = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).length);
    const sim = await run(s, itens);
    expect(sim).toMatchObject({ dryRun: true, criados: 4, bloqueiosCriados: 1, conflitos: [{ data: D, hora: "10:00", nomes: ["Bia"] }] });
    expect(await appts()).toEqual([]);
    const left = await t.run(async (ctx) => [(await ctx.db.query("schedAllocations").collect()).length, (await ctx.db.query("schedExceptions").collect()).length, (await ctx.db.query("auditLogs").collect()).length]);
    expect(left).toEqual([0, 0, before]);
    const real = await run(s, itens, false);
    expect(real).toEqual({ ...sim, dryRun: false });
    expect(await appts()).toHaveLength(4);
  });

  test("grupo fica junto na sala dupla mesmo listado por último; ninguém é avisado", async () => {
    const s = await seed();
    await run(s, [one("10:00", "Ana"), one("10:00", "Davi"), { ...one("10:00", "Lia", "Rui"), sinalPago: 140, observacao: "relaxante" }], false);
    const rows = await appts();
    const roomOf = (n: string) => rows.find((r) => r.guestName === n)!.resources[0].resourceId;
    expect([roomOf("Lia"), roomOf("Rui")]).toEqual([s.um, s.um]);
    expect(new Set([roomOf("Ana"), roomOf("Davi")])).toEqual(new Set([s.dois, s.tres]));
    expect(rows.find((r) => r.guestName === "Lia")).toMatchObject({ origin: "import", status: "scheduled", notes: "relaxante", depositPaid: { cents: 14000 } });
    const quiet = await t.run(async (ctx) => [(await ctx.db.query("notifications").collect()).length, (await ctx.db.query("messages").collect()).length, (await ctx.db.query("schedCustomerNotices").collect()).length]);
    expect(quiet).toEqual([0, 0, 0]);
  });

  test("rodar de novo não duplica; corrigir cria só o que falta e lista o que saiu", async () => {
    const s = await seed();
    const itens = [one("10:00", "Ana"), one("10:00", "Ana"), one("11:00", "Davi", "Lia")];
    expect((await run(s, itens, false)).criados).toBe(4);
    expect(await run(s, itens, false)).toMatchObject({ criados: 0, jaImportados: 3, foraDaLista: [] });
    const fixed = await run(s, [one("10:00", "Ana"), one("10:00", "Ana Prado"), one("11:00", "Lia", "Davi")], false);
    expect(fixed).toMatchObject({ criados: 1, jaImportados: 2, foraDaLista: [{ data: D, hora: "10:00", nomes: ["Ana"] }] });
    expect(await appts()).toHaveLength(5);
  });

  test("o que a equipe cancelou ou remarcou depois não volta", async () => {
    const s = await seed();
    await run(s, [one("10:00", "Ana"), one("11:00", "Davi")], false);
    const [a, b] = await appts();
    const w = t.withIdentity(identityOf(s.admin));
    await w.mutation(api.schedulingMutations.cancelAppointment, { organizationId: s.orgId, appointmentId: a._id });
    await w.mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId: b._id, startTime: at(15) });
    expect(await run(s, [one("10:00", "Ana"), one("11:00", "Davi")], false)).toMatchObject({ criados: 0, jaImportados: 2 });
  });

  test("fora do expediente: três sozinhos cabem em três salas, o quarto é conflito", async () => {
    const s = await seed();
    const out = await run(s, ["Ana", "Davi", "Lia", "Rui"].map((n) => one("19:00", n)), false);
    expect(out).toMatchObject({ criados: 3, conflitos: [{ nomes: ["Rui"] }] });
    expect(new Set((await appts()).map((a) => a.resources[0].resourceId))).toEqual(new Set([s.um, s.dois, s.tres]));
    expect(out.avisos.every((a) => a.motivo?.includes("OUTSIDE_HOURS"))).toBe(true);
  });

  test("liga ao contato só pelo nome completo de um contato só; o resto sai para conferir", async () => {
    const s = await seed();
    const mk = (firstName: string, lastName: string) => t.run((ctx) => ctx.db.insert("contacts", { organizationId: s.orgId, firstName, lastName, tags: [], searchText: `${firstName} ${lastName}`, createdAt: NOW, updatedAt: NOW }));
    const lia = await mk("Lia", "Rocha");
    await mk("Ana", "Prado");
    await mk("Ana", "Prado");
    const out = await run(s, [one("10:00", "Lia Rocha", "Ana Prado"), one("11:00", "Ana Prado"), one("14:00", "Lia")], false);
    expect(out.semContato.map((x) => [x.hora, ...x.nomes])).toEqual([["11:00", "Ana Prado"], ["14:00", "Lia"]]);
    expect((await appts()).filter((a) => a.contactId).map((a) => [a.guestName, a.contactId])).toEqual([["Lia Rocha", lia]]);
  });

  test("já marcado por outro caminho com o mesmo nome não duplica", async () => {
    const s = await seed();
    await t.withIdentity(identityOf(s.admin)).mutation(api.schedulingMutations.bookAppointment, { organizationId: s.orgId, serviceId: s.serviceId, startTime: at(10), guestName: "Lia Rocha" });
    expect(await run(s, [one("10:00", "lia rocha")], false)).toMatchObject({ criados: 0, jaNaAgenda: [{ nomes: ["lia rocha"] }] });
  });

  test("bloqueio: idempotente, e não mexe em quem já está marcado", async () => {
    const s = await seed();
    const fechado = (hora: string): Item => ({ data: D, hora, nomes: [], bloqueio: true });
    expect((await run(s, [fechado("12:00")], false)).bloqueiosCriados).toBe(1);
    expect(await run(s, [fechado("12:00")], false)).toMatchObject({ bloqueiosCriados: 0, jaImportados: 1 });
    // Trecho longo vira UM bloqueio; o que ele já cobre não se repete.
    expect((await run(s, [{ ...fechado("16:00"), ate: "18:45" }, fechado("17:00")], false))).toMatchObject({ bloqueiosCriados: 1, jaImportados: 1 });
    expect((await run(s, [{ ...fechado("16:00"), ate: "15:00" }], false)).conflitos).toHaveLength(1);
    await run(s, [one("15:00", "Ana")], false);
    const out = await run(s, [fechado("15:00")], false);
    expect(out).toMatchObject({ bloqueiosCriados: 0, conflitos: [{ hora: "15:00" }] });
    expect((await appts())[0].status).toBe("scheduled");
  });

  test("sala fechada ou com folga apertada: usa a outra livre, sem aviso", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.insert("schedExceptions", { organizationId: s.orgId, resourceId: s.dois, localDate: D, mode: "closed", source: "manual", createdAt: NOW }));
    const out = await run(s, [one("10:00", "Ana"), one("19:00", "Davi")], false);
    const rows = await appts();
    expect(rows.map((r) => r.resources[0].resourceId)).toEqual([s.tres, s.tres]);
    expect(out.avisos).toEqual([{ data: D, hora: "19:00", nomes: ["Davi"], motivo: "OUTSIDE_HOURS" }]);
    await t.run((ctx) => ctx.db.patch(s.serviceId, { bufferAfterMin: 15 }));
    const next = await run(s, [one("14:00", "Lia"), one("15:00", "Rui")], false);
    expect(next.avisos).toEqual([]);
  });

  test("bloqueio que a equipe reabriu não volta; o que mudou na lista aparece; até 24:00 vale", async () => {
    const s = await seed();
    const fechado = (hora: string, ate: string): Item => ({ data: D, hora, nomes: [], bloqueio: true, ate });
    await run(s, [fechado("12:00", "13:00"), fechado("20:00", "24:00")], false);
    await t.withIdentity(identityOf(s.admin)).mutation(api.schedulingExceptions.removeResourceClosure, { organizationId: s.orgId, resourceKind: "room", fromLocalDate: D, kind: "block" });
    expect(await run(s, [fechado("12:00", "13:00"), fechado("20:00", "24:00")], false)).toMatchObject({ bloqueiosCriados: 0, jaImportados: 2, foraDaLista: [] });
    await run(s, [fechado("16:00", "18:00")], false);
    expect(await run(s, [fechado("16:00", "17:00")], false)).toMatchObject({ foraDaLista: [{ hora: "16:00", motivo: "Bloqueio até 18:00" }] });
  });

  test("sinal ou observação corrigidos depois: relata, não sobrescreve; dia que saiu da lista também é conferido", async () => {
    const s = await seed();
    await run(s, [{ ...one("10:00", "Ana"), sinalPago: 70 }], false);
    const out = await run(s, [{ ...one("10:00", "Ana"), sinalPago: 100, observacao: "relaxante" }], false);
    expect(out).toMatchObject({ jaImportados: 1, divergentes: [{ nomes: ["Ana"], motivo: expect.stringMatching(/^sinal e observação/) }] });
    expect((await appts())[0].depositPaid?.cents).toBe(7000);
    const gone = await t.action(internal.opsSchedImport.internalImportAgenda, { organizationId: s.orgId, serviceId: s.serviceId, operator: "x", itens: [{ ...one("10:00", "Davi"), data: "2026-06-17" }], dias: [D] });
    expect(gone.foraDaLista).toEqual([{ data: D, hora: "10:00", nomes: ["Ana"] }]);
  });

  test("linhas iguais: sinal inválido na primeira não troca a chave da segunda", async () => {
    const s = await seed();
    await run(s, [{ ...one("10:00", "Ana"), sinalPago: -1 }, { ...one("10:00", "Ana"), sinalPago: 50 }], false);
    const out = await run(s, [{ ...one("10:00", "Ana"), sinalPago: 70 }, { ...one("10:00", "Ana"), sinalPago: 50 }], false);
    expect(out).toMatchObject({ criados: 1, jaImportados: 1, divergentes: [] });
    expect((await appts()).map((a) => a.depositPaid?.cents).sort()).toEqual([5000, 7000]);
  });

  test("grupo em serviço que não divide: fica junto dentro e fora do horário; separado, avisa", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.serviceId, { splitParty: undefined }));
    const out = await run(s, [one("10:00", "Ana", "Davi"), one("19:00", "Lia", "Rui"), one("14:00", "Bia", "Gil"), one("14:00", "Eva", "Ivo")], false);
    const rows = await appts();
    const rooms = (...n: string[]) => new Set(rows.filter((r) => n.includes(r.guestName!)).map((r) => r.resources[0].resourceId));
    expect([rooms("Ana", "Davi"), rooms("Lia", "Rui")]).toEqual([new Set([s.um]), new Set([s.um])]);
    expect(out.conflitos).toEqual([]);
    expect(out.avisos.filter((a) => a.motivo?.includes("salas diferentes"))).toHaveLength(1);
  });

  test("pedido vencido com o mesmo nome não conta como já marcado", async () => {
    const s = await seed();
    const { appointmentIds: [id] } = await t.withIdentity(identityOf(s.admin)).mutation(api.schedulingMutations.bookAppointment, { organizationId: s.orgId, serviceId: s.serviceId, startTime: at(10), guestName: "Ana" });
    await t.run(async (ctx) => {
      await ctx.db.patch(id, { status: "pending_approval", needsAttention: { code: "proposal_expired", at: NOW } });
      for (const a of await ctx.db.query("schedAllocations").collect()) await ctx.db.delete(a._id);
    });
    expect(await run(s, [one("10:00", "Ana")], false)).toMatchObject({ criados: 1, jaNaAgenda: [] });
  });

  test("passado, hora e nome inválidos ficam de fora; um dia com erro não derruba os outros", async () => {
    const s = await seed();
    const out = await run(s, [
      { data: "2026-06-15", hora: "10:00", nomes: ["Ana"] }, one("25:00", "Davi"), one("10:00"), one("10:00", " "), { ...one("11:00", "Rui"), sinalPago: -1 },
      one("9:00", "Lia"), { data: "16/06", hora: "10:00", nomes: ["Bia"] },
    ], false);
    expect(out).toMatchObject({ criados: 1, passados: [{ nomes: ["Ana"] }], diasComErro: [{ data: "16/06" }] });
    expect(out.conflitos).toHaveLength(4);
  });

  test("módulo desligado, serviço de outra org e operador vazio são recusados", async () => {
    const s = await seed();
    const args = { organizationId: s.orgId, serviceId: s.serviceId, operator: "x", itens: [one("10:00", "Ana")], dryRun: false };
    await expect(t.action(internal.opsSchedImport.internalImportAgenda, { ...args, operator: " " })).rejects.toThrow(/operator/);
    const other = await t.action(internal.opsSchedImport.internalImportAgenda, { ...args, organizationId: s.otherOrgId });
    expect(other.diasComErro[0].motivo).toMatch(/Serviço não encontrado/);
    await t.run((ctx) => ctx.db.patch(s.orgId, { settings: { timezone: "America/Sao_Paulo", currency: "BRL" } }));
    expect((await run(s, args.itens)).diasComErro[0].motivo).toMatch(/Módulo não habilitado/);
    expect(await appts()).toEqual([]);
  });

  test("a chave gravada não guarda o nome; a auditoria da operação também não", async () => {
    const s = await seed();
    await run(s, [one("10:00", "Lia Rocha")], false);
    const [a] = await appts();
    expect(a.idempotencyKey).toMatch(/^import:2026-06-16:600:[0-9a-f]{24}:0$/);
    const log = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).find((l) => (l.metadata as { op?: string } | undefined)?.op === "internalImportAgenda"));
    expect(log).toMatchObject({ severity: "high" });
    expect(JSON.stringify(log)).not.toMatch(/Lia|Rocha/);
  });

  test("hora", () => {
    expect(["9:00", "09:30", "23:59", "24:00", "9h", "9:60"].map(parseImportTime)).toEqual([540, 570, 1439, null, null, null]);
  });
});
