/// <reference types="vite/client" />
/**
 * Carteira por responsável — matriz de LEITURA por membro (listas e detalhes de conversa).
 * Mutations, autorizadores internos, grupos, arquivos e Nova conversa: `memberScopeMatrix2.test.ts`.
 *
 * Para cada função: B no que é de A recebe o formato de "não encontrado" e nenhum marcador de A
 * aparece no JSON; A vê; admin e gerente veem os dois; com o módulo desligado B recebe o mesmo
 * que o admin (zero mudança). Mais as regras 2/3 (atribuída / lead atribuído), fail-closed
 * (sem número, número sem dono), troca de dono e a paginação por índice do restrito.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest } from "convex-test";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { MARK, seedMatrix, asMember, type Seed, type T, type Who } from "./lib/memberScopeMatrix.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: T;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const A_MARKERS = [MARK.A.contact, MARK.A.lead, MARK.A.text, MARK.A.phone, "SEGREDO-DO-A", "GRUPO-SEGREDO-DO-A"];
function expectNoA(result: unknown, s: Seed) {
  const json = JSON.stringify(result);
  for (const m of [...A_MARKERS, s.tA.conversationId, s.tA.messageId, s.groupConversationId]) {
    expect(json, `vazou ${m}`).not.toContain(m);
  }
}

/** Contorno do fake de search index do convex-test (quebra em doc com o campo do índice ausente). */
async function fillSearchMirrors() {
  await t.run(async (ctx) => {
    for (const m of await ctx.db.query("messages").collect()) {
      await ctx.db.patch(m._id, { transcriptText: m.transcriptText ?? "", imageDescription: m.imageDescription ?? "" });
    }
  });
}

const listConv = async (s: Seed, m: Who, extra: Record<string, unknown> = {}) =>
  (await asMember(t, m).query(api.conversations.getConversations, { organizationId: s.organizationId, ...extra })) as Array<{
    _id: Id<"conversations">;
  }>;
const ids = (rows: Array<{ _id: string }>) => rows.map((r) => r._id).sort();

/** Conjuntos esperados com o módulo ligado (lista padrão, ativas). */
function visibleSets(s: Seed) {
  const all = [
    s.tA.conversationId, s.tB.conversationId, s.tN.conversationId, s.tAssigned.conversationId,
    s.tLeadA.conversationId, s.tLegacy.conversationId, s.groupConversationId,
  ];
  return {
    all: [...all].sort(),
    A: [s.tA.conversationId, s.groupConversationId, s.tAssigned.conversationId, s.tLeadA.conversationId].sort(),
    B: [s.tB.conversationId, s.tAssigned.conversationId, s.tLeadA.conversationId].sort(),
  };
}

