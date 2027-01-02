/// <reference types="vite/client" />
/**
 * Agenda: sala que só o MESMO grupo divide (`schedResources.sharedOnlyWithinParty`) e grupo que pode ficar em salas
 * diferentes (`schedServices.splitParty`). Três salas: a Um comporta duas pessoas (só do mesmo grupo) e é a última a ser
 * preenchida; Dois e Três comportam uma. Nomes fictícios.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import * as S from "./scheduling";
import * as M from "./schedulingMutations";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { type AgendaSeed, identityOf, seedAgenda } from "./lib/schedTestSeed.test-helper";
import { AI_NOW, type AiSeed, customerSpoke, seedAiAgenda } from "./lib/schedAiTestSeed.test-helper";
import { bookAppointmentCore } from "./lib/schedBookingOps";
import { detectUnbackedBookingClaim } from "./lib/schedClaimGuard";
import { buildState } from "./lib/schedClaimGuard.corpus.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = new Date("2026-06-12T12:00:00Z").getTime(); // sexta, 09:00 em São Paulo
/** `h:m` em São Paulo no dia `day` de junho/2026 (15 = segunda-feira). */
const at = (h: number, m = 0, day = 15) => Date.UTC(2026, 5, day, h + 3, m);
const DAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 9 * 60, endMin: 18 * 60 }));

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

