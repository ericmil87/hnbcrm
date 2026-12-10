/// <reference types="vite/client" />
/**
 * Carteira por responsável — correções da caça da rodada 23 (lote B): foto de contato e de membro,
 * tarefas por contato, vínculos de tarefa, comentário, prévia de Nova conversa, supressão e auditoria.
 * Por item: o restrito recusado/escondido, o dono do registro segue, admin e módulo desligado iguais.
 */
import { expect, test, beforeEach, afterEach, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { resolvePermissions } from "./lib/permissions";
import { insertFileRow } from "./lib/storageUsage";
import { MARK, seedMatrix, asMember, cancelPendingJobs, type Seed, type T } from "./lib/memberScopeMatrix.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: T;
beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
});

async function refused(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    return e instanceof Error ? `${e.message} ${(e as { data?: unknown }).data ?? ""}` : String(e);
  }
}

async function setup(opts: { moduleOn?: boolean } = {}) {
  const s = await seedMatrix(t, opts);
  const x = await t.run(async (ctx) => {
    const now = Date.now();
    const file = async (name: string, uploadedBy?: Id<"teamMembers">, extra: Record<string, unknown> = {}) => {
      const storageId = await ctx.storage.store(new Blob([name], { type: "image/png" }));
      return await insertFileRow(ctx, {
        organizationId: s.organizationId, storageId, name, mimeType: "image/png", size: 5, fileType: "other",
        ...(uploadedBy ? { uploadedBy } : {}), createdAt: now, ...extra,
      } as never);
    };
    const bFile = await file("b.png", s.B.memberId);
    const bFile2 = await file("b2.png", s.B.memberId);
    const docA = await file("docA.png", s.A.memberId, { fileType: "lead_document", leadId: s.tA.leadId });
    const commentA = await ctx.db.insert("taskComments", {
      organizationId: s.organizationId, taskId: s.taskA, authorId: s.A.memberId, authorType: "human",
      content: "COMENT-SEGREDO-DO-A", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId: s.organizationId, entityType: "lead", entityId: s.tA.leadId, action: "update",
      actorId: s.A.memberId, actorType: "human", description: "AUDIT-SEGREDO-DO-A", severity: "low", createdAt: now,
    } as never);
    // contato compartilhado: lead de A (chA) e lead de B (chB); tarefa do lead de A
    const contactId = await ctx.db.insert("contacts", {
      organizationId: s.organizationId, firstName: "Compartilhado", phone: "5511977776666", searchText: "compartilhado 5511977776666",
      tags: [], createdAt: now, updatedAt: now,
    });
    const lead = async (title: string, ch: Id<"channelConfigs">) =>
      await ctx.db.insert("leads", {
        organizationId: s.organizationId, title, contactId, boardId: s.boardId, stageId: s.stageId, value: 1, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now,
        channelConfigId: ch, createdAt: now, updatedAt: now,
      } as never);
    await lead("LEADCOMP-DO-B", s.chB);
    const leadSA = await lead("LEADCOMP-SEGREDO-DO-A", s.chA);
    const taskSA = await ctx.db.insert("tasks", {
      organizationId: s.organizationId, title: "TASKCOMP-SEGREDO-DO-A", type: "task", status: "pending", priority: "medium",
      leadId: leadSA, contactId, createdBy: s.A.memberId, assignedTo: s.A.memberId, dueDate: now + 3_600_000, createdAt: now, updatedAt: now,
    });
    const taskB = await ctx.db.insert("tasks", {
      organizationId: s.organizationId, title: "TASK-DO-B", type: "task", status: "pending", priority: "medium",
      contactId, createdBy: s.B.memberId, assignedTo: s.B.memberId, createdAt: now, updatedAt: now,
    });
    // supressão: contato de A (com contactId), contato de B, e um telefone sem contato criado por B
    await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: MARK.A.phone, contactId: s.tA.contactId, source: "manual", createdAt: now } as never);
    await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: MARK.B.phone, contactId: s.tB.contactId, source: "manual", createdAt: now } as never);
    await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5511955550000", source: "manual", createdBy: s.B.memberId, createdAt: now } as never);
    await ctx.db.insert("optOuts", { organizationId: s.organizationId, phone: "5511955551111", source: "manual", createdAt: now } as never);
    return { bFile, bFile2, docA, commentA, contactId, taskSA, taskB };
  });
  return { s, x };
}

