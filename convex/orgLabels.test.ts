import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { cleanLabelText, GENERAL_LABELS, labelForCount, phraseByGender, resolveLabels, SEGMENT_LABELS } from "./lib/orgLabels";

const modules = import.meta.glob("./**/*.ts");
const setup = () => convexTest(schema, modules);
type Harness = ReturnType<typeof setup>;

const words = (r: ReturnType<typeof resolveLabels>) => [r.deal.one, r.deal.many, r.member.one, r.member.many, r.contact.one, r.contact.many];

describe("resolveLabels", () => {
  const general = {
    "pt-BR": ["venda", "vendas", "responsável", "responsáveis", "lead", "leads"],
    es: ["venta", "ventas", "responsable", "responsables", "lead", "leads"],
    en: ["sale", "sales", "owner", "owners", "lead", "leads"],
  };

  test("sem rótulo e sem ramo mapeado = o texto de hoje, nos três idiomas", () => {
    for (const [locale, expected] of Object.entries(general)) {
      for (const industry of [undefined, null, "", "outro", "Tecnologia", "constructor", "__proto__"]) {
        expect(words(resolveLabels({ industry, locale })), `${locale} ${industry}`).toEqual(expected);
      }
    }
    expect(words(resolveLabels({}))).toEqual(general["pt-BR"]);
    expect(words(resolveLabels({ locale: "fr" }))).toEqual(general["pt-BR"]);
  });

  test("padrão por ramo em pt, es e en", () => {
    // [fechado, pessoa, contato] no singular
    const table: Record<string, [string[], string[], string[]]> = {
      imobiliaria: [["venda", "corretor", "lead"], ["venta", "agente", "lead"], ["sale", "agent", "lead"]],
      saude: [["tratamento", "terapeuta", "paciente"], ["tratamiento", "terapeuta", "paciente"], ["treatment", "therapist", "patient"]],
      hotelaria: [["reserva", "atendente", "lead"], ["reserva", "asesor", "lead"], ["booking", "team member", "lead"]],
      ecommerce: [["venda", "vendedor", "cliente"], ["venta", "vendedor", "cliente"], ["sale", "salesperson", "customer"]],
      educacao: [["matrícula", "atendente", "interessado"], ["matrícula", "asesor", "interesado"], ["enrollment", "team member", "prospect"]],
      servicos: [["venda", "atendente", "cliente"], ["venta", "asesor", "cliente"], ["sale", "team member", "customer"]],
      saas: [["venda", "vendedor", "lead"], ["venta", "vendedor", "lead"], ["sale", "salesperson", "lead"]],
    };
    expect(Object.keys(table).sort()).toEqual(Object.keys(SEGMENT_LABELS).sort());
    for (const [industry, expected] of Object.entries(table)) {
      (["pt-BR", "es", "en"] as const).forEach((locale, i) => {
        const r = resolveLabels({ industry, locale });
        expect([r.deal.one, r.member.one, r.contact.one], `${industry} ${locale}`).toEqual(expected[i]);
      });
    }
  });

  test("ramo legado `financeiro` segue serviços", () => {
    expect(resolveLabels({ industry: "financeiro" })).toEqual(resolveLabels({ industry: "servicos" }));
  });

  test("o rótulo da conta vence, não é traduzido e o parcial mistura com o padrão", () => {
    const labels = { deal: { one: "locação", many: "locações", gender: "f" as const } };
    for (const locale of ["pt-BR", "es", "en"] as const) {
      const r = resolveLabels({ labels, industry: "saude", locale });
      expect(r.deal).toEqual(labels.deal);
      expect(r.member).toEqual(SEGMENT_LABELS.saude[locale].member);
      expect(r.contact).toEqual(SEGMENT_LABELS.saude[locale].contact);
    }
  });

  test("devolve cópias: mexer no resultado não altera a tabela", () => {
    resolveLabels({}).deal.one = "x";
    expect(GENERAL_LABELS["pt-BR"].deal.one).toBe("venda");
  });

  test("plural por contagem e frase por gênero", () => {
    const { deal, member } = resolveLabels({ industry: "imobiliaria" });
    expect([0, 1, 2].map((n) => labelForCount(deal, n))).toEqual(["vendas", "venda", "vendas"]);
    expect(phraseByGender(deal, { m: `Novo ${deal.one}`, f: `Nova ${deal.one}` })).toBe("Nova venda");
    expect(phraseByGender(member, { m: `Novo ${member.one}`, f: `Nova ${member.one}` })).toBe("Novo corretor");
  });
});