async function seed(opts: { shared?: boolean; split?: boolean; staff?: number } = {}) {
  const s = await seedAgenda(t);
  const ids = await t.run(async (ctx) => {
    const now = Date.now();
    const room = (name: string, capacity: number, sortOrder: number, extra: Partial<Doc<"schedResources">> = {}) =>
      ctx.db.insert("schedResources", { organizationId: s.orgId, kind: "room", name, capacity, weekly: DAYS, sortOrder, active: true, createdAt: now, updatedAt: now, ...extra });
    const um = await room("Sala Um", 2, 9, opts.shared === false ? {} : { sharedOnlyWithinParty: true });
    const dois = await room("Sala Dois", 1, 1);
    const tres = await room("Sala Tres", 1, 2);
    const people: Id<"schedResources">[] = [];
    for (let i = 0; i < (opts.staff ?? 0); i++) people.push(await room(`Terapeuta ${i + 1}`, 1, 20 + i, { kind: "person" }));
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId: s.orgId, name: "Sessão", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
      requirements: [{ role: "Sala", kind: "room" }, ...(people.length ? [{ role: "Terapeuta", kind: "person" as const }] : [])],
      ...(opts.split === false ? {} : { splitParty: true }), sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    return { um, dois, tres, people, serviceId };
  });
  return { ...s, ...ids };
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (s: AgendaSeed) => t.withIdentity(identityOf(s.admin));

async function contact(s: Seed, firstName: string) {
  return await t.run((ctx) => ctx.db.insert("contacts", { organizationId: s.orgId, firstName, tags: [], createdAt: NOW, updatedAt: NOW }));
}
let seq = 0;
type Extra = { resourceIds?: Id<"schedResources">[]; allowResourceFallback?: boolean; force?: string[]; idempotencyKey?: string; requireTogether?: boolean; contactId?: Id<"contacts">; guests?: string[] };
/** Marca um grupo de `size` pessoas (1 = pessoa sozinha) e devolve os ids. */
async function book(s: Seed, startTime: number, size = 1, { contactId, guests, ...extra }: Extra = {}) {
  const n = ++seq;
  const r = await as(s).mutation(api.schedulingMutations.bookAppointment, {
    organizationId: s.orgId, serviceId: s.serviceId, startTime, contactId: contactId ?? (await contact(s, `Cliente ${n}`)),
    ...(size > 1 ? { companions: Array.from({ length: size - 1 }, (_, i) => ({ guestName: guests?.[i] ?? `Convidado ${n}.${i + 1}` })) } : {}),
    ...extra,
  });
  return r.appointmentIds;
}
const name = (s: Seed, id: string) => (id === s.um ? "um" : id === s.dois ? "dois" : id === s.tres ? "tres" : "terapeuta");
async function roomsOf(s: Seed, ids: Id<"schedAppointments">[]) {
  return await t.run(async (ctx) => {
    const out: string[] = [];
    for (const id of ids) out.push(...(await ctx.db.get(id))!.resources.map((r) => name(s, r.resourceId)).filter((n) => n !== "terapeuta"));
    return out;
  });
}
const allocations = () => t.run((ctx) => ctx.db.query("schedAllocations").collect());
const find = (s: Seed, partySize: number, day = "2026-06-15", extra: { rescheduleAppointmentId?: Id<"schedAppointments"> } = {}) =>
  as(s).query(api.scheduling.findSlots, { organizationId: s.orgId, serviceId: s.serviceId, fromLocalDate: day, toLocalDate: day, partySize, limit: 48, now: NOW, ...extra });
const at10 = async (s: Seed, partySize: number) => (await find(s, partySize)).slots.find((x) => x.startTime === at(10));

describe("sala que só o mesmo grupo divide", () => {
  test("sozinhos enchem Dois e Três e só então a Um; o quarto não entra, nem com a equipe forçando", async () => {
    const s = await seed();
    const rooms: string[] = [];
    for (let i = 0; i < 3; i++) rooms.push(...(await roomsOf(s, await book(s, at(10)))));
    expect(rooms).toEqual(["dois", "tres", "um"]);
    expect(await at10(s, 1)).toBeUndefined();
    await expect(book(s, at(10))).rejects.toThrow();
    await expect(book(s, at(10), 1, { resourceIds: [s.um], allowResourceFallback: false, force: ["CAPACITY_EXCEEDED", "OUTSIDE_HOURS", "RESOURCE_CLOSED"] })).rejects.toThrow();
    expect(await allocations()).toHaveLength(3);
  });

  test("casal divide a Um; quem não é do grupo não divide com ele nem com quem está sozinho", async () => {
    const s = await seed();
    const couple = await book(s, at(10), 2);
    expect(await roomsOf(s, couple)).toEqual(["um", "um"]);
    const keys = new Set((await allocations()).map((a) => a.partyKey));
    expect(keys.size).toBe(1);
    expect([...keys][0]).toBeTruthy();
    // sozinho na Um: a outra vaga não é de ninguém
    const alone = await book(s, at(14), 1, { resourceIds: [s.um], allowResourceFallback: false });
    expect(await roomsOf(s, alone)).toEqual(["um"]);
    await expect(book(s, at(14), 1, { resourceIds: [s.um], allowResourceFallback: false })).rejects.toThrow();
    // encostado no horário não é ao mesmo tempo
    expect(await roomsOf(s, await book(s, at(15), 1, { resourceIds: [s.um], allowResourceFallback: false }))).toEqual(["um"]);
  });

  test("sem a opção, dois clientes dividem a Um como sempre", async () => {
    const s = await seed({ shared: false, split: false });
    const pin = { resourceIds: [s.um], allowResourceFallback: false };
    await book(s, at(10), 1, pin);
    await book(s, at(10), 1, pin);
    await expect(book(s, at(10), 1, pin)).rejects.toThrow();
  });

  test("dois grupos só com nomes, no mesmo horário, são grupos diferentes", async () => {
    const s = await seed({ split: false });
    const party = () => t.mutation(internal.schedulingMutations.internalBookParty, {
      organizationId: s.orgId, serviceId: s.serviceId, startTime: at(10), companions: [{ guestName: "Lia" }],
      actor: { type: "human", memberId: s.admin.memberId, via: "app" }, origin: "staff",
    });
    expect((await party()).ok).toBe(true);
    // Um ocupada pelo primeiro grupo: o segundo não entra nela, nem em parte
    await party();
    const inUm = (await allocations()).filter((x) => x.resourceId === s.um);
    expect(new Set(inUm.map((x) => x.partyKey)).size).toBe(1);
  });

  test("trocar de sala, remarcar, cancelar e voltar respeitam o grupo", async () => {
    const s = await seed();
    const [a, b] = await book(s, at(10), 2);
    const [solo] = await book(s, at(10));
    const reassign = (appointmentId: Id<"schedAppointments">, room: Id<"schedResources">) =>
      as(s).mutation(api.schedulingMutations.reassignResources, { organizationId: s.orgId, appointmentId, resourceIds: [room] });
    // par sai para a Três e volta para junto do outro; o sozinho não entra
    await reassign(b, s.tres);
    await expect(reassign(solo, s.um)).rejects.toThrow();
    await reassign(b, s.um);
    expect(await roomsOf(s, [a, b])).toEqual(["um", "um"]);
    // a busca para remarcar o par enxerga a vaga ao lado do outro; a de um estranho não
    await book(s, at(10)); // Três
    expect((await find(s, 1, "2026-06-15", { rescheduleAppointmentId: b })).slots.some((x) => x.startTime === at(10) && x.resourceIds[0] === s.um)).toBe(true);
    expect((await find(s, 1)).slots.some((x) => x.startTime === at(10))).toBe(false);
    // remarca um do casal para 11h e de volta para 10h, junto do par
    const move = (appointmentId: Id<"schedAppointments">, startTime: number) =>
      as(s).mutation(api.schedulingMutations.rescheduleAppointment, { organizationId: s.orgId, appointmentId, startTime, resourceIds: [s.um], allowResourceFallback: false });
    const moved = await move(b, at(11));
    const back = await move(moved.appointmentId, at(10));
    expect(await roomsOf(s, [back.appointmentId])).toEqual(["um"]);
    expect((await allocations()).filter((x) => x.resourceId === s.um).map((x) => x.partyKey)).toEqual([expect.any(String), expect.any(String)]);
    await expect(move(solo, at(10))).rejects.toThrow();
  });

  test("fechar uma sala não empurra o cliente dela para dentro da sala do casal", async () => {
    const s = await seed();
    await book(s, at(10), 2);
    const [solo] = await book(s, at(10)); // Dois
    await book(s, at(10)); // Três
    await as(s).mutation(api.schedulingExceptions.setResourceClosure, {
      organizationId: s.orgId, resourceId: s.dois, fromLocalDate: "2026-06-15", reasonCode: "maintenance", acceptAffected: true,
    } as never);
    expect(await roomsOf(s, [solo])).toEqual(["dois"]);
    expect((await allocations()).filter((x) => x.resourceId === s.um)).toHaveLength(2);
    expect(await t.run((ctx) => ctx.db.query("schedConflicts").collect())).toHaveLength(1);
  });

  test("a grade do dia avisa a tela, e só quando a opção está ligada", async () => {
    const s = await seed();
    const day = await as(s).query(api.scheduling.listAgendaDay, { organizationId: s.orgId, localDate: "2026-06-15" });
    assertMatchesReturns(day, S.listAgendaDay);
    expect(day.resources.filter((r) => r.sharedOnlyWithinParty).map((r) => r._id)).toEqual([s.um]);
    expect("sharedOnlyWithinParty" in day.resources.find((r) => r._id === s.dois)!).toBe(false);
  });
});

describe("grupo que pode ficar em salas diferentes", () => {
  test("juntos sempre que couber; com a Um ocupada, Dois e Três; a busca diz qual é", async () => {
    const s = await seed();
    const free = await find(s, 2);
    assertMatchesReturns(free, S.findSlots);
    expect((await at10(s, 2))!.partyPlacement).toBe("together");
    await book(s, at(10), 1, { resourceIds: [s.um], allowResourceFallback: false });
    const slot = (await at10(s, 2))!;
    expect(slot.partyPlacement).toBe("split");
    expect(slot.resourceNames).toEqual(["Sala Dois", "Sala Tres"]);
    // a tela manda o plano do horário e fixa a sala
    expect(await roomsOf(s, await book(s, at(10), 2, { resourceIds: slot.resourceIds, allowResourceFallback: false }))).toEqual(["dois", "tres"]);
  });

  test("com a opção desligada: a busca só oferece juntos", async () => {
    const s = await seed({ split: false });
    expect(await at10(s, 2)).toBeDefined();
    expect("partyPlacement" in (await at10(s, 2))!).toBe(false);
    await book(s, at(10), 1, { resourceIds: [s.um], allowResourceFallback: false });
    expect(await at10(s, 2)).toBeUndefined();
    expect(await at10(s, 4)).toBeUndefined();
  });

  test("quatro pessoas ocupam as três salas; cinco não existe; e ninguém mais entra", async () => {
    const s = await seed();
    expect((await at10(s, 4))!.partyPlacement).toBe("split");
    expect((await roomsOf(s, await book(s, at(10), 4))).sort()).toEqual(["dois", "tres", "um", "um"]);
    expect(await at10(s, 1)).toBeUndefined();
    await expect(book(s, at(10))).rejects.toThrow();
  });

  test("o que era 'juntos' e lotou é recusado, sem separar o grupo nem deixar metade marcada", async () => {
    const s = await seed();
    const slot = (await at10(s, 2))!;
    await book(s, at(10), 1, { resourceIds: [s.um], allowResourceFallback: false });
    await expect(book(s, at(10), 2, { resourceIds: slot.resourceIds, requireTogether: true })).rejects.toThrow();
    expect(await allocations()).toHaveLength(1);
    expect(await roomsOf(s, await book(s, at(10), 2))).toEqual(["dois", "tres"]);
  });

  test("profissional fixado: o casal continua junto e a pessoa principal fica com ele", async () => {
    const s = await seed({ staff: 3 });
    const pro = s.people[2];
    const ids = await book(s, at(10), 2, { resourceIds: [pro], allowResourceFallback: false });
    expect(await roomsOf(s, ids)).toEqual(["um", "um"]);
    const main = await t.run((ctx) => ctx.db.get(ids[0]));
    expect(main!.resources.map((r) => r.resourceId)).toContain(pro);
    // um profissional por pessoa: com um só livre, não há horário para dois
    await book(s, at(10));
    expect(await at10(s, 2)).toBeUndefined();
  });

  test("fora do expediente a equipe força e o casal continua junto; repetir o pedido não duplica", async () => {
    const s = await seed();
    const extra = { force: ["OUTSIDE_HOURS", "RESOURCE_CLOSED"], idempotencyKey: "pedido-1", contactId: await contact(s, "Ana"), guests: ["Davi"] };
    await expect(book(s, at(19), 2)).rejects.toThrow();
    const ids = await book(s, at(19), 2, extra);
    expect(await roomsOf(s, ids)).toEqual(["um", "um"]);
    expect((await book(s, at(19), 2, extra)).sort()).toEqual([...ids].sort());
    expect(await allocations()).toHaveLength(2);
  });
});

describe("o que a busca mostrou é o que fica marcado", () => {
  const patchService = (s: Seed, patch: Partial<Doc<"schedServices">>) => t.run((ctx) => ctx.db.patch(s.serviceId, patch));
  const addRoom = (s: Seed, label: string, extra: Partial<Doc<"schedResources">> = {}) =>
    t.run((ctx) => ctx.db.insert("schedResources", { organizationId: s.orgId, kind: "room", name: label, capacity: 1, weekly: DAYS, sortOrder: 5, active: true, createdAt: NOW, updatedAt: NOW, ...extra }));

  test("prometeu juntos com a sala fixada e ela perdeu uma vaga: recusa, mesmo com outra sala dupla livre", async () => {
    const s = await seed({ shared: false });
    await addRoom(s, "Sala Quatro", { capacity: 2, sortOrder: 20 });
    const slot = (await at10(s, 2))!;
    expect(slot.partyPlacement).toBe("together");
    const pin = { resourceIds: slot.resourceIds, allowResourceFallback: false };
    await book(s, at(10), 1, { resourceIds: slot.resourceIds, allowResourceFallback: false });
    await expect(book(s, at(10), 2, { ...pin, requireTogether: true })).rejects.toThrow();
    expect(await allocations()).toHaveLength(1);
  });

  test("prometeu juntos e a divisão foi desligada no meio: recusa em vez de separar", async () => {
    const s = await seed();
    await book(s, at(10), 1, { resourceIds: [s.um], allowResourceFallback: false });
    await patchService(s, { splitParty: undefined });
    await expect(book(s, at(10), 2, { requireTogether: true })).rejects.toThrow();
    expect(await allocations()).toHaveLength(1);
  });

  test("macas diferentes na mesma sala é junto; sem sala no serviço, a busca não fala de sala", async () => {
    const s = await seed();
    await addRoom(s, "Maca A", { kind: "equipment" });
    await addRoom(s, "Maca B", { kind: "equipment" });
    await patchService(s, { requirements: [{ role: "Sala", kind: "room" }, { role: "Maca", kind: "equipment" }] });
    const slot = (await at10(s, 2))!;
    expect(slot.partyPlacement).toBe("together");
    const ids = await book(s, at(10), 2, { requireTogether: true });
    const rows = await t.run((ctx) => Promise.all(ids.map((id) => ctx.db.get(id))));
    expect(new Set(rows.map((r) => r!.resources.find((x) => x.role === "Sala")!.resourceId))).toEqual(new Set([s.um]));
    await patchService(s, { requirements: [{ role: "Maca", kind: "equipment" }] });
    const only = (await find(s, 2)).slots.find((x) => x.startTime === at(14))!;
    expect(only).toBeDefined();
    expect("partyPlacement" in only).toBe(false);
  });

  test("com muitas salas, o horário dividido da busca é marcável", async () => {
    const s = await seed();
    const extra: Id<"schedResources">[] = [];
    for (let i = 0; i < 12; i++) extra.push(await addRoom(s, `Sala X${i}`, { sortOrder: 30 + i }));
    // enche tudo menos as duas últimas
    for (const id of [s.um, s.dois, s.tres, ...extra.slice(0, 10)]) await book(s, at(10), 1, { resourceIds: [id], allowResourceFallback: false });
    const slot = (await at10(s, 2))!;
    expect(slot.partyPlacement).toBe("split");
    const ids = await book(s, at(10), 2, { resourceIds: slot.resourceIds, allowResourceFallback: false });
    const rows = await t.run((ctx) => Promise.all(ids.map((id) => ctx.db.get(id))));
    expect(rows.map((r) => r!.resources[0].resourceId)).toEqual(extra.slice(10));
  });

  test("folga do serviço: fica nas salas que a busca ofereceu, sem aviso", async () => {
    const s = await seed();
    await patchService(s, { bufferAfterMin: 15 });
    await t.run((ctx) => ctx.db.patch(s.um, { sortOrder: 0 }));
    await book(s, at(9), 1, { resourceIds: [s.um], allowResourceFallback: false });
    const slot = (await at10(s, 2))!;
    expect(slot.partyPlacement).toBe("split");
    expect(await roomsOf(s, await book(s, at(10), 2, { resourceIds: slot.resourceIds, allowResourceFallback: false }))).toEqual(["dois", "tres"]);
  });

  test("repetir o pedido com o profissional fixado devolve o mesmo grupo", async () => {
    const s = await seed({ staff: 3 });
    const extra = { resourceIds: [s.people[2]], allowResourceFallback: false, idempotencyKey: "pedido-2", contactId: await contact(s, "Ana"), guests: ["Davi"] };
    const ids = await book(s, at(10), 2, extra);
    expect((await book(s, at(10), 2, extra)).sort()).toEqual([...ids].sort());
    await expect(book(s, at(10), 2, { ...extra, resourceIds: [s.people[0]] })).rejects.toThrow();
  });
});

describe("recusa de grupo: as alternativas servem para o grupo inteiro", () => {
  type Alt = { startTime: number; resourceIds: Id<"schedResources">[]; resourceNames: string[]; partyPlacement?: "together" | "split" };
  const patchService = (s: Seed, patch: Partial<Doc<"schedServices">>) => t.run((ctx) => ctx.db.patch(s.serviceId, patch));
  /** Serviço só na Um (duas vagas). */
  const onlyUm = (s: Seed) => patchService(s, { requirements: [{ role: "Sala", kind: "room", resourceIds: [s.um] }] });
  const addRoom = (s: Seed, label: string, extra: Partial<Doc<"schedResources">> = {}) =>
    t.run((ctx) => ctx.db.insert("schedResources", { organizationId: s.orgId, kind: "room", name: label, capacity: 1, weekly: DAYS, sortOrder: 5, active: true, createdAt: NOW, updatedAt: NOW, ...extra }));
  /** Tenta marcar, exige a recusa e devolve as alternativas; nada do grupo pode ficar na agenda. */
  async function refused(s: Seed, startTime: number, size: number, extra: Extra = {}): Promise<Alt[]> {
    const before = (await allocations()).length;
    const error = await book(s, startTime, size, extra).then(() => null, (e: { data: unknown }) => e);
    expect(error).not.toBeNull();
    const data = (typeof error!.data === "string" ? JSON.parse(error!.data) : error!.data) as { code: string; alternatives: Alt[] };
    expect(data.code).toBe("sched_rules");
    expect(await allocations()).toHaveLength(before);
    return data.alternatives;
  }
  const starts = (alts: Alt[]) => alts.map((x) => x.startTime);
  /** Aceita a alternativa como a tela: o plano dela, fixado. */
  const acceptAlt = (s: Seed, a: Alt, size: number) =>
    book(s, a.startTime, size, { resourceIds: a.resourceIds, allowResourceFallback: false, ...(a.partyPlacement === "together" ? { requireTogether: true } : {}) });

  test("com uma vaga só em 10h e 11h, o casal recebe só horário com duas; quem vem só recebe como antes", async () => {
    const s = await seed({ shared: false, split: false });
    await onlyUm(s);
    await book(s, at(10));
    await book(s, at(11));
    const alts = await refused(s, at(10), 2);
    expect(starts(alts)).toEqual([at(9), at(12), at(12, 30)]);
    for (const a of alts) {
      const ids = await acceptAlt(s, a, 2);
      expect(await roomsOf(s, ids)).toEqual(["um", "um"]);
      await as(s).mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: ids });
    }
    // uma pessoa: horário com uma vaga continua valendo
    await book(s, at(10));
    expect(starts(await refused(s, at(10), 1))).toEqual([at(9), at(11), at(11, 30)]);
  });

  test("a pessoa marcada e desfeita na tentativa não esconde horário vizinho", async () => {
    const s = await seed({ shared: false, split: false });
    await onlyUm(s);
    await book(s, at(10));
    // 11h encosta no outro cliente e cruza com a tentativa das 10h30
    expect(starts(await refused(s, at(10, 30), 2))).toEqual([at(9), at(11), at(11, 30)]);
  });

  test("sala só do mesmo grupo: horário com um estranho dentro não é sugerido", async () => {
    const s = await seed({ split: false });
    await onlyUm(s);
    await book(s, at(10));
    await book(s, at(14));
    for (const hour of [10, 14]) {
      const alts = await refused(s, at(hour), 2);
      expect(alts).toHaveLength(3);
      for (const a of alts) for (const busy of [10, 14]) expect(Math.abs(a.startTime - at(busy))).toBeGreaterThanOrEqual(60 * 60_000);
      const ids = await acceptAlt(s, alts[1], 2);
      expect(await roomsOf(s, ids)).toEqual(["um", "um"]);
      await as(s).mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: ids });
    }
  });

  test("nenhum horário comporta todos: lista vazia", async () => {
    const s = await seed({ shared: false, split: false });
    await onlyUm(s);
    for (let h = 9; h < 18; h++) await book(s, at(h));
    expect(await refused(s, at(10), 2)).toEqual([]);
    expect(await refused(s, at(10), 3)).toEqual([]);
  });

  test("serviço que divide: diz se é junto ou separado e fica marcado assim; quem exigiu juntos não recebe separado", async () => {
    const s = await seed();
    const pin = (id: Id<"schedResources">) => ({ resourceIds: [id], allowResourceFallback: false });
    // 10h: só a Três livre. 11h: a Um com alguém, Dois e Três livres.
    await book(s, at(10), 1, pin(s.um));
    await book(s, at(10), 1, pin(s.dois));
    await book(s, at(11), 1, pin(s.um));
    const alts = await refused(s, at(10), 2);
    expect(alts.map((a) => [a.startTime, a.partyPlacement])).toEqual([[at(9), "together"], [at(11), "split"], [at(11, 30), "split"]]);
    expect(alts[1].resourceNames).toEqual(["Sala Dois", "Sala Tres"]);
    expect(await roomsOf(s, await acceptAlt(s, alts[1], 2))).toEqual(["dois", "tres"]);
    expect(await roomsOf(s, await acceptAlt(s, alts[0], 2))).toEqual(["um", "um"]);
    const together = await refused(s, at(11), 2, { requireTogether: true });
    expect(together.map((a) => [a.startTime, a.partyPlacement])).toEqual([[at(12), "together"], [at(12, 30), "together"], [at(13), "together"]]);
  });

  test("serviço que não divide, só com salas simples: a porta separa, e a alternativa diz isso", async () => {
    const s = await seed({ split: false });
    await patchService(s, { requirements: [{ role: "Sala", kind: "room", resourceIds: [s.dois, s.tres] }] });
    await book(s, at(10));
    await book(s, at(11));
    const alts = await refused(s, at(10), 2);
    expect(alts.map((a) => [a.startTime, a.partyPlacement])).toEqual([[at(9), "split"], [at(12), "split"], [at(12, 30), "split"]]);
    expect(await roomsOf(s, await acceptAlt(s, alts[1], 2))).toEqual(["dois", "tres"]);
    expect(await refused(s, at(10), 2, { requireTogether: true })).toEqual([]);
  });

  test("um profissional por pessoa: horário com um só livre não é sugerido", async () => {
    const s = await seed({ shared: false, split: false, staff: 2 });
    await book(s, at(10));
    await book(s, at(11));
    const alts = await refused(s, at(10), 2);
    expect(starts(alts)).toEqual([at(9), at(12), at(12, 30)]);
    expect(await acceptAlt(s, alts[1], 2)).toHaveLength(2);
  });

  test("com folga no serviço, a alternativa do grupo entra sem aviso", async () => {
    const s = await seed({ shared: false, split: false });
    await onlyUm(s);
    await patchService(s, { bufferAfterMin: 15 });
    await book(s, at(10));
    const alts = await refused(s, at(10), 2);
    expect(starts(alts)).not.toContain(at(11));
    for (const a of alts) await acceptAlt(s, a, 2).then((ids) => as(s).mutation(api.schedulingMutations.undoBooking, { organizationId: s.orgId, appointmentIds: ids }));
  });

  test("lê todas as salas: a única dupla livre pode ser a última de muitas", async () => {
    const s = await seed({ shared: false });
    for (let i = 0; i < 14; i++) await addRoom(s, `Sala X${i}`, { sortOrder: 5, kind: "room", tags: ["pequena"] });
    await t.run((ctx) => ctx.db.patch(s.um, { sortOrder: 99 }));
    await book(s, at(10), 1, { resourceIds: [s.um], allowResourceFallback: false });
    const alts = await refused(s, at(10), 2, { requireTogether: true });
    expect(alts).toHaveLength(3);
    for (const a of alts) expect(a.resourceIds).toEqual([s.um]);
  });

  test("link público e IA: mesma regra, sem nome de sala e com a antecedência da origem", async () => {
    const s = await seed({ shared: false, split: false });
    await onlyUm(s);
    await book(s, at(10));
    await book(s, at(11));
    const agentMemberId = await t.run((ctx) => ctx.db.insert("teamMembers", { organizationId: s.orgId, name: "Agente", role: "ai", type: "ai", status: "active", createdAt: NOW, updatedAt: NOW }));
    for (const who of [
      { actor: { type: "system" as const, via: "public_link" as const }, origin: "public" as const },
      { actor: { type: "ai" as const, memberId: agentMemberId, conversationId: s.conversationId }, origin: "ai" as const },
    ]) {
      await patchService(s, { publicBookable: true, aiBookable: true });
      const ask = async (startTime: number) =>
        await t.mutation(internal.schedulingMutations.internalBookParty, {
          organizationId: s.orgId, serviceId: s.serviceId, startTime, contactId: await contact(s, "Bia"), companions: [{ guestName: "Davi" }], ...who,
        });
      const no = await ask(at(10));
      expect(no.ok).toBe(false);
      assertMatchesReturns(no, M.internalBookParty);
      expect(starts(no.alternatives)).toEqual([at(9), at(12), at(12, 30)]);
      expect(no.alternatives.every((a) => a.resourceNames.length === 0)).toBe(true);
      const yes = await ask(no.alternatives[1].startTime);
      expect(yes.ok).toBe(true);
      await t.run(async (ctx) => {
        for (const id of yes.appointmentIds) {
          for (const row of await ctx.db.query("schedAllocations").withIndex("by_appointment", (q) => q.eq("appointmentId", id)).collect()) await ctx.db.delete(row._id);
          await ctx.db.delete(id);
        }
      });
    }
  });

  test("prévia com `partySize`: alternativas para o grupo; sem ele, as de uma pessoa", async () => {
    const s = await seed({ shared: false, split: false });
    await onlyUm(s);
    await book(s, at(10));
    await book(s, at(10));
    await book(s, at(11));
    const preview = (partySize?: number) =>
      as(s).mutation(api.schedulingMutations.previewBooking, { organizationId: s.orgId, serviceId: s.serviceId, startTime: at(10), contactId: s.contactId, ...(partySize ? { partySize } : {}) });
    const group = await preview(2);
    assertMatchesReturns(group, M.previewBooking);
    expect(starts(group.alternatives)).toEqual([at(9), at(12), at(12, 30)]);
    expect(starts((await preview()).alternatives)).toEqual([at(9), at(11), at(11, 30)]);
    expect((await preview(1)).alternatives).toEqual((await preview()).alternatives);
    await expect(preview(5)).rejects.toThrow("de 1 a 4");
  });
});