describe("getConversations", () => {
  test("lista padrão: B sem nada de A; A, admin e gerente; C sem número não vê nada", async () => {
    const s = await seedMatrix(t);
    const sets = visibleSets(s);
    const b = await listConv(s, s.B);
    expect(ids(b)).toEqual(sets.B);
    expectNoA(b, s);
    expect(ids(await listConv(s, s.A))).toEqual(sets.A);
    expect(ids(await listConv(s, s.admin))).toEqual(sets.all);
    expect(ids(await listConv(s, s.manager))).toEqual(sets.all);
    expect(ids(await listConv(s, s.ai))).toEqual(sets.all);
    expect(await listConv(s, s.C)).toEqual([]);
  });

  test("filtros: arquivadas, não lidas, número próprio/alheio, lead, etapa, tipo de contato, minhas", async () => {
    const s = await seedMatrix(t);
    const sets = visibleSets(s);
    // Cada filtro tem de casar a conversa de A na visão do admin (senão a ausência para B não prova nada).
    const cases: Array<{ name: string; args: Record<string, unknown>; A: string[]; B: string[]; adminMust?: string }> = [
      { name: "unreadOnly", args: { unreadOnly: true }, A: sets.A.filter((id) => id !== s.groupConversationId), B: sets.B },
      { name: "chA", args: { channelConfigId: s.chA }, A: [s.tA.conversationId, s.groupConversationId].sort(), B: [] },
      { name: "chB", args: { channelConfigId: s.chB }, A: [s.tAssigned.conversationId, s.tLeadA.conversationId].sort(), B: sets.B, adminMust: s.tB.conversationId },
      { name: "leadId A", args: { leadId: s.tA.leadId }, A: [s.tA.conversationId], B: [] },
      { name: "stageId", args: { stageId: s.stageId }, A: sets.A.filter((id) => id !== s.groupConversationId), B: sets.B },
      { name: "relation leads", args: { relation: "leads" }, A: sets.A.filter((id) => id !== s.groupConversationId), B: sets.B },
      { name: "mine", args: { mine: true }, A: [s.tAssigned.conversationId, s.tLeadA.conversationId].sort(), B: [], adminMust: "" },
    ];
    for (const c of cases) {
      const admin = await listConv(s, s.admin, c.args);
      const must = c.adminMust ?? s.tA.conversationId;
      if (must) expect(ids(admin), `${c.name}: o filtro precisa casar na visão do admin`).toContain(must);
      const b = await listConv(s, s.B, c.args);
      expectNoA(b, s);
      expect(ids(b), `${c.name} (B)`).toEqual(c.B);
      expect(ids(await listConv(s, s.A, c.args)), `${c.name} (A)`).toEqual(c.A);
      const mgr = await listConv(s, s.manager, c.args);
      if (c.name !== "mine") expect(ids(mgr), `${c.name} (gerente)`).toEqual(ids(admin));
    }

    // Arquivadas: arquiva a de A e a de B.
    await t.run(async (ctx) => {
      await ctx.db.patch(s.tA.conversationId, { archivedAt: Date.now() });
      await ctx.db.patch(s.tB.conversationId, { archivedAt: Date.now() });
    });
    const bArch = await listConv(s, s.B, { archived: true });
    expect(ids(bArch)).toEqual([s.tB.conversationId]);
    expectNoA(bArch, s);
    expect(ids(await listConv(s, s.A, { archived: true }))).toEqual([s.tA.conversationId]);
    expect(ids(await listConv(s, s.admin, { archived: true }))).toEqual([s.tA.conversationId, s.tB.conversationId].sort());
  });

  test("demais filtros (setor, canal, IA, responsável do lead, sem setor, atribuídas a mim): B nunca recebe a de A", async () => {
    const s = await seedMatrix(t);
    for (const args of [
      { departmentId: s.departmentId },
      { channel: "whatsapp" },
      { ai: "off" },
      { ai: "on" },
      { assignedTo: s.A.memberId },
      { noDepartment: true },
      { assignedToMe: true },
    ] as Record<string, unknown>[]) {
      const b = await listConv(s, s.B, args);
      expectNoA(b, s);
      for (const row of ids(b)) expect(visibleSets(s).B, JSON.stringify(args)).toContain(row);
      const a = await listConv(s, s.A, args);
      for (const row of ids(a)) expect(visibleSets(s).A, JSON.stringify(args)).toContain(row);
      if (args.assignedToMe) continue; // relativo a quem chama: o "meu" do admin é outro conjunto
      const admin = ids(await listConv(s, s.admin, args));
      for (const row of ids(a)) expect(admin, JSON.stringify(args)).toContain(row);
    }
    // Setor e canal casam a de A: A recebe, B não.
    expect(ids(await listConv(s, s.A, { departmentId: s.departmentId }))).toContain(s.tA.conversationId);
    expect(ids(await listConv(s, s.A, { channel: "whatsapp" }))).toContain(s.tA.conversationId);
  });

  test("módulo desligado: B recebe exatamente o que o admin recebe", async () => {
    const s = await seedMatrix(t, { moduleOn: false });
    for (const args of [
      {},
      { unreadOnly: true },
      { channelConfigId: s.chA },
      { leadId: s.tA.leadId },
      { stageId: s.stageId },
      { relation: "leads" },
      { archived: true },
    ]) {
      const admin = await listConv(s, s.admin, args);
      expect(await listConv(s, s.B, args), JSON.stringify(args)).toEqual(admin);
      expect(await listConv(s, s.C, args), JSON.stringify(args)).toEqual(admin);
    }
    expect(ids(await listConv(s, s.B))).toEqual(visibleSets(s).all);
  });
});