const J = (v: unknown) => JSON.stringify(v) ?? "null";

// ───────── LEAK 6: foto do contato ─────────

test("foto de contato: restrito recusa arquivo de colega; o próprio arquivo e o admin seguem", async () => {
  const { s, x } = await setup();
  const B = asMember(t, s.B);
  expect(await refused(B.mutation(api.contacts.createContact, { organizationId: s.organizationId, firstName: "X", photoFileId: s.tA.fileId } as never))).not.toBeNull();
  expect(await refused(B.mutation(api.contacts.createContact, { organizationId: s.organizationId, firstName: "X", photoFileId: x.docA } as never))).not.toBeNull();
  expect(await refused(B.mutation(api.contacts.updateContact, { contactId: s.tB.contactId, photoFileId: s.tA.fileId } as never))).not.toBeNull();
  expect(await refused(B.mutation(api.contacts.updateContactPhoto, { contactId: s.tB.contactId, photoFileId: s.tA.fileId } as never))).not.toBeNull();
  expect(await refused(t.mutation(internal.contacts.internalUpdateContact, { contactId: s.tB.contactId, photoFileId: s.tA.fileId, teamMemberId: s.B.memberId } as never))).not.toBeNull();
  expect(await refused(t.mutation(internal.contacts.internalCreateContact, { organizationId: s.organizationId, firstName: "R", photoFileId: s.tA.fileId, teamMemberId: s.B.memberId } as never))).not.toBeNull();
  const after = await t.run((c) => c.db.get(s.tB.contactId));
  expect(after?.photoFileId).toBeUndefined();
  expect(after?.avatarUrl).toBeUndefined();

  // positivo: arquivo que o próprio B subiu
  const id = (await B.mutation(api.contacts.createContact, { organizationId: s.organizationId, firstName: "Meu", photoFileId: x.bFile } as never)) as Id<"contacts">;
  expect((await t.run((c) => c.db.get(id)))?.avatarUrl).toBeTruthy();
  await B.mutation(api.contacts.updateContactPhoto, { contactId: s.tB.contactId, photoFileId: x.bFile2 } as never);
  expect((await t.run((c) => c.db.get(s.tB.contactId)))?.avatarUrl).toBeTruthy();
  // anexo da conversa da própria carteira também vale
  await B.mutation(api.contacts.updateContactPhoto, { contactId: s.tB.contactId, photoFileId: s.tB.fileId } as never);

  // admin: qualquer arquivo da org, como antes
  await asMember(t, s.admin).mutation(api.contacts.updateContactPhoto, { contactId: s.tB.contactId, photoFileId: s.tA.fileId } as never);
  expect((await t.run((c) => c.db.get(s.tB.contactId)))?.photoFileId).toBe(s.tA.fileId);
});

test("foto de contato: módulo desligado, o agent usa o arquivo de qualquer um como antes", async () => {
  const { s } = await setup({ moduleOn: false });
  await asMember(t, s.B).mutation(api.contacts.updateContactPhoto, { contactId: s.tB.contactId, photoFileId: s.tA.fileId } as never);
  expect((await t.run((c) => c.db.get(s.tB.contactId)))?.photoFileId).toBe(s.tA.fileId);
});

// ───────── LEAK 5: avatar do membro ─────────