/** Cinco dias de agenda cheia: hora → tamanho de cada grupo. */
const BUSY_DAYS: Array<Record<number, number[]>> = [
  { 10: [1, 1], 11: [1], 15: [1, 2], 16: [2], 17: [1, 1, 1] },
  { 10: [1], 11: [1, 1], 14: [1, 1], 15: [1, 1, 1], 16: [1, 1, 1], 17: [1, 1], 18: [1] },
  { 11: [1, 1], 14: [1], 15: [1, 1], 16: [1, 1], 17: [1], 18: [2], 19: [2] },
  { 9: [1], 10: [1, 2], 11: [2], 14: [3], 15: [3], 16: [1, 1, 1], 17: [1, 2], 18: [1, 1, 1], 19: [1] },
  { 9: [1, 1], 10: [4], 11: [3] },
];
describe("dias cheios", () => {
  test.each(BUSY_DAYS.map((d, i) => [i + 1, d] as const))("dia %i: tudo cabe, ninguém divide sala com estranho", async (i, day) => {
    const s = await seed();
    let people = 0;
    let alone = 0;
    for (const [hour, groups] of Object.entries(day)) {
      for (const size of groups) {
        // Fora do expediente a porta não escolhe sala para quem vem sozinho: a equipe diz qual (como antes).
        const late = Number(hour) >= 18 && size === 1 ? { resourceIds: [[s.dois, s.tres, s.um][alone++ % 3]], allowResourceFallback: false } : {};
        await book(s, at(Number(hour), 0, 14 + i), size, { force: ["OUTSIDE_HOURS", "RESOURCE_CLOSED"], ...late });
        people += size;
      }
    }
    const rows = await allocations();
    expect(rows).toHaveLength(people);
    const inside = new Map<string, typeof rows>();
    for (const r of rows) inside.set(`${r.resourceId}:${r.coreStart}`, [...(inside.get(`${r.resourceId}:${r.coreStart}`) ?? []), r]);
    for (const list of inside.values()) {
      expect(list.length).toBeLessThanOrEqual(list[0].resourceId === s.um ? 2 : 1);
      if (list.length > 1) {
        expect(list[0].partyKey).toBeTruthy();
        expect(new Set(list.map((r) => r.partyKey)).size).toBe(1);
      }
    }
  });
});