describe("getInboxUnreadCount", () => {
  test("restrito soma só a carteira (números + atribuídas); admin a org; módulo desligado = org", async () => {
    const s = await seedMatrix(t);
    const count = (m: Who) => asMember(t, m).query(api.conversations.getInboxUnreadCount, { organizationId: s.organizationId });
    // Seis conversas diretas com 3 não lidas cada; a sala não tem contador.
    expect(await count(s.admin)).toBe(18);
    expect(await count(s.manager)).toBe(18);
    // B: chB = tB + tAssigned + tLeadA.
    expect(await count(s.B)).toBe(9);
    // A: chA (tA) + atribuída (tAssigned). O lead atribuído fica fora do badge de propósito.
    expect(await count(s.A)).toBe(6);
    expect(await count(s.C)).toBe(0);

    const off = await seedMatrix(t, { moduleOn: false });
    const countOff = (m: Who) => asMember(t, m).query(api.conversations.getInboxUnreadCount, { organizationId: off.organizationId });
    expect(await countOff(off.B)).toBe(await countOff(off.admin));
    expect(await countOff(off.B)).toBe(18);
  });
});

describe("detalhe de conversa", () => {
  test("getConversationById / getConversationPresence / getMessages: B null/[], A e chefes veem", async () => {
    const s = await seedMatrix(t);
    const conv = (m: Who, id: Id<"conversations">) => asMember(t, m).query(api.conversations.getConversationById, { conversationId: id });
    const pres = (m: Who, id: Id<"conversations">) => asMember(t, m).query(api.conversations.getConversationPresence, { conversationId: id });
    const msgs = (m: Who, id: Id<"conversations">) => asMember(t, m).query(api.conversations.getMessages, { conversationId: id });

    expect(await conv(s.B, s.tA.conversationId)).toBeNull();
    expect(await pres(s.B, s.tA.conversationId)).toBeNull();
    expect(await msgs(s.B, s.tA.conversationId)).toEqual([]);

    const aConv = await conv(s.A, s.tA.conversationId);
    expect(JSON.stringify(aConv)).toContain(MARK.A.contact);
    expect(await pres(s.A, s.tA.conversationId)).toMatchObject({ state: "composing" });
    const aMsgs = await msgs(s.A, s.tA.conversationId);
    expect(aMsgs.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(aMsgs)).toContain(MARK.A.text);

    for (const boss of [s.admin, s.manager]) {
      for (const id of [s.tA.conversationId, s.tB.conversationId]) {
        expect(await conv(boss, id)).not.toBeNull();
        expect(await pres(boss, id)).not.toBeNull();
        expect((await msgs(boss, id)).length).toBeGreaterThanOrEqual(2);
      }
    }
    // A não vê a de B (simetria).
    expect(await conv(s.A, s.tB.conversationId)).toBeNull();
    expect(await msgs(s.A, s.tB.conversationId)).toEqual([]);
  });

  test("módulo desligado: B no que é de A recebe o mesmo que o admin", async () => {
    const s = await seedMatrix(t, { moduleOn: false });
    const id = s.tA.conversationId;
    expect(await asMember(t, s.B).query(api.conversations.getConversationById, { conversationId: id })).toEqual(
      await asMember(t, s.admin).query(api.conversations.getConversationById, { conversationId: id })
    );
    expect(await asMember(t, s.B).query(api.conversations.getConversationPresence, { conversationId: id })).toEqual(
      await asMember(t, s.admin).query(api.conversations.getConversationPresence, { conversationId: id })
    );
    expect(await asMember(t, s.B).query(api.conversations.getMessages, { conversationId: id })).toEqual(
      await asMember(t, s.admin).query(api.conversations.getMessages, { conversationId: id })
    );
  });

  test("getTypingConversations: B sem a de A; A com a dele; desligado = admin", async () => {
    const s = await seedMatrix(t);
    const since = Date.now() - 10_000;
    const typing = async (m: Who, org: Id<"organizations"> = s.organizationId) =>
      (await asMember(t, m).query(api.conversations.getTypingConversations, { organizationId: org, since }))
        .map((r) => r.conversationId)
        .sort();
    const b = await typing(s.B);
    expect(b).toEqual([s.tB.conversationId, s.tAssigned.conversationId, s.tLeadA.conversationId].sort());
    expect(b).not.toContain(s.tA.conversationId);
    expect(await typing(s.A)).toContain(s.tA.conversationId);
    expect(await typing(s.A)).not.toContain(s.tB.conversationId);
    expect((await typing(s.admin)).length).toBe(6);

    const off = await seedMatrix(t, { moduleOn: false });
    expect(await typing(off.B, off.organizationId)).toEqual(await typing(off.admin, off.organizationId));
  });
});