test("avatar do membro: org conferida para todos; restrito só com arquivo dele; só apaga avatar de verdade", async () => {
  const { s, x } = await setup();
  const B = asMember(t, s.B);
  expect(await refused(B.mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.B.memberId, avatarFileId: s.tA.fileId } as never))).not.toBeNull();
  expect(await refused(B.mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.B.memberId, avatarFileId: x.docA } as never))).not.toBeNull();
  expect((await t.run((c) => c.db.get(s.B.memberId)))?.avatarFileId).toBeUndefined();

  // arquivo de OUTRA org: recusado até para o admin (bug multi-tenant, vale com o módulo ligado ou não)
  const foreign = await t.run(async (ctx) => {
    const storageId = await ctx.storage.store(new Blob(["x"], { type: "image/png" }));
    return await insertFileRow(ctx, { organizationId: s.otherOrgId, storageId, name: "f.png", mimeType: "image/png", size: 1, fileType: "other", createdAt: Date.now() } as never);
  });
  expect(await refused(asMember(t, s.admin).mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.B.memberId, avatarFileId: foreign } as never))).not.toBeNull();

  // positivo: o arquivo dele
  await B.mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.B.memberId, avatarFileId: x.bFile } as never);
  expect((await t.run((c) => c.db.get(s.B.memberId)))?.avatarFileId).toBe(x.bFile);

  // o avatar anterior que NÃO é de membro (ponteiro legado apontando um anexo) não é apagado na troca
  await t.run((c) => c.db.patch(s.B.memberId, { avatarFileId: s.tB.fileId }));
  await B.mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.B.memberId, avatarFileId: x.bFile2 } as never);
  expect(await t.run((c) => c.db.get(s.tB.fileId))).not.toBeNull();
  // trocar por outro avatar de membro apaga o anterior; reenviar o mesmo não o apaga
  await t.run((c) => c.db.patch(x.bFile, { fileType: "member_avatar", teamMemberId: s.B.memberId } as never));
  await t.run((c) => c.db.patch(s.B.memberId, { avatarFileId: x.bFile }));
  await B.mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.B.memberId, avatarFileId: x.bFile } as never);
  expect(await t.run((c) => c.db.get(x.bFile))).not.toBeNull();
  await B.mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.B.memberId, avatarFileId: x.bFile2 } as never);
  expect(await t.run((c) => c.db.get(x.bFile))).toBeNull();

  // admin define o avatar de qualquer arquivo da org (como antes)
  await asMember(t, s.admin).mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.admin.memberId, avatarFileId: s.tA.fileId } as never);
  expect((await t.run((c) => c.db.get(s.admin.memberId)))?.avatarFileId).toBe(s.tA.fileId);
});

test("avatar do membro: módulo desligado, o agent usa arquivo da org como antes", async () => {
  const { s } = await setup({ moduleOn: false });
  await asMember(t, s.B).mutation(api.teamMembers.updateMemberAvatar, { teamMemberId: s.B.memberId, avatarFileId: s.tA.fileId } as never);
  expect((await t.run((c) => c.db.get(s.B.memberId)))?.avatarFileId).toBe(s.tA.fileId);
});

// ───────── LEAK 4: tarefas por contato ─────────

test("tarefas por contato: a tarefa do lead do colega sai das três listas; a dele fica; admin vê as duas", async () => {
  const { s, x } = await setup();
  const B = asMember(t, s.B);
  expect(await B.query(api.tasks.getTask, { taskId: x.taskSA })).toBeNull();
  const byContact = await B.query(api.tasks.getTasksByContact, { contactId: x.contactId });
  const list = await B.query(api.tasks.getTasks, { organizationId: s.organizationId, contactId: x.contactId } as never);
  const rest = await t.query(internal.tasks.internalGetTasks, { organizationId: s.organizationId, contactId: x.contactId, actorMemberId: s.B.memberId } as never);
  for (const r of [byContact, list, rest]) {
    expect(J(r)).not.toContain("TASKCOMP-SEGREDO-DO-A");
    expect(J(r)).toContain("TASK-DO-B");
  }
  const admin = asMember(t, s.admin);
  const adminRows = await admin.query(api.tasks.getTasksByContact, { contactId: x.contactId });
  expect(J(adminRows)).toContain("TASKCOMP-SEGREDO-DO-A");
  expect(J(adminRows)).toContain("TASK-DO-B");
  expect(J(await admin.query(api.tasks.getTasks, { organizationId: s.organizationId, contactId: x.contactId } as never))).toContain("TASKCOMP-SEGREDO-DO-A");
});

