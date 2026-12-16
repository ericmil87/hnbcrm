/// <reference types="vite/client" />
/**
 * Contatos fora do CRM (1c): marcar, prévia, limpar e voltar (`lib/ignoredChatsOps.ts`).
 * Drena jobs com `vi.useFakeTimers()` + `t.finishAllScheduledFunctions(vi.runAllTimers)`.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import {
  ACK_ERROR,
  CLEANUP_AUDIT_PATCH_CAP,
  MODULE_OFF_ERROR,
  NO_CHANNEL_ERROR,
  NOT_ALLOWED_ERROR,
  UNSET_NOT_ALLOWED_ERROR,
} from "./lib/ignoredChatsOps";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const drain = async () => await t.finishAllScheduledFunctions(vi.runAllTimers);

// Dados pessoais do contato: nada disto pode sobrar em auditLogs/notifications/activities.
const NAME = "Marina Quintanilha";
const PHONE = "5585988884321"; // 13 dígitos (com 9º)
const PHONE_8 = "558588884321"; // outra grafia do 9º dígito
const EMAIL = "marina.q@example.test";

type Policy = "owner" | "anyAgent" | "managers";

async function seed(opts: { on?: boolean; portfolio?: boolean; whoCan?: Policy } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Privada",
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        modules: { privateContacts: opts.on !== false, ...(opts.portfolio ? { memberScope: true } : {}) },
        ...(opts.whoCan ? { privateContacts: { whoCan: opts.whoCan } } : {}),
      },
      createdAt: now,
      updatedAt: now,
    } as never);
    const mk = async (name: string, role: "admin" | "manager" | "agent" | "ai") => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.test` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: role === "ai" ? "ai" : "human", status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await mk("Admin", "admin");
    const manager = await mk("Gerente", "manager");
    const ana = await mk("Ana", "agent");
    const bruno = await mk("Bruno", "agent");
    const robo = await mk("Robo", "ai");
    const chan = async (displayName: string, owners: Id<"teamMembers">[]) =>
      await ctx.db.insert("channelConfigs", {
        organizationId, channel: "whatsapp", provider: "bridge", displayName, status: "active",
        ...(owners.length ? { ownerMemberIds: owners } : {}),
        createdAt: now, updatedAt: now,
      });
    const chA = await chan("Número da Ana", [ana.memberId]);
    const chB = await chan("Número do Bruno", [bruno.memberId]);
    const chC = await chan("Sem responsável", []);
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Funil", color: "#000", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Proposta enviada", color: "#111", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    return { organizationId, admin, manager, ana, bruno, robo, chA, chB, chC, boardId, stageId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (m: { userId: Id<"users"> }) => t.withIdentity({ subject: `${m.userId}|s1` });

async function contact(s: Seed, extra: Record<string, unknown> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("contacts", {
      organizationId: s.organizationId, firstName: "Marina", lastName: "Quintanilha", email: EMAIL,
      phone: PHONE, whatsappNumber: PHONE, tags: [], searchText: "marina quintanilha", createdAt: Date.now(), updatedAt: Date.now(),
      ...extra,
    } as never),
  );
}

async function lead(s: Seed, contactId: Id<"contacts">, extra: Record<string, unknown> = {}) {
  return await t.run(async (ctx) =>
    ctx.db.insert("leads", {
      organizationId: s.organizationId, title: NAME, contactId, boardId: s.boardId, stageId: s.stageId, value: 1000,
      currency: "BRL", priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
      lastActivityAt: Date.now(), createdAt: Date.now(), updatedAt: Date.now(),
      ...extra,
    } as never),
  );
}

/** Conversa com `n` mensagens; `media` delas com anexo + blob real no storage. */
async function conversation(
  s: Seed,
  leadId: Id<"leads">,
  opts: { channel?: "whatsapp" | "instagram"; channelConfigId?: Id<"channelConfigs">; n?: number; media?: number } = {},
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const conversationId = await ctx.db.insert("conversations", {
      organizationId: s.organizationId, leadId, channel: opts.channel ?? "whatsapp",
      ...(opts.channelConfigId ? { channelConfigId: opts.channelConfigId } : {}),
      status: "active", messageCount: opts.n ?? 0, createdAt: now, updatedAt: now,
    });
    const storageIds: Id<"_storage">[] = [];
    for (let i = 0; i < (opts.n ?? 0); i++) {
      let attachments: Id<"files">[] | undefined;
      if (i < (opts.media ?? 0)) {
        const storageId = await ctx.storage.store(new Blob([`foto ${i}`]));
        storageIds.push(storageId);
        attachments = [
          await ctx.db.insert("files", {
            organizationId: s.organizationId, storageId, name: `f${i}.jpg`, mimeType: "image/jpeg", size: 10,
            fileType: "message_attachment", createdAt: now,
          }),
        ];
      }
      const messageId = await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId, leadId, direction: "inbound", senderType: "contact",
        content: `Oi, aqui é a ${NAME} (${i})`, contentType: attachments ? "image" : "text", attachments,
        isInternal: false, createdAt: now + i,
      });
      for (const f of attachments ?? []) await ctx.db.patch(f, { messageId });
    }
    return { conversationId, storageIds };
  });
}