describe("busca", () => {
  test("searchMessages na org e numa conversa; searchConversationsByContact", async () => {
    const s = await seedMatrix(t);
    await fillSearchMirrors();
    const search = (m: Who, extra: Record<string, unknown> = {}) =>
      asMember(t, m).query(api.conversations.searchMessages, { organizationId: s.organizationId, searchQuery: "orcamento", ...extra });

    const adminHits = await search(s.admin);
    expect(JSON.stringify(adminHits)).toContain(MARK.A.text);
    expect(JSON.stringify(adminHits)).toContain(MARK.B.text);
    expect(JSON.stringify(await search(s.manager))).toContain(MARK.A.text);

    const bHits = await search(s.B);
    expect(JSON.stringify(bHits)).toContain(MARK.B.text);
    expectNoA(bHits, s);
    expect(JSON.stringify(bHits)).not.toContain("SEGREDO-SEM-DONO");
    expect(JSON.stringify(bHits)).not.toContain("SEGREDO-LEGADO");

    const aHits = await search(s.A);
    expect(JSON.stringify(aHits)).toContain(MARK.A.text);
    expect(JSON.stringify(aHits)).not.toContain(MARK.B.text);

    expect(await search(s.B, { conversationId: s.tA.conversationId })).toEqual([]);
    expect(JSON.stringify(await search(s.A, { conversationId: s.tA.conversationId }))).toContain(MARK.A.text);

    const byContact = (m: Who, q: string) =>
      asMember(t, m).query(api.conversations.searchConversationsByContact, { organizationId: s.organizationId, searchQuery: q });
    const bContact = await byContact(s.B, MARK.A.contact);
    expect(bContact).toEqual([]);
    expectNoA(bContact, s);
    expect(JSON.stringify(await byContact(s.A, MARK.A.contact))).toContain(s.tA.conversationId);
    expect(JSON.stringify(await byContact(s.admin, MARK.A.contact))).toContain(s.tA.conversationId);
    // Por telefone também.
    expect(await byContact(s.B, MARK.A.phone)).toEqual([]);
    expect(JSON.stringify(await byContact(s.A, MARK.A.phone))).toContain(s.tA.conversationId);
  });

  test("módulo desligado: busca de B = busca do admin", async () => {
    const s = await seedMatrix(t, { moduleOn: false });
    await fillSearchMirrors();
    for (const extra of [{}, { conversationId: s.tA.conversationId }]) {
      const args = { organizationId: s.organizationId, searchQuery: "orcamento", ...extra };
      expect(await asMember(t, s.B).query(api.conversations.searchMessages, args)).toEqual(
        await asMember(t, s.admin).query(api.conversations.searchMessages, args)
      );
    }
    const cArgs = { organizationId: s.organizationId, searchQuery: MARK.A.contact };
    expect(await asMember(t, s.B).query(api.conversations.searchConversationsByContact, cArgs)).toEqual(
      await asMember(t, s.admin).query(api.conversations.searchConversationsByContact, cArgs)
    );
  });
});