test("tarefas por contato: módulo desligado, o agent vê as duas", async () => {
  const { s, x } = await setup({ moduleOn: false });
  expect(J(await asMember(t, s.B).query(api.tasks.getTasksByContact, { contactId: x.contactId }))).toContain("TASKCOMP-SEGREDO-DO-A");
});

// ───────── LEAK 10: parentTaskId / blockedBy ─────────

test("tarefa: parentTaskId/blockedBy de tarefa oculta = 'não encontrada'; tarefa visível segue; admin e módulo off iguais", async () => {
  const { s, x } = await setup();
  const B = asMember(t, s.B);
  const base = { organizationId: s.organizationId, type: "task", priority: "low" } as const;
  expect(await refused(B.mutation(api.tasks.createTask, { ...base, title: "sub", parentTaskId: s.taskA } as never))).toMatch(/n[aã]o encontrad/i);
  expect(await refused(B.mutation(api.tasks.createTask, { ...base, title: "blk", blockedBy: [s.taskA] } as never))).toMatch(/n[aã]o encontrad/i);
  const own = (await B.mutation(api.tasks.createTask, { ...base, title: "minha" } as never)) as Id<"tasks">;
  expect(await refused(B.mutation(api.tasks.updateTask, { taskId: own, parentTaskId: s.taskA } as never))).toMatch(/n[aã]o encontrad/i);
  expect(await refused(B.mutation(api.tasks.updateTask, { taskId: own, blockedBy: [s.taskA] } as never))).toMatch(/n[aã]o encontrad/i);
  // mesma mensagem de uma tarefa inexistente
  await t.run((c) => c.db.delete(x.taskB));
  const gone = await refused(B.mutation(api.tasks.createTask, { ...base, title: "g", parentTaskId: x.taskB } as never));
  expect(gone).toMatch(/Tarefa-pai n/);
  // positivo: tarefa da própria carteira
  const child = await B.mutation(api.tasks.createTask, { ...base, title: "filha", parentTaskId: own, blockedBy: [own] } as never);
  expect(child).toBeTruthy();
  await B.mutation(api.tasks.updateTask, { taskId: own, blockedBy: [child] } as never);
  // admin vincula a tarefa de A normalmente
  await asMember(t, s.admin).mutation(api.tasks.createTask, { ...base, title: "adm", parentTaskId: s.taskA, blockedBy: [s.taskA] } as never);
});

test("tarefa: módulo desligado, o agent vincula a tarefa de A como antes", async () => {
  const { s } = await setup({ moduleOn: false });
  await asMember(t, s.B).mutation(api.tasks.createTask, { organizationId: s.organizationId, title: "sub", type: "task", priority: "low", parentTaskId: s.taskA, blockedBy: [s.taskA] } as never);
});

// ───────── LEAK 9: comentários ─────────

test("comentário: editar/apagar o de tarefa oculta responde como inexistente; autor e admin seguem", async () => {
  const { s, x } = await setup();
  const B = asMember(t, s.B);
  const hiddenUpd = await refused(B.mutation(api.taskComments.updateComment, { commentId: x.commentA, content: "x" } as never));
  const hiddenDel = await refused(B.mutation(api.taskComments.deleteComment, { commentId: x.commentA } as never));
  const ghost = await t.run(async (ctx) => {
    const id = await ctx.db.insert("taskComments", { organizationId: s.organizationId, taskId: s.taskA, authorId: s.A.memberId, authorType: "human", content: "z", createdAt: 1, updatedAt: 1 });
    await ctx.db.delete(id);
    return id;
  });
  const missUpd = await refused(B.mutation(api.taskComments.updateComment, { commentId: ghost, content: "x" } as never));
  const missDel = await refused(B.mutation(api.taskComments.deleteComment, { commentId: ghost } as never));
  expect(hiddenUpd).toBe(missUpd);
  expect(hiddenDel).toBe(missDel);
  expect(await t.run((c) => c.db.get(x.commentA))).not.toBeNull();
  // o autor edita; o admin apaga
  await asMember(t, s.A).mutation(api.taskComments.updateComment, { commentId: x.commentA, content: "novo" } as never);
  await asMember(t, s.admin).mutation(api.taskComments.deleteComment, { commentId: x.commentA } as never);
  expect(await t.run((c) => c.db.get(x.commentA))).toBeNull();
});

