/// <reference types="vite/client" />
/**
 * Contatos fora do CRM (1a): tabela/índices, portão barato `isChatIgnored`, módulo (gate de plano,
 * auditoria), política e as duas leituras (`listMyIgnoredChats`, `getIgnoredSummary`).
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { findIgnoredChat, isChatIgnored } from "./lib/ignoredChatsDb";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
  vi.useRealTimers();
});

type Billing = { plan?: "essencial" | "profissional"; status: "active" | "legacy" | "read_only" };

async function seed(opts: { billing?: Billing; on?: boolean; settings?: Record<string, unknown> } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Fora",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        ...(opts.on ? { modules: { privateContacts: true } } : {}),
        ...(opts.settings ?? {}),
      },
      ...(opts.billing ? { billing: { ...opts.billing, updatedAt: now } } : {}),
      createdAt: now,
      updatedAt: now,
    } as never);
    const mk = async (name: string, role: "admin" | "manager" | "agent", email: string | null = `${name.toLowerCase()}@example.test`) => {
      const userId = await ctx.db.insert("users", email === null ? {} : { email });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const ana = await mk("Ana", "agent");
    const bruno = await mk("Bruno", "agent");
    const noEmail = await mk("SemEmail", "admin", null);
    const chan = async (displayName: string, owners: Id<"teamMembers">[], ignoredCount?: number) =>
      await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        ...(owners.length ? { ownerMemberIds: owners } : {}),
        ...(ignoredCount !== undefined ? { ignoredCount } : {}),
        createdAt: now, updatedAt: now,
      });
    const chA = await chan("Número da Ana", [ana.memberId], 2);
    const chB = await chan("Número do Bruno", [bruno.memberId], 1);
    const chC = await chan("Sem responsável", [], 0);
    const row = async (channelConfigId: Id<"channelConfigs">, phone: string, setBy: Id<"teamMembers">) =>
      await ctx.db.insert("ignoredChats", { organizationId, channelConfigId, phone, setBy, setAt: now });
    await row(chA, "5585988884321", ana.memberId);
    await row(chA, "5585977775555", admin.memberId);
    await row(chB, "5511999990001", bruno.memberId);
    await row(chC, "5511988880000", admin.memberId); // ignoredCount 0 de propósito
    return { organizationId, admin, manager, ana, bruno, noEmail, chA, chB, chC };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });
const audits = async (organizationId: Id<"organizations">) =>
  await t.run(async (ctx) => await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).collect());

describe("findIgnoredChat / isChatIgnored", () => {
  test("acha por telefone exato e pela outra grafia do 9º dígito", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      expect((await findIgnoredChat(ctx, { channelConfigId: s.chA, phone: "5585988884321" }))?.phone).toBe("5585988884321");
      expect((await findIgnoredChat(ctx, { channelConfigId: s.chA, phone: "558588884321" }))?.phone).toBe("5585988884321");
      expect(await findIgnoredChat(ctx, { channelConfigId: s.chA, phone: "5585900000000" })).toBeNull();
      // mesmo telefone em OUTRO número: não casa
      expect(await findIgnoredChat(ctx, { channelConfigId: s.chB, phone: "5585988884321" })).toBeNull();
    });
  });

  test("ignoredCount > 0 consulta; 0 ou ausente retorna false sem ler (mesmo com linha existente)", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(s.chA))!;
      const c = (await ctx.db.get(s.chC))!;
      expect(await isChatIgnored(ctx, { channel: a, phone: "5585988884321" })).toBe(true);
      expect(await isChatIgnored(ctx, { channel: a, phone: "5585900000000" })).toBe(false);
      // existe linha para este telefone em chC, mas ignoredCount = 0
      expect(await findIgnoredChat(ctx, { channelConfigId: s.chC, phone: "5511988880000" })).not.toBeNull();
      expect(await isChatIgnored(ctx, { channel: c, phone: "5511988880000" })).toBe(false);
      expect(await isChatIgnored(ctx, { channel: { _id: s.chC }, phone: "5511988880000" })).toBe(false);
      // sem nenhuma leitura: um ctx cujo db explode prova o zero I/O
      const boom = { db: new Proxy({}, { get: () => { throw new Error("leu o banco"); } }) } as never;
      expect(await isChatIgnored(boom, { channel: { _id: s.chC, ignoredCount: 0 }, phone: "5511988880000" })).toBe(false);
      expect(await isChatIgnored(boom, { channel: { _id: s.chC }, phone: "5511988880000" })).toBe(false);
    });
  });
});

describe("módulo privateContacts (setOrgModules)", () => {
  const set = (s: Seed, actor: { userId: Id<"users"> }, enabled: boolean) =>
    as(actor).mutation(api.orgModules.setOrgModules, { organizationId: s.organizationId, modules: { privateContacts: enabled } });

  test("desligado por padrão; admin liga e desliga com auditoria high", async () => {
    const s = await seed();
    expect((await as(s.admin).query(api.orgModules.getOrgModules, { organizationId: s.organizationId })).privateContacts).toBe(false);
    expect((await set(s, s.admin, true)).privateContacts).toBe(true);
    expect((await set(s, s.admin, false)).privateContacts).toBe(false);
    const a = (await audits(s.organizationId)).filter((x) => x.metadata?.modules);
    expect(a).toHaveLength(2);
    expect(a.every((x) => x.severity === "high")).toBe(true);
    expect(a[0].changes?.after?.privateContacts).toBe(true);
    expect(a[0].description).toContain("Contatos fora do CRM: ligado");
  });

  test("atendente e gerente sem settings:manage não mudam", async () => {
    const s = await seed();
    await expect(set(s, s.ana, true)).rejects.toThrow();
    await expect(set(s, s.manager, true)).rejects.toThrow();
    expect((await as(s.admin).query(api.orgModules.getOrgModules, { organizationId: s.organizationId })).privateContacts).toBe(false);
  });

  test("plano essencial recusa só ao ligar; legacy passa", async () => {
    const e = await seed({ billing: { plan: "essencial", status: "active" } });
    await expect(set(e, e.admin, true)).rejects.toThrow("Contatos fora do CRM faz parte do plano Profissional.");
    const l = await seed({ billing: { status: "legacy" } });
    expect((await set(l, l.admin, true)).privateContacts).toBe(true);
    const on = await seed({ billing: { plan: "essencial", status: "active" }, on: true });
    expect((await set(on, on.admin, false)).privateContacts).toBe(false);
  });

  test("conta sem e-mail não liga", async () => {
    const s = await seed();
    await expect(set(s, s.noEmail, true)).rejects.toThrow();
  });
});

describe("política", () => {
  const getPol = (s: Seed, actor: { userId: Id<"users"> }) =>
    as(actor).query(api.ignoredChats.getPrivateContactsPolicy, { organizationId: s.organizationId });
  const setPol = (s: Seed, actor: { userId: Id<"users"> }, patch: { whoCan?: "owner" | "anyAgent" | "managers"; adminSees?: "countAndLast4" | "countOnly" }) =>
    as(actor).mutation(api.ignoredChats.setPrivateContactsPolicy, { organizationId: s.organizationId, patch });

  test("padrões, mudança parcial auditada high, mesmo valor não escreve", async () => {
    const s = await seed();
    expect(await getPol(s, s.ana)).toEqual({ enabled: false, whoCan: "owner", adminSees: "countAndLast4" });
    expect(await setPol(s, s.admin, { whoCan: "managers" })).toEqual({ whoCan: "managers", adminSees: "countAndLast4" });
    expect(await setPol(s, s.admin, { adminSees: "countOnly" })).toEqual({ whoCan: "managers", adminSees: "countOnly" });
    const n = (await audits(s.organizationId)).filter((x) => x.metadata?.privateContactsPolicy).length;
    expect(n).toBe(2);
    await setPol(s, s.admin, { whoCan: "managers" });
    expect((await audits(s.organizationId)).filter((x) => x.metadata?.privateContactsPolicy)).toHaveLength(2);
    expect(await getPol(s, s.ana)).toMatchObject({ whoCan: "managers", adminSees: "countOnly" });
  });

  test("atendente e conta sem e-mail não mudam", async () => {
    const s = await seed();
    await expect(setPol(s, s.ana, { whoCan: "anyAgent" })).rejects.toThrow();
    await expect(setPol(s, s.noEmail, { whoCan: "anyAgent" })).rejects.toThrow();
    expect((await getPol(s, s.admin)).whoCan).toBe("owner");
  });
});

describe("listMyIgnoredChats", () => {
  const mine = (s: Seed, actor: { userId: Id<"users"> }) =>
    as(actor).query(api.ignoredChats.listMyIgnoredChats, { organizationId: s.organizationId });

  test("módulo desligado com linhas: a lista continua (é dela que sai o \"Voltar\")", async () => {
    const s = await seed();
    const out = await mine(s, s.ana);
    expect(out.map((o) => o.channelConfigId)).toEqual([s.chA]);
  });

  test("responsável vê todas as linhas do número dele e só dele", async () => {
    const s = await seed({ on: true });
    const out = await mine(s, s.ana);
    expect(out).toHaveLength(1);
    expect(out[0].channelConfigId).toBe(s.chA);
    expect(out[0].label).toBe("Número da Ana");
    expect(out[0].rows.map((r) => r.phone).sort()).toEqual(["5585977775555", "5585988884321"]);
  });

  test("admin só vê o que ele mesmo marcou (não ganha linhas por ser admin)", async () => {
    const s = await seed({ on: true });
    const out = await mine(s, s.admin);
    expect(out.map((o) => o.channelConfigId)).toEqual([s.chA]);
    expect(out[0].rows.map((r) => r.phone)).toEqual(["5585977775555"]);
    expect(await mine(s, s.manager)).toEqual([]);
  });

  test("número com ignoredCount 0 não entra mesmo com linha", async () => {
    const s = await seed({ on: true });
    expect((await mine(s, s.admin)).some((o) => o.channelConfigId === s.chC)).toBe(false);
  });
});

describe("getIgnoredSummary", () => {
  const summary = (s: Seed, actor: { userId: Id<"users"> }) =>
    as(actor).query(api.ignoredChats.getIgnoredSummary, { organizationId: s.organizationId });

  test("admin/gerente: contagem, responsáveis e 4 últimos dígitos; nunca o telefone inteiro", async () => {
    const s = await seed({ on: true });
    for (const who of [s.admin, s.manager]) {
      const out = await summary(s, who);
      expect(out.map((o) => o.channelConfigId).sort()).toEqual([s.chA, s.chB].sort());
      const a = out.find((o) => o.channelConfigId === s.chA)!;
      expect(a).toMatchObject({ label: "Número da Ana", ownerNames: ["Ana"], count: 2 });
      expect(a.last4.sort()).toEqual(["••• 4321", "••• 5555"]);
      const json = JSON.stringify(out);
      expect(json).not.toContain("5585988884321");
      expect(json).not.toContain("988884321");
    }
  });

  test("adminSees countOnly: sem last4", async () => {
    const s = await seed({ on: true, settings: { privateContacts: { adminSees: "countOnly" } } });
    const out = await summary(s, s.admin);
    expect(out.every((o) => o.last4.length === 0)).toBe(true);
    expect(out.find((o) => o.channelConfigId === s.chA)!.count).toBe(2);
  });

  test("atendente recusado; módulo desligado continua com a contagem", async () => {
    const s = await seed({ on: true });
    await expect(summary(s, s.ana)).rejects.toThrow();
    // Módulo desligado com linhas: o admin continua vendo a contagem (o descarte continua valendo).
    const off = await seed();
    expect((await summary(off, off.admin)).map((o) => o.count).sort()).toEqual([1, 2]);
  });
});