describe("regras 2 e 3, fail-closed, troca de dono", () => {
  test("atribuída a A / lead de A em chB: A e B veem; C (sem número) não", async () => {
    const s = await seedMatrix(t);
    for (const id of [s.tAssigned.conversationId, s.tLeadA.conversationId]) {
      for (const m of [s.A, s.B, s.admin]) {
        expect(await asMember(t, m).query(api.conversations.getConversationById, { conversationId: id })).not.toBeNull();
        expect((await asMember(t, m).query(api.conversations.getMessages, { conversationId: id })).length).toBeGreaterThan(0);
      }
      expect(await asMember(t, s.C).query(api.conversations.getConversationById, { conversationId: id })).toBeNull();
      expect(await asMember(t, s.C).query(api.conversations.getMessages, { conversationId: id })).toEqual([]);
    }
    expect(ids(await listConv(s, s.C))).toEqual([]);
  });

  test("sem número (legado) e número sem dono: invisíveis para A e B, visíveis ao admin", async () => {
    const s = await seedMatrix(t);
    for (const id of [s.tLegacy.conversationId, s.tN.conversationId]) {
      for (const m of [s.A, s.B, s.C]) {
        expect(await asMember(t, m).query(api.conversations.getConversationById, { conversationId: id })).toBeNull();
        expect(await asMember(t, m).query(api.conversations.getMessages, { conversationId: id })).toEqual([]);
        expect(ids(await listConv(s, m))).not.toContain(id);
      }
      expect(await asMember(t, s.admin).query(api.conversations.getConversationById, { conversationId: id })).not.toBeNull();
      expect(ids(await listConv(s, s.admin))).toContain(id);
    }
  });

  test("setChannelOwners(chA, [B]): A perde e B ganha na hora (lista, detalhe e mensagens)", async () => {
    const s = await seedMatrix(t);
    const id = s.tA.conversationId;
    expect(ids(await listConv(s, s.A))).toContain(id);
    expect(ids(await listConv(s, s.B))).not.toContain(id);

    await asMember(t, s.admin).mutation(api.channelConfigs.setChannelOwners, { channelConfigId: s.chA, ownerMemberIds: [s.B.memberId] });

    expect(ids(await listConv(s, s.A))).not.toContain(id);
    expect(await asMember(t, s.A).query(api.conversations.getConversationById, { conversationId: id })).toBeNull();
    expect(await asMember(t, s.A).query(api.conversations.getMessages, { conversationId: id })).toEqual([]);

    expect(ids(await listConv(s, s.B))).toContain(id);
    expect(await asMember(t, s.B).query(api.conversations.getConversationById, { conversationId: id })).not.toBeNull();
    expect((await asMember(t, s.B).query(api.conversations.getMessages, { conversationId: id })).length).toBeGreaterThan(0);
  });
});

describe("paginação do restrito", () => {
  test("60 conversas mais novas em chB: A com limit 5 recebe exatamente as 5 mais recentes dele", async () => {
    const s = await seedMatrix(t);
    await t.run(async (ctx) => {
      const now = Date.now();
      // Mais 3 de A em chA (A passa a ter 7 visíveis), todas mais velhas que as 60 de chB.
      for (let i = 0; i < 3; i++) {
        await ctx.db.insert("conversations", {
          organizationId: s.organizationId, leadId: s.tA.leadId, channel: "whatsapp", channelConfigId: s.chA,
          status: "active", messageCount: 0, lastMessageAt: now - 50_000 + i, createdAt: now, updatedAt: now,
        });
      }
      for (let i = 0; i < 60; i++) {
        await ctx.db.insert("conversations", {
          organizationId: s.organizationId, leadId: s.tB.leadId, channel: "whatsapp", channelConfigId: s.chB,
          status: "active", messageCount: 0, lastMessageAt: now + 1_000 + i, createdAt: now, updatedAt: now,
        });
      }
    });
    const everything = (await asMember(t, s.admin).query(api.conversations.getConversations, {
      organizationId: s.organizationId, limit: 100,
    })) as Array<{ _id: string; channelConfigId?: string; assignedTo?: string; lead?: { assignedTo?: string } | null; lastMessageAt?: number }>;
    const mine = everything.filter(
      (c) => c.channelConfigId === s.chA || c.assignedTo === s.A.memberId || c.lead?.assignedTo === s.A.memberId
    );
    expect(mine.length).toBe(7);
    const expected = mine.slice(0, 5).map((c) => c._id);

    const page = await listConv(s, s.A, { limit: 5 });
    expect(page.map((c) => c._id)).toEqual(expected);
    // E a 1ª página do admin com o mesmo limite é toda de chB (prova que um "take 5 e filtra" daria vazio).
    const adminPage = (await asMember(t, s.admin).query(api.conversations.getConversations, {
      organizationId: s.organizationId, limit: 5,
    })) as Array<{ channelConfigId?: string }>;
    expect(adminPage.every((c) => c.channelConfigId === s.chB)).toBe(true);
  });
});
