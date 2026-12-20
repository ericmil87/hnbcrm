/// <reference types="vite/client" />
/**
 * Requer atenção › "Sem contato" (PR-D).
 *  - `eq("lastTeamContactAt", undefined)` no índice casa o lead SEM o campo (prova da faixa "nunca respondido");
 *  - quem entra: contatado antes do corte, nunca respondido com mensagem do cliente antes do corte,
 *    cliente que escreveu depois do nosso último contato; quem não entra: contato recente, lead sem
 *    mensagem, arquivado, etapa sem aviso, etapa de ganho/perda, outra org;
 *  - carteira do restrito, teto de 50 por etapa, RBAC, validação de `now`;
 *  - `updateStage` liga/desliga `attentionAfterDays` com validação, papel e auditoria.
 */
import { expect, test, describe, beforeEach } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { listNoTeamContactLeadsForStage, classifyNoContact } from "./lib/noContactLeads";
import { STAGES_PER_BOARD } from "./attentionNoContact";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const HOUR = 3_600_000;
const DAY = 86_400_000;
/** 20/12/2026 12:00 UTC, hora cheia. */
const NOW = Date.UTC(2026, 11, 20, 12);

let t: TestConvex<typeof schema>;

beforeEach(() => {
  t = convexTest(schema, modules);
});

type StageOpts = { name: string; days?: number; won?: boolean; lost?: boolean; order?: number };