test("comentário: módulo desligado, o agent recebe o erro de autoria de antes", async () => {
  const { s, x } = await setup({ moduleOn: false });
  const B = asMember(t, s.B);
  expect(await refused(B.mutation(api.taskComments.updateComment, { commentId: x.commentA, content: "x" } as never))).toMatch(/Only the author/);
  expect(await refused(B.mutation(api.taskComments.deleteComment, { commentId: x.commentA } as never))).toMatch(/Only the author/);
});

// ───────── LEAK 7: prévia de Nova conversa ─────────

test("prévia de Nova conversa: contato fora da carteira some (id e telefone); o dele e o admin seguem", async () => {
  const { s } = await setup();
  const B = asMember(t, s.B);
  const org = s.organizationId;
  const byId = (await B.query(api.startConversation.previewStartConversation, { organizationId: org, contactId: s.tA.contactId } as never)) as any;
  const missing = await t.run(async (ctx) => {
    const id = await ctx.db.insert("contacts", { organizationId: org, firstName: "tmp", tags: [], createdAt: 1, updatedAt: 1 });
    await ctx.db.delete(id);
    return id;
  });
  const byMissing = (await B.query(api.startConversation.previewStartConversation, { organizationId: org, contactId: missing } as never)) as any;
  expect(byId).toEqual(byMissing);
  expect(J(byId)).not.toContain(MARK.A.contact);
  const byPhone = (await B.query(api.startConversation.previewStartConversation, { organizationId: org, phone: MARK.A.phone, channelConfigId: s.chB } as never)) as any;
  const byNobody = (await B.query(api.startConversation.previewStartConversation, { organizationId: org, phone: "5511900009999", channelConfigId: s.chB } as never)) as any;
  expect(byPhone.contact).toBeNull();
  expect(byPhone.lead).toBeNull();
  expect({ ...byPhone, phone: 0, phoneDisplay: 0 }).toEqual({ ...byNobody, phone: 0, phoneDisplay: 0 });
  // positivo: contato da carteira de B
  const mine = (await B.query(api.startConversation.previewStartConversation, { organizationId: org, contactId: s.tB.contactId, channelConfigId: s.chB } as never)) as any;
  expect(mine.contact?.name).toContain(MARK.B.contact);
  const mineByPhone = (await B.query(api.startConversation.previewStartConversation, { organizationId: org, phone: MARK.B.phone, channelConfigId: s.chB } as never)) as any;
  expect(mineByPhone.contact?.name).toContain(MARK.B.contact);
  // admin vê o de A
  const adm = (await asMember(t, s.admin).query(api.startConversation.previewStartConversation, { organizationId: org, contactId: s.tA.contactId } as never)) as any;
  expect(adm.contact?.name).toContain(MARK.A.contact);
});

test("prévia de Nova conversa: módulo desligado, o agent vê o contato de A", async () => {
  const { s } = await setup({ moduleOn: false });
  const r = (await asMember(t, s.B).query(api.startConversation.previewStartConversation, { organizationId: s.organizationId, contactId: s.tA.contactId } as never)) as any;
  expect(r.contact?.name).toContain(MARK.A.contact);
});

// ───────── LEAK 8: supressão ─────────