async function seed(t: Harness, slug: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", { email: `${slug}@x.com` });
    const agentUserId = await ctx.db.insert("users", { email: `agent-${slug}@x.com` });
    const organizationId = await ctx.db.insert("organizations", {
      name: "Acme",
      slug,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", optOutKeywords: ["SAIR"] },
      createdAt: now,
      updatedAt: now,
    });
    const base = { organizationId, type: "human" as const, status: "active" as const, createdAt: now, updatedAt: now };
    const adminId = await ctx.db.insert("teamMembers", { ...base, userId, name: "Ana", role: "admin" });
    await ctx.db.insert("teamMembers", { ...base, userId: agentUserId, name: "Beto", role: "agent" });
    return { organizationId, userId, agentUserId, adminId };
  });
}

const as = (t: Harness, userId: string) => t.withIdentity({ subject: `${userId}|session` });
const booking = { one: "reserva", many: "reservas", gender: "f" as const };
const guest = { one: "hóspede", many: "hóspedes", gender: "m" as const };

const snapshot = (t: Harness, organizationId: Id<"organizations">) =>
  t.run(async (ctx) => ({
    org: (await ctx.db.get(organizationId)) as any,
    audit: await ctx.db
      .query("auditLogs")
      .withIndex("by_organization_and_created", (q) => q.eq("organizationId", organizationId))
      .collect(),
  }));