describe("configuração", () => {
  test("liga, mantém em edição parcial e desliga; não guarda onde não faz sentido", async () => {
    const s = await seed({ shared: false, split: false });
    const me = as(s);
    const res = () => t.run((ctx) => ctx.db.get(s.um));
    const svc = () => t.run((ctx) => ctx.db.get(s.serviceId));
    const setRes = (id: Id<"schedResources">, resource: Record<string, unknown>) => me.mutation(api.schedulingConfig.upsertResource, { organizationId: s.orgId, resourceId: id, ...resource } as never);
    const setSvc = (service: Record<string, unknown>) => me.mutation(api.schedulingConfig.upsertService, { organizationId: s.orgId, serviceId: s.serviceId, ...service } as never);
    await setRes(s.um, { sharedOnlyWithinParty: true });
    await setRes(s.um, { name: "Sala Grande" });
    expect(await res()).toMatchObject({ name: "Sala Grande", sharedOnlyWithinParty: true, capacity: 2 });
    await setRes(s.um, { sharedOnlyWithinParty: null });
    expect("sharedOnlyWithinParty" in (await res())!).toBe(false);
    // reduzir a 1 e voltar a 2 não perde a opção (senão a sala voltaria a juntar estranhos sem aviso)
    await setRes(s.um, { sharedOnlyWithinParty: true });
    await setRes(s.um, { capacity: 1 });
    await setRes(s.um, { capacity: 2 });
    expect(await res()).toMatchObject({ capacity: 2, sharedOnlyWithinParty: true });
    await setSvc({ splitParty: true });
    await setSvc({ durationMin: 50 });
    expect(await svc()).toMatchObject({ splitParty: true, durationMin: 50 });
    await setSvc({ splitParty: null });
    expect("splitParty" in (await svc())!).toBe(false);
  });
});