async function seed(opts: { moduleOn?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Imobiliária Horizonte",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: opts.moduleOn ?? true } },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "manager" | "agent", permissions?: Doc<"teamMembers">["permissions"]) => {
      const userId = await ctx.db.insert("users", { email: `${name.split(" ")[0].toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name,
        role,
        type: "human",
        status: "active",
        ...(permissions ? { permissions } : {}),
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Davi Moreira", "admin");
    const manager = await mk("Lia Prado", "manager");
    const caio = await mk("Caio Nunes", "agent");
    const rita = await mk("Rita Gomes", "agent");
    const blind = await mk("Otto Lima", "agent", {
      leads: "none",
      contacts: "none",
      inbox: "reply",
      tasks: "none",
      reports: "none",
      team: "none",
      settings: "none",
      auditLogs: "none",
      apiKeys: "none",
    });
    const channel = async (displayName: string, owner: Id<"teamMembers">) =>
      await ctx.db.insert("channelConfigs", {
        organizationId,
        channel: "whatsapp",
        provider: "bridge",
        displayName,
        status: "active",
        ownerMemberIds: [owner],
        createdAt: now,
        updatedAt: now,
      });
    const chCaio = await channel("Número Caio", caio.memberId);
    const chRita = await channel("Número Rita", rita.memberId);
    const boardId = await ctx.db.insert("boards", {
      organizationId,
      name: "Vendas",
      color: "#3b82f6",
      isDefault: true,
      order: 0,
      createdAt: now,
      updatedAt: now,
    });
    return { organizationId, admin, manager, caio, rita, blind, chCaio, chRita, boardId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

async function addStage(s: Pick<Seed, "organizationId" | "boardId">, o: StageOpts) {
  return await t.run(async (ctx) =>
    ctx.db.insert("stages", {
      organizationId: s.organizationId,
      boardId: s.boardId,
      name: o.name,
      color: "#6366f1",
      order: o.order ?? 0,
      isClosedWon: o.won ?? false,
      isClosedLost: o.lost ?? false,
      ...(o.days !== undefined ? { attentionAfterDays: o.days } : {}),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    }),
  );
}

type LeadOpts = {
  title: string;
  team?: number;
  customer?: number;
  archived?: boolean;
  channelConfigId?: Id<"channelConfigs">;
  assignedTo?: Id<"teamMembers">;
  contactName?: string;
};

async function addLead(s: Pick<Seed, "organizationId" | "boardId">, stageId: Id<"stages">, o: LeadOpts) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const contactId = o.contactName
      ? await ctx.db.insert("contacts", {
          organizationId: s.organizationId,
          firstName: o.contactName,
          tags: [],
          createdAt: now,
          updatedAt: now,
        })
      : undefined;
    return await ctx.db.insert("leads", {
      organizationId: s.organizationId,
      title: o.title,
      ...(contactId ? { contactId } : {}),
      boardId: s.boardId,
      stageId,
      value: 0,
      currency: "BRL",
      priority: "medium",
      temperature: "warm",
      tags: [],
      customFields: {},
      conversationStatus: "active",
      ...(o.channelConfigId ? { channelConfigId: o.channelConfigId } : {}),
      ...(o.assignedTo ? { assignedTo: o.assignedTo } : {}),
      ...(o.team !== undefined ? { lastTeamContactAt: o.team, lastHumanMessageAt: o.team } : {}),
      ...(o.customer !== undefined ? { lastCustomerMessageAt: o.customer } : {}),
      ...(o.archived ? { archivedAt: now } : {}),
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });
  });
}

const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

async function list(s: Seed, who: { userId: Id<"users"> } = s.admin, now = NOW) {
  return await as(who).query(api.attentionNoContact.listNoContactAttention, { organizationId: s.organizationId, now });
}

const titles = (r: Awaited<ReturnType<typeof list>>) => r.groups.flatMap((g) => g.leads.map((l) => l.title)).sort();

describe("isValidAttentionNow (lib pura, re-exportada pelo módulo)", () => {
  test("lib e re-export são a mesma função", async () => {
    const lib = await import("./lib/noContactLeads");
    const mod = await import("./attentionNoContact");
    expect(mod.isValidAttentionNow).toBe(lib.isValidAttentionNow);
    expect(mod.NOW_INVALID).toBe(lib.NOW_INVALID);
    expect(lib.isValidAttentionNow(NOW)).toBe(true);
    expect(lib.isValidAttentionNow(NOW + 1)).toBe(false);
    expect(lib.isValidAttentionNow(lib.NOW_MIN)).toBe(false);
    expect(lib.isValidAttentionNow(lib.NOW_MAX)).toBe(false);
  });
});

describe("helper: faixas do índice", () => {
  test("eq(lastTeamContactAt, undefined) casa só o lead SEM o campo", async () => {
    const s = await seed();
    const stageId = await addStage(s, { name: "Qualificado", days: 7 });
    await addLead(s, stageId, { title: "Sem campo", customer: NOW - 10 * DAY });
    await addLead(s, stageId, { title: "Com campo", team: NOW - 20 * DAY, customer: NOW - 10 * DAY });
    const neverAnswered = await t.run(async (ctx) =>
      ctx.db
        .query("leads")
        .withIndex("by_org_and_stage_and_archived_and_team_contact_and_customer", (q) =>
          q
            .eq("organizationId", s.organizationId)
            .eq("stageId", stageId)
            .eq("archivedAt", undefined)
            .eq("lastTeamContactAt", undefined)
            .gte("lastCustomerMessageAt", 0)
            .lt("lastCustomerMessageAt", NOW),
        )
        .collect(),
    );
    expect(neverAnswered.map((l) => l.title)).toEqual(["Sem campo"]);

    const res = await t.run(async (ctx) =>
      listNoTeamContactLeadsForStage(ctx, { organizationId: s.organizationId, stageId, cutoff: NOW - 7 * DAY, limit: 50 }),
    );
    expect(res.items.map((i) => [i.lead.title, i.kind])).toEqual([
      ["Sem campo", "customer_waiting"],
      ["Com campo", "customer_waiting"],
    ]);
    expect(res.truncated).toBe(false);
    expect(res.scanned).toBe(2);
  });

  test("classifyNoContact", () => {
    expect(classifyNoContact({})).toBeNull();
    expect(classifyNoContact({ lastCustomerMessageAt: 5 })).toEqual({ kind: "customer_waiting", sinceAt: 5 });
    expect(classifyNoContact({ lastTeamContactAt: 9, lastCustomerMessageAt: 5 })).toEqual({ kind: "no_team_contact", sinceAt: 9 });
    expect(classifyNoContact({ lastTeamContactAt: 3, lastCustomerMessageAt: 5 })).toEqual({ kind: "customer_waiting", sinceAt: 5 });
  });
});

describe("listNoContactAttention", () => {
  test("quem entra e quem não entra", async () => {
    const s = await seed();
    const qual = await addStage(s, { name: "Qualificado", days: 7, order: 1 });
    const novo = await addStage(s, { name: "Novo", order: 0 }); // sem aviso
    const won = await addStage(s, { name: "Fechado", days: 7, won: true, order: 2 });
    const lost = await addStage(s, { name: "Perdido", days: 7, lost: true, order: 3 });
    const old = NOW - 10 * DAY;

    await addLead(s, qual, { title: "Nunca respondido", customer: old, contactName: "Júlia Campos", assignedTo: s.rita.memberId });
    await addLead(s, qual, { title: "Contato antigo", team: NOW - 20 * DAY, customer: NOW - 25 * DAY });
    await addLead(s, qual, { title: "Cliente escreveu depois", team: NOW - 20 * DAY, customer: NOW - 9 * DAY });
    await addLead(s, qual, { title: "Contato recente", team: NOW - 2 * DAY, customer: old });
    await addLead(s, qual, { title: "Cliente recente sem resposta", customer: NOW - 1 * DAY });
    await addLead(s, qual, { title: "Sem mensagem" });
    await addLead(s, qual, { title: "Arquivado", team: NOW - 20 * DAY, archived: true });
    await addLead(s, novo, { title: "Etapa sem aviso", team: NOW - 20 * DAY });
    await addLead(s, won, { title: "Ganho", team: NOW - 20 * DAY });
    await addLead(s, lost, { title: "Perdido", customer: old });

    // Outra org com a mesma configuração.
    const other = await seed();
    const otherStage = await addStage(other, { name: "Qualificado", days: 7 });
    await addLead(other, otherStage, { title: "Lead de outra org", team: NOW - 20 * DAY });

    const r = await list(s);
    expect(r.configuredStageCount).toBe(1);
    expect(r.groups).toHaveLength(1);
    const g = r.groups[0];
    expect(g).toMatchObject({ stageId: qual, stageName: "Qualificado", boardName: "Vendas", attentionAfterDays: 7, count: 3, truncated: false });
    expect(g.leads.map((l) => [l.title, l.kind, l.sinceAt])).toEqual([
      ["Nunca respondido", "customer_waiting", old],
      ["Cliente escreveu depois", "customer_waiting", NOW - 9 * DAY],
      ["Contato antigo", "no_team_contact", NOW - 20 * DAY],
    ]);
    expect(g.leads[0]).toMatchObject({ contactName: "Júlia Campos", assignedTo: s.rita.memberId, assigneeName: "Rita Gomes" });
    expect(r.total).toBe(3);
    expect(r.totalTruncated).toBe(false);

    const ro = await list(other, other.admin);
    expect(titles(ro)).toEqual(["Lead de outra org"]);
  });

  test("sem etapa configurada → nada", async () => {
    const s = await seed();
    const novo = await addStage(s, { name: "Novo" });
    await addLead(s, novo, { title: "Parado", team: NOW - 90 * DAY });
    const r = await list(s);
    expect(r).toEqual({ groups: [], total: 0, totalTruncated: false, configuredStageCount: 0 });
  });

  test("carteira: o restrito vê só os leads dele; gerente vê todos", async () => {
    const s = await seed();
    const qual = await addStage(s, { name: "Qualificado", days: 3 });
    const old = NOW - 5 * DAY;
    await addLead(s, qual, { title: "Do número do Caio", team: old, channelConfigId: s.chCaio });
    await addLead(s, qual, { title: "Atribuído ao Caio", team: old, channelConfigId: s.chRita, assignedTo: s.caio.memberId });
    await addLead(s, qual, { title: "Da Rita", team: old, channelConfigId: s.chRita });
    await addLead(s, qual, { title: "Sem dono", customer: old });

    expect(titles(await list(s, s.caio))).toEqual(["Atribuído ao Caio", "Do número do Caio"]);
    // O número é da Rita: o lead atribuído ao Caio nele também é dela (regra da porta).
    expect(titles(await list(s, s.rita))).toEqual(["Atribuído ao Caio", "Da Rita"]);
    expect(titles(await list(s, s.manager))).toHaveLength(4);
    const caio = await list(s, s.caio);
    expect(caio.total).toBe(2);
    expect(caio.groups[0].count).toBe(2);
  });

  test("carteira: janela cheia de leads de colegas → lista curta com truncated (limite conhecido)", async () => {
    const s = await seed();
    const qual = await addStage(s, { name: "Qualificado", days: 7 });
    // 100 leads mais antigos da Rita enchem a janela do Caio (100 por faixa com uma etapa só).
    for (let i = 0; i < 100; i++) await addLead(s, qual, { title: `Rita ${i}`, team: NOW - (200 - i) * DAY, channelConfigId: s.chRita });
    await addLead(s, qual, { title: "Do Caio", team: NOW - 30 * DAY, channelConfigId: s.chCaio });
    const caio = await list(s, s.caio);
    expect(titles(caio)).toEqual([]);
    expect(caio.groups[0].truncated).toBe(true);
    expect(caio.totalTruncated).toBe(true);
    // Nada da Rita vaza.
    expect(caio.total).toBe(0);
  });

  test("quadro com etapas acima da janela de leitura → totalTruncated", async () => {
    const s = await seed();
    for (let i = 0; i < STAGES_PER_BOARD; i++) await addStage(s, { name: `Etapa ${i}`, order: i });
    const late = await addStage(s, { name: "Etapa extra", days: 7, order: STAGES_PER_BOARD });
    await addLead(s, late, { title: "Na etapa extra", team: NOW - 30 * DAY });
    const r = await list(s);
    // A etapa extra (51ª) só marca o corte; não é examinada.
    expect(r.groups).toEqual([]);
    expect(r.configuredStageCount).toBe(0);
    expect(r.totalTruncated).toBe(true);
  });

  test("quadro com exatamente STAGES_PER_BOARD etapas → lido inteiro, sem corte", async () => {
    const s = await seed();
    for (let i = 0; i < STAGES_PER_BOARD - 1; i++) await addStage(s, { name: `Etapa ${i}`, order: i });
    const last = await addStage(s, { name: "Última etapa", days: 7, order: STAGES_PER_BOARD - 1 });
    await addLead(s, last, { title: "Na última etapa", team: NOW - 30 * DAY });
    const r = await list(s);
    expect(titles(r)).toEqual(["Na última etapa"]);
    expect(r.totalTruncated).toBe(false);
  });

  test("exatamente 100 quadros não é corte; 101 é", async () => {
    const s = await seed(); // já tem 1 quadro ativo ("Vendas")
    const addBoards = (n: number, from: number) =>
      t.run(async (ctx) => {
        for (let i = 0; i < n; i++) {
          await ctx.db.insert("boards", {
            organizationId: s.organizationId,
            name: `Arquivado ${from + i}`,
            color: "#999999",
            isDefault: false,
            order: from + i,
            archivedAt: Date.now(),
            createdAt: Date.now(),
            updatedAt: Date.now(),
          });
        }
      });
    await addBoards(99, 1);
    expect((await list(s)).totalTruncated).toBe(false);
    await addBoards(1, 100);
    expect((await list(s)).totalTruncated).toBe(true);
  });

  test("teto de 50 por etapa com truncated", async () => {
    const s = await seed();
    const qual = await addStage(s, { name: "Qualificado", days: 7 });
    for (let i = 0; i < 53; i++) await addLead(s, qual, { title: `Lead ${i}`, team: NOW - (30 + i) * HOUR * 24 });
    const r = await list(s);
    expect(r.groups[0].count).toBe(50);
    expect(r.groups[0].leads).toHaveLength(50);
    expect(r.groups[0].truncated).toBe(true);
    expect(r.total).toBe(50);
    expect(r.totalTruncated).toBe(true);
    // Mais antigos primeiro.
    expect(r.groups[0].leads[0].title).toBe("Lead 52");
  });

  test("RBAC: membro sem leads recusado; fora da org recusado", async () => {
    const s = await seed();
    await expect(list(s, s.blind)).rejects.toThrow(/Permissão insuficiente/);
    const other = await seed();
    await expect(list(s, other.admin)).rejects.toThrow();
  });

  test("valida now: hora cheia, inteiro, faixa plausível", async () => {
    const s = await seed();
    await expect(list(s, s.admin, NOW + 1)).rejects.toThrow(/Horário de referência inválido/);
    await expect(list(s, s.admin, NOW + 0.5)).rejects.toThrow(/Horário de referência inválido/);
    await expect(list(s, s.admin, Date.UTC(2024, 0, 1))).rejects.toThrow(/Horário de referência inválido/);
    await expect(list(s, s.admin, Date.UTC(2101, 0, 1))).rejects.toThrow(/Horário de referência inválido/);
    await expect(list(s, s.admin, NOW)).resolves.toMatchObject({ total: 0 });
  });
});

describe("updateStage: attentionAfterDays", () => {
  test("liga, desliga, valida faixa e papel, audita", async () => {
    const s = await seed();
    const stageId = await addStage(s, { name: "Qualificado" });
    const getStage = () => t.run(async (ctx) => ctx.db.get(stageId));

    await as(s.manager).mutation(api.boards.updateStage, { stageId, attentionAfterDays: 7 });
    expect((await getStage())?.attentionAfterDays).toBe(7);

    for (const bad of [0, 366, 2.5, -1]) {
      await expect(as(s.admin).mutation(api.boards.updateStage, { stageId, attentionAfterDays: bad })).rejects.toThrow(
        /de 1 a 365 dias/,
      );
    }
    expect((await getStage())?.attentionAfterDays).toBe(7);

    await expect(as(s.caio).mutation(api.boards.updateStage, { stageId, attentionAfterDays: 3 })).rejects.toThrow(/Not authorized/);

    // Outro campo sem mexer no aviso.
    await as(s.admin).mutation(api.boards.updateStage, { stageId, name: "Qualificado A" });
    expect((await getStage())?.attentionAfterDays).toBe(7);

    await as(s.admin).mutation(api.boards.updateStage, { stageId, attentionAfterDays: null });
    const off = await getStage();
    expect(off && "attentionAfterDays" in off).toBe(false);

    const audits = await t.run(async (ctx) =>
      ctx.db
        .query("auditLogs")
        .withIndex("by_organization_and_created", (q) => q.eq("organizationId", s.organizationId))
        .collect(),
    );
    const stageAudits = audits.filter((a) => a.entityType === "stage" && a.entityId === stageId);
    expect(stageAudits.map((a) => a.changes?.after?.attentionAfterDays)).toEqual([7, undefined, null]);
    expect(stageAudits[2].changes?.before?.attentionAfterDays).toBe(7);

    // Desligar o que já está desligado não grava nada.
    await as(s.admin).mutation(api.boards.updateStage, { stageId, attentionAfterDays: null });
    const after = await t.run(async (ctx) =>
      ctx.db
        .query("auditLogs")
        .withIndex("by_organization_and_created", (q) => q.eq("organizationId", s.organizationId))
        .collect(),
    );
    expect(after.length).toBe(audits.length);
  });
});
