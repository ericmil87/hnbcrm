/// <reference types="vite/client" />
/**
 * Carteira por responsável (módulo `memberScope`) — contatos, repasses, supressão, importação do
 * celular e `createConversation`. Corretores A e B (cada um com o seu número) concorrem entre si:
 * nada do cliente de um pode aparecer para o outro (nome, telefone, id, resumo do repasse).
 * C é agente sem nada. Admin e gerente veem tudo. Módulo desligado = B vê o mesmo que o admin.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { buildSearchText } from "./lib/searchText";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

const PHONE_A = "5511987650001";
const PHONE_B = "5511987650002";
const PHONE_SHARED = "5511987650003";
const PHONE_MANUAL_A = "5511987650004";
const EMAIL_A = "segredo-do-a@example.test";

/** Tudo que é do A e não pode aparecer para B nem C. */
const A_SECRETS = ["SEGREDO-DO-A", "87650001", "MANUAL-DO-A", "87650004", "SEGREDO-HANDOFF-A", "LEAD-DO-A", "LEAD-SHARED-A", EMAIL_A];

async function seed(opts: { moduleOn?: boolean } = {}) {
  const moduleOn = opts.moduleOn ?? true;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Corretores",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { memberScope: moduleOn } },
      createdAt: now,
      updatedAt: now,
    });
    const mk = async (name: string, role: "admin" | "manager" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name,
        role,
        type: "human",
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const A = await mk("CorretorA", "agent");
    const B = await mk("CorretorB", "agent");
    const C = await mk("CorretorC", "agent");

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
    const chA = await channel("Número A", A.memberId);
    const chB = await channel("Número B", B.memberId);

    const boardId = await ctx.db.insert("boards", {
      organizationId,
      name: "Funil",
      color: "#3b82f6",
      isDefault: true,
      order: 0,
      createdAt: now,
      updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId,
      boardId,
      name: "Novo",
      color: "#6366f1",
      order: 0,
      isClosedWon: false,
      isClosedLost: false,
      createdAt: now,
      updatedAt: now,
    });

    const contact = async (firstName: string, phone: string, extra: { email?: string; createdByMemberId?: Id<"teamMembers"> } = {}) =>
      await ctx.db.insert("contacts", {
        organizationId,
        firstName,
        phone,
        ...extra,
        tags: [],
        searchText: buildSearchText({ firstName, phone, email: extra.email }) || undefined,
        createdAt: now,
        updatedAt: now,
      });
    const lead = async (title: string, contactId: Id<"contacts">, channelConfigId: Id<"channelConfigs">) =>
      await ctx.db.insert("leads", {
        organizationId,
        title,
        contactId,
        channelConfigId,
        boardId,
        stageId,
        value: 0,
        currency: "BRL",
        priority: "medium",
        temperature: "warm",
        tags: [],
        customFields: {},
        conversationStatus: "active",
        lastActivityAt: now,
        createdAt: now,
        updatedAt: now,
      });
    const conversation = async (leadId: Id<"leads">, channelConfigId: Id<"channelConfigs">) =>
      await ctx.db.insert("conversations", {
        organizationId,
        leadId,
        channel: "whatsapp",
        channelConfigId,
        status: "active",
        lastMessageAt: now,
        messageCount: 0,
        createdAt: now,
        updatedAt: now,
      });

    const cA = await contact("SEGREDO-DO-A", PHONE_A, { email: EMAIL_A });
    const lA = await lead("LEAD-DO-A", cA, chA);
    const convA = await conversation(lA, chA);

    const cB = await contact("CLIENTE-DO-B", PHONE_B);
    const lB = await lead("LEAD-DO-B", cB, chB);
    const convB = await conversation(lB, chB);

    const cShared = await contact("COMPARTILHADO", PHONE_SHARED);
    const lSA = await lead("LEAD-SHARED-A", cShared, chA);
    const lSB = await lead("LEAD-SHARED-B", cShared, chB);

    const cManualA = await contact("MANUAL-DO-A", PHONE_MANUAL_A, { createdByMemberId: A.memberId });

    const handoff = async (
      leadId: Id<"leads">,
      conversationId: Id<"conversations"> | undefined,
      toMemberId: Id<"teamMembers"> | undefined,
      summary: string,
    ) =>
      await ctx.db.insert("handoffs", {
        organizationId,
        leadId,
        conversationId,
        fromMemberId: admin.memberId,
        toMemberId,
        reason: "ajuda",
        summary,
        suggestedActions: [],
        origin: "human",
        status: "pending",
        createdAt: now,
      });
    const hA = await handoff(lA, convA, A.memberId, "SEGREDO-HANDOFF-A");
    const hB = await handoff(lB, convB, B.memberId, "SEGREDO-HANDOFF-B");
    const hBcast = await handoff(lSB, undefined, undefined, "SEGREDO-BCAST-B");

    return {
      organizationId, admin, manager, A, B, C, chA, chB, boardId, stageId,
      cA, lA, convA, cB, lB, convB, cShared, lSA, lSB, cManualA, hA, hB, hBcast,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
type M = { userId: Id<"users"> };
const as = (m: M) => t.withIdentity({ subject: `${m.userId}|s1` });

const expectNoSecretsOfA = (value: unknown, s: Seed) => {
  const json = JSON.stringify(value);
  for (const secret of [...A_SECRETS, s.cA, s.cManualA, s.lA, s.lSA, s.hA, s.convA]) {
    expect(json).not.toContain(secret);
  }
};

const ids = (rows: Array<{ _id: string }>) => rows.map((r) => r._id).sort();

const auditsFor = async (entityId: string) =>
  await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((a) => a.entityId === entityId));
const activitiesFor = async (leadId: Id<"leads">) =>
  await t.run(async (ctx) =>
    await ctx.db.query("activities").withIndex("by_lead_and_created", (q) => q.eq("leadId", leadId)).collect(),
  );

describe("contatos: leitura", () => {
  test("getContacts: cada corretor só vê a carteira; admin e gerente veem tudo", async () => {
    const s = await seed();
    const listB = await as(s.B).query(api.contacts.getContacts, { organizationId: s.organizationId });
    expect(ids(listB)).toEqual([s.cB, s.cShared].sort());
    expectNoSecretsOfA(listB, s);

    const listA = await as(s.A).query(api.contacts.getContacts, { organizationId: s.organizationId });
    expect(ids(listA)).toEqual([s.cA, s.cShared].sort());

    expect(await as(s.C).query(api.contacts.getContacts, { organizationId: s.organizationId })).toEqual([]);

    const all = [s.cA, s.cB, s.cShared, s.cManualA].sort();
    expect(ids(await as(s.admin).query(api.contacts.getContacts, { organizationId: s.organizationId }))).toEqual(all);
    expect(ids(await as(s.manager).query(api.contacts.getContacts, { organizationId: s.organizationId }))).toEqual(all);

    // Filtro de tipo continua valendo no caminho do restrito.
    const leadsB = await as(s.B).query(api.contacts.getContacts, { organizationId: s.organizationId, relation: "leads" });
    expect(ids(leadsB)).toEqual([s.cB, s.cShared].sort());
    expect(await as(s.B).query(api.contacts.getContacts, { organizationId: s.organizationId, relation: "personal" })).toEqual([]);
  });

  test("getContact / getContactEnrichmentGaps / getContactWithLeads: fora da carteira = null", async () => {
    const s = await seed();
    for (const fn of [api.contacts.getContact, api.contacts.getContactEnrichmentGaps, api.contacts.getContactWithLeads]) {
      expect(await as(s.B).query(fn, { contactId: s.cA })).toBeNull();
      expect(await as(s.B).query(fn, { contactId: s.cManualA })).toBeNull();
      expect(await as(s.C).query(fn, { contactId: s.cB })).toBeNull();
      expect(await as(s.A).query(fn, { contactId: s.cA })).toMatchObject({ _id: s.cA });
      // Criado à mão pelo A, sem lead: abre por id para ele.
      expect(await as(s.A).query(fn, { contactId: s.cManualA })).toMatchObject({ _id: s.cManualA });
      expect(await as(s.admin).query(fn, { contactId: s.cA })).toMatchObject({ _id: s.cA });
      expect(await as(s.manager).query(fn, { contactId: s.cManualA })).toMatchObject({ _id: s.cManualA });
    }
  });

  test("getContactWithLeads: contato com lead de cada corretor mostra só o lead de quem lê", async () => {
    const s = await seed();
    const forA = await as(s.A).query(api.contacts.getContactWithLeads, { contactId: s.cShared });
    expect(forA!.leads.map((l: any) => l._id)).toEqual([s.lSA]);
    const forB = await as(s.B).query(api.contacts.getContactWithLeads, { contactId: s.cShared });
    expect(forB!.leads.map((l: any) => l._id)).toEqual([s.lSB]);
    expectNoSecretsOfA(forB, s);
    const forAdmin = await as(s.admin).query(api.contacts.getContactWithLeads, { contactId: s.cShared });
    expect(forAdmin!.leads.map((l: any) => l._id).sort()).toEqual([s.lSA, s.lSB].sort());
  });

  test("searchContacts: o restrito não acha contato de colega", async () => {
    const s = await seed();
    const term = { organizationId: s.organizationId, searchText: "segredo" };
    const forB = await as(s.B).query(api.contacts.searchContacts, term);
    expect(forB).toEqual([]);
    expectNoSecretsOfA(forB, s);
    expect(ids(await as(s.A).query(api.contacts.searchContacts, term))).toEqual([s.cA]);
    expect(ids(await as(s.admin).query(api.contacts.searchContacts, term))).toEqual([s.cA]);
    // Busca pelo nome do contato criado à mão: só o criador (e quem vê tudo).
    const manual = { organizationId: s.organizationId, searchText: "manual" };
    expect(await as(s.B).query(api.contacts.searchContacts, manual)).toEqual([]);
    expect(ids(await as(s.A).query(api.contacts.searchContacts, manual))).toEqual([s.cManualA]);
    expect(ids(await as(s.manager).query(api.contacts.searchContacts, manual))).toEqual([s.cManualA]);
  });

  test("isContactOptedOut: contato fora da carteira responde null (mesmo de inexistente/não suprimido)", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: PHONE_A, source: "manual", createdAt: Date.now() });
    });
    expect(await as(s.B).query(api.optOuts.isContactOptedOut, { contactId: s.cA })).toBeNull();
    expect(await as(s.A).query(api.optOuts.isContactOptedOut, { contactId: s.cA })).toMatchObject({ source: "manual" });
    expect(await as(s.admin).query(api.optOuts.isContactOptedOut, { contactId: s.cA })).toMatchObject({ source: "manual" });
  });
});

