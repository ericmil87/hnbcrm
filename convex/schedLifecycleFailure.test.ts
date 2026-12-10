/// <reference types="vite/client" />
/**
 * Cascata do contato excluído com o cancelamento LANÇANDO (falha injetada por mock): a subtransação por agendamento
 * isola a falha (a escrita dela é desfeita), o agendamento ativo ganha `needsAttention: contact_deleted_cancel_failed`,
 * a cascata segue (vínculo e dado pessoal zerados) e os outros agendamentos do lote são cancelados normalmente.
 */
import { expect, test, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const failing = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock("./lib/schedBookingOps", async (importOriginal) => {
  const real = await importOriginal<typeof import("./lib/schedBookingOps")>();
  return {
    ...real,
    cancelAppointmentsOfDeletedContactCore: async (...args: Parameters<typeof real.cancelAppointmentsOfDeletedContactCore>) => {
      const [ctx, a] = args;
      if (failing.ids.has(a.appointmentId)) {
        // Escreve ANTES de lançar: a subtransação tem de desfazer esta escrita.
        await ctx.db.patch(a.appointmentId, { status: "cancelled" });
        throw new Error("falha injetada");
      }
      return await real.cancelAppointmentsOfDeletedContactCore(...args);
    },
  };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = new Date("2026-06-12T12:00:00Z").getTime();
const at = (h: number, m = 0, day = 15) => Date.UTC(2026, 5, day, h + 3, m);
const WEEKDAYS = [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMin: 480, endMin: 1080 }));

let t: TestConvex<typeof schema>;
beforeEach(() => {
  failing.ids.clear();
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

test("um cancelamento que lança não derruba o lote: marca a fila, anonimiza e segue com os demais", async () => {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { scheduling: true } }, createdAt: now, updatedAt: now,
    });
    const userId = await ctx.db.insert("users", {});
    await ctx.db.insert("teamMembers", { organizationId, userId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Bia", tags: [], createdAt: now, updatedAt: now });
    const p1 = await ctx.db.insert("schedResources", { organizationId, kind: "person", name: "P1", capacity: 1, weekly: WEEKDAYS, tags: [], sortOrder: 0, active: true, createdAt: now, updatedAt: now });
    const serviceId = await ctx.db.insert("schedServices", {
      organizationId, name: "Consulta", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0, requirements: [{ role: "Profissional", kind: "person", resourceIds: [p1] }],
      sortOrder: 0, active: true, createdAt: now, updatedAt: now,
    });
    return { organizationId, userId, contactId, serviceId };
  });
  const asAdmin = t.withIdentity({ subject: `${s.userId}|s1` });
  const book = async (h: number) =>
    (await asAdmin.mutation(api.schedulingMutations.bookAppointment, { organizationId: s.organizationId, serviceId: s.serviceId, startTime: at(h), contactId: s.contactId, notes: "nota secreta" })).appointmentIds[0];
  const bad = await book(10);
  const good = await book(14);
  failing.ids.add(bad);
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

  await asAdmin.mutation(api.contacts.deleteContact, { contactId: s.contactId });
  await t.mutation(internal.leads.internalCascadeDeleteLeads, { organizationId: s.organizationId, leadIds: [], contactIds: [s.contactId] });

  const get = (id: Id<"schedAppointments">) => t.run((ctx) => ctx.db.get(id));
  const allocs = (id: Id<"schedAppointments">) => t.run((ctx) => ctx.db.query("schedAllocations").withIndex("by_appointment", (q) => q.eq("appointmentId", id)).collect());
  const b = (await get(bad))!;
  expect(b.status).toBe("scheduled"); // a escrita da subtransação que lançou foi desfeita
  expect(b.needsAttention?.code).toBe("contact_deleted_cancel_failed");
  expect(b.contactId).toBeUndefined();
  expect(b.notes).toBeUndefined();
  expect(await allocs(bad)).toHaveLength(1);
  const g = (await get(good))!;
  expect(g.status).toBe("cancelled");
  expect(await allocs(good)).toHaveLength(0);
  const logged = JSON.stringify(errors.mock.calls);
  expect(logged).toContain(bad);
  expect(logged).not.toContain("Bia");
  expect(logged).not.toContain("nota secreta");
  errors.mockRestore();
});
