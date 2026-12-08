/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`), preparação: liga/desliga interno com gate de
 * plano (o mesmo de Setores) e os responsáveis por número (`channelConfigs.setChannelOwners`).
 * A matriz de visibilidade (quem vê qual conversa) mora em outro arquivo.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { MAX_CHANNEL_OWNERS } from "./lib/memberScope";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(async () => {
  // Jobs agendados pelas mutações (ex.: efeitos da auditoria) não podem rodar depois do teste.
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
  vi.useRealTimers();
});

type Billing = {
  plan?: "essencial" | "profissional" | "escala" | "empresa";
  status: "trial" | "active" | "past_due" | "read_only" | "canceled" | "legacy";
};

async function seed(opts: { billing?: Billing; modules?: Record<string, boolean> } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Carteira",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", ...(opts.modules ? { modules: opts.modules } : {}) },
      ...(opts.billing ? { billing: { ...opts.billing, updatedAt: now } } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (
      name: string,
      role: "admin" | "manager" | "agent",
      extra: { email?: string | null; type?: "human" | "ai"; removedAt?: number; settingsManage?: boolean } = {},
    ) => {
      const userId = await ctx.db.insert("users", extra.email === null ? {} : { email: extra.email ?? `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name,
        role,
        type: extra.type ?? "human",
        status: "active",
        ...(extra.removedAt ? { removedAt: extra.removedAt } : {}),
        ...(extra.settingsManage
          ? {
              permissions: {
                leads: "edit_own", contacts: "edit", inbox: "reply", tasks: "edit_own", reports: "none",
                team: "view", settings: "manage", auditLogs: "none", apiKeys: "none",
              } as const,
            }
          : {}),
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const agent = await mk("Agente", "agent");
    const agent2 = await mk("Agente2", "agent");
    const noEmail = await mk("SemEmail", "admin", { email: null });
    const ai = await mk("IA", "agent", { type: "ai" });
    const removed = await mk("Removido", "agent", { removedAt: now });
    const agentManager = await mk("AgenteConfig", "agent", { settingsManage: true });
    const channel = async (displayName: string) =>
      await ctx.db.insert("channelConfigs", {
        organizationId,
        channel: "whatsapp",
        provider: "bridge",
        displayName,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    const channelA = await channel("Número A");
    const channelB = await channel("Número B");
    return { organizationId, admin, manager, agent, agent2, noEmail, ai, removed, agentManager, channelA, channelB };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

const auditsFor = async (entityId: string) =>
  await t.run(async (ctx) =>
    (await ctx.db.query("auditLogs").collect()).filter((a) => a.entityId === entityId),
  );

const setScope = (s: Seed, enabled: boolean, actor: Id<"teamMembers"> = s.admin.memberId, dryRun?: boolean) =>
  t.mutation(internal.orgModules.internalSetMemberScope, {
    organizationId: s.organizationId,
    enabled,
    actorMemberId: actor,
    ...(dryRun !== undefined ? { dryRun } : {}),
  });

const moduleOn = async (s: Seed) =>
  (await as(s.admin).query(api.orgModules.getOrgModules, { organizationId: s.organizationId })).memberScope;

describe("módulo memberScope: liga/desliga interno", () => {
  test("dryRun é o padrão e não escreve", async () => {
    const s = await seed();
    const out = await setScope(s, true);
    expect(out).toEqual({ dryRun: true, applied: false, before: false, after: true });
    expect(await moduleOn(s)).toBe(false);
    expect(await auditsFor(s.organizationId)).toHaveLength(0);
  });

  test("org sem billing liga; auditoria high com antes/depois; desligar também é high", async () => {
    const s = await seed();
    expect(await setScope(s, true, s.admin.memberId, false)).toEqual({ dryRun: false, applied: true, before: false, after: true });
    expect(await moduleOn(s)).toBe(true);
    let audits = await auditsFor(s.organizationId);
    expect(audits).toHaveLength(1);
    expect(audits[0].severity).toBe("high");
    expect(audits[0].actorId).toBe(s.admin.memberId);
    expect(audits[0].changes?.before?.memberScope).toBe(false);
    expect(audits[0].changes?.after?.memberScope).toBe(true);

    // Reenviar o mesmo valor: nada muda, nada é auditado.
    expect(await setScope(s, true, s.admin.memberId, false)).toMatchObject({ applied: false, before: true, after: true });
    expect(await auditsFor(s.organizationId)).toHaveLength(1);

    expect(await setScope(s, false, s.admin.memberId, false)).toMatchObject({ applied: true, before: true, after: false });
    audits = await auditsFor(s.organizationId);
    expect(audits).toHaveLength(2);
    expect(audits.every((a) => a.severity === "high")).toBe(true);
  });

  test("legacy e planos com Setores ligam; Essencial recusa citando o módulo e o plano", async () => {
    for (const billing of [
      { status: "legacy" },
      { plan: "profissional", status: "active" },
      { plan: "escala", status: "past_due" },
      { plan: "empresa", status: "active" },
    ] as Billing[]) {
      const s = await seed({ billing });
      expect((await setScope(s, true, s.admin.memberId, false)).after).toBe(true);
    }
    const s = await seed({ billing: { plan: "essencial", status: "active" } });
    await expect(setScope(s, true, s.admin.memberId, false)).rejects.toThrow(
      "Carteira por responsável faz parte do plano Profissional.",
    );
    expect(await moduleOn(s)).toBe(false);
  });

  test("gate só na transição: já ligado no Essencial continua e desliga sem recusar", async () => {
    const s = await seed({ billing: { plan: "essencial", status: "active" }, modules: { memberScope: true } });
    expect(await setScope(s, true, s.admin.memberId, false)).toMatchObject({ applied: false, after: true });
    expect(await setScope(s, false, s.admin.memberId, false)).toMatchObject({ applied: true, after: false });
  });

  test("ligar exige conta com e-mail do ator", async () => {
    const s = await seed();
    await expect(setScope(s, true, s.noEmail.memberId, false)).rejects.toThrow("conta com e-mail");
    expect(await moduleOn(s)).toBe(false);
  });

  test("ator sem settings:manage, removido, IA ou de outra org é recusado", async () => {
    const s = await seed();
    const other = await seed();
    await expect(setScope(s, true, s.agent.memberId, false)).rejects.toThrow();
    await expect(setScope(s, true, s.removed.memberId, false)).rejects.toThrow();
    await expect(setScope(s, true, s.ai.memberId, false)).rejects.toThrow();
    await expect(setScope(s, true, other.admin.memberId, false)).rejects.toThrow("Membro não encontrado nesta organização");
    expect(await moduleOn(s)).toBe(false);
  });

  test("mudar outro módulo não mexe na carteira", async () => {
    const s = await seed({ modules: { memberScope: true } });
    await as(s.admin).mutation(api.orgModules.setOrgModules, {
      organizationId: s.organizationId,
      modules: { scheduling: true },
    });
    expect(await moduleOn(s)).toBe(true);
  });

  test("mudar outro módulo mantém a severidade medium", async () => {
    const s = await seed();
    await as(s.admin).mutation(api.orgModules.setOrgModules, {
      organizationId: s.organizationId,
      modules: { scheduling: true },
    });
    const audits = await auditsFor(s.organizationId);
    expect(audits).toHaveLength(1);
    expect(audits[0].severity).toBe("medium");
    expect(audits[0].changes?.after?.memberScope).toBe(false);
  });
});

const setScopePublic = (s: Seed, actor: { userId: Id<"users"> }, enabled: boolean) =>
  as(actor).mutation(api.orgModules.setOrgModules, {
    organizationId: s.organizationId,
    modules: { memberScope: enabled },
  });

describe("módulo memberScope: porta pública (Configurações)", () => {
  test("admin liga e desliga; cada mudança é auditada high com o admin como ator", async () => {
    const s = await seed();
    expect((await setScopePublic(s, s.admin, true)).memberScope).toBe(true);
    expect(await moduleOn(s)).toBe(true);
    expect((await setScopePublic(s, s.admin, false)).memberScope).toBe(false);
    expect(await moduleOn(s)).toBe(false);
    const audits = await auditsFor(s.organizationId);
    expect(audits).toHaveLength(2);
    expect(audits.every((a) => a.severity === "high" && a.actorId === s.admin.memberId)).toBe(true);
    expect(audits[0].changes?.after?.memberScope).toBe(true);
    expect(audits[1].changes?.after?.memberScope).toBe(false);
  });

  test("atendente (agent) não liga nem desliga", async () => {
    const s = await seed();
    await expect(setScopePublic(s, s.agent, true)).rejects.toThrow();
    expect(await moduleOn(s)).toBe(false);
    const on = await seed({ modules: { memberScope: true } });
    await expect(setScopePublic(on, on.agent, false)).rejects.toThrow();
    expect(await moduleOn(on)).toBe(true);
    expect(await auditsFor(s.organizationId)).toHaveLength(0);
    expect(await auditsFor(on.organizationId)).toHaveLength(0);
  });

  test("atendente com settings:manage explícito não liga nem desliga (a carteira o restringe)", async () => {
    const s = await seed();
    await expect(setScopePublic(s, s.agentManager, true)).rejects.toThrow(
      "Só administradores e gerentes ligam ou desligam a Carteira por responsável.",
    );
    expect(await moduleOn(s)).toBe(false);
    const on = await seed({ modules: { memberScope: true } });
    await expect(setScopePublic(on, on.agentManager, false)).rejects.toThrow(
      "Só administradores e gerentes ligam ou desligam a Carteira por responsável.",
    );
    expect(await moduleOn(on)).toBe(true);
    // Reenviar o valor atual não é mudança: passa (a tela de módulos manda o objeto parcial).
    expect((await setScopePublic(on, on.agentManager, true)).memberScope).toBe(true);
  });

  test("plano sem o recurso recusa só ao ligar; desligar passa", async () => {
    const s = await seed({ billing: { plan: "essencial", status: "active" } });
    await expect(setScopePublic(s, s.admin, true)).rejects.toThrow(
      "Carteira por responsável faz parte do plano Profissional.",
    );
    expect(await moduleOn(s)).toBe(false);

    const on = await seed({ billing: { plan: "essencial", status: "active" }, modules: { memberScope: true } });
    expect((await setScopePublic(on, on.admin, false)).memberScope).toBe(false);
    expect(await moduleOn(on)).toBe(false);

    const pro = await seed({ billing: { plan: "profissional", status: "active" } });
    expect((await setScopePublic(pro, pro.admin, true)).memberScope).toBe(true);
  });

  test("ligar exige conta com e-mail; desligar não", async () => {
    const s = await seed();
    await expect(setScopePublic(s, s.noEmail, true)).rejects.toThrow("conta com e-mail");
    expect(await moduleOn(s)).toBe(false);
    const on = await seed({ modules: { memberScope: true } });
    expect((await setScopePublic(on, on.noEmail, false)).memberScope).toBe(false);
  });

  test("admin de outra org não alcança", async () => {
    const s = await seed();
    const other = await seed();
    await expect(setScopePublic(s, other.admin, true)).rejects.toThrow();
    expect(await moduleOn(s)).toBe(false);
  });
});

const setOwners = (s: Seed, actor: { userId: Id<"users"> }, ids: Id<"teamMembers">[], channel = s.channelA) =>
  as(actor).mutation(api.channelConfigs.setChannelOwners, { channelConfigId: channel, ownerMemberIds: ids });
const ownersOf = async (id: Id<"channelConfigs">) => await t.run(async (ctx) => (await ctx.db.get(id))?.ownerMemberIds ?? null);

describe("setChannelOwners", () => {
  test("grava sem repetidos, audita high com antes/depois e não exige o módulo ligado", async () => {
    const s = await seed();
    await setOwners(s, s.admin, [s.agent.memberId, s.agent.memberId, s.agent2.memberId]);
    expect(await ownersOf(s.channelA)).toEqual([s.agent.memberId, s.agent2.memberId]);
    const audits = await auditsFor(s.channelA);
    expect(audits).toHaveLength(1);
    expect(audits[0].severity).toBe("high");
    expect(audits[0].entityType).toBe("channelConfig");
    expect(audits[0].changes?.before).toEqual({ ownerMemberIds: [] });
    expect(audits[0].changes?.after).toEqual({ ownerMemberIds: [s.agent.memberId, s.agent2.memberId] });
  });

  test("mesmo conjunto (outra ordem) não escreve nem audita; lista vazia limpa o campo", async () => {
    const s = await seed();
    await setOwners(s, s.admin, [s.agent.memberId, s.agent2.memberId]);
    const before = await t.run(async (ctx) => (await ctx.db.get(s.channelA))!.updatedAt);
    vi.advanceTimersByTime(1000);
    await setOwners(s, s.admin, [s.agent2.memberId, s.agent.memberId]);
    expect(await t.run(async (ctx) => (await ctx.db.get(s.channelA))!.updatedAt)).toBe(before);
    expect(await auditsFor(s.channelA)).toHaveLength(1);

    await setOwners(s, s.admin, []);
    expect(await ownersOf(s.channelA)).toBeNull();
    const audits = await auditsFor(s.channelA);
    expect(audits).toHaveLength(2);
    expect(audits[1].changes?.after).toEqual({ ownerMemberIds: [] });

    // Vazio sobre vazio: nada.
    await setOwners(s, s.admin, []);
    expect(await auditsFor(s.channelA)).toHaveLength(2);
  });

  test("recusa acima do teto, membro de IA, removido ou de outra org", async () => {
    const s = await seed();
    const other = await seed();
    const many = await t.run(async (ctx) => {
      const now = Date.now();
      const ids: Id<"teamMembers">[] = [];
      for (let i = 0; i <= MAX_CHANNEL_OWNERS; i++) {
        const userId = await ctx.db.insert("users", { email: `m${i}@example.test` });
        ids.push(await ctx.db.insert("teamMembers", {
          organizationId: s.organizationId, userId, name: `M${i}`, role: "agent", type: "human", status: "active",
          createdAt: now, updatedAt: now,
        }));
      }
      return ids;
    });
    await expect(setOwners(s, s.admin, many)).rejects.toThrow(`no máximo ${MAX_CHANNEL_OWNERS} responsáveis`);
    await setOwners(s, s.admin, many.slice(0, MAX_CHANNEL_OWNERS));
    expect(await ownersOf(s.channelA)).toHaveLength(MAX_CHANNEL_OWNERS);

    await expect(setOwners(s, s.admin, [s.ai.memberId], s.channelB)).rejects.toThrow("membro de IA");
    await expect(setOwners(s, s.admin, [s.removed.memberId], s.channelB)).rejects.toThrow("foi removido");
    await expect(setOwners(s, s.admin, [other.agent.memberId], s.channelB)).rejects.toThrow(
      "Responsável não encontrado nesta organização",
    );
    expect(await ownersOf(s.channelB)).toBeNull();
    expect(await auditsFor(s.channelB)).toHaveLength(0);
  });

  test("só quem vê a org inteira, com settings:manage e conta com e-mail", async () => {
    const s = await seed();
    const other = await seed();
    await expect(setOwners(s, s.agent, [s.agent.memberId])).rejects.toThrow();
    // `agent` com settings:manage explícito: a carteira o restringe, então não define a carteira.
    await expect(setOwners(s, s.agentManager, [s.agentManager.memberId])).rejects.toThrow(
      "Só administradores e gerentes",
    );
    await expect(setOwners(s, s.noEmail, [s.agent.memberId])).rejects.toThrow("conta com e-mail");
    // Admin de outra org não alcança o número.
    await expect(setOwners(other, other.admin, [other.agent.memberId], s.channelA)).rejects.toThrow();
    expect(await ownersOf(s.channelA)).toBeNull();
  });

  test("getChannelConfigs devolve ownerMemberIds (vazio = [])", async () => {
    const s = await seed();
    await setOwners(s, s.admin, [s.agent.memberId]);
    const rows = await as(s.admin).query(api.channelConfigs.getChannelConfigs, { organizationId: s.organizationId });
    const byId = new Map(rows.map((r: { _id: string; ownerMemberIds: string[] }) => [r._id, r.ownerMemberIds]));
    expect(byId.get(s.channelA)).toEqual([s.agent.memberId]);
    expect(byId.get(s.channelB)).toEqual([]);
  });

  test("getInboxChannelAccounts: restrito com o módulo ligado vê só os números dele", async () => {
    const s = await seed();
    await setOwners(s, s.admin, [s.agent.memberId]);
    const idsFor = async (m: { userId: Id<"users"> }) =>
      (await as(m).query(api.channelConfigs.getInboxChannelAccounts, { organizationId: s.organizationId }))
        .map((r) => r._id)
        .sort();
    const all = [s.channelA, s.channelB].sort();
    // Módulo desligado: todo mundo vê tudo.
    expect(await idsFor(s.agent)).toEqual(all);
    expect(await idsFor(s.agent2)).toEqual(all);

    await setScope(s, true, s.admin.memberId, false);
    expect(await idsFor(s.agent)).toEqual([s.channelA]);
    expect(await idsFor(s.agent2)).toEqual([]);
    expect(await idsFor(s.admin)).toEqual(all);
    expect(await idsFor(s.manager)).toEqual(all);
  });
});
