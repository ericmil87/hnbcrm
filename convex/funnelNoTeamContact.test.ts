/// <reference types="vite/client" />
/**
 * Funil › filtro "sem contato nosso há N dias" (PR-E): `leads.getLeadsWithoutTeamContact` (PWA),
 * `leads.internalGetLeads` com `noTeamContactForDays` (REST/MCP) e a rota `GET /api/v1/leads?noTeamContactForDays=`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { api, internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const DAY = 86_400_000;
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 11, 20, 12);
const KEY = "hnb_test_funnel_admin_0001";
const KEY_RITA = "hnb_test_funnel_rita_0002";

let t: TestConvex<typeof schema>;

beforeEach(() => {
  t = convexTest(schema, modules);
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function seed() {
  const keyHash = await sha256Hex(KEY);
  const ritaHash = await sha256Hex(KEY_RITA);
  return await t.run(async (ctx) => {
    const now = Date.now();
    const mkOrg = async (name: string, withKeys: boolean) => {
      const organizationId = await ctx.db.insert("organizations", {
        name,
        slug: `org-${Math.random().toString(36).slice(2)}`,
        settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: true } },
        createdAt: now,
        updatedAt: now,
      });
      const mk = async (n: string, role: "admin" | "agent") => {
        const userId = await ctx.db.insert("users", { email: `${n.split(" ")[0].toLowerCase()}-${Math.random().toString(36).slice(2)}@example.test` });
        const memberId = await ctx.db.insert("teamMembers", {
          organizationId, userId, name: n, role, type: "human", status: "active", createdAt: now, updatedAt: now,
        });
        return { userId, memberId };
      };
      const admin = await mk("Davi Moreira", "admin");
      const rita = await mk("Rita Gomes", "agent");
      const caio = await mk("Caio Nunes", "agent");
      if (withKeys) {
        await ctx.db.insert("apiKeys", { organizationId, teamMemberId: admin.memberId, name: "k", keyHash, isActive: true, createdAt: now });
        await ctx.db.insert("apiKeys", { organizationId, teamMemberId: rita.memberId, name: "r", keyHash: ritaHash, isActive: true, createdAt: now });
      }
      const channel = (displayName: string, owner: Id<"teamMembers">) =>
        ctx.db.insert("channelConfigs", {
          organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
          ownerMemberIds: [owner], createdAt: now, updatedAt: now,
        });
      const chRita = await channel("Número Rita", rita.memberId);
      const chCaio = await channel("Número Caio", caio.memberId);
      const boardId = await ctx.db.insert("boards", {
        organizationId, name: "Vendas", color: "#3b82f6", isDefault: true, order: 0, createdAt: now, updatedAt: now,
      });
      const stage = (n: string, order: number, o: { won?: boolean; lost?: boolean } = {}) =>
        ctx.db.insert("stages", {
          organizationId, boardId, name: n, color: "#6366f1", order,
          isClosedWon: o.won ?? false, isClosedLost: o.lost ?? false, createdAt: now, updatedAt: now,
        });
      const novo = await stage("Novo", 0);
      const qual = await stage("Qualificado", 1);
      const ganho = await stage("Ganho", 2, { won: true });
      const perdido = await stage("Perdido", 3, { lost: true });
      return { organizationId, admin, rita, caio, chRita, chCaio, boardId, novo, qual, ganho, perdido };
    };
    return { a: await mkOrg("Imobiliária Horizonte", true), b: await mkOrg("Clínica Aurora", false) };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
type OrgSeed = Seed["a"];

async function addLead(
  s: OrgSeed,
  stageId: Id<"stages">,
  o: { title: string; team?: number; customer?: number; archived?: boolean; channelConfigId?: Id<"channelConfigs">; assignedTo?: Id<"teamMembers"> },
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const contactId = await ctx.db.insert("contacts", { organizationId: s.organizationId, firstName: o.title, tags: [], createdAt: now, updatedAt: now });
    return await ctx.db.insert("leads", {
      organizationId: s.organizationId, title: o.title, contactId, boardId: s.boardId, stageId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
      ...(o.channelConfigId ? { channelConfigId: o.channelConfigId } : {}),
      ...(o.assignedTo ? { assignedTo: o.assignedTo } : {}),
      ...(o.team !== undefined ? { lastTeamContactAt: o.team, lastHumanMessageAt: o.team } : {}),
      ...(o.customer !== undefined ? { lastCustomerMessageAt: o.customer } : {}),
      ...(o.archived ? { archivedAt: now } : {}),
      lastActivityAt: now, createdAt: now, updatedAt: now,
    });
  });
}

const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });
const titles = (r: { leads: Array<{ title: string }> }) => r.leads.map((l) => l.title).sort();

async function run(s: OrgSeed, args: Partial<{ boardId: Id<"boards">; stageId: Id<"stages">; days: number; now: number }> = {}, who = s.admin) {
  return await as(who).query(api.leads.getLeadsWithoutTeamContact, {
    organizationId: s.organizationId,
    ...(args.stageId ? { stageId: args.stageId } : { boardId: args.boardId ?? s.boardId }),
    noTeamContactForDays: args.days ?? 7,
    now: args.now ?? NOW,
  });
}

describe("getLeadsWithoutTeamContact", () => {
  test("quem entra e quem não entra; forma do lead e ordem como getLeads", async () => {
    const { a, b } = await seed();
    await addLead(a, a.novo, { title: "Contatado há 10 dias", team: NOW - 10 * DAY, customer: NOW - 11 * DAY });
    await addLead(a, a.qual, { title: "Nunca respondido", customer: NOW - 9 * DAY });
    await addLead(a, a.novo, { title: "Cliente esperando", team: NOW - 20 * DAY, customer: NOW - 8 * DAY });
    await addLead(a, a.novo, { title: "Contato recente", team: NOW - 2 * DAY });
    await addLead(a, a.novo, { title: "Sem mensagem" });
    await addLead(a, a.novo, { title: "Arquivado", team: NOW - 30 * DAY, archived: true });
    await addLead(a, a.ganho, { title: "No ganho", team: NOW - 30 * DAY });
    await addLead(a, a.perdido, { title: "No perdido", team: NOW - 30 * DAY });
    await addLead(b, b.novo, { title: "Outra org", team: NOW - 30 * DAY });

    const res = await run(a);
    expect(titles(res)).toEqual(["Cliente esperando", "Contatado há 10 dias", "Nunca respondido"]);
    expect(res.truncated).toBe(false);
    expect(res.truncatedStageIds).toEqual([]);
    // Criação ascendente (a ordem do getLeads) e juntas (contato, etapa, responsável).
    expect(res.leads.map((l: Doc<"leads">) => l._creationTime)).toEqual([...res.leads.map((l: Doc<"leads">) => l._creationTime)].sort((x, y) => x - y));
    expect(res.leads[0]).toMatchObject({ contact: { firstName: "Contatado há 10 dias" }, stage: { name: "Novo" }, assignee: null });
    // Etapa fechada pedida direto = lista vazia, sem erro.
    expect((await run(a, { stageId: a.ganho, boardId: undefined })).leads).toEqual([]);
    // Por etapa.
    expect(titles(await run(a, { stageId: a.qual }))).toEqual(["Nunca respondido"]);
    // Janela maior tira quem ainda está dentro.
    expect(titles(await run(a, { days: 15 }))).toEqual(["Cliente esperando"]);
  });

  test("funil/etapa de outra org: erro sem vazar nada", async () => {
    const { a, b } = await seed();
    await addLead(b, b.novo, { title: "Outra org", team: NOW - 30 * DAY });
    await expect(as(a.admin).query(api.leads.getLeadsWithoutTeamContact, {
      organizationId: a.organizationId, boardId: b.boardId, noTeamContactForDays: 7, now: NOW,
    })).rejects.toThrow(/não encontrado/);
    await expect(as(a.admin).query(api.leads.getLeadsWithoutTeamContact, {
      organizationId: a.organizationId, stageId: b.novo, noTeamContactForDays: 7, now: NOW,
    })).rejects.toThrow(/não encontrado/);
  });

  test("validação: dias 1..365 inteiro, now hora cheia, exige funil ou etapa", async () => {
    const { a } = await seed();
    for (const days of [0, 366, 1.5, -3, Number.NaN]) {
      await expect(run(a, { days })).rejects.toThrow(/1 a 365/);
    }
    await expect(run(a, { days: 365 })).resolves.toBeTruthy();
    await expect(run(a, { days: 1 })).resolves.toBeTruthy();
    for (const now of [NOW + 1, NOW + HOUR / 2, 0, Date.UTC(2101, 0, 1)]) {
      await expect(run(a, { now })).rejects.toThrow(/Horário de referência inválido/);
    }
    await expect(
      as(a.admin).query(api.leads.getLeadsWithoutTeamContact, { organizationId: a.organizationId, noTeamContactForDays: 7, now: NOW }),
    ).rejects.toThrow(/funil \(boardId\) ou a etapa/);
  });

  test("carteira: restrito só vê a dele; 120 leads de colega não escondem o atrasado dele", async () => {
    const { a } = await seed();
    const old = NOW - 20 * DAY;
    await addLead(a, a.novo, { title: "Do número da Rita", team: old, channelConfigId: a.chRita });
    await addLead(a, a.novo, { title: "Do número do Caio", team: old, channelConfigId: a.chCaio });
    await addLead(a, a.qual, { title: "Atribuído à Rita", customer: old, assignedTo: a.rita.memberId });
    expect(titles(await run(a, {}, a.rita))).toEqual(["Atribuído à Rita", "Do número da Rita"]);
    expect(titles(await run(a, {}, a.caio))).toEqual(["Do número do Caio"]);
    expect(titles(await run(a))).toHaveLength(3);

    // 120 leads antigos do Caio (mais antigos que o da Rita): com a leitura por janela, enchiam o orçamento
    // do restrito e a Rita via lista vazia. Pelos índices do escopo, colega nem é lido.
    for (let i = 0; i < 120; i++) await addLead(a, a.novo, { title: `Caio ${i}`, team: NOW - (400 - i) * DAY, channelConfigId: a.chCaio });
    const rita = await run(a, {}, a.rita);
    expect(titles(rita)).toEqual(["Atribuído à Rita", "Do número da Rita"]);
    expect(rita.truncated).toBe(false);
    expect(rita.truncatedStageIds).toEqual([]);
  });

  test("carteira: leitura do escopo que bate no teto acende truncated", async () => {
    const { a } = await seed();
    // 1.001 leads recentes no número da Rita (nenhum atrasado): a fonte bate em 1.000.
    await t.run(async (ctx) => {
      const now = Date.now();
      for (let i = 0; i < 1001; i++) {
        await ctx.db.insert("leads", {
          organizationId: a.organizationId, title: `Recente ${i}`, boardId: a.boardId, stageId: a.novo, value: 0, currency: "BRL",
          priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
          channelConfigId: a.chRita, lastTeamContactAt: NOW - DAY, lastActivityAt: now, createdAt: now, updatedAt: now,
        });
      }
    });
    const capped = await run(a, {}, a.rita);
    expect(capped.leads).toEqual([]);
    expect(capped.truncated).toBe(true);
    expect(capped.readCapped).toBe(true);
    expect(capped.truncatedStageIds).toEqual([]);
    // Caio tem poucos leads: leitura não bate no teto.
    const caio = await run(a, {}, a.caio);
    expect(caio.truncated).toBe(false);
    expect(caio.readCapped).toBe(false);
  });

  test("teto de 50 por etapa avisado com truncated", async () => {
    const { a } = await seed();
    for (let i = 0; i < 55; i++) await addLead(a, a.novo, { title: `L${i}`, team: NOW - (30 + i) * DAY });
    const res = await run(a);
    expect(res.leads).toHaveLength(50);
    expect(res.truncated).toBe(true);
    expect(res.truncatedStageIds).toEqual([a.novo]);
  });

  test("readCapped: só a leitura que não cobriu tudo; o corte de 50 por etapa não acende", async () => {
    const { a } = await seed();
    for (let i = 0; i < 55; i++) await addLead(a, a.novo, { title: `L${i}`, team: NOW - (30 + i) * DAY });
    const cut = await run(a);
    expect(cut.truncated).toBe(true);
    expect(cut.readCapped).toBe(false);
    // Funil com mais de 30 etapas abertas: a leitura examina só as 30 primeiras.
    const big = await t.run(async (ctx) => {
      const now = Date.now();
      const boardId = await ctx.db.insert("boards", { organizationId: a.organizationId, name: "Grande", color: "#000", isDefault: false, order: 1, createdAt: now, updatedAt: now });
      for (let i = 0; i < 31; i++) {
        await ctx.db.insert("stages", { organizationId: a.organizationId, boardId, name: `E${i}`, color: "#6366f1", order: i, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
      }
      return boardId;
    });
    const res = await run(a, { boardId: big });
    expect(res.leads).toEqual([]);
    expect(res.readCapped).toBe(true);
    expect(res.truncated).toBe(true);
  });

  test("sem permissão de leads: recusa", async () => {
    const { a } = await seed();
    const blind = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", { email: "otto@example.test" });
      await ctx.db.insert("teamMembers", {
        organizationId: a.organizationId, userId, name: "Otto Lima", role: "agent", type: "human", status: "active",
        permissions: { leads: "none", contacts: "none", inbox: "reply", tasks: "none", reports: "none", team: "none", settings: "none", auditLogs: "none", apiKeys: "none" },
        createdAt: Date.now(), updatedAt: Date.now(),
      });
      return { userId };
    });
    await expect(run(a, {}, blind as any)).rejects.toThrow();
  });
});

describe("internalGetLeads + noTeamContactForDays", () => {
  test("filtra, devolve a forma REST sem paginação e respeita a carteira do ator", async () => {
    const { a } = await seed();
    await addLead(a, a.novo, { title: "Da Rita", team: NOW - 10 * DAY, channelConfigId: a.chRita });
    await addLead(a, a.novo, { title: "Do Caio", team: NOW - 10 * DAY, channelConfigId: a.chCaio });
    await addLead(a, a.novo, { title: "Recente", team: NOW - DAY });
    const base = { organizationId: a.organizationId, boardId: a.boardId, noTeamContactForDays: 7, now: NOW };
    const admin = await t.query(internal.leads.internalGetLeads, { ...base, actorMemberId: a.admin.memberId });
    expect((admin.leads as any[]).map((l) => l.title).sort()).toEqual(["Da Rita", "Do Caio"]);
    expect(admin).toMatchObject({ nextCursor: null, hasMore: false, truncated: false, readCapped: false });
    const rita = await t.query(internal.leads.internalGetLeads, { ...base, actorMemberId: a.rita.memberId });
    expect((rita.leads as any[]).map((l) => l.title)).toEqual(["Da Rita"]);
  });

  test("recusa N inválido, now ausente e combinações", async () => {
    const { a } = await seed();
    const base = { organizationId: a.organizationId, boardId: a.boardId };
    await expect(t.query(internal.leads.internalGetLeads, { ...base, noTeamContactForDays: 0, now: NOW })).rejects.toThrow(/1 a 365/);
    await expect(t.query(internal.leads.internalGetLeads, { ...base, noTeamContactForDays: 7 })).rejects.toThrow(/Horário de referência/);
    await expect(t.query(internal.leads.internalGetLeads, { organizationId: a.organizationId, noTeamContactForDays: 7, now: NOW })).rejects.toThrow(/boardId/);
    const withDays = { ...base, noTeamContactForDays: 7, now: NOW };
    for (const extra of [
      { cursor: "x" },
      { updatedSince: NOW - DAY },
      { contactId: await t.run(async (ctx) => (await ctx.db.query("contacts").first())?._id ?? (await ctx.db.insert("contacts", { organizationId: a.organizationId, firstName: "Lia", tags: [], createdAt: 1, updatedAt: 1 }))) },
      { assignedTo: a.rita.memberId },
    ]) {
      await expect(t.query(internal.leads.internalGetLeads, { ...withDays, ...extra } as any), Object.keys(extra)[0]).rejects.toThrow(/não combina/);
    }
  });
});

describe("GET /api/v1/leads?noTeamContactForDays=", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW + 25 * 60_000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const get = (p: string, key = KEY) => t.fetch(p, { method: "GET", headers: { "X-API-Key": key } });

  test("400 para N ruim, sem funil/etapa e combinações; 200 com o filtro", async () => {
    const { a } = await seed();
    await addLead(a, a.novo, { title: "Parado", team: NOW - 10 * DAY });
    await addLead(a, a.novo, { title: "Recente", team: NOW - 1 * DAY });
    const base = `/api/v1/leads?boardId=${a.boardId}`;
    for (const n of ["0", "366", "abc", "1.5", "-2"]) {
      const res = await get(`${base}&noTeamContactForDays=${n}`);
      expect(res.status, n).toBe(400);
      expect((await res.json()).error).toMatch(/noTeamContactForDays/);
    }
    expect((await get("/api/v1/leads?noTeamContactForDays=7")).status).toBe(400);
    const contactId = await t.run(async (ctx) => ctx.db.insert("contacts", { organizationId: a.organizationId, firstName: "Lia", tags: [], createdAt: 1, updatedAt: 1 }));
    for (const extra of ["updatedSince=2026-12-01", "cursor=abc", `assignedTo=${a.rita.memberId}`, `contactId=${contactId}`]) {
      expect((await get(`${base}&noTeamContactForDays=7&${extra}`)).status, extra).toBe(400);
    }
    const ok = await get(`${base}&noTeamContactForDays=7`);
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(body.leads.map((l: { title: string }) => l.title)).toEqual(["Parado"]);
    expect(body).toMatchObject({ hasMore: false, nextCursor: null, truncated: false });
    // Por etapa.
    expect((await (await get(`/api/v1/leads?stageId=${a.novo}&noTeamContactForDays=7`)).json()).leads).toHaveLength(1);
  });

  test("a chave de um membro restrito só enxerga a carteira dele", async () => {
    const { a } = await seed();
    await addLead(a, a.novo, { title: "Da Rita", team: NOW - 10 * DAY, channelConfigId: a.chRita });
    await addLead(a, a.novo, { title: "Do Caio", team: NOW - 10 * DAY, channelConfigId: a.chCaio });
    const res = await get(`/api/v1/leads?boardId=${a.boardId}&noTeamContactForDays=7`, KEY_RITA);
    expect(res.status).toBe(200);
    expect((await res.json()).leads.map((l: { title: string }) => l.title)).toEqual(["Da Rita"]);
  });
});

describe("MCP crm_list_leads", () => {
  test("arg noTeamContactForDays: inteiro 1..365, mapeado para o parâmetro da rota", () => {
    const src = readFileSync(path.join(__dirname, "..", "mcp-server/src/tools/leads.ts"), "utf8");
    const start = src.indexOf('"crm_list_leads"');
    const block = src.slice(start, src.indexOf("server.tool(", start + 10));
    expect(block).toMatch(/noTeamContactForDays: z\s*\.number\(\)\s*\.int\(\)\s*\.min\(1\)\s*\.max\(365\)\s*\.optional\(\)/);
    expect(block).toContain("params.noTeamContactForDays = String(args.noTeamContactForDays)");
    expect(block).toContain("requires boardId or stageId");
  });
});