test("supressão: a lista mostra só contato da carteira ou o que o membro criou; addOptOut/isPhoneOptedOut não são oráculo", async () => {
  const { s } = await setup();
  const B = asMember(t, s.B);
  const org = s.organizationId;
  const opts = { numItems: 50, cursor: null };
  const list = J(await B.query(api.optOuts.listOptOuts, { organizationId: org, paginationOpts: opts } as never));
  expect(list).not.toContain(MARK.A.phone);
  expect(list).not.toContain("5511955551111");
  expect(list).toContain(MARK.B.phone);
  expect(list).toContain("5511955550000");
  const search = J(await B.query(api.optOuts.listOptOuts, { organizationId: org, paginationOpts: opts, search: "55119888" } as never));
  expect(search).not.toContain(MARK.A.phone);
  expect(search).toContain(MARK.B.phone);

  // isPhoneOptedOut: telefone de contato oculto = null; do contato dele e sem contato = a verdade
  expect(await B.query(api.optOuts.isPhoneOptedOut, { organizationId: org, phone: MARK.A.phone })).toBeNull();
  expect(await B.query(api.optOuts.isPhoneOptedOut, { organizationId: org, phone: MARK.B.phone })).not.toBeNull();
  expect(await B.query(api.optOuts.isPhoneOptedOut, { organizationId: org, phone: "5511955551111" })).not.toBeNull();

  // addOptOut por telefone de contato oculto: recusado (N = sem número; A = número de A)
  expect(await refused(B.mutation(api.optOuts.addOptOut, { organizationId: org, phone: MARK.N.phone } as never))).toMatch(/n[aã]o encontrad/i);
  expect(await refused(B.mutation(api.optOuts.addOptOut, { organizationId: org, phone: MARK.A.phone } as never))).toMatch(/n[aã]o encontrad/i);
  // positivo: contato dele e telefone sem contato
  expect(await B.mutation(api.optOuts.addOptOut, { organizationId: org, contactId: s.tB.contactId } as never)).toBeTruthy();
  expect(await B.mutation(api.optOuts.addOptOut, { organizationId: org, phone: "5511900007777" } as never)).toBeTruthy();
  const rows = await t.run((c) => c.db.query("optOuts").collect());
  expect(rows.some((r) => r.phone === MARK.N.phone)).toBe(false);

  // admin: tudo, como antes
  const adminList = J(await asMember(t, s.admin).query(api.optOuts.listOptOuts, { organizationId: org, paginationOpts: opts } as never));
  expect(adminList).toContain(MARK.A.phone);
  expect(adminList).toContain("5511955551111");
  expect(await asMember(t, s.admin).mutation(api.optOuts.addOptOut, { organizationId: org, phone: MARK.N.phone } as never)).toBeTruthy();
});

test("supressão: módulo desligado, o agent vê a lista inteira e suprime qualquer telefone", async () => {
  const { s } = await setup({ moduleOn: false });
  const B = asMember(t, s.B);
  const list = J(await B.query(api.optOuts.listOptOuts, { organizationId: s.organizationId, paginationOpts: { numItems: 50, cursor: null } } as never));
  expect(list).toContain(MARK.A.phone);
  expect(await B.query(api.optOuts.isPhoneOptedOut, { organizationId: s.organizationId, phone: MARK.A.phone })).not.toBeNull();
  expect(await B.mutation(api.optOuts.addOptOut, { organizationId: s.organizationId, phone: MARK.N.phone } as never)).toBeTruthy();
});

// ───────── LEAK 1: auditoria ─────────

test("auditoria: o restrito recebe a página vazia; admin e módulo desligado veem o log", async () => {
  const { s } = await setup();
  const empty = await asMember(t, s.B).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId } as never);
  expect(empty).toEqual({ logs: [], nextCursor: null, hasMore: false });
  expect(J(await asMember(t, s.admin).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId } as never))).toContain("AUDIT-SEGREDO-DO-A");
  expect(J(await t.query(internal.auditLogs.internalGetAuditLogs, { organizationId: s.organizationId } as never))).toContain("AUDIT-SEGREDO-DO-A");
});

test("auditoria: módulo desligado, o agent só vê o log com auditLogs:view (sem a permissão, página vazia)", async () => {
  const { s } = await setup({ moduleOn: false });
  expect(await asMember(t, s.B).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId } as never)).toEqual({ logs: [], nextCursor: null, hasMore: false });
  await t.run(async (ctx) => {
    const m = await ctx.db.get(s.B.memberId);
    await ctx.db.patch(s.B.memberId, { permissions: { ...resolvePermissions(m!.role, m!.permissions), auditLogs: "view" } as never });
  });
  expect(J(await asMember(t, s.B).query(api.auditLogs.getAuditLogs, { organizationId: s.organizationId } as never))).toContain("AUDIT-SEGREDO-DO-A");
});

test("fim: nada pendente", async () => {
  await setup();
  await cancelPendingJobs(t);
});

export type _Unused = Seed;