/** Linhas com nome/telefone como os portos gravam hoje (lead criado, etapa, repasse, dedupe, avisos). */
async function piiHistory(s: Seed, ids: { contactId: Id<"contacts">; leadId: Id<"leads">; conversationId: Id<"conversations"> }) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const audit = (entityType: string, entityId: string, metadata: Record<string, unknown>, description: string, changes?: Record<string, unknown>) =>
      ctx.db.insert("auditLogs", {
        organizationId: s.organizationId, entityType, entityId, action: "update", actorType: "system",
        metadata, description, severity: "medium", createdAt: now, ...(changes ? { changes } : {}),
      } as never);
    await audit("lead", ids.leadId, { title: NAME, contactId: ids.contactId, source: "inbound_message" }, `Criou o lead '${NAME}' automaticamente a partir de mensagem recebida`);
    await audit("lead", ids.leadId, { title: NAME, fromStageName: "Novo", toStageName: "Proposta enviada" }, `Moveu o lead '${NAME}' de 'Novo' para 'Proposta enviada'`, { before: { stageId: "x" }, after: { stageId: "y" } });
    await audit("contact", ids.contactId, { via: "phone_dedupe", previousWhatsappNumber: PHONE_8, whatsappNumber: PHONE }, "Número de WhatsApp do contato atualizado");
    await audit("contact", ids.contactId, { name: NAME }, `Marcou o contato '${NAME}' como Pessoal`);
    await audit("conversation", ids.conversationId, { previousPhone: PHONE_8, phone: PHONE }, "Reabriu conversa no WhatsApp (Número da Ana)");
    const handoffId = await ctx.db.insert("handoffs", {
      organizationId: s.organizationId, leadId: ids.leadId, conversationId: ids.conversationId, fromMemberId: s.robo.memberId,
      reason: `${NAME} quer desconto`, summary: `Resumo: ${NAME} pediu desconto`, suggestedActions: [], status: "pending", createdAt: now,
    });
    await audit("handoff", handoffId, { title: NAME, fromMemberName: "Robo" }, `Criou o repasse '${NAME}'`);
    // Avisos com nome e prévia (lido e não lido).
    await ctx.db.insert("notifications", {
      organizationId: s.organizationId, memberId: s.admin.memberId, type: "new_message", title: `Nova mensagem de ${NAME}`,
      body: `Oi, aqui é a ${NAME}`, conversationId: ids.conversationId, createdAt: now,
    });
    await ctx.db.insert("notifications", {
      organizationId: s.organizationId, memberId: s.manager.memberId, type: "new_message", title: `Nova mensagem de ${NAME}`,
      conversationId: ids.conversationId, readAt: now, createdAt: now,
    });
    await ctx.db.insert("notifications", {
      organizationId: s.organizationId, memberId: s.admin.memberId, type: "handoff_requested", title: `Pedido de ajuda: ${NAME}`,
      handoffId, conversationId: ids.conversationId, createdAt: now,
    });
    await ctx.db.insert("conversationTransfers", {
      organizationId: s.organizationId, conversationId: ids.conversationId, byType: "human", note: `cuidado, ${NAME} é parente`, createdAt: now,
    });
    await ctx.db.insert("activities", {
      organizationId: s.organizationId, leadId: ids.leadId, type: "message_received", actorType: "system",
      content: "Message received via whatsapp", metadata: { conversationId: ids.conversationId }, createdAt: now,
    });
    return { handoffId };
  });
}

/** Todo texto da org nestas 3 tabelas, serializado. */
async function orgTexts(s: Seed) {
  return await t.run(async (ctx) => {
    const org = s.organizationId;
    return {
      audit: JSON.stringify(await ctx.db.query("auditLogs").withIndex("by_organization", (x) => x.eq("organizationId", org)).collect()),
      notifications: JSON.stringify(await ctx.db.query("notifications").withIndex("by_organization", (x) => x.eq("organizationId", org)).collect()),
      activities: JSON.stringify(await ctx.db.query("activities").withIndex("by_organization", (x) => x.eq("organizationId", org)).collect()),
    };
  });
}

function expectNoPii(text: string) {
  for (const needle of [NAME, "Quintanilha", "quintanilha", PHONE, PHONE_8, "988884321", EMAIL]) {
    expect(text, needle).not.toContain(needle);
  }
}

const count = async (s: Seed, ch: Id<"channelConfigs">) => (await t.run(async (ctx) => ctx.db.get(ch)))!.ignoredCount ?? 0;
const rows = async (ch: Id<"channelConfigs">) =>
  await t.run(async (ctx) => ctx.db.query("ignoredChats").withIndex("by_channel_config_and_phone", (q) => q.eq("channelConfigId", ch)).collect());

// ─────────────────────────────────────────────────────────────────────────────

describe("permissão por política", () => {
  const mark = (s: Seed, who: { userId: Id<"users"> }, ch: Id<"channelConfigs">, phone = PHONE) =>
    as(who).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: ch, phone, ack: true });

  const matrix: Array<[Policy, Record<"ana" | "bruno" | "admin" | "manager" | "robo", boolean>]> = [
    ["owner", { ana: true, bruno: false, admin: true, manager: true, robo: false }],
    ["anyAgent", { ana: true, bruno: true, admin: true, manager: true, robo: false }],
    ["managers", { ana: false, bruno: false, admin: true, manager: true, robo: false }],
  ];
  for (const [whoCan, expected] of matrix) {
    test(`política ${whoCan} no número da Ana`, async () => {
      const s = await seed({ whoCan });
      let i = 0;
      for (const who of ["ana", "bruno", "admin", "manager", "robo"] as const) {
        const phone = `55859888800${10 + i++}`;
        const run = mark(s, s[who], s.chA, phone);
        if (expected[who]) await expect(run).resolves.toMatchObject({ alreadyIgnored: false });
        else await expect(run).rejects.toThrow(NOT_ALLOWED_ERROR);
      }
    });
  }

  test("número sem responsável: só admin/gerente (política owner)", async () => {
    const s = await seed();
    await expect(mark(s, s.ana, s.chC)).rejects.toThrow(NOT_ALLOWED_ERROR);
    await expect(mark(s, s.manager, s.chC)).resolves.toMatchObject({ alreadyIgnored: false });
  });

  test("módulo desligado recusa marcar; aceite falso recusa", async () => {
    const off = await seed({ on: false });
    await expect(mark(off, off.admin, off.chA)).rejects.toThrow(MODULE_OFF_ERROR);
    const s = await seed();
    await expect(
      as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE, ack: false }),
    ).rejects.toThrow(ACK_ERROR);
  });

  test("Carteira ligada + anyAgent: o restrito não marca conversa que não vê nem número de outro", async () => {
    const s = await seed({ portfolio: true, whoCan: "anyAgent" });
    const c = await contact(s);
    const l = await lead(s, c, { channelConfigId: s.chA });
    const { conversationId } = await conversation(s, l, { channelConfigId: s.chA, n: 2 });
    await expect(
      as(s.bruno).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true }),
    ).rejects.toThrow();
    await expect(mark(s, s.bruno, s.chA, "5511977776666")).rejects.toThrow(NOT_ALLOWED_ERROR);
    expect(await as(s.bruno).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId })).toBeNull();
    // O próprio número: pode.
    await expect(mark(s, s.bruno, s.chB, "5511977776666")).resolves.toMatchObject({ alreadyIgnored: false });
  });
});

