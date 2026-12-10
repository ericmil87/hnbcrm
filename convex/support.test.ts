/// <reference types="vite/client" />
/**
 * Chamados de suporte (`support.ts` lado do cliente, `supportAdmin.ts` lado do suporte).
 * Prova: matriz de autorização (autor, colega, admin da org, outra org, removido, anônimo,
 * super-admin × não admin × e-mail não confirmado), nota interna nunca vaza, transições,
 * numeração, rate limit, anexos (dono/tipo/org), aviso `support_reply` (e não na nota interna),
 * alerta ao dono com dedupe e sem texto, contadores de não lidas e prévia.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { PLATFORM_ADMIN_DENIED } from "./lib/platformAdmin";
import { buildPlatformAlertEmail } from "./lib/platformAlert";
import { supportAlertInput } from "./lib/supportOps";
import { splitGraphemes } from "./lib/notificationCopy";
import { computeStorageUsageFromFiles } from "./lib/storageUsage";
import { previewOf, sanitizeArea, sanitizeClientContext, SUPPORT_LIMITS } from "./lib/supportTickets";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
  vi.stubEnv("PLATFORM_ADMIN_EMAILS", "dono@hnbcrm.test, naoconfirmado@hnbcrm.test");
  t = convexTest(schema, modules);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type Seed = Awaited<ReturnType<typeof seed>>;

async function seed() {
  const raw = await t.run(async (ctx) => {
    const now = Date.now();
    const mkOrg = (name: string, slug: string) =>
      ctx.db.insert("organizations", {
        name,
        slug,
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: now,
        updatedAt: now,
      });
    const orgA = await mkOrg("Clínica Aurora", "aurora");
    const orgB = await mkOrg("Outra Org", "outra");
    const mk = async (
      organizationId: Id<"organizations">,
      name: string,
      role: "admin" | "agent",
      opts: { email?: string | null; removed?: boolean } = {},
    ) => {
      const email = opts.email === null ? undefined : (opts.email ?? `${name.toLowerCase()}@cliente.test`);
      const userId = await ctx.db.insert("users", email ? { email, name } : { name });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        userId,
        name,
        ...(email ? { email } : {}),
        role,
        type: "human",
        status: "active",
        ...(opts.removed ? { removedAt: now } : {}),
        createdAt: now,
        updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk(orgA, "Ana", "admin");
    const creator = await mk(orgA, "Bruno", "agent");
    const colleague = await mk(orgA, "Carla", "agent");
    const removed = await mk(orgA, "Davi", "agent", { removed: true });
    const anon = await mk(orgA, "Anonimo", "agent", { email: null });
    const outsider = await mk(orgB, "Eva", "admin");
    const ownerUser = await ctx.db.insert("users", { email: "dono@hnbcrm.test", name: "Eric Suporte", emailVerificationTime: now });
    const unverified = await ctx.db.insert("users", { email: "naoconfirmado@hnbcrm.test", name: "X" });
    return { orgA, orgB, admin, creator, colleague, removed, anon, outsider, ownerUser, unverified };
  });
  const as = (m: { userId: Id<"users">; memberId: Id<"teamMembers"> }) => ({ ...m, as: t.withIdentity({ subject: `${m.userId}|s1` }) });
  return {
    orgA: raw.orgA,
    orgB: raw.orgB,
    admin: as(raw.admin),
    creator: as(raw.creator),
    colleague: as(raw.colleague),
    removed: as(raw.removed),
    anon: as(raw.anon),
    outsider: as(raw.outsider),
    ownerUser: raw.ownerUser,
    owner: t.withIdentity({ subject: `${raw.ownerUser}|s1` }),
    unverified: t.withIdentity({ subject: `${raw.unverified}|s1` }),
  };
}

async function open(s: Seed, extra: Partial<{ subject: string; body: string; blockingWork: boolean; fileIds: Id<"files">[] }> = {}) {
  return await s.creator.as.mutation(api.support.createTicket, {
    organizationId: s.orgA,
    subject: extra.subject ?? "Não consigo conectar",
    body: extra.body ?? "O QR code não aparece desde ontem.",
    category: "problema",
    blockingWork: extra.blockingWork,
    fileIds: extra.fileIds,
    context: { area: "https://hnbcrm.com/app/entrada?conversation=abc#x", appVersion: "0.85.0", viewport: "390x844", theme: "whatsapp" },
  });
}

async function storeBlob(type: string, bytes = 10): Promise<string> {
  return await t.run(async (ctx) => (await ctx.storage.store(new Blob([new Uint8Array(bytes)], { type }))) as string);
}

describe("abertura e numeração", () => {
  test("cria chamado com contexto saneado, retrato do plano, 1ª mensagem, audit e estatística", async () => {
    const s = await seed();
    const r1 = await open(s, { blockingWork: true });
    const r2 = await open(s);
    expect([r1.number, r2.number]).toEqual([1, 2]);
    const ticket = await t.run((ctx) => ctx.db.get(r1.ticketId));
    expect(ticket).toMatchObject({
      status: "open",
      priority: "alta",
      blockingWork: true,
      unreadBySupport: 1,
      unreadByCustomer: 0,
      lastMessageBy: "user",
      messageCount: 1,
      context: { area: "/app/entrada", appVersion: "0.85.0", viewport: "390x844", theme: "whatsapp", orgName: "Clínica Aurora", planStatus: "none", planGated: false },
    });
    const audits = await t.run((ctx) =>
      ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "supportTicket").eq("entityId", r1.ticketId)).collect(),
    );
    expect(audits).toHaveLength(1);
    expect(JSON.stringify(audits[0])).not.toContain("QR code");
    // `bumpPlatformStat` pode agendar a escrita: drena antes de conferir.
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const stats = await t.run((ctx) => ctx.db.query("platformDailyStats").collect());
    expect(stats.reduce((n, d) => n + (d.ticketsOpened ?? 0), 0)).toBe(2);
  });

  test("validações e conta sem e-mail", async () => {
    const s = await seed();
    await expect(open(s, { subject: "   " })).rejects.toThrow(/assunto/);
    await expect(open(s, { body: "x".repeat(SUPPORT_LIMITS.bodyMax + 1) })).rejects.toThrow(/até 5000/);
    await expect(
      s.anon.as.mutation(api.support.createTicket, { organizationId: s.orgA, subject: "a", body: "b", category: "duvida" }),
    ).rejects.toThrow(/conta com e-mail/);
    await expect(
      s.removed.as.mutation(api.support.createTicket, { organizationId: s.orgA, subject: "a", body: "b", category: "duvida" }),
    ).rejects.toThrow(/Not authorized/);
    await expect(
      t.mutation(api.support.createTicket, { organizationId: s.orgA, subject: "a", body: "b", category: "duvida" }),
    ).rejects.toThrow(/Not authenticated/);
  });

  test("rate limit: 5 chamados por hora por usuário", async () => {
    const s = await seed();
    for (let i = 0; i < 5; i++) await open(s);
    await expect(open(s)).rejects.toThrow(/Muitos chamados abertos em pouco tempo/);
    vi.setSystemTime(Date.now() + 61 * 60 * 1000);
    await expect(open(s)).resolves.toMatchObject({ number: 6 });
  });
});

describe("visibilidade dentro da org", () => {
  test("detalhe: autor e admin veem; colega, outra org, removido e anônimo recebem null", async () => {
    const s = await seed();
    const { ticketId } = await open(s);
    expect(await s.creator.as.query(api.support.getTicket, { ticketId })).not.toBeNull();
    // Org selecionada na tela: a do chamado passa; outra org vira "não encontrado".
    expect(await s.creator.as.query(api.support.getTicket, { ticketId, organizationId: s.orgA })).not.toBeNull();
    expect(await s.creator.as.query(api.support.getTicket, { ticketId, organizationId: s.orgB })).toBeNull();
    const asAdmin = await s.admin.as.query(api.support.getTicket, { ticketId });
    expect(asAdmin?.ticket.isMine).toBe(false);
    expect(asAdmin?.ticket.createdByName).toBe("Bruno");
    expect(await s.colleague.as.query(api.support.getTicket, { ticketId })).toBeNull();
    expect(await s.outsider.as.query(api.support.getTicket, { ticketId })).toBeNull();
    expect(await s.removed.as.query(api.support.getTicket, { ticketId })).toBeNull();
    expect(await t.query(api.support.getTicket, { ticketId })).toBeNull();
    await expect(s.colleague.as.mutation(api.support.replyToTicket, { ticketId, body: "oi" })).rejects.toThrow(/Chamado não encontrado/);
    await expect(s.outsider.as.mutation(api.support.closeTicket, { ticketId })).rejects.toThrow(/Chamado não encontrado/);
  });

  test("lista: escopo org só para admin; os demais veem os seus", async () => {
    const s = await seed();
    await open(s);
    await s.colleague.as.mutation(api.support.createTicket, { organizationId: s.orgA, subject: "Dúvida", body: "Como?", category: "duvida" });
    const page = { numItems: 10, cursor: null };
    const mine = await s.creator.as.query(api.support.listMyTickets, { organizationId: s.orgA, paginationOpts: page });
    expect(mine.page.map((x) => x.number)).toEqual([1]);
    const agentOrg = await s.creator.as.query(api.support.listMyTickets, { organizationId: s.orgA, paginationOpts: page, scope: "org" });
    expect(agentOrg.page.map((x) => x.number)).toEqual([1]);
    const adminOrg = await s.admin.as.query(api.support.listMyTickets, { organizationId: s.orgA, paginationOpts: page, scope: "org" });
    expect(adminOrg.page.map((x) => x.number).sort()).toEqual([1, 2]);
    expect(await s.admin.as.query(api.support.myAccess, { organizationId: s.orgA })).toEqual({ canSeeOrgTickets: true });
    expect(await s.creator.as.query(api.support.myAccess, { organizationId: s.orgA })).toEqual({ canSeeOrgTickets: false });
    await expect(s.outsider.as.query(api.support.listMyTickets, { organizationId: s.orgA, paginationOpts: page })).rejects.toThrow();
  });
});

describe("conversa com o suporte", () => {
  test("nota interna nunca vaza e não avisa; resposta pública avisa, agrupa e conta não lidas", async () => {
    const s = await seed();
    const { ticketId } = await open(s);
    await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Nota: cliente antigo, prioridade.", internal: true });
    let view = await s.creator.as.query(api.support.getTicket, { ticketId });
    expect(view!.messages.map((m) => m.body)).toEqual(["O QR code não aparece desde ontem."]);
    expect(view!.ticket).toMatchObject({ status: "open", unreadByCustomer: 0, lastMessageBy: "user" });
    expect(view!.ticket.lastMessagePreview).not.toContain("Nota");
    expect(await t.run((ctx) => ctx.db.query("notifications").collect())).toHaveLength(0);
    // Admin da org também não vê nota interna.
    const adminView = await s.admin.as.query(api.support.getTicket, { ticketId });
    expect(adminView!.messages.some((m) => m.body.includes("Nota"))).toBe(false);

    const r = await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Olá! Pode tentar reconectar?" });
    expect(r.status).toBe("waiting_customer");
    await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Segunda mensagem" });
    view = await s.creator.as.query(api.support.getTicket, { ticketId });
    expect(view!.ticket).toMatchObject({ status: "waiting_customer", unreadByCustomer: 2, lastMessageBy: "support", lastMessagePreview: "Segunda mensagem" });
    expect(view!.messages.filter((m) => m.authorType === "support").map((m) => m.authorName)).toEqual(["Eric Suporte", "Eric Suporte"]);
    const ticket = await t.run((ctx) => ctx.db.get(ticketId));
    expect(ticket!.firstResponseAt).toBeDefined();
    expect(ticket!.unreadBySupport).toBe(0);
    const notes = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ type: "support_reply", memberId: s.creator.memberId, title: "O suporte respondeu o chamado #1 (2 mensagens)" });
    expect(notes[0].data?.ticketId).toBe(ticketId);
    // E-mail de reserva agendado (só se ainda não lido): `supportReply`.
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.some((j) => j.name.includes("dispatchNotification") && (j.args[0] as { eventType?: string }).eventType === "supportReply")).toBe(true);

    expect(await s.creator.as.query(api.support.unreadCount, { organizationId: s.orgA })).toBe(1);
    expect(await s.admin.as.query(api.support.unreadCount, { organizationId: s.orgA })).toBe(0);
    await s.creator.as.mutation(api.support.markTicketRead, { ticketId });
    expect(await s.creator.as.query(api.support.unreadCount, { organizationId: s.orgA })).toBe(0);
    const after = await t.run((ctx) => ctx.db.get(notes[0]._id));
    expect(after!.readAt).toBeDefined();
    // Admin "lendo" não zera o contador do autor.
    await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Mais uma" });
    await s.admin.as.mutation(api.support.markTicketRead, { ticketId });
    expect(await s.creator.as.query(api.support.unreadCount, { organizationId: s.orgA })).toBe(1);
  });

  test("transições: resposta do cliente reabre; resolvido avisa; encerrado recusa resposta", async () => {
    const s = await seed();
    const { ticketId } = await open(s);
    await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Resolvi do nosso lado." });
    let r = await s.creator.as.mutation(api.support.replyToTicket, { ticketId, body: "Ainda não funciona" });
    expect(r.status).toBe("open");
    await s.owner.mutation(api.supportAdmin.setStatus, { ticketId, status: "resolved" });
    const notes = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(notes.at(-1)!.title).toBe("Chamado #1 marcado como resolvido");
    let ticket = await t.run((ctx) => ctx.db.get(ticketId));
    expect(ticket).toMatchObject({ status: "resolved" });
    expect(ticket!.resolvedAt).toBeDefined();
    r = await s.creator.as.mutation(api.support.replyToTicket, { ticketId, body: "Voltou o problema" });
    expect(r.status).toBe("open");
    await s.creator.as.mutation(api.support.closeTicket, { ticketId });
    ticket = await t.run((ctx) => ctx.db.get(ticketId));
    expect(ticket!.status).toBe("closed");
    await expect(s.creator.as.mutation(api.support.replyToTicket, { ticketId, body: "oi" })).rejects.toThrow(/encerrado/);
    const view = await s.creator.as.query(api.support.getTicket, { ticketId });
    expect(view!.canReply).toBe(false);
    expect(view!.messages.filter((m) => m.authorType === "system").map((m) => m.body)).toEqual([
      "O suporte marcou este chamado como resolvido.",
      "Chamado encerrado por você.",
    ]);
    // Suporte pode reabrir respondendo (padrão: aguardando o cliente).
    const back = await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Reabrindo" });
    expect(back.status).toBe("waiting_customer");
    // Prioridade é do suporte.
    await s.owner.mutation(api.supportAdmin.setPriority, { ticketId, priority: "urgente" });
    expect((await t.run((ctx) => ctx.db.get(ticketId)))!.priority).toBe("urgente");
    const adminAudit = await t.run((ctx) => ctx.db.query("platformAdminAudit").collect());
    expect(adminAudit.map((a) => a.action)).toEqual(expect.arrayContaining(["support.reply", "support.set_status", "support.set_priority"]));
    expect(JSON.stringify(adminAudit)).not.toMatch(/Resolvi|Reabrindo/);
  });
});

describe("anexos", () => {
  test("registra só tipos aceitos, recusa reaproveitar blob e arquivo de outro dono/org/tipo", async () => {
    const s = await seed();
    const png = await storeBlob("image/png", 2048);
    const saved = await s.creator.as.mutation(api.support.saveAttachment, { organizationId: s.orgA, storageId: png, name: "tela.png", mimeType: "image/png" });
    expect(saved).toMatchObject({ name: "tela.png", mimeType: "image/png", size: 2048 });
    await expect(
      s.colleague.as.mutation(api.support.saveAttachment, { organizationId: s.orgA, storageId: png, name: "x.png", mimeType: "image/png" }),
    ).rejects.toThrow(/Anexo inválido/);
    const zip = await storeBlob("application/zip");
    await expect(
      s.creator.as.mutation(api.support.saveAttachment, { organizationId: s.orgA, storageId: zip, name: "a.zip", mimeType: "application/zip" }),
    ).rejects.toThrow(/Tipo de arquivo não aceito/);

    // Arquivo de um colega, de outra org e de outro tipo: recusados na mensagem.
    const otherPng = await storeBlob("image/png");
    const colleagueFile = await s.colleague.as.mutation(api.support.saveAttachment, { organizationId: s.orgA, storageId: otherPng, name: "c.png", mimeType: "image/png" });
    await expect(open(s, { fileIds: [colleagueFile.fileId] })).rejects.toThrow(/Anexo inválido/);
    const bPng = await storeBlob("image/png");
    const bFile = await s.outsider.as.mutation(api.support.saveAttachment, { organizationId: s.orgB, storageId: bPng, name: "b.png", mimeType: "image/png" });
    await expect(open(s, { fileIds: [bFile.fileId] })).rejects.toThrow(/Anexo inválido/);
    const leadDoc = await t.run((ctx) =>
      ctx.db.insert("files", { organizationId: s.orgA, storageId: "x", name: "d.pdf", mimeType: "application/pdf", size: 1, fileType: "lead_document", uploadedBy: s.creator.memberId, createdAt: Date.now() }),
    );
    await expect(open(s, { fileIds: [leadDoc] })).rejects.toThrow(/Anexo inválido/);

    const { ticketId } = await open(s, { fileIds: [saved.fileId] });
    const view = await s.creator.as.query(api.support.getTicket, { ticketId });
    expect(view!.messages[0].files).toHaveLength(1);
    expect(view!.messages[0].files[0].url).toEqual(expect.any(String));
    // Rotas genéricas de arquivo não servem anexo de suporte (nem ao autor).
    expect(await s.creator.as.query(api.files.getFileUrl, { fileId: saved.fileId })).toBeNull();
    // Suporte vê o anexo e anexa o seu (subido para a org do chamado).
    const adminView = await s.owner.query(api.supportAdmin.getTicket, { ticketId });
    expect(adminView!.messages[0].files[0].name).toBe("tela.png");
    const pdf = await storeBlob("application/pdf");
    const supportFile = await s.owner.mutation(api.supportAdmin.saveAttachment, { ticketId, storageId: pdf, name: "guia.pdf", mimeType: "application/pdf" });
    await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Segue o guia", fileIds: [supportFile.fileId] });
    // O cliente não pode reaproveitar o anexo do suporte nem o suporte o do cliente.
    await expect(s.creator.as.mutation(api.support.replyToTicket, { ticketId, body: "x", fileIds: [supportFile.fileId] })).rejects.toThrow(/Anexo inválido/);
    await expect(s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "x", fileIds: [saved.fileId] })).rejects.toThrow(/Anexo inválido/);
  });
});

describe("lado do suporte: autorização", () => {
  test("toda função exige super-admin com e-mail confirmado", async () => {
    const s = await seed();
    const { ticketId } = await open(s);
    const callers = [
      ["membro comum", s.creator.as],
      ["admin da org", s.admin.as],
      ["e-mail não confirmado", s.unverified],
      ["anônimo", t],
    ] as const;
    for (const [label, who] of callers) {
      const calls: Array<() => Promise<unknown>> = [
        () => who.query(api.supportAdmin.listTickets, { paginationOpts: { numItems: 5, cursor: null } }),
        () => who.query(api.supportAdmin.getTicket, { ticketId }),
        () => who.query(api.supportAdmin.inboxCounts, {}),
        () => who.query(api.supportAdmin.listCannedReplies, {}),
        () => who.mutation(api.supportAdmin.reply, { ticketId, body: "x" }),
        () => who.mutation(api.supportAdmin.setStatus, { ticketId, status: "resolved" }),
        () => who.mutation(api.supportAdmin.setPriority, { ticketId, priority: "alta" }),
        () => who.mutation(api.supportAdmin.markRead, { ticketId }),
        () => who.mutation(api.supportAdmin.generateUploadUrl, {}),
        () => who.mutation(api.supportAdmin.saveCannedReply, { title: "t", body: "b" }),
      ];
      for (const call of calls) await expect(call(), label).rejects.toThrow(PLATFORM_ADMIN_DENIED);
    }
  });

  test("inbox: lista entre orgs com solicitante e plano; contadores por índice com `since`", async () => {
    const s = await seed();
    const a = await open(s);
    await s.outsider.as.mutation(api.support.createTicket, { organizationId: s.orgB, subject: "Cobrança", body: "Fatura", category: "cobranca" });
    vi.setSystemTime(Date.now() + 60 * 60 * 1000);
    await s.owner.mutation(api.supportAdmin.reply, { ticketId: a.ticketId, body: "Oi" });
    const list = await s.owner.query(api.supportAdmin.listTickets, { paginationOpts: { numItems: 10, cursor: null } });
    expect(list.page.map((x) => x.number)).toEqual([1, 2]);
    expect(list.page[0]).toMatchObject({ orgName: "Clínica Aurora", requesterName: "Bruno", requesterEmail: "bruno@cliente.test", planStatus: "none", status: "waiting_customer" });
    const openOnly = await s.owner.query(api.supportAdmin.listTickets, { paginationOpts: { numItems: 10, cursor: null }, status: "open" });
    expect(openOnly.page.map((x) => x.number)).toEqual([2]);
    const counts = await s.owner.query(api.supportAdmin.inboxCounts, { since: Date.now() - 30 * 60 * 1000 });
    expect(counts).toEqual({ open: 1, waitingCustomer: 1, unansweredSince: 1, capped: false });
    expect((await s.owner.query(api.supportAdmin.inboxCounts, {})).unansweredSince).toBeNull();
    await s.owner.mutation(api.supportAdmin.markRead, { ticketId: list.page[1]._id });
    expect((await t.run((ctx) => ctx.db.get(list.page[1]._id)))!.unreadBySupport).toBe(0);
    const detail = await s.owner.query(api.supportAdmin.getTicket, { ticketId: a.ticketId });
    expect(detail!.requester).toMatchObject({ name: "Bruno", email: "bruno@cliente.test", removed: false, role: "agent" });
    expect(detail!.ticket.context.area).toBe("/app/entrada");
  });

  test("respostas prontas: criar, editar, listar por título e excluir", async () => {
    const s = await seed();
    const id = await s.owner.mutation(api.supportAdmin.saveCannedReply, { title: "Reconectar", body: "Abra Configurações…" });
    await s.owner.mutation(api.supportAdmin.saveCannedReply, { title: "Boas-vindas", body: "Olá!" });
    await s.owner.mutation(api.supportAdmin.saveCannedReply, { cannedReplyId: id, title: "Reconectar número", body: "Novo texto" });
    let list = await s.owner.query(api.supportAdmin.listCannedReplies, {});
    expect(list.map((r) => r.title)).toEqual(["Boas-vindas", "Reconectar número"]);
    await s.owner.mutation(api.supportAdmin.deleteCannedReply, { cannedReplyId: id });
    list = await s.owner.query(api.supportAdmin.listCannedReplies, {});
    expect(list.map((r) => r.title)).toEqual(["Boas-vindas"]);
    await expect(s.owner.mutation(api.supportAdmin.saveCannedReply, { title: " ", body: "x" })).rejects.toThrow(/título/);
  });
});

describe("alerta ao dono", () => {
  test("dois kinds globais com janela de 15 min: N chamados viram 1 e-mail e o próximo conta os suprimidos", async () => {
    vi.stubEnv("PLATFORM_ALERT_EMAIL", "alertas@acme.com.br");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const s = await seed();
      const attempts = (kind: string) => spy.mock.calls.filter((c) => String(c[0]).includes(`platform_alert:${kind}`)).length;
      const { ticketId } = await open(s);
      expect(attempts("support_new_ticket")).toBe(1);
      await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "oi" });
      expect(attempts("support_customer_reply")).toBe(0);
      await s.creator.as.mutation(api.support.replyToTicket, { ticketId, body: "resposta 1" });
      await s.creator.as.mutation(api.support.replyToTicket, { ticketId, body: "resposta 2" });
      expect(attempts("support_customer_reply")).toBe(1);
      // Outras contas/chamados na mesma janela: nenhum e-mail a mais.
      await open(s);
      await s.colleague.as.mutation(api.support.createTicket, { organizationId: s.orgA, subject: "x", body: "y", category: "outro" });
      expect(attempts("support_new_ticket")).toBe(1);
      const rows = await t.run((ctx) => ctx.db.query("platformAlerts").collect());
      expect(rows.map((r) => [r.kind, r.suppressedCount]).sort()).toEqual([
        ["support_customer_reply", 1],
        ["support_new_ticket", 2],
      ]);
      vi.setSystemTime(Date.now() + 16 * 60 * 1000);
      await s.colleague.as.mutation(api.support.createTicket, { organizationId: s.orgA, subject: "z", body: "w", category: "outro" });
      expect(attempts("support_new_ticket")).toBe(2);
      // A nova janela enviou com os 2 suprimidos ("Mais 2 chamado(s) novo(s)", ver teste puro) e zerou.
      const after = await t.run((ctx) => ctx.db.query("platformAlerts").withIndex("by_kind", (q) => q.eq("kind", "support_new_ticket")).unique());
      expect(after!.suppressedCount).toBe(0);
      expect(await t.run((ctx) => ctx.db.query("platformAlerts").collect())).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  test("o e-mail não leva assunto, corpo, nome nem e-mail do cliente; leva org, número, link e a contagem", () => {
    const input = supportAlertInput({ _id: "abc123" as Id<"supportTickets">, number: 42, category: "cobranca", blockingWork: true }, "Clínica <Aurora>", "created");
    expect(input.kind).toBe("support_new_ticket");
    const { subject, html } = buildPlatformAlertEmail(input, { deployment: "dev", suppressed: 3, throttleMs: input.throttleMs!, now: 0 });
    expect(subject).toBe("[HNBCRM][CRÍTICO] Suporte: novo chamado #42 (Clínica <Aurora>)");
    expect(html).toContain("Clínica &lt;Aurora&gt; abriu o chamado #42 (Cobrança), marcado como impedindo o trabalho.");
    expect(html).toContain('href="https://hnbcrm.com/admin/suporte/abc123"');
    expect(html).toContain("https://hnbcrm.com/admin/suporte");
    expect(html).toContain("Mais 3 chamado(s) novo(s) desde o último aviso.");
    expect(html).toContain("a cada 15 min por tipo");
    const reply = supportAlertInput({ _id: "abc123" as Id<"supportTickets">, number: 42, category: "cobranca", blockingWork: true }, "Org", "customer_reply");
    expect(reply).toMatchObject({ kind: "support_customer_reply", severity: "warning", repeatLabel: "resposta(s) de clientes" });
  });
});

describe("revisão: cota, faxina, reconvite, núcleo de status, página, limites, contador", () => {
  test("anexo de suporte não conta na cota; faxina apaga só o órfão de mais de 24 h (blob pela porta)", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.insert("orgStorageUsage", { organizationId: s.orgA, bytes: 0, count: 0, updatedAt: Date.now() }));
    const usedBlob = await storeBlob("image/png", 2048);
    const orphanBlob = await storeBlob("image/png", 4096);
    const used = await s.creator.as.mutation(api.support.saveAttachment, { organizationId: s.orgA, storageId: usedBlob, name: "a.png", mimeType: "image/png" });
    const orphan = await s.creator.as.mutation(api.support.saveAttachment, { organizationId: s.orgA, storageId: orphanBlob, name: "b.png", mimeType: "image/png" });
    await open(s, { fileIds: [used.fileId] });
    const counter = () =>
      t.run(async (ctx) => {
        const row = await ctx.db.query("orgStorageUsage").withIndex("by_organization", (q) => q.eq("organizationId", s.orgA)).unique();
        return { bytes: row!.bytes, count: row!.count };
      });
    expect(await counter()).toEqual({ bytes: 0, count: 0 });
    expect(await t.run((ctx) => computeStorageUsageFromFiles(ctx, s.orgA))).toEqual({ bytes: 0, count: 0 });
    const pending = await t.run((ctx) => ctx.db.query("supportPendingAttachments").collect());
    expect(pending.map((r) => r.fileId)).toEqual([orphan.fileId]);

    // Antes de 24 h: nada a apagar.
    expect(await t.mutation(internal.support.internalSweepOrphanAttachments, { dryRun: false })).toMatchObject({ examined: 0, deleted: 0 });
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    expect(await t.mutation(internal.support.internalSweepOrphanAttachments, {})).toMatchObject({ examined: 1, deleted: 1, dryRun: true });
    expect(await t.run((ctx) => ctx.db.get(orphan.fileId))).not.toBeNull();
    expect(await t.mutation(internal.support.internalSweepOrphanAttachments, { dryRun: false })).toMatchObject({ deleted: 1, more: false });
    expect(await t.run((ctx) => ctx.db.get(orphan.fileId))).toBeNull();
    expect(await t.run(async (ctx) => (await ctx.storage.get(orphanBlob as Id<"_storage">)) !== null)).toBe(false);
    expect(await t.run((ctx) => ctx.db.get(used.fileId))).not.toBeNull();
    expect(await t.run(async (ctx) => (await ctx.storage.get(usedBlob as Id<"_storage">)) !== null)).toBe(true);
    expect(await t.run((ctx) => ctx.db.query("supportPendingAttachments").collect())).toEqual([]);
    expect(await counter()).toEqual({ bytes: 0, count: 0 });
  });

  test("limite de anexos vale no saveAttachment (blob de qualquer URL) e a URL só confere", async () => {
    const s = await seed();
    for (let i = 0; i < 30; i++) {
      const blob = await storeBlob("text/plain", 5);
      await s.creator.as.mutation(api.support.saveAttachment, { organizationId: s.orgA, storageId: blob, name: `${i}.txt`, mimeType: "text/plain" });
    }
    const extra = await storeBlob("text/plain", 5);
    await expect(
      s.creator.as.mutation(api.support.saveAttachment, { organizationId: s.orgA, storageId: extra, name: "x.txt", mimeType: "text/plain" }),
    ).rejects.toThrow(/Muitos anexos enviados em pouco tempo/);
    await expect(s.creator.as.mutation(api.support.generateUploadUrl, { organizationId: s.orgA })).rejects.toThrow(/Muitos anexos/);
    // Gerar URL não consome: outro membro gera várias e ainda salva.
    for (let i = 0; i < 35; i++) await s.colleague.as.mutation(api.support.generateUploadUrl, { organizationId: s.orgA });
    await expect(
      s.colleague.as.mutation(api.support.saveAttachment, { organizationId: s.orgA, storageId: extra, name: "x.txt", mimeType: "text/plain" }),
    ).resolves.toMatchObject({ name: "x.txt" });
  });

  test("reconvidado (novo teamMembers, mesmo usuário) continua dono e recebe o aviso no vínculo atual", async () => {
    const s = await seed();
    const { ticketId } = await open(s);
    const newMemberId = await t.run(async (ctx) => {
      await ctx.db.patch(s.creator.memberId, { removedAt: Date.now() });
      return await ctx.db.insert("teamMembers", {
        organizationId: s.orgA,
        userId: s.creator.userId,
        name: "Bruno",
        email: "bruno@cliente.test",
        role: "agent",
        type: "human",
        status: "active",
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });
    });
    const page = { numItems: 10, cursor: null };
    const mine = await s.creator.as.query(api.support.listMyTickets, { organizationId: s.orgA, paginationOpts: page });
    expect(mine.page.map((x) => x.number)).toEqual([1]);
    expect(mine.page[0].isMine).toBe(true);
    await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Olá de novo" });
    const notes = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(notes.map((n) => n.memberId)).toEqual([newMemberId]);
    expect(await s.creator.as.query(api.support.unreadCount, { organizationId: s.orgA })).toBe(1);
    await s.creator.as.mutation(api.support.markTicketRead, { ticketId });
    expect((await t.run((ctx) => ctx.db.get(notes[0]._id)))!.readAt).toBeDefined();
    const detail = await s.owner.query(api.supportAdmin.getTicket, { ticketId });
    expect(detail!.requester).toMatchObject({ memberId: newMemberId, removed: false });
    // Sem vínculo ativo: o aviso é pulado.
    await t.run((ctx) => ctx.db.patch(newMemberId, { removedAt: Date.now() }));
    await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Alguém aí?" });
    expect(await t.run((ctx) => ctx.db.query("notifications").collect())).toHaveLength(1);
    expect((await s.owner.query(api.supportAdmin.getTicket, { ticketId }))!.requester.removed).toBe(true);
  });

  test("nota interna com setStatus passa pelo núcleo: linha de sistema, resolve/avisa como o setStatus", async () => {
    const s = await seed();
    const { ticketId } = await open(s);
    await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Pode testar?" });
    const r = await s.owner.mutation(api.supportAdmin.reply, { ticketId, body: "Interno: fechar", internal: true, setStatus: "closed" });
    expect(r.status).toBe("closed");
    const view = await s.creator.as.query(api.support.getTicket, { ticketId });
    expect(view!.messages.map((m) => m.body)).toEqual(["O QR code não aparece desde ontem.", "Pode testar?", "O suporte encerrou este chamado."]);
    const notes = await t.run((ctx) => ctx.db.query("notifications").collect());
    expect(notes).toHaveLength(1);
    expect(notes[0].readAt).toBeDefined();
    const audits = await t.run((ctx) =>
      ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "supportTicket").eq("entityId", ticketId)).collect(),
    );
    expect(audits.some((a) => a.changes?.after?.status === "closed")).toBe(true);

    // Pública com setStatus resolved: um aviso só ("resolvido"), e linha de sistema.
    const b = await open(s);
    await s.owner.mutation(api.supportAdmin.reply, { ticketId: b.ticketId, body: "Feito!", setStatus: "resolved" });
    const bNotes = await t.run(async (ctx) =>
      (await ctx.db.query("notifications").collect()).filter((n) => n.data?.ticketId === b.ticketId),
    );
    expect(bNotes.map((n) => n.title)).toEqual(["Chamado #2 marcado como resolvido"]);
    const bView = await s.creator.as.query(api.support.getTicket, { ticketId: b.ticketId });
    expect(bView!.messages.at(-1)!.body).toBe("O suporte marcou este chamado como resolvido.");
    // Nota interna com resolved também avisa.
    const c = await open(s);
    await s.owner.mutation(api.supportAdmin.reply, { ticketId: c.ticketId, body: "nota", internal: true, setStatus: "resolved" });
    const cNotes = await t.run(async (ctx) => (await ctx.db.query("notifications").collect()).filter((n) => n.data?.ticketId === c.ticketId));
    expect(cNotes.map((n) => n.title)).toEqual(["Chamado #3 marcado como resolvido"]);
  });

  test("página de 1 a 50 nas duas listas", async () => {
    const s = await seed();
    await expect(
      s.creator.as.query(api.support.listMyTickets, { organizationId: s.orgA, paginationOpts: { numItems: 51, cursor: null } }),
    ).rejects.toThrow(/Tamanho de página inválido/);
    await expect(s.owner.query(api.supportAdmin.listTickets, { paginationOpts: { numItems: 0, cursor: null } })).rejects.toThrow(
      /Tamanho de página inválido/,
    );
    await expect(s.owner.query(api.supportAdmin.listTickets, { paginationOpts: { numItems: 50, cursor: null } })).resolves.toBeDefined();
  });

  test("numeração pelo contador dedicado; sem contador, inicializa pelo maior número", async () => {
    const s = await seed();
    await open(s);
    await open(s);
    const counter = () => t.run((ctx) => ctx.db.query("supportCounters").withIndex("by_name", (q) => q.eq("name", "ticketNumber")).unique());
    expect((await counter())!.value).toBe(2);
    await t.run(async (ctx) => ctx.db.delete((await ctx.db.query("supportCounters").first())!._id));
    expect((await open(s)).number).toBe(3);
    expect((await counter())!.value).toBe(3);
  });
});

describe("puros", () => {
  test("prévia corta por grafema e área nunca leva query string", () => {
    const family = "👨‍👩‍👧";
    const p = previewOf(`${"a".repeat(118)}${family}${family}fim`);
    expect(p.endsWith("…")).toBe(true);
    expect(p).not.toContain("‍…");
    expect(splitGraphemes(p).length).toBeLessThanOrEqual(SUPPORT_LIMITS.previewMax);
    expect(previewOf("  linha 1\n\nlinha 2 ")).toBe("linha 1 linha 2");
    expect(sanitizeArea("https://hnbcrm.com/app/pipeline?lead=123&token=abc")).toBe("/app/pipeline");
    expect(sanitizeArea("/app/configuracoes#secao")).toBe("/app/configuracoes");
    expect(sanitizeArea("javascript:alert(1)")).toBe("javascript:alert1");
    expect(sanitizeClientContext({ viewport: "<script>", theme: "dark mode!", userAgent: "UA\u0000x" })).toEqual({ userAgent: "UA x" });
  });
});