describe("organizations.setOrgLabels", () => {
  beforeEach(() => {
    vi.stubEnv("REPORTS_V2", "on");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  test("com REPORTS_V2 desligada para a conta, recusa e não grava", async () => {
    vi.stubEnv("REPORTS_V2", "");
    const t = setup();
    const s = await seed(t, "acme");
    await expect(
      as(t, s.userId).mutation(api.organizations.setOrgLabels, { organizationId: s.organizationId, labels: { deal: booking } })
    ).rejects.toThrow(/ainda não disponível/);
    const { org, audit } = await snapshot(t, s.organizationId);
    expect(org.settings.labels).toBeUndefined();
    expect(audit).toEqual([]);
  });

  test("grava com trim, preserva o resto de settings, audita e chega ao front", async () => {
    const t = setup();
    const s = await seed(t, "acme");
    await as(t, s.userId).mutation(api.organizations.setOrgLabels, {
      organizationId: s.organizationId,
      labels: { deal: { one: "  reserva ", many: "reservas\n", gender: "f" }, contact: guest },
    });
    const { org, audit } = await snapshot(t, s.organizationId);
    expect(org.settings.labels).toEqual({ deal: booking, contact: guest });
    expect(org.settings.optOutKeywords).toEqual(["SAIR"]);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ entityType: "organization", action: "update", actorId: s.adminId });
    expect(audit[0].changes?.after).toEqual({ labels: { deal: booking, contact: guest } });
    const [mine] = await as(t, s.userId).query(api.organizations.getUserOrganizations, {});
    expect(mine!.settings.labels).toEqual({ deal: booking, contact: guest });
  });

  test("só muda as chaves enviadas; vazio remove e volta ao padrão", async () => {
    const t = setup();
    const s = await seed(t, "acme");
    const save = (labels: Record<string, typeof booking | typeof guest>) =>
      as(t, s.userId).mutation(api.organizations.setOrgLabels, { organizationId: s.organizationId, labels });
    await save({ deal: booking });
    await save({ contact: guest });
    expect((await snapshot(t, s.organizationId)).org.settings.labels).toEqual({ deal: booking, contact: guest });

    await save({ deal: { one: " ", many: "", gender: "f" } });
    expect((await snapshot(t, s.organizationId)).org.settings.labels).toEqual({ contact: guest });
    await save({ contact: { one: "", many: "", gender: "m" } });
    const { org, audit } = await snapshot(t, s.organizationId);
    expect(org.settings).not.toHaveProperty("labels");
    expect(resolveLabels({ labels: org.settings.labels }).deal.one).toBe("venda");
    expect(audit).toHaveLength(4);
  });

  test("sem mudança não audita", async () => {
    const t = setup();
    const s = await seed(t, "acme");
    const args = { organizationId: s.organizationId, labels: { deal: booking } };
    await as(t, s.userId).mutation(api.organizations.setOrgLabels, args);
    await as(t, s.userId).mutation(api.organizations.setOrgLabels, args);
    await as(t, s.userId).mutation(api.organizations.setOrgLabels, { organizationId: s.organizationId, labels: {} });
    expect((await snapshot(t, s.organizationId)).audit).toHaveLength(1);
  });

  test("recusa mais de 30 caracteres e palavra pela metade, sem gravar nada", async () => {
    const t = setup();
    const s = await seed(t, "acme");
    const save = (one: string, many: string) =>
      as(t, s.userId).mutation(api.organizations.setOrgLabels, {
        organizationId: s.organizationId,
        labels: { contact: guest, deal: { one, many, gender: "f" } },
      });
    await expect(save("a".repeat(31), "b")).rejects.toThrow(/até 30 caracteres/);
    await expect(save("a", "b".repeat(31))).rejects.toThrow(/até 30 caracteres/);
    await expect(save("reserva", "  ")).rejects.toThrow(/singular e no plural/);
    const { org, audit } = await snapshot(t, s.organizationId);
    expect(org.settings.labels).toBeUndefined();
    expect(audit).toHaveLength(0);
    await save(`  ${"a".repeat(30)}  `, "b".repeat(30));
  });

  test("caractere invisível não vira palavra e não fica dentro dela", async () => {
    const t = setup();
    const s = await seed(t, "acme");
    const save = (one: string, many: string) =>
      as(t, s.userId).mutation(api.organizations.setOrgLabels, {
        organizationId: s.organizationId,
        labels: { deal: { one, many, gender: "f" } },
      });
    await expect(save("reserva", "\u200B")).rejects.toThrow(/singular e no plural/);
    await save("\u200Bre\u2060ser\uFEFFva", "\u202Ereservas\u200D");
    expect((await snapshot(t, s.organizationId)).org.settings.labels).toEqual({ deal: booking });
    await save("\u200B", "\u200B \u200F");
    expect((await snapshot(t, s.organizationId)).org.settings).not.toHaveProperty("labels");
    expect(cleanLabelText("  Matrícula\nanual ")).toBe("Matrícula anual");
  });

  test("atendente sem settings:manage, outra org e anônimo são recusados", async () => {
    const t = setup();
    const s = await seed(t, "acme");
    const other = await seed(t, "outra");
    const args = { organizationId: s.organizationId, labels: { deal: booking } };
    await expect(as(t, s.agentUserId).mutation(api.organizations.setOrgLabels, args)).rejects.toThrow();
    await expect(as(t, other.userId).mutation(api.organizations.setOrgLabels, args)).rejects.toThrow();
    await expect(t.mutation(api.organizations.setOrgLabels, args)).rejects.toThrow();
    expect((await snapshot(t, s.organizationId)).org.settings.labels).toBeUndefined();

    await as(t, s.userId).mutation(api.organizations.setOrgLabels, args);
    const seen = await as(t, other.userId).query(api.organizations.getUserOrganizations, {});
    expect(seen.map((o: any) => o._id)).toEqual([other.organizationId]);
    expect(seen[0]!.settings.labels).toBeUndefined();
  });
});

describe("ramo hotelaria", () => {
  test("saveBusinessProfile aceita a chave e o vocabulário acompanha", async () => {
    const t = setup();
    const s = await seed(t, "pousada");
    await as(t, s.userId).mutation(api.onboarding.saveBusinessProfile, {
      organizationId: s.organizationId,
      segment: "hotelaria",
    });
    const { org } = await snapshot(t, s.organizationId);
    expect(org.onboardingMeta.industry).toBe("hotelaria");
    expect(resolveLabels({ industry: org.onboardingMeta.industry }).deal.one).toBe("reserva");
  });
});