describe("Adicionar número (sem contato nem conversa)", () => {
  test("só a linha, a contagem e a auditoria; nenhuma limpeza agendada (só a varredura)", async () => {
    const s = await seed();
    const out = await as(s.ana).mutation(api.ignoredChats.setChatIgnored, {
      organizationId: s.organizationId, channelConfigId: s.chA, phone: "(85) 98888-4321", ack: true,
    });
    expect(out).toMatchObject({ alreadyIgnored: false, conversationsToDelete: 0, leadsToDelete: 0 });
    expect((await rows(s.chA)).map((r) => r.phone)).toEqual([PHONE]);
    expect(await count(s, s.chA)).toBe(1);
    const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.map((j) => j.name)).toEqual(["ignoredChats:internalSweepIgnoredChat"]);
    // Nenhum argumento de job carrega telefone.
    expect(JSON.stringify(jobs.map((j) => j.args))).not.toContain("88884321");
    const texts = await orgTexts(s);
    expect(texts.audit).toContain("••• 4321");
    expectNoPii(texts.audit);
  });
});

describe("limpeza completa de conversa grande", () => {
  test("400 mensagens + 20 blobs: some tudo, com reagendamento, e nada de nome/telefone sobra", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId, storageIds } = await conversation(s, leadId, { channelConfigId: s.chA, n: 400, media: 20 });
    await piiHistory(s, { contactId, leadId, conversationId });
    const scheduledId = await t.run(async (ctx) =>
      ctx.db.insert("scheduledMessages", {
        organizationId: s.organizationId, conversationId, content: "lembrete", scheduledAt: Date.now() + 86_400_000,
        status: "pending", createdBy: s.ana.memberId, createdAt: Date.now(),
      }),
    );
    const preview = await as(s.ana).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId });
    expect(preview).toMatchObject({
      allowed: true, messageCount: 400, conversationsToDelete: 1, leadWillBeDeleted: true, contactWillBeDeleted: true,
      openDeal: { stageName: "Proposta enviada" }, phoneLast4: "••• 4321", mixedHistoryPossible: true, conversationOnOtherNumber: false,
    });
    expectNoPii(JSON.stringify(preview));

    const logs: unknown[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void logs.push(a));
    const out = await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true });
    expect(out).toMatchObject({ alreadyIgnored: false, conversationsToDelete: 1, leadsToDelete: 1 });

    // Na mesma transação: conversa arquivada e muda, agendada e repasse cancelados.
    await t.run(async (ctx) => {
      const conv = (await ctx.db.get(conversationId))!;
      expect(conv.archivedAt).toBeDefined();
      expect(conv.aiPausedUntil).toBe(Number.MAX_SAFE_INTEGER);
      expect((await ctx.db.get(scheduledId))!.status).toBe("canceled");
      const handoffs = await ctx.db.query("handoffs").withIndex("by_lead", (q) => q.eq("leadId", leadId)).collect();
      expect(handoffs.every((h) => h.status === "canceled")).toBe(true);
    });
    // Nenhum argumento de job carrega nome nem telefone.
    const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expectNoPii(JSON.stringify(jobs.map((j) => j.args)));

    await drain();

    await t.run(async (ctx) => {
      expect(await ctx.db.get(conversationId)).toBeNull();
      expect(await ctx.db.get(leadId)).toBeNull();
      expect(await ctx.db.get(contactId)).toBeNull();
      expect(await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).first()).toBeNull();
      expect(await ctx.db.query("files").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).first()).toBeNull();
      for (const id of storageIds) expect(await ctx.storage.get(id)).toBeNull();
      expect(await ctx.db.query("handoffs").withIndex("by_lead", (q) => q.eq("leadId", leadId)).first()).toBeNull();
      expect(await ctx.db.query("conversationTransfers").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).first()).toBeNull();
      const left = await ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect();
      expect(left.map((n) => n.type).sort()).toEqual(["private_contact_removed", "private_contact_removed"]);
      expect(await ctx.db.get(scheduledId)).toBeNull();
    });
    expect(await count(s, s.chA)).toBe(1);

    const texts = await orgTexts(s);
    expectNoPii(texts.audit);
    expectNoPii(texts.notifications);
    expectNoPii(texts.activities);
    // Redação medida (só contagens no log).
    const cleanupLogs = logs.filter((l) => Array.isArray(l) && l[0] === "[ignoredChats] limpeza").map((l) => (l as unknown[])[1] as Record<string, number>);
    const read = cleanupLogs.reduce((n, x) => n + x.auditRowsRead, 0);
    const patched = cleanupLogs.reduce((n, x) => n + x.auditRowsPatched, 0);
    expect(patched).toBe(6);
    expect(read).toBe(6);
    expectNoPii(JSON.stringify(cleanupLogs));
    // As linhas trocadas ficam marcadas.
    const redacted = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect()).filter(
        (r) => (r.metadata as { redacted?: unknown } | undefined)?.redacted,
      ),
    );
    expect(redacted).toHaveLength(6);
    expect(texts.audit).toContain("contato removido");
  });

  test("teto da fase redact: re-agenda pelo cursor e termina", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 1 });
    const total = CLEANUP_AUDIT_PATCH_CAP + 30;
    await t.run(async (ctx) => {
      for (let i = 0; i < total; i++) {
        await ctx.db.insert("auditLogs", {
          organizationId: s.organizationId, entityType: "lead", entityId: leadId, action: "move", actorType: "ai",
          metadata: { title: NAME }, description: `Moveu o lead '${NAME}' (${i})`, severity: "medium", createdAt: Date.now(),
        });
      }
    });
    const step = (extra: Record<string, unknown> = {}) =>
      t.mutation(internal.ignoredChats.internalCleanupIgnoredChat, {
        organizationId: s.organizationId, channelConfigId: s.chA, actorId: s.admin.memberId, conversationIds: [conversationId],
        leadIdsToDelete: [leadId], contactIds: [contactId], phase: "redact", ...extra,
      });
    const first = await step();
    expect(first).toMatchObject({ phase: "redact", rescheduled: true, auditRowsPatched: CLEANUP_AUDIT_PATCH_CAP });
    await drain();
    const texts = await orgTexts(s);
    expectNoPii(texts.audit);
  });
});