describe("contatos: escrita", () => {
  test("updateContact / updateContactPhoto / setContactRelation: recusados sem escrita nem audit", async () => {
    const s = await seed();
    await expect(as(s.B).mutation(api.contacts.updateContact, { contactId: s.cA, firstName: "HACK" })).rejects.toThrow(
      "Contact not found",
    );
    await expect(as(s.B).mutation(api.contacts.updateContactPhoto, { contactId: s.cA })).rejects.toThrow("Contact not found");
    await expect(
      as(s.B).mutation(api.contacts.setContactRelation, { contactId: s.cA, relation: "personal" }),
    ).rejects.toThrow("Contato não encontrado");
    const cA = await t.run(async (ctx) => await ctx.db.get(s.cA));
    expect(cA?.firstName).toBe("SEGREDO-DO-A");
    expect(cA?.relation).toBeUndefined();
    expect(await auditsFor(s.cA)).toHaveLength(0);
    expect(await activitiesFor(s.lA)).toHaveLength(0);
    const lA = await t.run(async (ctx) => await ctx.db.get(s.lA));
    expect(lA?.archivedAt).toBeUndefined();

    // O dono edita normalmente.
    await as(s.A).mutation(api.contacts.updateContact, { contactId: s.cA, lastName: "Silva" });
    expect((await t.run(async (ctx) => await ctx.db.get(s.cA)))?.lastName).toBe("Silva");
  });

  test("setContactRelation: Desfazer de um restrito não restaura lead de colega", async () => {
    const s = await seed();
    await expect(
      as(s.B).mutation(api.contacts.setContactRelation, { contactId: s.cShared, relation: null, restoreLeadIds: [s.lSA] }),
    ).rejects.toThrow(/outro responsável/);
  });

  test("bulkSetContactRelation: contato fora da carteira = not_found, sem escrita", async () => {
    const s = await seed();
    const out = await as(s.B).mutation(api.contacts.bulkSetContactRelation, {
      organizationId: s.organizationId,
      contactIds: [s.cA, s.cB],
      relation: "supplier",
    });
    expect(out.notFound).toBe(1);
    expect(out.changed).toBe(1);
    expect(out.items.find((i) => i.contactId === s.cA)?.status).toBe("not_found");
    expect((await t.run(async (ctx) => await ctx.db.get(s.cA)))?.relation).toBeUndefined();
    expect(await auditsFor(s.cA)).toHaveLength(0);
    expect(await activitiesFor(s.lA)).toHaveLength(0);
    await expect(
      as(s.B).mutation(api.contacts.bulkSetContactRelation, {
        organizationId: s.organizationId,
        contactIds: [s.cShared],
        relation: null,
        restoreLeadIds: [s.lSA],
      }),
    ).rejects.toThrow("Lead não pertence aos contatos selecionados");
  });

  test("createContact: carimba o criador só para o restrito", async () => {
    const s = await seed();
    const byB = await as(s.B).mutation(api.contacts.createContact, { organizationId: s.organizationId, firstName: "Novo B", phone: PHONE_A });
    const byAdmin = await as(s.admin).mutation(api.contacts.createContact, { organizationId: s.organizationId, firstName: "Novo Admin" });
    const [docB, docAdmin] = await t.run(async (ctx) => [await ctx.db.get(byB), await ctx.db.get(byAdmin)]);
    // Telefone repetido não deduplica (comportamento de sempre): contato novo, nada do cA volta.
    expect(byB).not.toBe(s.cA);
    expect(docB?.createdByMemberId).toBe(s.B.memberId);
    expect(docAdmin && "createdByMemberId" in docAdmin).toBe(false);
    expect(await as(s.B).query(api.contacts.getContact, { contactId: byB })).toMatchObject({ _id: byB });

    const off = await seed({ moduleOn: false });
    const byAgentOff = await as(off.B).mutation(api.contacts.createContact, { organizationId: off.organizationId, firstName: "X" });
    const docOff = await t.run(async (ctx) => await ctx.db.get(byAgentOff));
    expect(docOff && "createdByMemberId" in docOff).toBe(false);
  });

  test("findOrCreateContact: exige login; restrito nunca recebe o id de contato alheio", async () => {
    const s = await seed();
    const before = await t.run(async (ctx) => (await ctx.db.query("contacts").collect()).length);
    await expect(
      t.mutation(api.contacts.findOrCreateContact, { organizationId: s.organizationId, email: EMAIL_A }),
    ).rejects.toThrow();
    expect(await t.run(async (ctx) => (await ctx.db.query("contacts").collect()).length)).toBe(before);

    const byB = await as(s.B).mutation(api.contacts.findOrCreateContact, { organizationId: s.organizationId, email: EMAIL_A });
    expect(byB).not.toBe(s.cA);
    const docB = await t.run(async (ctx) => await ctx.db.get(byB));
    expect(docB?.createdByMemberId).toBe(s.B.memberId);
    const byPhone = await as(s.B).mutation(api.contacts.findOrCreateContact, { organizationId: s.organizationId, phone: PHONE_A });
    expect(byPhone).not.toBe(s.cA);

    expect(await as(s.A).mutation(api.contacts.findOrCreateContact, { organizationId: s.organizationId, phone: PHONE_A })).toBe(s.cA);
    expect(await as(s.admin).mutation(api.contacts.findOrCreateContact, { organizationId: s.organizationId, email: EMAIL_A })).toBe(s.cA);
  });
});

