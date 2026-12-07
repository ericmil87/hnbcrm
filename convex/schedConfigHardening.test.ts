/// <reference types="vite/client" />
/**
 * Agenda v2, endurecimento: (1) fuso inválido recusado na escrita (`updateOrganization`, `completeWizard`);
 * (2) `getConfig` redige motivo/autor do fechamento e preço do serviço para `view_own` (mesma regra de `listAgendaDay`).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { internalListInvalidTimezones } from "./opsAgendaTimezone";
import schema from "./schema";
import * as config from "./schedulingConfig";
import { assertMatchesReturns } from "./lib/assertMatchesValidator.test-helper";
import { type AgendaSeed, identityOf, seedAgenda, type Person } from "./lib/schedTestSeed.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
let s: AgendaSeed;
const as = (p: Person) => t.withIdentity(identityOf(p));
const tzOf = async () => (await t.run((ctx) => ctx.db.get(s.orgId)))!.settings.timezone;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-12T15:00:00Z"));
  t = convexTest(schema, modules);
  s = await seedAgenda(t);
});
afterEach(() => vi.useRealTimers());

describe("fuso inválido na escrita", () => {
  const update = (tz: string) =>
    as(s.admin).mutation(api.organizations.updateOrganization, { organizationId: s.orgId, settings: { timezone: tz, currency: "BRL" } });
  const seedWizard = (timezone: string | undefined) =>
    t.run((ctx) =>
      ctx.db.insert("onboardingProgress", {
        organizationId: s.orgId, teamMemberId: s.admin.memberId, wizardCompleted: false, wizardCurrentStep: 1,
        wizardData: timezone === undefined ? {} : { timezone }, checklistDismissed: false, seenSpotlights: [], celebratedMilestones: [], createdAt: 1, updatedAt: 1,
      })
    );

  const addFutureAppointment = async () => {
    const svc = await as(s.admin).mutation(api.schedulingConfig.upsertService, {
      organizationId: s.orgId, name: "Sessão", durationMin: 60, requirements: [{ role: "Profissional", kind: "person" }],
    } as any);
    const future = Date.now() + 86_400_000;
    await t.run((ctx) =>
      ctx.db.insert("schedAppointments", {
        organizationId: s.orgId, serviceId: svc, serviceName: "Sessão", kind: "normal", startTime: future, endTime: future + 3_600_000,
        blockStart: future, blockEnd: future + 3_600_000, localDate: "2026-06-13", status: "confirmed", origin: "staff", resources: [],
        statusChangedAt: 1, createdAt: 1, updatedAt: 1,
      })
    );
  };

  test("updateOrganization recusa fuso inventado, com espaço ou vazio; válido passa", async () => {
    for (const bad of ["Brasilia", "GMT-3 ", "America/Sao Paulo", ""]) {
      await expect(update(bad)).rejects.toThrow(/Fuso horário inválido/);
    }
    expect(await tzOf()).toBe("America/Sao_Paulo");
    await update("America/New_York");
    expect(await tzOf()).toBe("America/New_York");
  });

  test("updateOrganization sem settings mantém o fuso", async () => {
    await as(s.admin).mutation(api.organizations.updateOrganization, { organizationId: s.orgId, name: "Novo nome" });
    expect(await tzOf()).toBe("America/Sao_Paulo");
  });

  test("completeWizard recusa fuso inválido e não fecha o assistente; válido passa", async () => {
    const id = await seedWizard("Brasilia");
    await expect(as(s.admin).mutation(api.onboarding.completeWizard, { organizationId: s.orgId })).rejects.toThrow(/Fuso horário inválido/);
    expect(await tzOf()).toBe("America/Sao_Paulo");
    expect((await t.run((ctx) => ctx.db.get(id)))!.wizardCompleted).toBe(false);
    await t.run((ctx) => ctx.db.patch(id, { wizardData: { timezone: "America/Manaus" } }));
    await as(s.admin).mutation(api.onboarding.completeWizard, { organizationId: s.orgId });
    expect(await tzOf()).toBe("America/Manaus");
  });

  test("canônico: caixa corrigida; -03:00 é recusado; UTC vale", async () => {
    await update("america/new_york");
    expect(await tzOf()).toBe("America/New_York");
    await expect(update("-03:00")).rejects.toThrow(/Fuso horário inválido/); // deslocamento puro não é fuso de cidade
    await update("UTC");
    expect(await tzOf()).toBe("UTC");
  });

  test("mesmo fuso com outra grafia não conta como troca (passa com agendamento futuro)", async () => {
    await addFutureAppointment();
    await update("america/sao_paulo");
    expect(await tzOf()).toBe("America/Sao_Paulo");
    await expect(update("America/New_York")).rejects.toThrow(/agendamentos futuros/);
  });

  test("org com fuso inválido gravado: reenviar o IDÊNTICO é aceito sem tocar no fuso; outro inválido é recusado; um válido corrige mesmo com agendamento futuro", async () => {
    await addFutureAppointment();
    await t.run((ctx) => ctx.db.patch(s.orgId, { settings: { timezone: "Brasilia", currency: "BRL" } }));
    // O Perfil reenvia o fuso gravado ao salvar outro campo: passa, e o fuso (a agenda dela segue lançando) fica como está.
    await as(s.admin).mutation(api.organizations.updateOrganization, {
      organizationId: s.orgId, name: "Outro nome", settings: { timezone: "Brasilia", currency: "USD" },
    });
    const org = (await t.run((ctx) => ctx.db.get(s.orgId)))!;
    expect(org).toMatchObject({ name: "Outro nome", settings: { timezone: "Brasilia", currency: "USD" } });
    await expect(update("Brasilia ")).rejects.toThrow(/Fuso horário inválido/);
    await update("America/Sao_Paulo");
    expect(await tzOf()).toBe("America/Sao_Paulo");
  });

  test("fuso gravado fora da regra (-03:00) com agendamento futuro: salva outros campos reenviando o idêntico; trocar continua barrado", async () => {
    await addFutureAppointment();
    await t.run((ctx) => ctx.db.patch(s.orgId, { settings: { timezone: "-03:00", currency: "BRL" } }));
    await update("-03:00");
    expect(await tzOf()).toBe("-03:00");
    await expect(update("America/Sao_Paulo")).rejects.toThrow(/agendamentos futuros/);
  });

  test("completeWizard: timezone null cai no fuso da org (não lança)", async () => {
    const id = await seedWizard(undefined);
    await t.run((ctx) => ctx.db.patch(id, { wizardData: { timezone: null } as any }));
    await as(s.admin).mutation(api.onboarding.completeWizard, { organizationId: s.orgId });
    expect(await tzOf()).toBe("America/Sao_Paulo");
  });

  test("completeWizard sem fuso no assistente mantém o da org", async () => {
    await seedWizard(undefined);
    await as(s.admin).mutation(api.onboarding.completeWizard, { organizationId: s.orgId });
    expect(await tzOf()).toBe("America/Sao_Paulo");
  });
});

describe("getConfig redige para view_own", () => {
  test("motivo/autor do fechamento e preço só de view_all para cima; retorno confere em todos os níveis", async () => {
    await as(s.admin).mutation(api.schedulingConfig.upsertService, {
      organizationId: s.orgId, name: "Sessão", durationMin: 60, priceCents: 9000, requirements: [{ role: "Profissional", kind: "person" }],
    } as any);
    await t.run((ctx) =>
      ctx.db.insert("schedExceptions", {
        organizationId: s.orgId, localDate: "2026-06-20", mode: "closed", reasonCode: "other", reason: "Luto na família do dono",
        source: "manual", createdBy: s.admin.memberId, createdAt: 1,
      })
    );
    const get = (p: Person) => as(p).query(api.schedulingConfig.getConfig, { organizationId: s.orgId, closuresFrom: "2026-06-01" });

    const own = (await get(s.viewOwn))!;
    expect(own.closures).toHaveLength(1);
    expect(own.closures[0].reasonCode).toBe("other"); // o código estruturado continua (como em listAgendaDay)
    expect("reason" in own.closures[0]).toBe(false);
    expect("createdBy" in own.closures[0]).toBe(false);
    expect("priceCents" in own.services[0]).toBe(false);
    expect(own.services[0].name).toBe("Sessão");
    assertMatchesReturns(own, config.getConfig);

    for (const p of [s.viewAll, s.manager, s.admin]) {
      const r = (await get(p))!;
      expect(r.closures[0]).toMatchObject({ reason: "Luto na família do dono", createdBy: s.admin.memberId });
      expect((r.services[0] as { priceCents?: number }).priceCents).toBe(9000);
      assertMatchesReturns(r, config.getConfig);
    }
  });
});

describe("op de listagem de fusos inválidos", () => {
  test("lista só as orgs com fuso inválido, sem escrever", async () => {
    const bad = await t.run((ctx) =>
      ctx.db.insert("organizations", { name: "Ruim", slug: "ruim", settings: { timezone: "Brasilia", currency: "BRL" }, createdAt: 1, updatedAt: 1 } as any)
    );
    const out = await t.query(internal.opsAgendaTimezone.internalListInvalidTimezones, {});
    assertMatchesReturns(out, internalListInvalidTimezones);
    expect(out.invalid).toEqual([{ organizationId: bad, timezone: "Brasilia", reason: "invalid" }]);
    const off = await t.run((ctx) =>
      ctx.db.insert("organizations", { name: "Fora", slug: "fora", settings: { timezone: "-03:00", currency: "BRL" }, createdAt: 1, updatedAt: 1 } as any)
    );
    const out2 = await t.query(internal.opsAgendaTimezone.internalListInvalidTimezones, {});
    assertMatchesReturns(out2, internalListInvalidTimezones);
    expect(out2.invalid).toContainEqual({ organizationId: off, timezone: "-03:00", reason: "non_canonical" });
    expect(out.isDone).toBe(true);
    expect((await t.run((ctx) => ctx.db.get(bad)))!.settings.timezone).toBe("Brasilia");
  });
});

describe("op de listagem: paginação", () => {
  test("percorre várias páginas pelo cursor sem repetir nem perder", async () => {
    const ids: string[] = [];
    await t.run(async (ctx) => {
      for (let i = 0; i < 4; i++) {
        ids.push(await ctx.db.insert("organizations", { name: `O${i}`, slug: `o${i}`, settings: { timezone: `Ruim${i}`, currency: "BRL" }, createdAt: 1, updatedAt: 1 } as any));
      }
    });
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const out: { invalid: Array<{ organizationId: string }>; isDone: boolean; continueCursor: string } = await t.query(
        internal.opsAgendaTimezone.internalListInvalidTimezones, { cursor, pageSize: 2 }
      );
      seen.push(...out.invalid.map((x) => x.organizationId));
      pages++;
      if (out.isDone) break;
      cursor = out.continueCursor;
    }
    expect(pages).toBeGreaterThan(1);
    expect(seen.sort()).toEqual([...ids].sort());
  });
});