describe("vários números", () => {
  test("Carteira ligada: tira só o lead/conversa do número marcado; o outro número fica intacto", async () => {
    const s = await seed({ portfolio: true });
    const contactId = await contact(s);
    const leadA = await lead(s, contactId, { channelConfigId: s.chA });
    const leadB = await lead(s, contactId, { channelConfigId: s.chB, title: "Marina (B)" });
    const a = await conversation(s, leadA, { channelConfigId: s.chA, n: 3 });
    const b = await conversation(s, leadB, { channelConfigId: s.chB, n: 4 });
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId: a.conversationId, ack: true });
    await drain();
    await t.run(async (ctx) => {
      expect(await ctx.db.get(a.conversationId)).toBeNull();
      expect(await ctx.db.get(leadA)).toBeNull();
      expect(await ctx.db.get(leadB)).not.toBeNull();
      expect(await ctx.db.get(b.conversationId)).not.toBeNull();
      expect(await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", b.conversationId)).collect()).toHaveLength(4);
      expect((await ctx.db.get(contactId))?.firstName).toBe("Marina");
    });
  });

  test("Carteira desligada: conversa em OUTRO número não é apagada; só o portão vale", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chB, n: 3 });
    const preview = await as(s.admin).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE });
    expect(preview).toMatchObject({ conversationOnOtherNumber: true, mixedHistoryPossible: false, conversationsToDelete: 0, messageCount: 0 });
    const out = await as(s.admin).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE, ack: true });
    expect(out.conversationsToDelete).toBe(0);
    await drain();
    await t.run(async (ctx) => {
      expect(await ctx.db.get(conversationId)).not.toBeNull();
      expect(await ctx.db.get(leadId)).not.toBeNull();
    });
    expect(await count(s, s.chA)).toBe(1);
  });

  test("lead com Instagram também: só a conversa de WhatsApp sai; lead, Instagram e o registro na timeline ficam", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const wa = await conversation(s, leadId, { channelConfigId: s.chA, n: 2 });
    const ig = await conversation(s, leadId, { channel: "instagram", n: 2 });
    await piiHistory(s, { contactId, leadId, conversationId: wa.conversationId });
    const preview = await as(s.ana).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId: wa.conversationId });
    expect(preview).toMatchObject({ leadWillBeDeleted: false, contactWillBeDeleted: false, openDeal: null });
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId: wa.conversationId, ack: true });
    await drain();
    await t.run(async (ctx) => {
      expect(await ctx.db.get(wa.conversationId)).toBeNull();
      expect(await ctx.db.get(ig.conversationId)).not.toBeNull();
      expect(await ctx.db.get(leadId)).not.toBeNull();
      expect(await ctx.db.get(contactId)).not.toBeNull();
      // Repasse da conversa (resumo com conteúdo) saiu mesmo com o lead ficando.
      expect(await ctx.db.query("handoffs").withIndex("by_lead", (q) => q.eq("leadId", leadId)).first()).toBeNull();
      const notes = await ctx.db.query("activities").withIndex("by_lead", (q) => q.eq("leadId", leadId)).collect();
      expect(notes.some((a) => a.content === "Conversa de WhatsApp em Número da Ana tirada do CRM por Ana")).toBe(true);
    });
    const texts = await orgTexts(s);
    expectNoPii(texts.notifications);
    expectNoPii(texts.activities);
  });

  test("contato com identidade de Instagram fica (só o lead/conversa do número saem)", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 1 });
    await t.run(async (ctx) =>
      ctx.db.insert("contactChannelIdentities", {
        organizationId: s.organizationId, contactId, channelConfigId: s.chB, kind: "instagram", externalId: "ig-1", createdAt: Date.now(),
      }),
    );
    const preview = await as(s.ana).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId });
    expect(preview).toMatchObject({ leadWillBeDeleted: true, contactWillBeDeleted: false });
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true });
    await drain();
    await t.run(async (ctx) => {
      expect(await ctx.db.get(leadId)).toBeNull();
      expect(await ctx.db.get(contactId)).not.toBeNull();
    });
  });
});

