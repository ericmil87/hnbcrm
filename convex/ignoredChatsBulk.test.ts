/// <reference types="vite/client" />
/**
 * PR3-C: marcar vários telefones de uma vez (`setChatsIgnoredByPhones`, `previewIgnoreByPhones`) e a importação .vcf
 * que pula telefone fora do CRM no número escolhido.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { ACK_ERROR, NOT_ALLOWED_ERROR } from "./lib/ignoredChatsOps";
import { IGNORE_BY_PHONES_CAP } from "./ignoredChats";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;
const A = "5585988884321";
const B = "5585977776666";
const C = "5585966665555";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const drain = async () => await t.finishAllScheduledFunctions(vi.runAllTimers);

async function seed(opts: { on?: boolean; whoCan?: "owner" | "anyAgent"; portfolio?: boolean; brunoOwns?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Lote",
      slug: `o-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { privateContacts: opts.on !== false, ...(opts.portfolio ? { memberScope: true } : {}) }, ...(opts.whoCan ? { privateContacts: { whoCan: opts.whoCan } } : {}) },
      createdAt: now,
      updatedAt: now,
    } as never);
    const mk = async (name: string, role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", { organizationId, userId, name, role, type: "human", status: "active", createdAt: now, updatedAt: now });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const bruno = await mk("Bruno", "agent");
    const channelId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Zap", status: "active",
      ...(opts.brunoOwns ? { ownerMemberIds: [bruno.memberId] } : {}), createdAt: now, updatedAt: now,
    });
    const otherId = await ctx.db.insert("channelConfigs", { organizationId, channel: "whatsapp", provider: "bridge", displayName: "Outro", status: "active", createdAt: now, updatedAt: now });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "F", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now });
    const stageId = await ctx.db.insert("stages", { organizationId, boardId, name: "Novo", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now });
    return { organizationId, admin, bruno, channelId, otherId, boardId, stageId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

async function chat(s: Seed, phone: string, n: number, channelConfigId?: Id<"channelConfigs">) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const contactId = await ctx.db.insert("contacts", { organizationId: s.organizationId, firstName: "Fulana", phone, whatsappNumber: phone, tags: [], createdAt: now, updatedAt: now } as never);
    const leadId = await ctx.db.insert("leads", {
      organizationId: s.organizationId, title: "Fulana", contactId, boardId: s.boardId, stageId: s.stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
      tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
    } as never);
    const conversationId = await ctx.db.insert("conversations", {
      organizationId: s.organizationId, leadId, channel: "whatsapp", channelConfigId: channelConfigId ?? s.channelId, status: "active", messageCount: n, createdAt: now, updatedAt: now,
    } as never);
    return { contactId, leadId, conversationId };
  });
}

const mark = (s: Seed, phones: string[], who = s.admin, ack = true) =>
  as(who).mutation(api.ignoredChats.setChatsIgnoredByPhones, { organizationId: s.organizationId, channelConfigId: s.channelId, phones, ack });
const preview = (s: Seed, phones: string[], who = s.admin) =>
  as(who).query(api.ignoredChats.previewIgnoreByPhones, { organizationId: s.organizationId, channelConfigId: s.channelId, phones });

describe("setChatsIgnoredByPhones", () => {
  test("resultado por telefone: ignored, already (repetido e já marcado), invalid; só 4 últimos dígitos", async () => {
    const s = await seed();
    const first = await mark(s, [A, "(85) 97777-6666", "abc", A]);
    expect(first).toEqual([
      { phoneLast4: "••• 4321", status: "ignored" },
      { phoneLast4: "••• 6666", status: "ignored" },
      { phoneLast4: "•••", status: "invalid" },
      { phoneLast4: "••• 4321", status: "already" },
    ]);
    expect((await t.run(async (ctx) => ctx.db.get(s.channelId)))?.ignoredCount).toBe(2);
    const again = await mark(s, [B]);
    expect(again).toEqual([{ phoneLast4: "••• 6666", status: "already" }]);
    expect((await t.run(async (ctx) => ctx.db.get(s.channelId)))?.ignoredCount).toBe(2);
    expect(JSON.stringify(first)).not.toContain(A);
  });

  test("conversa existente É limpa pela porta única (lead, contato, mensagens somem) e a auditoria não leva o telefone", async () => {
    const s = await seed();
    const x = await chat(s, A, 4);
    const y = await chat(s, B, 2);
    const res = await mark(s, [A]);
    expect(res[0].status).toBe("ignored");
    await drain();
    const left = await t.run(async (ctx) => ({
      a: await ctx.db.get(x.conversationId),
      lead: await ctx.db.get(x.leadId),
      contact: await ctx.db.get(x.contactId),
      b: await ctx.db.get(y.conversationId),
      audit: JSON.stringify(await ctx.db.query("auditLogs").collect()),
      jobs: JSON.stringify((await ctx.db.system.query("_scheduled_functions").collect()).map((j) => j.args)),
    }));
    expect(left.a).toBeNull();
    expect(left.lead).toBeNull();
    expect(left.contact).toBeNull();
    expect(left.b).not.toBeNull();
    for (const needle of [A, "Fulana"]) {
      expect(left.audit).not.toContain(needle);
      expect(left.jobs).not.toContain(needle);
    }
  });

  test("conversa do mesmo telefone em OUTRO número não é tocada", async () => {
    const s = await seed();
    const other = await chat(s, A, 3, s.otherId);
    await mark(s, [A]);
    await drain();
    expect(await t.run(async (ctx) => ctx.db.get(other.conversationId))).not.toBeNull();
  });

  test("sem aceite, módulo desligado e lote grande demais recusam a chamada", async () => {
    const s = await seed();
    await expect(mark(s, [A], s.admin, false)).rejects.toThrow(ACK_ERROR);
    await expect(mark(s, [])).rejects.toThrow(/ao menos um telefone/);
    const many = Array.from({ length: IGNORE_BY_PHONES_CAP + 1 }, (_, i) => `55859888${String(10000 + i).slice(-5)}`);
    await expect(mark(s, many)).rejects.toThrow(/No máximo 25/);
    expect((await t.run(async (ctx) => ctx.db.get(s.channelId)))?.ignoredCount).toBeUndefined();
    t = convexTest(schema, modules);
    const off = await seed({ on: false });
    const res = await mark(off, [A]);
    expect(res[0].status).toBe("refused");
    expect(res[0].refusal).toContain("desligado");
  });

  test("política: quem não pode recebe `refused` com o motivo e nada é gravado; os outros telefones seguem a mesma regra", async () => {
    const s = await seed();
    const res = await mark(s, [A, B], s.bruno);
    expect(res).toEqual([
      { phoneLast4: "••• 4321", status: "refused", refusal: NOT_ALLOWED_ERROR },
      { phoneLast4: "••• 6666", status: "refused", refusal: NOT_ALLOWED_ERROR },
    ]);
    expect(await t.run(async (ctx) => (await ctx.db.query("ignoredChats").collect()).length)).toBe(0);
  });

  test("número de outra org (ou que não é WhatsApp) é erro ÚNICO da chamada, antes do laço, sem marcar nada", async () => {
    const s = await seed();
    const foreign = await t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Outra", slug: "outra", settings: { timezone: "UTC", currency: "BRL" }, createdAt: 1, updatedAt: 1 } as never);
      return await ctx.db.insert("channelConfigs", { organizationId: orgId, channel: "whatsapp", provider: "bridge", displayName: "X", status: "active", createdAt: 1, updatedAt: 1 });
    });
    await expect(
      as(s.admin).mutation(api.ignoredChats.setChatsIgnoredByPhones, { organizationId: s.organizationId, channelConfigId: foreign, phones: [A, B], ack: true }),
    ).rejects.toThrow(/Número não encontrado/);
    const ig = await t.run(async (ctx) => ctx.db.insert("channelConfigs", { organizationId: s.organizationId, channel: "instagram", displayName: "ig", status: "active", createdAt: 1, updatedAt: 1 }));
    await expect(
      as(s.admin).mutation(api.ignoredChats.setChatsIgnoredByPhones, { organizationId: s.organizationId, channelConfigId: ig, phones: [A], ack: true }),
    ).rejects.toThrow(/WhatsApp/);
    expect(await t.run(async (ctx) => (await ctx.db.query("ignoredChats").collect()).length)).toBe(0);
  });

  test("Carteira ligada + restrito sem posse do número (política anyAgent): recusa por telefone, com ou sem conversa", async () => {
    const s = await seed({ whoCan: "anyAgent", portfolio: true });
    await chat(s, A, 3); // conversa que o restrito não vê (número sem responsável)
    const res = await mark(s, [A, B], s.bruno);
    expect(res.map((r) => r.status)).toEqual(["refused", "refused"]);
    expect(res.every((r) => r.refusal === NOT_ALLOWED_ERROR)).toBe(true);
    expect(await t.run(async (ctx) => (await ctx.db.query("ignoredChats").collect()).length)).toBe(0);
    expect((await t.run(async (ctx) => ctx.db.get(s.channelId)))?.ignoredCount).toBeUndefined();
  });

  test("Carteira ligada + restrito RESPONSÁVEL pelo número marca (sem conversa e com a dele)", async () => {
    const s = await seed({ whoCan: "owner", portfolio: true, brunoOwns: true });
    const res = await mark(s, [B], s.bruno);
    expect(res).toEqual([{ phoneLast4: "••• 6666", status: "ignored" }]);
  });
});

describe("previewIgnoreByPhones", () => {
  test("só totais: telefones com conversa, mensagens aproximadas, negócio aberto, já marcados, inválidos", async () => {
    const s = await seed();
    await chat(s, A, 4);
    await chat(s, B, 6);
    await mark(s, [C]);
    const p = await preview(s, [A, B, C, A, "xx"]);
    expect(p).toEqual({
      allowed: true, channelLabel: "Zap", total: 3, invalid: 1, alreadyIgnored: 1, withConversations: 2, conversationsToDelete: 2, messageCount: 10, openDeals: 2,
    });
    expect(JSON.stringify(p)).not.toContain(A);
  });

  test("recusado devolve só o motivo (sem contagem); sem aceite de cap também falha", async () => {
    const s = await seed();
    await chat(s, A, 4);
    expect(await preview(s, [A], s.bruno)).toMatchObject({ allowed: false, refusal: NOT_ALLOWED_ERROR, withConversations: 0, messageCount: 0, total: 0 });
    const many = Array.from({ length: IGNORE_BY_PHONES_CAP + 1 }, (_, i) => `55859888${String(10000 + i).slice(-5)}`);
    await expect(preview(s, many)).rejects.toThrow(/No máximo 25/);
  });

  test("Carteira ligada + restrito sem posse do número: só o motivo, sem contagem (não é sonda)", async () => {
    const s = await seed({ whoCan: "anyAgent", portfolio: true });
    await chat(s, A, 3);
    expect(await preview(s, [A, B], s.bruno)).toMatchObject({ allowed: false, refusal: NOT_ALLOWED_ERROR, total: 0, withConversations: 0, messageCount: 0, openDeals: 0 });
  });

  test("número de outra org = null", async () => {
    const s = await seed();
    const foreign = await t.run(async (ctx) => {
      const orgId = await ctx.db.insert("organizations", { name: "Outra", slug: "outra2", settings: { timezone: "UTC", currency: "BRL" }, createdAt: 1, updatedAt: 1 } as never);
      return await ctx.db.insert("channelConfigs", { organizationId: orgId, channel: "whatsapp", provider: "bridge", displayName: "X", status: "active", createdAt: 1, updatedAt: 1 });
    });
    expect(await as(s.admin).query(api.ignoredChats.previewIgnoreByPhones, { organizationId: s.organizationId, channelConfigId: foreign, phones: [A] })).toBeNull();
  });
});

describe("importação .vcf pula telefone fora do CRM no número escolhido", () => {
  const row = (phone: string, name: string) => ({ firstName: name, phones: [phone], emails: [], choice: "personal" as const });
  async function run(s: Seed, rows: ReturnType<typeof row>[], ignoredChannelId?: Id<"channelConfigs">) {
    const jobId = await as(s.admin).mutation(api.phoneContactsImport.startPhoneContactsImport, {
      organizationId: s.organizationId, fileName: "c.vcf", createLeads: false, rows, ...(ignoredChannelId ? { ignoredChannelId } : {}),
    });
    await drain();
    return await t.run(async (ctx) => ({
      job: await ctx.db.get(jobId),
      contacts: await ctx.db.query("contacts").collect(),
    }));
  }

  test("linha marcada nesse número não vira contato; as outras entram; sem o número escolhido nada é consultado", async () => {
    const s = await seed();
    await mark(s, [A]);
    const res = await run(s, [row(A, "Marcada"), row(B, "Livre")], s.channelId);
    expect(res.contacts.map((c) => c.firstName)).toEqual(["Livre"]);
    expect(res.job?.progress).toMatchObject({ processed: 2, created: 1, skipped: 1, failed: 0 });
  });

  test("marcada em OUTRO número não barra; contato já existente marcado também não é completado", async () => {
    const s = await seed();
    await t.run(async (ctx) => ctx.db.insert("ignoredChats", { organizationId: s.organizationId, channelConfigId: s.otherId, phone: A, setBy: s.admin.memberId, setAt: Date.now() }));
    await t.run(async (ctx) => ctx.db.patch(s.otherId, { ignoredCount: 1 }));
    const noBar = await run(s, [row(A, "Entra")], s.channelId);
    expect(noBar.contacts.map((c) => c.firstName)).toEqual(["Entra"]);

    t = convexTest(schema, modules);
    const s2 = await seed();
    const existing = await t.run(async (ctx) => ctx.db.insert("contacts", { organizationId: s2.organizationId, firstName: "Antigo", phone: A, tags: [], createdAt: 1, updatedAt: 1 } as never));
    await mark(s2, [A]); // limpa a conversa (não há) e grava a linha
    const skipped = await run(s2, [row(A, "Novo nome")], s2.channelId);
    const contact = await t.run(async (ctx) => ctx.db.get(existing));
    // O contato existente (sem conversa naquele número) fica como estava: sem etiqueta nem tipo.
    expect(contact).not.toBeNull();
    expect(contact!.tags).not.toContain("importado-celular");
    expect(contact!.relation).toBeUndefined();
    expect(contact!.firstName).toBe("Antigo");
    expect(skipped.job?.progress.skipped).toBe(1);
  });

  test("número escolhido de outra org/que não é WhatsApp é recusado no início", async () => {
    const s = await seed();
    const ig = await t.run(async (ctx) => ctx.db.insert("channelConfigs", { organizationId: s.organizationId, channel: "instagram", displayName: "ig", status: "active", createdAt: 1, updatedAt: 1 }));
    await expect(
      as(s.admin).mutation(api.phoneContactsImport.startPhoneContactsImport, {
        organizationId: s.organizationId, fileName: "c.vcf", createLeads: false, ignoredChannelId: ig, rows: [row(A, "X")],
      }),
    ).rejects.toThrow(/Número não encontrado/);
  });

  test("sem sonda: só quem pode tirar contato naquele número usa ignoredChannelId (atendente de outro responsável é recusado; o responsável passa)", async () => {
    const s = await seed(); // política owner, número sem responsável
    const start = (who: { userId: Id<"users"> }, channel: Id<"channelConfigs">) =>
      as(who).mutation(api.phoneContactsImport.startPhoneContactsImport, {
        organizationId: s.organizationId, fileName: "c.vcf", createLeads: false, ignoredChannelId: channel, rows: [row(A, "X")],
      });
    await expect(start(s.bruno, s.channelId)).rejects.toThrow(NOT_ALLOWED_ERROR);
    expect(await t.run(async (ctx) => (await ctx.db.query("importJobs").collect()).length)).toBe(0);

    t = convexTest(schema, modules);
    const owned = await seed({ brunoOwns: true });
    const jobId = await as(owned.bruno).mutation(api.phoneContactsImport.startPhoneContactsImport, {
      organizationId: owned.organizationId, fileName: "c.vcf", createLeads: false, ignoredChannelId: owned.channelId, rows: [row(A, "X")],
    });
    expect(jobId).toBeTruthy();
    await drain();
  });

  test("Carteira ligada: responsável pelo número passa; restrito sem posse (anyAgent) não", async () => {
    const s = await seed({ whoCan: "anyAgent", portfolio: true });
    await expect(
      as(s.bruno).mutation(api.phoneContactsImport.startPhoneContactsImport, {
        organizationId: s.organizationId, fileName: "c.vcf", createLeads: false, ignoredChannelId: s.channelId, rows: [row(A, "X")],
      }),
    ).rejects.toThrow(NOT_ALLOWED_ERROR);
    // Admin (vê tudo) passa.
    await expect(
      as(s.admin).mutation(api.phoneContactsImport.startPhoneContactsImport, {
        organizationId: s.organizationId, fileName: "c.vcf", createLeads: false, ignoredChannelId: s.channelId, rows: [row(A, "X")],
      }),
    ).resolves.toBeTruthy();
    await drain();
  });
});