describe("importação do celular", () => {
  const row = (key: string, phone: string) => ({ key, phones: [phone], emails: [] });

  test("matchPhoneContacts: contato de colega volta como 'sem correspondência'", async () => {
    const s = await seed();
    const rows = [row("1", PHONE_A), row("2", PHONE_B), row("3", PHONE_MANUAL_A)];
    const forB = await as(s.B).query(api.phoneContactsImport.matchPhoneContacts, { organizationId: s.organizationId, rows });
    expect(forB.map((m) => m.key)).toEqual(["2"]);
    expectNoSecretsOfA(forB, s);
    const forA = await as(s.A).query(api.phoneContactsImport.matchPhoneContacts, { organizationId: s.organizationId, rows });
    expect(forA.map((m) => m.key)).toEqual(["1", "3"]);
    expect(await as(s.C).query(api.phoneContactsImport.matchPhoneContacts, { organizationId: s.organizationId, rows })).toEqual([]);
    const forAdmin = await as(s.admin).query(api.phoneContactsImport.matchPhoneContacts, { organizationId: s.organizationId, rows });
    expect(forAdmin.map((m) => m.key)).toEqual(["1", "2", "3"]);
  });

  test("import do restrito: linha com telefone de contato alheio é pulada como linha inválida", async () => {
    const s = await seed();
    const jobId = await as(s.B).mutation(api.phoneContactsImport.startPhoneContactsImport, {
      organizationId: s.organizationId,
      fileName: "agenda.vcf",
      createLeads: false,
      useAgendaNames: true,
      rows: [
        { firstName: "HACK", phones: [PHONE_A], emails: [], choice: "personal" },
        { firstName: "Invalido", phones: ["12"], emails: [], choice: "lead" },
        { firstName: "Novo do B", phones: ["5511987650009"], emails: [], choice: "lead" },
      ],
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const cA = await t.run(async (ctx) => await ctx.db.get(s.cA));
    expect(cA?.firstName).toBe("SEGREDO-DO-A");
    expect(cA?.tags).toEqual([]);
    expect(cA?.relation).toBeUndefined();
    expect((await t.run(async (ctx) => await ctx.db.get(s.lA)))?.archivedAt).toBeUndefined();

    const batches = await t.run(async (ctx) =>
      (await ctx.db.query("importJobBatches").collect()).filter((b) => b.jobId === jobId),
    );
    const errors = batches.flatMap((b) => b.errors);
    const updated = batches.flatMap((b) => b.updated);
    expect(updated).toEqual([]);
    expect(errors.find((e) => e.row === 1)?.message).toBe(errors.find((e) => e.row === 2)?.message);

    const job = await as(s.B).query(api.phoneContactsImport.getPhoneContactsImport, { organizationId: s.organizationId, jobId });
    expect(job?.progress).toMatchObject({ created: 1, updated: 0, failed: 2 });
    // O contato novo é do B (carimbo do criador): ele o vê por id.
    const created = batches.flatMap((b) => b.createdIds)[0] as Id<"contacts">;
    expect((await t.run(async (ctx) => await ctx.db.get(created)))?.createdByMemberId).toBe(s.B.memberId);
    expect(await as(s.B).query(api.contacts.getContact, { contactId: created })).toMatchObject({ _id: created });
  });
});

describe("repasses", () => {
  test("getHandoffs e getPendingHandoffCount: só os visíveis para o restrito", async () => {
    const s = await seed();
    const listB = await as(s.B).query(api.handoffs.getHandoffs, { organizationId: s.organizationId });
    expect(ids(listB)).toEqual([s.hB, s.hBcast].sort());
    expectNoSecretsOfA(listB, s);
    expect(ids(await as(s.A).query(api.handoffs.getHandoffs, { organizationId: s.organizationId }))).toEqual([s.hA]);
    expect(await as(s.C).query(api.handoffs.getHandoffs, { organizationId: s.organizationId, status: "pending" })).toEqual([]);
    const all = [s.hA, s.hB, s.hBcast].sort();
    expect(ids(await as(s.admin).query(api.handoffs.getHandoffs, { organizationId: s.organizationId }))).toEqual(all);
    expect(ids(await as(s.manager).query(api.handoffs.getHandoffs, { organizationId: s.organizationId }))).toEqual(all);

    const count = (m: M) => as(m).query(api.handoffs.getPendingHandoffCount, { organizationId: s.organizationId });
    expect(await count(s.B)).toBe(2);
    expect(await count(s.A)).toBe(1);
    expect(await count(s.C)).toBe(0);
    expect(await count(s.admin)).toBe(3);
    expect(await count(s.manager)).toBe(3);
  });

  test("repasse dirigido ao membro é visível mesmo com lead de outro", async () => {
    const s = await seed();
    const hToC = await t.run(async (ctx) =>
      await ctx.db.insert("handoffs", {
        organizationId: s.organizationId,
        leadId: s.lB,
        fromMemberId: s.admin.memberId,
        toMemberId: s.C.memberId,
        reason: "para C",
        suggestedActions: [],
        status: "pending",
        createdAt: Date.now(),
      }),
    );
    expect(ids(await as(s.C).query(api.handoffs.getHandoffs, { organizationId: s.organizationId }))).toEqual([hToC]);
    expect(await as(s.C).query(api.handoffs.getPendingHandoffCount, { organizationId: s.organizationId })).toBe(1);
  });

  test("getPendingHandoffForLead / ForConversation: null fora da carteira", async () => {
    const s = await seed();
    expect(await as(s.B).query(api.handoffs.getPendingHandoffForLead, { leadId: s.lA })).toBeNull();
    expect(await as(s.B).query(api.handoffs.getPendingHandoffForConversation, { conversationId: s.convA })).toBeNull();
    expect(await as(s.A).query(api.handoffs.getPendingHandoffForLead, { leadId: s.lA })).toMatchObject({ _id: s.hA });
    expect(await as(s.A).query(api.handoffs.getPendingHandoffForConversation, { conversationId: s.convA })).toMatchObject({ _id: s.hA });
    expect(await as(s.admin).query(api.handoffs.getPendingHandoffForLead, { leadId: s.lA })).toMatchObject({ _id: s.hA });
  });

  test("acceptHandoff / rejectHandoff / requestHandoff: recusados como inexistentes, sem escrita", async () => {
    const s = await seed();
    await expect(as(s.B).mutation(api.handoffs.acceptHandoff, { handoffId: s.hA })).rejects.toThrow("Handoff not found");
    await expect(as(s.B).mutation(api.handoffs.rejectHandoff, { handoffId: s.hA })).rejects.toThrow("Handoff not found");
    await expect(
      as(s.B).mutation(api.handoffs.requestHandoff, { leadId: s.lA, reason: "x", suggestedActions: [] }),
    ).rejects.toThrow("Lead not found");
    const [hA, lA, handoffs] = await t.run(async (ctx) => [
      await ctx.db.get(s.hA),
      await ctx.db.get(s.lA),
      await ctx.db.query("handoffs").withIndex("by_lead", (q) => q.eq("leadId", s.lA)).collect(),
    ] as const);
    expect(hA?.status).toBe("pending");
    expect(lA?.assignedTo).toBeUndefined();
    expect(lA?.handoffState).toBeUndefined();
    expect(handoffs).toHaveLength(1);
    expect(await auditsFor(s.hA)).toHaveLength(0);
    expect(await activitiesFor(s.lA)).toHaveLength(0);

    // O dono aceita: o lead passa a ser dele (comportamento de sempre).
    await as(s.A).mutation(api.handoffs.acceptHandoff, { handoffId: s.hA });
    expect((await t.run(async (ctx) => await ctx.db.get(s.lA)))?.assignedTo).toBe(s.A.memberId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });
});

describe("createConversation", () => {
  test("lead pelo número do corretor abre; lead de colega = 'Lead não encontrado'", async () => {
    const s = await seed();
    const convId = await as(s.A).mutation(api.conversations.createConversation, {
      organizationId: s.organizationId,
      leadId: s.lSA,
      channel: "internal",
    });
    expect(convId).toBeTruthy();
    await expect(
      as(s.B).mutation(api.conversations.createConversation, { organizationId: s.organizationId, leadId: s.lA, channel: "internal" }),
    ).rejects.toThrow("Lead não encontrado");
  });
});

describe("módulo desligado: o restrito vê o mesmo que o admin", () => {
  test("listas, busca, contagem, painel do contato e triagem", async () => {
    const s = await seed({ moduleOn: false });
    const org = { organizationId: s.organizationId };
    const both = async <T,>(fn: (m: M) => Promise<T>) => {
      expect(await fn(s.B)).toEqual(await fn(s.admin));
    };
    await both((m) => as(m).query(api.contacts.getContacts, org));
    await both((m) => as(m).query(api.contacts.searchContacts, { ...org, searchText: "segredo" }));
    await both((m) => as(m).query(api.contacts.getContactWithLeads, { contactId: s.cShared }));
    await both((m) => as(m).query(api.contacts.getContact, { contactId: s.cA }));
    await both((m) => as(m).query(api.handoffs.getHandoffs, org));
    await both((m) => as(m).query(api.handoffs.getPendingHandoffCount, org));
    await both((m) => as(m).query(api.handoffs.getPendingHandoffForLead, { leadId: s.lA }));
    await both((m) => as(m).query(api.optOuts.isContactOptedOut, { contactId: s.cA }));
    await both((m) =>
      as(m).query(api.phoneContactsImport.matchPhoneContacts, { ...org, rows: [{ key: "1", phones: [PHONE_A], emails: [] }] }),
    );
    expect((await as(s.B).query(api.contacts.getContacts, org)).length).toBe(4);
  });
});