describe("idempotência, voltar e módulo desligado", () => {
  test("marcar duas vezes (e pela outra grafia do 9º dígito): uma linha, contagem 1; voltar duas vezes: 0", async () => {
    const s = await seed();
    const mark = (phone: string) =>
      as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone, ack: true });
    const first = await mark(PHONE);
    expect((await mark(PHONE)).alreadyIgnored).toBe(true);
    expect((await mark(PHONE_8)).alreadyIgnored).toBe(true);
    expect(await rows(s.chA)).toHaveLength(1);
    expect(await count(s, s.chA)).toBe(1);
    const unset = () => as(s.ana).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, ignoredChatId: first.ignoredChatId });
    expect(await unset()).toEqual({ removed: true });
    expect(await unset()).toEqual({ removed: false });
    expect(await count(s, s.chA)).toBe(0);
    // Pelo par também (grafia diferente).
    await mark(PHONE);
    expect(
      await as(s.ana).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE_8 }),
    ).toEqual({ removed: true });
    expect(await count(s, s.chA)).toBe(0);
  });

  test("voltar no meio da limpeza: a limpeza termina, a contagem fica 0; reexecutar o job não duplica auditoria", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 5 });
    const out = await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true });
    await as(s.ana).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, ignoredChatId: out.ignoredChatId });
    await drain();
    expect(await count(s, s.chA)).toBe(0);
    const auditsBefore = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect()).length,
    );
    await t.run(async (ctx) => {
      expect(await ctx.db.get(conversationId)).toBeNull();
      expect(await ctx.db.get(leadId)).toBeNull();
    });
    const again = await t.mutation(internal.ignoredChats.internalCleanupIgnoredChat, {
      organizationId: s.organizationId, channelConfigId: s.chA, actorId: s.ana.memberId, conversationIds: [conversationId],
      leadIdsToDelete: [leadId], contactIds: [contactId], phase: "redact",
    });
    expect(again).toMatchObject({ phase: "done", leadsDeleted: 0, auditRowsPatched: 0 });
    const auditsAfter = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect()).length,
    );
    expect(auditsAfter).toBe(auditsBefore);
  });

  test("módulo desligado com linhas: marcar é recusado, voltar continua (quem marcou, responsável, admin); terceiro não", async () => {
    const s = await seed({ whoCan: "anyAgent" });
    const byBruno = await as(s.bruno).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE, ack: true });
    const byAdmin = await as(s.admin).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: "5585977775555", ack: true });
    const byAna = await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: "5585966664444", ack: true });
    await as(s.admin).mutation(api.orgModules.setOrgModules, { organizationId: s.organizationId, modules: { privateContacts: false } });
    // A contagem fica: o portão continua descartando.
    expect(await count(s, s.chA)).toBe(3);
    await expect(
      as(s.admin).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: "5585911112222", ack: true }),
    ).rejects.toThrow(MODULE_OFF_ERROR);
    // Política `managers` + Carteira desligada: Bruno (não marcou, não é responsável, política não deixa) não volta a linha da Ana.
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, privateContacts: { whoCan: "managers" } } });
    });
    await expect(
      as(s.bruno).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, ignoredChatId: byAna.ignoredChatId }),
    ).rejects.toThrow(UNSET_NOT_ALLOWED_ERROR);
    expect(await as(s.bruno).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, ignoredChatId: byBruno.ignoredChatId })).toEqual({ removed: true });
    expect(await as(s.ana).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, ignoredChatId: byAdmin.ignoredChatId })).toEqual({ removed: true });
    expect(await as(s.admin).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, ignoredChatId: byAna.ignoredChatId })).toEqual({ removed: true });
    expect(await count(s, s.chA)).toBe(0);
  });
});

describe("aviso aos admins e webhook", () => {
  test("negócio aberto: admin e gerente recebem private_contact_removed sem nome nem telefone; atendente não", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 1 });
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true });
    const ns = await t.run(async (ctx) =>
      (await ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect()).filter(
        (n) => n.type === "private_contact_removed",
      ),
    );
    expect(ns.map((n) => n.memberId).sort()).toEqual([s.admin.memberId, s.manager.memberId].sort());
    expect(ns[0].title).toBe("Ana tirou do CRM um contato com negócio aberto");
    expect(ns[0].body).toBe("Etapa Proposta enviada · Número da Ana ••• 4321");
    expect(ns[0].channelConfigId).toBe(s.chA);
    expectNoPii(JSON.stringify(ns));
  });

  test("lead arquivado: sem aviso", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId, { archivedAt: Date.now() });
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 1 });
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true });
    const ns = await t.run(async (ctx) => ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect());
    expect(ns.filter((n) => n.type === "private_contact_removed")).toHaveLength(0);
  });

  test("lead.deleted sai com título fixo e motivo, sem nome", async () => {
    const s = await seed();
    await t.run(async (ctx) =>
      ctx.db.insert("webhooks", {
        organizationId: s.organizationId, name: "w", url: "https://example.test/h", events: ["lead.deleted"], secret: "s", isActive: true, createdAt: Date.now(),
      }),
    );
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 1 });
    await t.mutation(internal.ignoredChats.internalCleanupIgnoredChat, {
      organizationId: s.organizationId, channelConfigId: s.chA, actorId: s.ana.memberId, conversationIds: [conversationId],
      leadIdsToDelete: [leadId], contactIds: [contactId], phase: "redact",
    });
    const jobs = await t.run(async (ctx) => ctx.db.system.query("_scheduled_functions").collect());
    const hook = jobs.find((j) => j.name === "webhookTrigger:internalEnqueueEvent");
    expect(hook?.args[0]).toMatchObject({
      event: "lead.deleted",
      payload: { leadId, title: "Contato fora do CRM", reason: "private_contact" },
    });
    expectNoPii(JSON.stringify(jobs.map((j) => j.args)));
  });
});