describe("IA: a oferta diz se o grupo fica junto", () => {
  /** Sala Dupla (2 pessoas) e Sala Rosa (1): serviço em qualquer sala, com divisão ligada. */
  async function seedAi() {
    vi.setSystemTime(AI_NOW);
    const s = await seedAiAgenda(t);
    await t.run((ctx) => ctx.db.patch(s.services.casal, { requirements: [{ role: "Sala", kind: "room" }], splitParty: true }));
    await t.run((ctx) => ctx.db.patch(s.dupla!, { capacity: 2, sharedOnlyWithinParty: true }));
    return s;
  }
  const call = (s: AiSeed, args: Record<string, unknown>) => ({ organizationId: s.organizationId, conversationId: s.ana.conversationId, agentMemberId: s.agentId, argsJson: JSON.stringify(args) });
  async function offer(s: AiSeed) {
    const out = await t.mutation(internal.schedulingAi.internalFindAvailableTimes, call(s, { service: "Massagem casal", dateRef: "2026-06-15", people: 2 }));
    vi.setSystemTime(Date.now() + 1_000);
    await t.run(async (ctx) => {
      const st = (await ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", s.ana.conversationId)).first())!;
      await ctx.db.patch(st._id, { offers: st.offers.map((o) => ({ ...o, shownAt: Date.now() })) });
    });
    vi.setSystemTime(Date.now() + 60_000);
    await customerSpoke(t, s.ana.conversationId, Date.now());
    const st = await t.run((ctx) => ctx.db.query("schedConversationState").withIndex("by_conversation", (q) => q.eq("conversationId", s.ana.conversationId)).first());
    return { text: out.result.resultado ?? "", offers: st!.offers };
  }
  const accept = (s: AiSeed, code: string) => t.mutation(internal.schedulingAi.internalBookOfferedTime, call(s, { offer: code }));
  /** Uma vaga da sala `room` tomada o dia todo por outro cliente. */
  const occupy = (s: AiSeed, room: Id<"schedResources">, startTime: number) =>
    t.run(async (ctx) => {
      const admin = (await ctx.db.get(s.adminId))!;
      const r = await bookAppointmentCore(ctx, { organizationId: s.organizationId, actor: { type: "human", member: admin, via: "app" }, origin: "staff", serviceId: s.services.casal, startTime, contactId: s.bia.contactId, resourceIds: [room], allowResourceFallback: false, now: Date.now() });
      expect(r.ok).toBe(true);
    });

  test("juntos: a linha diz, o pedido sai junto e o texto repete; nenhum nome de sala", async () => {
    const s = await seedAi();
    const { text, offers } = await offer(s);
    expect(text).toContain("(todos juntos na mesma sala)");
    expect(text).not.toMatch(/Dupla|Rosa/);
    expect(offers.every((o) => o.placement === "together")).toBe(true);
    const out = await accept(s, offers[0].code);
    expect(JSON.stringify(out.result)).toContain("todos juntos na mesma sala");
    const rows = await t.run((ctx) => ctx.db.query("schedAppointments").collect());
    expect(rows.map((r) => r.resources[0].resourceId)).toEqual([s.dupla, s.dupla]);
    expect(rows.every((r) => r.status === "pending_approval")).toBe(true);
  });

  test("prometeu juntos e a sala lotou: não separa em silêncio", async () => {
    const s = await seedAi();
    const { offers } = await offer(s);
    await occupy(s, s.dupla!, offers[0].startTime);
    const out = await accept(s, offers[0].code);
    expect(out.result.status).not.toBe("ok");
    expect(await t.run((ctx) => ctx.db.query("schedAppointments").collect())).toHaveLength(1);
  });

  test("separados: a linha diz e as frases corretas passam pelo guard", async () => {
    const s = await seedAi();
    // terceira sala de uma pessoa, para existir "separados" com a Dupla ocupada
    await t.run(async (ctx) => {
      const { _id, _creationTime, ...rosa } = (await ctx.db.get(s.sala1!))!;
      await ctx.db.insert("schedResources", { ...rosa, name: "Sala Azul", sortOrder: 5 });
    });
    for (let h = 8; h < 18; h++) await occupy(s, s.dupla!, at(h));
    const { text, offers } = await offer(s);
    expect(offers.every((o) => o.placement === "split")).toBe(true);
    expect(text).toContain("(separados, em salas diferentes)");
    const out = await accept(s, offers[0].code);
    expect(JSON.stringify(out.result)).toContain("separados, em salas diferentes");
    const rows = (await t.run((ctx) => ctx.db.query("schedAppointments").collect())).filter((r) => r.origin === "ai");
    expect(new Set(rows.map((r) => r.resources[0].resourceId)).size).toBe(2);
  });

  test("guard: dizer juntos ou separados na oferta e no pedido não trava a resposta; hora inventada continua barrada", () => {
    const offered = buildState({ offered: ["2026-11-26 15:00"] });
    expect(detectUnbackedBookingClaim("Tenho quinta às 15h, com vocês dois juntos na mesma sala. Pode ser?", offered)).toBeNull();
    expect(detectUnbackedBookingClaim("Tenho quinta às 15h, mas em salas diferentes, um em cada sala. Pode ser?", offered)).toBeNull();
    expect(detectUnbackedBookingClaim("Tenho quinta às 17h, com vocês dois juntos na mesma sala.", offered)).not.toBeNull();
    expect(detectUnbackedBookingClaim("Sua sessão está marcada quinta às 15h, todos juntos na mesma sala.", offered)).not.toBeNull();
  });
});
