/// <reference types="vite/client" />
/** "Gerar perfil com IA": o plano e o teto de gastos barram antes de chamar o modelo. */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { ConvexError } from "convex/values";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { READ_ONLY_AI_MESSAGE } from "./lib/aiSpend";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.stubEnv("OPENROUTER_API_KEY", "sk-teste");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type Billing = { plan?: "profissional"; status: "trial" | "active" | "read_only" | "canceled" | "legacy"; trialEndsAt?: number };

async function seed(t: TestConvex<typeof schema>, billing?: Billing) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja Exemplo",
      slug: "loja-exemplo",
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { catalog: true },
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 },
      },
      ...(billing ? { billing: { ...billing, updatedAt: now } } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "ana@loja.test" });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Ana", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: memberId } } },
    });
    const productId = await ctx.db.insert("catalogItems", {
      organizationId, scopeKey: "team", code: "P1", name: "Perfume Exemplo", aliases: [], tags: [], priceCents: 1000, availability: "available", visible: true,
      imageUrls: [], attributes: [], variants: [], sortName: "perfume exemplo", searchText: "p1 perfume exemplo",
      createdAt: now, updatedAt: now,
    });
    return { organizationId, userId, productId };
  });
}

async function suggest(t: TestConvex<typeof schema>, s: { organizationId: Id<"organizations">; userId: Id<"users">; productId: Id<"catalogItems"> }) {
  const me = t.withIdentity({ subject: `${s.userId}|s1` });
  await me.mutation(api.catalogProfile.applyTemplate, { organizationId: s.organizationId, templateId: "perfumaria" });
  return await me.action(api.catalogProfileAi.suggestProfiles, { organizationId: s.organizationId, productIds: [s.productId] });
}

function stubModel() {
  const fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: '{"produtos":[{"codigo":"P1","perfil":{"Ocasião":["noite"]}}]}' }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("gerar perfil com IA: plano", () => {
  test.each([
    { name: "somente leitura", billing: { plan: "profissional", status: "read_only" } as Billing },
    { name: "cancelada", billing: { plan: "profissional", status: "canceled" } as Billing },
    { name: "teste vencido", billing: { plan: "profissional", status: "trial", trialEndsAt: Date.now() - DAY } as Billing },
  ])("conta $name: recusa antes do modelo, sem run nem custo", async ({ billing }) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, billing);
    const fetchMock = stubModel();
    await expect(suggest(t, s)).rejects.toThrow(READ_ONLY_AI_MESSAGE);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await t.run(async (ctx) => await ctx.db.query("agentRuns").collect())).toEqual([]);
  });

  test.each([
    { name: "sem billing", billing: undefined },
    { name: "legacy", billing: { status: "legacy" } as Billing },
    { name: "plano ativo", billing: { plan: "profissional", status: "active" } as Billing },
  ])("conta $name: segue normal", async ({ billing }) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, billing);
    stubModel();
    const result = await suggest(t, s);
    expect(result.suggestions).toHaveLength(1);
  });
});

describe("gerar perfil com IA: recusas que a pessoa lê", () => {
  type Seeded = Awaited<ReturnType<typeof seed>>;
  const patchSettings = (t: TestConvex<typeof schema>, s: Seeded, patch: (settings: any) => any) =>
    t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: patch(org.settings) });
    });

  test.each([
    {
      name: "IA desligada",
      settings: (x: any) => ({ ...x, aiConfig: { ...x.aiConfig, enabled: false } }),
      message: "Ative a IA da empresa em Configurações → IA (com o aceite LGPD) para gerar o perfil.",
    },
    {
      name: "sem aceite LGPD",
      settings: (x: any) => ({ ...x, aiConfig: { ...x.aiConfig, lgpdAck: undefined } }),
      message: "Ative a IA da empresa em Configurações → IA (com o aceite LGPD) para gerar o perfil.",
    },
    { name: "catálogo desligado", settings: (x: any) => ({ ...x, modules: { catalog: false } }), message: "O catálogo está desligado" },
    { name: "sem características", settings: (x: any) => x, message: "Crie as características na aba Perfil antes de gerar o perfil." },
  ])("$name: ConvexError com o texto, sem chamar o modelo", async ({ settings, message }) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await patchSettings(t, s, settings);
    const fetchMock = stubModel();
    // Sem `applyTemplate`: é o único caso em que a falta de características é a recusa.
    const refused = await t
      .withIdentity({ subject: `${s.userId}|s1` })
      .action(api.catalogProfileAi.suggestProfiles, { organizationId: s.organizationId, productIds: [s.productId] })
      .then(() => null, (e: unknown) => e);
    expect(refused).toBeInstanceOf(ConvexError);
    expect(String((refused as ConvexError<string>).data)).toContain(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