describe("varredura (+120 s) e exclusão do número", () => {
  test("conversa gravada depois da marcação (snapshot velho) sai na varredura", async () => {
    const s = await seed();
    const out = await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE, ack: true });
    // Ingest atrasado grava contato/lead/conversa depois da marcação.
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 2 });
    expect(await t.mutation(internal.ignoredChats.internalSweepIgnoredChat, { ignoredChatId: out.ignoredChatId })).toBe(1);
    await drain();
    await t.run(async (ctx) => {
      expect(await ctx.db.get(conversationId)).toBeNull();
      expect(await ctx.db.get(leadId)).toBeNull();
      expect(await ctx.db.get(contactId)).toBeNull();
    });
  });

  test("varredura de linha já devolvida: nada", async () => {
    const s = await seed();
    const out = await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE, ack: true });
    await as(s.ana).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, ignoredChatId: out.ignoredChatId });
    expect(await t.mutation(internal.ignoredChats.internalSweepIgnoredChat, { ignoredChatId: out.ignoredChatId })).toBe(0);
  });

  test("excluir o número apaga as linhas dele (por orçamento, reagendando)", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      for (let i = 0; i < 7; i++) {
        await ctx.db.insert("ignoredChats", { organizationId: s.organizationId, channelConfigId: s.chA, phone: `55859000000${i}`, setBy: s.ana.memberId, setAt: Date.now() });
      }
      await ctx.db.insert("ignoredChats", { organizationId: s.organizationId, channelConfigId: s.chB, phone: PHONE, setBy: s.bruno.memberId, setAt: Date.now() });
    });
    await t.mutation(internal.groupChats.internalCascadeDeleteChannelGroups, { channelConfigId: s.chA, budget: 3 });
    expect((await rows(s.chA)).length).toBe(4);
    await drain();
    expect(await rows(s.chA)).toHaveLength(0);
    expect(await rows(s.chB)).toHaveLength(1);
  });
});

describe("ops", () => {
  test("internalUnignoreAllForChannel: dryRun não escreve; real pagina, zera e audita 2x", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      for (let i = 0; i < 5; i++) {
        await ctx.db.insert("ignoredChats", { organizationId: s.organizationId, channelConfigId: s.chA, phone: `55859000001${i}`, setBy: s.ana.memberId, setAt: Date.now() });
      }
      await ctx.db.patch(s.chA, { ignoredCount: 5 });
    });
    const dry = await t.mutation(internal.opsIgnoredChats.internalUnignoreAllForChannel, { channelConfigId: s.chA });
    expect(dry).toMatchObject({ dryRun: true, rows: 5, deleted: 0 });
    expect(dry.last4Sample.every((x) => /^••• \d{4}$/.test(x))).toBe(true);
    expect(await rows(s.chA)).toHaveLength(5);
    await t.mutation(internal.opsIgnoredChats.internalUnignoreAllForChannel, { channelConfigId: s.chA, dryRun: false, pageSize: 2 });
    await drain();
    expect(await rows(s.chA)).toHaveLength(0);
    expect(await count(s, s.chA)).toBe(0);
    const ops = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "channelConfig").eq("entityId", s.chA)).collect()).map(
        (r) => (r.metadata as { op?: string }).op,
      ),
    );
    expect(ops).toEqual(["unignore_all_start", "unignore_all_finish"]);
  });

  test("internalListIgnoredCounts: acha e corrige drift só com dryRun false", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      await ctx.db.insert("ignoredChats", { organizationId: s.organizationId, channelConfigId: s.chB, phone: PHONE, setBy: s.bruno.memberId, setAt: Date.now() });
      await ctx.db.patch(s.chB, { ignoredCount: 3 });
    });
    const dry = await t.mutation(internal.opsIgnoredChats.internalListIgnoredCounts, { organizationId: s.organizationId });
    expect(dry.channels).toEqual([{ channelConfigId: s.chB, organizationId: s.organizationId, stored: 3, actual: 1, drift: true }]);
    expect(await count(s, s.chB)).toBe(3);
    const real = await t.mutation(internal.opsIgnoredChats.internalListIgnoredCounts, { organizationId: s.organizationId, dryRun: false });
    expect(real.fixed).toBe(1);
    expect(await count(s, s.chB)).toBe(1);
    // Sem org: percorre a tabela por cursor.
    const all = await t.mutation(internal.opsIgnoredChats.internalListIgnoredCounts, {});
    expect(all.channels.map((c) => c.drift)).toEqual([false]);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Correções da revisão do PR1
// ─────────────────────────────────────────────────────────────────────────────

const ZERO_PREVIEW = {
  alreadyIgnored: false, messageCount: 0, conversationsToDelete: 0, leadWillBeDeleted: false, contactWillBeDeleted: false,
  openDeal: null, aiHandled: false, campaignOrAdOrigin: false, conversationOnOtherNumber: false, mixedHistoryPossible: false,
};

describe("prévia recusada não vaza nada do par", () => {
  test("Carteira ligada: restrito sondando (número de outro responsável, telefone com conversa e já marcado)", async () => {
    const s = await seed({ portfolio: true, whoCan: "anyAgent" });
    const c = await contact(s);
    const l = await lead(s, c, { channelConfigId: s.chA, assignedTo: s.ana.memberId });
    await conversation(s, l, { channelConfigId: s.chA, n: 7 });
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: "5585911110000", ack: true });
    for (const phone of [PHONE, "5585911110000"]) {
      const p = await as(s.bruno).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, channelConfigId: s.chA, phone });
      expect(p).toEqual({ allowed: false, kind: "whatsapp", refusal: NOT_ALLOWED_ERROR, channelLabel: "Número da Ana", phoneLast4: expect.any(String), ...ZERO_PREVIEW });
    }
  });

  test("política owner: atendente não dono sondando telefone que a dona marcou", async () => {
    const s = await seed();
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE, ack: true });
    const p = await as(s.bruno).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE });
    expect(p).toEqual({ allowed: false, kind: "whatsapp", refusal: NOT_ALLOWED_ERROR, channelLabel: "Número da Ana", phoneLast4: "••• 4321", ...ZERO_PREVIEW });
    // A dona (pode marcar) vê `alreadyIgnored`: aceito, ela já sabe o telefone inteiro.
    const own = await as(s.ana).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE });
    expect(own).toMatchObject({ allowed: true, alreadyIgnored: true });
  });

  test("módulo desligado: só o motivo", async () => {
    const s = await seed();
    const c = await contact(s);
    const l = await lead(s, c);
    const { conversationId } = await conversation(s, l, { channelConfigId: s.chA, n: 3 });
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { privateContacts: false } } } as never);
    });
    const p = await as(s.admin).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId });
    expect(p).toEqual({ allowed: false, kind: "whatsapp", refusal: MODULE_OFF_ERROR, channelLabel: "Número da Ana", phoneLast4: "••• 4321", ...ZERO_PREVIEW });
  });
});

describe("prévia de alvo que não resolve devolve o motivo", () => {
  test("conversa sem número conectado em org com vários WhatsApp; instagram (Meta sem número, agora também NO_CHANNEL); outra carteira segue null", async () => {
    const s = await seed();
    const c = await contact(s);
    const l = await lead(s, c);
    const blank = { allowed: false, channelLabel: "", phoneLast4: "", ...ZERO_PREVIEW };
    const loose = await conversation(s, l, { n: 3 });
    expect(await as(s.admin).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId: loose.conversationId }))
      .toEqual({ ...blank, refusal: NO_CHANNEL_ERROR });
    const ig = await conversation(s, l, { channel: "instagram", n: 1 });
    expect(await as(s.admin).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId: ig.conversationId }))
      .toEqual({ ...blank, refusal: NO_CHANNEL_ERROR });
    await expect(
      as(s.admin).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId: loose.conversationId, ack: true }),
    ).rejects.toThrow(NO_CHANNEL_ERROR);
  });
});

describe("voltar pelo par sem permissão = igual a não haver linha", () => {
  test("terceiro sem permissão recebe {removed:false} e a linha fica; pelo id continua o erro", async () => {
    const s = await seed({ whoCan: "managers" });
    const marked = await as(s.admin).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE, ack: true });
    const byPair = (phone: string) => as(s.bruno).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone });
    expect(await byPair(PHONE)).toEqual({ removed: false });
    expect(await byPair("5585900001111")).toEqual({ removed: false });
    expect(await rows(s.chA)).toHaveLength(1);
    await expect(
      as(s.bruno).mutation(api.ignoredChats.unsetChatIgnored, { organizationId: s.organizationId, ignoredChatId: marked.ignoredChatId }),
    ).rejects.toThrow(UNSET_NOT_ALLOWED_ERROR);
  });
});

describe("Carteira desligada: conversa que muda de número antes da fase heads fica", () => {
  test("lead e conversa ficam; desarquiva só o que a marcação arquivou; IA segue pausada", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 3 });
    const logs: Array<Record<string, number>> = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => {
      if (a[0] === "[ignoredChats] limpeza") logs.push(a[1] as Record<string, number>);
    });
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true });
    // O contato escreve por outro número (Carteira desligada sobrescreve o número da conversa) antes do job.
    await t.run(async (ctx) => ctx.db.patch(conversationId, { channelConfigId: s.chB }));
    await drain();
    await t.run(async (ctx) => {
      const conv = (await ctx.db.get(conversationId))!;
      expect(conv).not.toBeNull();
      expect(conv.archivedAt).toBeUndefined();
      expect(conv.aiPausedUntil).toBe(Number.MAX_SAFE_INTEGER);
      expect(await ctx.db.get(leadId)).not.toBeNull();
      expect(await ctx.db.get(contactId)).not.toBeNull();
      expect(await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", conversationId)).collect()).toHaveLength(3);
    });
    expect(logs.at(-1)).toMatchObject({ phase: "done", conversationsSkipped: 1, leadsDeleted: 0, conversationsHandedOff: 0 });
  });

  test("lead que fica (Instagram): a conversa que mudou de número não vai para a exclusão de conversa; já arquivada continua arquivada", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const wa = await conversation(s, leadId, { channelConfigId: s.chA, n: 2 });
    await conversation(s, leadId, { channel: "instagram", n: 1 });
    await t.run(async (ctx) => ctx.db.patch(wa.conversationId, { archivedAt: 123 }));
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId: wa.conversationId, ack: true });
    await t.run(async (ctx) => ctx.db.patch(wa.conversationId, { channelConfigId: s.chB }));
    await drain();
    await t.run(async (ctx) => {
      const conv = (await ctx.db.get(wa.conversationId))!;
      expect(conv.archivedAt).toBe(123);
      expect(await ctx.db.query("messages").withIndex("by_conversation", (q) => q.eq("conversationId", wa.conversationId)).collect()).toHaveLength(2);
    });
  });
});

describe("contato reavaliado na hora de apagar", () => {
  test("agendamento criado entre redact e heads mantém o contato", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const leadId = await lead(s, contactId);
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 1 });
    // Força a fase redact a re-agendar (teto de linhas), carregando o contato como candidato.
    await t.run(async (ctx) => {
      for (let i = 0; i < CLEANUP_AUDIT_PATCH_CAP + 5; i++) {
        await ctx.db.insert("auditLogs", {
          organizationId: s.organizationId, entityType: "lead", entityId: leadId, action: "move", actorType: "ai",
          metadata: { title: NAME }, description: `Moveu o lead '${NAME}' (${i})`, severity: "medium", createdAt: Date.now(),
        });
      }
    });
    const first = await t.mutation(internal.ignoredChats.internalCleanupIgnoredChat, {
      organizationId: s.organizationId, channelConfigId: s.chA, actorId: s.ana.memberId, conversationIds: [conversationId],
      leadIdsToDelete: [leadId], contactIds: [contactId], phase: "redact",
    });
    expect(first.rescheduled).toBe(true);
    const carried = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).find((j) => j.name === "ignoredChats:internalCleanupIgnoredChat"));
    expect((carried!.args[0] as { contactIdsToDelete: string[] }).contactIdsToDelete).toEqual([contactId]);
    await t.run(async (ctx) => {
      const serviceId = await ctx.db.insert("schedServices", {
        organizationId: s.organizationId, name: "Sessão", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
        requirements: [], sortOrder: 0, active: true, createdAt: 1, updatedAt: 1,
      } as never);
      const at = Date.now() + 86_400_000;
      await ctx.db.insert("schedAppointments", {
        organizationId: s.organizationId, serviceId, serviceName: "Sessão", kind: "normal", startTime: at, endTime: at + 3_600_000,
        blockStart: at, blockEnd: at + 3_600_000, localDate: "2026-12-16", status: "scheduled", origin: "staff", resources: [],
        contactId, statusChangedAt: 1, createdAt: 1, updatedAt: 1,
      } as never);
    });
    await drain();
    await t.run(async (ctx) => {
      expect(await ctx.db.get(leadId)).toBeNull();
      expect(await ctx.db.get(contactId)).not.toBeNull();
    });
  });
});

describe("telefone do contato sem DDI", () => {
  test("marcar pela conversa normaliza com o país da org; a entrada em 13 dígitos é barrada e a conversa sai", async () => {
    const s = await seed();
    const contactId = await contact(s, { phone: "(81) 99999-1234", whatsappNumber: undefined, firstName: "Kelly", lastName: "Souto" });
    const leadId = await lead(s, contactId, { title: "Kelly Souto" });
    const { conversationId } = await conversation(s, leadId, { channelConfigId: s.chA, n: 2 });
    const preview = await as(s.ana).query(api.ignoredChats.previewIgnore, { organizationId: s.organizationId, conversationId });
    expect(preview).toMatchObject({ allowed: true, conversationsToDelete: 1, leadWillBeDeleted: true, phoneLast4: "••• 1234" });
    await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true });
    expect((await rows(s.chA)).map((r) => r.phone)).toEqual(["5581999991234"]);
    expect(await t.query(internal.ignoredChatsGate.internalIsChatIgnored, { channelConfigId: s.chA, phone: "5581999991234" })).toBe(true);
    await drain();
    await t.run(async (ctx) => {
      expect(await ctx.db.get(conversationId)).toBeNull();
      expect(await ctx.db.get(leadId)).toBeNull();
    });
  });
});

describe("varredura: lead sem conversa do ingest atrasado", () => {
  test("lead criado depois da marcação sem conversa sai (redigido); lead antigo e contato com ele ficam", async () => {
    const s = await seed();
    const contactId = await contact(s);
    const oldLead = await lead(s, contactId, { createdAt: Date.now() - 3_600_000, title: "Antigo" });
    await conversation(s, oldLead, { channel: "instagram", n: 1 });
    vi.advanceTimersByTime(5 * 60_000);
    const out = await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE, ack: true });
    // Corrida: o portão da action leu antes da marcação; contato/lead nasceram e o reforço descartou a mensagem.
    const orphan = await lead(s, contactId, { channelConfigId: s.chA });
    await t.run(async (ctx) =>
      ctx.db.insert("auditLogs", {
        organizationId: s.organizationId, entityType: "lead", entityId: orphan, action: "create", actorType: "system",
        metadata: { title: NAME }, description: `Criou o lead '${NAME}' automaticamente a partir de mensagem recebida`, severity: "low", createdAt: Date.now(),
      }),
    );
    expect(await t.mutation(internal.ignoredChats.internalSweepIgnoredChat, { ignoredChatId: out.ignoredChatId })).toBe(1);
    await drain();
    await t.run(async (ctx) => {
      expect(await ctx.db.get(orphan)).toBeNull();
      expect(await ctx.db.get(oldLead)).not.toBeNull();
      expect(await ctx.db.get(contactId)).not.toBeNull();
    });
    expectNoPii((await orgTexts(s)).audit.replace(/"Antigo"/g, ""));
  });

  test("sem outro lead, o contato sai junto", async () => {
    const s = await seed();
    const out = await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone: PHONE, ack: true });
    const contactId = await contact(s);
    const orphan = await lead(s, contactId);
    expect(await t.mutation(internal.ignoredChats.internalSweepIgnoredChat, { ignoredChatId: out.ignoredChatId })).toBe(1);
    await drain();
    await t.run(async (ctx) => {
      expect(await ctx.db.get(orphan)).toBeNull();
      expect(await ctx.db.get(contactId)).toBeNull();
    });
  });
});

describe("aviso: quem marca não se avisa", () => {
  test("admin marca: o gerente recebe, o admin não", async () => {
    const s = await seed();
    const c = await contact(s);
    const l = await lead(s, c);
    const { conversationId } = await conversation(s, l, { channelConfigId: s.chA, n: 1 });
    await as(s.admin).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, conversationId, ack: true });
    const ns = await t.run(async (ctx) =>
      (await ctx.db.query("notifications").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect()).filter(
        (n) => n.type === "private_contact_removed",
      ),
    );
    expect(ns.map((n) => n.memberId)).toEqual([s.manager.memberId]);
  });
});

describe("excluir o número com gente fora do CRM", () => {
  test("uma auditoria high com a contagem e o rótulo, sem telefone; as linhas saem na cascata", async () => {
    const s = await seed();
    for (const phone of [PHONE, "5585977771111"]) {
      await as(s.ana).mutation(api.ignoredChats.setChatIgnored, { organizationId: s.organizationId, channelConfigId: s.chA, phone, ack: true });
    }
    await as(s.admin).mutation(api.channelConfigs.deleteChannelConfig, { configId: s.chA });
    await drain();
    const audits = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").withIndex("by_entity", (q) => q.eq("entityType", "channelConfig").eq("entityId", s.chA)).collect()).filter(
        (r) => (r.metadata as { op?: string }).op === "drop_with_channel",
      ),
    );
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ severity: "high", metadata: { rows: 2, channelLabel: "Número da Ana" } });
    expect(JSON.stringify(audits)).not.toMatch(/88884321|77771111/);
    expect(await rows(s.chA)).toHaveLength(0);
  });
});
