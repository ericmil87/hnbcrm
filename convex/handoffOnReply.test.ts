/// <reference types="vite/client" />
/**
 * Painel v2, PR-3 (achado 13.1): "responder é assumir o repasse".
 *
 * Trava:
 *  - resposta pelo app aceita em nome do remetente (`via: "reply_app"`);
 *  - pelo celular, a escada: destinatário do repasse → responsável pelo número
 *    (pulando membro removido) → admin humano mais antigo;
 *  - nunca aceita: saudação automática, nota interna, histórico importado, eco
 *    de outro app, grupo, repasse criado DEPOIS da mensagem, mensagem da IA ou de
 *    automação (campanha) pela porta de saída;
 *  - env desligada = nada muda;
 *  - estado da IA igual ao do aceite pelo botão; "Devolver à IA" funciona depois;
 *  - op `opsHandoffs.internalAcceptAnsweredHandoffs`: dry run não escreve, real
 *    aceita só os respondidos, é idempotente, silenciosa e respeita a org.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { maybeAcceptHandoffOnReply, parseHandoffAcceptOnReplyFlag, isRealHumanReply } from "./lib/handoffOnReply";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const T0 = new Date("2026-12-01T15:00:00Z").getTime();
const GREETING = "Olá! Recebemos sua mensagem e logo retornaremos. Obrigado!!!!!"; // 62

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "on");
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function seedOrg(name = "Conta") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const adminUserId = await ctx.db.insert("users", {});
    const sellerUserId = await ctx.db.insert("users", {});
    const ownerUserId = await ctx.db.insert("users", {});
    const organizationId = await ctx.db.insert("organizations", {
      name,
      slug: `org-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 },
      },
      createdAt: now,
      updatedAt: now,
    });
    // Admin mais antigo (primeiro humano criado).
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId, userId: adminUserId, name: "Admin Antigo", role: "admin",
      type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const sellerId = await ctx.db.insert("teamMembers", {
      organizationId, userId: sellerUserId, name: "Vendedora", role: "agent",
      type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const ownerId = await ctx.db.insert("teamMembers", {
      organizationId, userId: ownerUserId, name: "Dona do Número", role: "agent",
      type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const removedId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Ex-membro", role: "agent",
      type: "human", status: "active", removedAt: now, createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("teamMembers", {
      organizationId, name: "Admin Novo", role: "admin",
      type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: adminId } } },
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Ana (IA)", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "suggest" },
      createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta",
      displayName: "Número principal", phoneNumberId: `55500${Math.floor(Math.random() * 1e6)}`,
      status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0,
      isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Cliente", tags: [], createdAt: now, updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Cliente WhatsApp", contactId, boardId, stageId,
      assignedTo: agentId, value: 0, currency: "BRL", priority: "medium",
      temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
      lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId,
      status: "active", lastInboundAt: now, messageCount: 0, createdAt: now, updatedAt: now,
    });
    return {
      organizationId, adminUserId, sellerUserId, adminId, sellerId, ownerId, removedId, agentId,
      configId, leadId, conversationId,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seedOrg>>;

const asUser = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

/** Repasse pedido pela IA (ou por `from`) agora; o relógio anda 1 min depois. */
async function requestHandoff(s: Seed, opts?: { toMemberId?: Id<"teamMembers">; from?: Id<"teamMembers"> }) {
  const handoffId = await t.mutation(internal.handoffs.internalRequestHandoff, {
    leadId: s.leadId,
    conversationId: s.conversationId,
    reason: "Cliente pediu humano",
    suggestedActions: [],
    teamMemberId: opts?.from ?? s.agentId,
    ...(opts?.toMemberId ? { toMemberId: opts.toMemberId } : {}),
    origin: opts?.from ? "human" : "ai_tool",
  });
  vi.setSystemTime(Date.now() + 60_000);
  return handoffId;
}

let ext = 0;
async function fromPhone(s: Seed, content: string, opts?: { sentAt?: number; metadata?: Record<string, unknown> }) {
  return await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
    organizationId: s.organizationId,
    leadId: s.leadId,
    channelConfigId: s.configId,
    content,
    externalId: `dev-${++ext}`,
    sentAt: opts?.sentAt ?? Date.now(),
    ...(opts?.metadata ? { metadata: opts.metadata } : {}),
  });
}

const getHandoff = (id: Id<"handoffs">) => t.run(async (ctx) => (await ctx.db.get(id))!);

async function handoffAudit(id: Id<"handoffs">) {
  return await t.run(async (ctx) =>
    (await ctx.db.query("auditLogs").collect()).filter((a) => a.entityId === id && a.action === "update")
  );
}

describe("flag e regra pura", () => {
  test("env: on, orgs:<id>, ausente", () => {
    expect(parseHandoffAcceptOnReplyFlag("on", "a")).toBe(true);
    expect(parseHandoffAcceptOnReplyFlag(" ON ", "a")).toBe(true);
    expect(parseHandoffAcceptOnReplyFlag("orgs:a,b", "b")).toBe(true);
    expect(parseHandoffAcceptOnReplyFlag("orgs:a,b", "c")).toBe(false);
    expect(parseHandoffAcceptOnReplyFlag(undefined, "a")).toBe(false);
    expect(parseHandoffAcceptOnReplyFlag("1", "a")).toBe(false);
  });

  test("isRealHumanReply recusa automação, IA, nota, histórico, eco e saudação", () => {
    const base = { direction: "outbound", senderType: "human", senderId: "m1", isInternal: false };
    const device = { direction: "outbound", senderType: "human", isInternal: false, metadata: { via: "device" } };
    expect(isRealHumanReply(base)).toBe(true);
    expect(isRealHumanReply({ ...base, metadata: { forwarded: true } })).toBe(true);
    expect(isRealHumanReply(device)).toBe(true);
    // Sem remetente só a do aparelho: a agenda e outras saídas "da empresa" não têm `senderId`.
    expect(isRealHumanReply({ ...device, metadata: {} })).toBe(false);
    expect(isRealHumanReply({ ...device, metadata: { schedNotice: { event: "reminder" } } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { schedNotice: { event: "presence_confirmed" } } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { template: { name: "x" } } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { via: "telegram" } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { via: "copilot" } })).toBe(false);
    expect(isRealHumanReply({ ...base, senderType: "ai" })).toBe(false);
    expect(isRealHumanReply({ ...base, senderType: "ai", metadata: { aiDraft: { approvedBy: "x" } } })).toBe(false);
    expect(isRealHumanReply({ ...base, isInternal: true })).toBe(false);
    expect(isRealHumanReply({ ...base, direction: "inbound" })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { campaign: {} } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { inboundWelcome: {} } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { scheduled: true } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { testCommand: true } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { via: "telegram_auto" } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { importedFromHistory: true } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { viaApp: "other" } })).toBe(false);
    expect(isRealHumanReply({ ...base, metadata: { via: "device", autoReply: true } })).toBe(false);
  });
});

describe("resposta aceita o repasse", () => {
  test("pelo app: em nome do remetente, via reply_app", async () => {
    const s = await seedOrg();
    const handoffId = await requestHandoff(s);
    await asUser(s.sellerUserId).mutation(api.conversations.sendMessage, {
      conversationId: s.conversationId,
      content: "Oi! Aqui é a Vendedora, vou te ajudar.",
    });
    const h = await getHandoff(handoffId);
    expect(h.status).toBe("accepted");
    expect(h.acceptedBy).toBe(s.sellerId);
    const audits = await handoffAudit(handoffId);
    expect(audits).toHaveLength(1);
    expect(audits[0].metadata?.via).toBe("reply_app");
    const lead = await t.run(async (ctx) => ctx.db.get(s.leadId));
    expect(lead!.assignedTo).toBe(s.sellerId);
    expect(lead!.handoffState?.status).toBe("completed");
  });

  test("pelo app: encaminhar também é resposta humana", async () => {
    const s = await seedOrg();
    const sourceId = await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId,
        direction: "inbound", senderType: "contact", content: "tabela", contentType: "text",
        isInternal: false, createdAt: Date.now(),
      })
    );
    const handoffId = await requestHandoff(s);
    await asUser(s.sellerUserId).mutation(api.conversations.forwardMessage, {
      messageId: sourceId,
      targetConversationId: s.conversationId,
    });
    expect((await getHandoff(handoffId)).acceptedBy).toBe(s.sellerId);
  });

  test("pelo celular: destinatário do repasse assume", async () => {
    const s = await seedOrg();
    const handoffId = await requestHandoff(s, { toMemberId: s.sellerId });
    await fromPhone(s, "pode deixar, já te mando");
    const h = await getHandoff(handoffId);
    expect(h.status).toBe("accepted");
    expect(h.acceptedBy).toBe(s.sellerId);
    expect((await handoffAudit(handoffId))[0].metadata?.via).toBe("reply_device");
    expect((await handoffAudit(handoffId))[0].metadata?.op).toBeUndefined();
  });

  test("lead com handoffState completed (repasse de outra conversa aceito) não esconde o pendente desta", async () => {
    const s = await seedOrg();
    const handoffId = await requestHandoff(s, { toMemberId: s.sellerId });
    await t.run(async (ctx) => {
      const lead = (await ctx.db.get(s.leadId))!;
      await ctx.db.patch(s.leadId, { handoffState: { ...lead.handoffState!, status: "completed", completedAt: Date.now() } });
    });
    await fromPhone(s, "pode deixar, já te mando");
    expect((await getHandoff(handoffId)).acceptedBy).toBe(s.sellerId);
  });

  test("pelo celular: sem destinatário, o responsável pelo número (pulando o removido)", async () => {
    const s = await seedOrg();
    await t.run(async (ctx) => ctx.db.patch(s.configId, { ownerMemberIds: [s.removedId, s.ownerId] }));
    const handoffId = await requestHandoff(s);
    await fromPhone(s, "oi, tudo bem?");
    expect((await getHandoff(handoffId)).acceptedBy).toBe(s.ownerId);
  });

  /** Donos do número, na ordem dada; devolve quem aceitou e a auditoria `assign` do lead. */
  async function acceptedByOwners(s: Seed, ownerMemberIds: Id<"teamMembers">[]) {
    await t.run(async (ctx) => ctx.db.patch(s.configId, { ownerMemberIds }));
    const handoffId = await requestHandoff(s);
    await fromPhone(s, "oi, tudo bem?");
    const [audit] = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").collect()).filter((a) => a.action === "assign" && a.entityId === s.leadId)
    );
    return { acceptedBy: (await getHandoff(handoffId)).acceptedBy, audit };
  }
  const addMember = (s: Seed, name: string, role: "admin" | "manager") =>
    t.run((ctx) =>
      ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, name, role, type: "human", status: "active", createdAt: Date.now(), updatedAt: Date.now(),
      })
    );

  test("pelo celular: número de dois admins e um atendente = o atendente, mesmo sendo o último da lista", async () => {
    const s = await seedOrg();
    const r = await acceptedByOwners(s, [s.adminId, await addMember(s, "Sócia", "admin"), s.sellerId]);
    expect(r.acceptedBy).toBe(s.sellerId);
    expect(r.audit.metadata).toMatchObject({ via: "reply_device" });
    expect(r.audit.metadata?.creditFallback).toBeUndefined();
  });

  test("pelo celular: número compartilhado por cinco admins = admin mais antigo, marcado como sem crédito", async () => {
    const s = await seedOrg();
    const owners = [];
    for (const n of ["A", "B", "C", "D", "E"]) owners.push(await addMember(s, n, "admin"));
    const r = await acceptedByOwners(s, owners);
    expect(r.acceptedBy).toBe(s.adminId);
    expect(r.audit.metadata).toMatchObject({ via: "reply_device", creditFallback: "admin" });
  });

  test("pelo celular: dois atendentes no mesmo número também é compartilhado", async () => {
    const s = await seedOrg();
    const r = await acceptedByOwners(s, [s.sellerId, s.ownerId]);
    expect(r.acceptedBy).toBe(s.adminId);
    expect(r.audit.metadata?.creditFallback).toBe("admin");
  });

  /** Lead de `leadOwner`, número de `ownerMemberIds`; responde pelo celular com o registro de atribuição ligado. */
  async function answeredWithAssignee(s: Seed, leadOwner: Id<"teamMembers">, ownerMemberIds: Id<"teamMembers">[]) {
    vi.stubEnv("LEAD_ASSIGNMENT_LEDGER", "on");
    await t.run((ctx) => ctx.db.patch(s.leadId, { assignedTo: leadOwner }));
    const r = await acceptedByOwners(s, ownerMemberIds);
    return await t.run(async (ctx) => ({
      ...r, lead: (await ctx.db.get(s.leadId))!, rows: await ctx.db.query("leadAssignments").collect(),
    }));
  }

  test("pelo celular: número compartilhado e lead que já tem responsável = fica com ele, sem atribuição nova", async () => {
    const s = await seedOrg();
    const r = await answeredWithAssignee(s, s.sellerId, [s.ownerId, s.sellerId]);
    expect(r.acceptedBy).toBe(s.sellerId);
    expect(r.lead.assignedTo).toBe(s.sellerId);
    expect(r.lead.handoffState?.status).toBe("completed");
    expect(r.rows).toEqual([]);
    expect(r.audit).toBeUndefined();
  });

  test("pelo celular: responsável fora do número compartilhado também fica; removido cai no admin marcado", async () => {
    const s = await seedOrg();
    const manager = await addMember(s, "Gerente", "manager");
    const shared = [s.adminId, manager];
    const kept = await answeredWithAssignee(s, s.sellerId, shared);
    expect([kept.acceptedBy, kept.rows]).toEqual([s.sellerId, []]);
    const other = await seedOrg("Outra");
    const removed = await answeredWithAssignee(other, other.removedId, [other.sellerId, other.ownerId]);
    expect(removed.acceptedBy).toBe(other.adminId);
    expect(removed.audit.metadata?.creditFallback).toBe("admin");
  });

  test("pelo celular: responsável que é um dos donos vem antes do dono efetivo; de fora do número, depois", async () => {
    const s = await seedOrg();
    expect((await answeredWithAssignee(s, s.adminId, [s.adminId, s.sellerId])).acceptedBy).toBe(s.adminId);
    const other = await seedOrg("Outra");
    expect((await answeredWithAssignee(other, other.ownerId, [other.adminId, other.sellerId])).acceptedBy).toBe(other.sellerId);
  });

  test("pelo celular: número com um dono só é dele, mesmo gerente", async () => {
    const s = await seedOrg();
    const managerId = await addMember(s, "Gerente", "manager");
    const r = await acceptedByOwners(s, [managerId]);
    expect(r.acceptedBy).toBe(managerId);
    expect(r.audit.metadata?.creditFallback).toBeUndefined();
  });

  test("pelo celular: sem destinatário nem responsável, o admin humano mais antigo", async () => {
    const s = await seedOrg();
    const handoffId = await requestHandoff(s);
    await fromPhone(s, "oi, tudo bem?");
    expect((await getHandoff(handoffId)).acceptedBy).toBe(s.adminId);
  });

  test("pelo celular: destinatário removido cai para o próximo degrau", async () => {
    const s = await seedOrg();
    await t.run(async (ctx) => ctx.db.patch(s.configId, { ownerMemberIds: [s.ownerId] }));
    const handoffId = await requestHandoff(s, { toMemberId: s.sellerId });
    await t.run(async (ctx) => ctx.db.patch(s.sellerId, { removedAt: Date.now() }));
    await fromPhone(s, "oi, tudo bem?");
    expect((await getHandoff(handoffId)).acceptedBy).toBe(s.ownerId);
  });
});

describe("não aceita", () => {
  test("saudação automática do aparelho", async () => {
    const s = await seedOrg();
    const handoffId = await requestHandoff(s);
    const now = Date.now();
    // PR-2b: a regra lê o turno do cliente nas mensagens, então o inbound tem de existir (não basta `lastInboundAt`).
    await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { lastInboundAt: now - 1_000 });
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId,
        direction: "inbound", senderType: "contact", content: "oi", contentType: "text",
        isInternal: false, createdAt: now - 1_000,
      });
    });
    const messageId = await fromPhone(s, GREETING, { sentAt: now });
    const m = await t.run(async (ctx) => ctx.db.get(messageId!));
    expect(m!.metadata?.autoReply).toBe(true);
    expect((await getHandoff(handoffId)).status).toBe("pending");
  });

  test("nota interna", async () => {
    const s = await seedOrg();
    const handoffId = await requestHandoff(s);
    await asUser(s.sellerUserId).mutation(api.conversations.sendMessage, {
      conversationId: s.conversationId, content: "vou ligar pra ele", isInternal: true,
    });
    expect((await getHandoff(handoffId)).status).toBe("pending");
  });

  test("histórico importado e eco de outro app", async () => {
    const s = await seedOrg();
    const handoffId = await requestHandoff(s);
    await fromPhone(s, "mensagem antiga", { metadata: { importedFromHistory: true } });
    await fromPhone(s, "resposta do ManyChat", { metadata: { viaApp: "other" } });
    expect((await getHandoff(handoffId)).status).toBe("pending");
  });

  test("repasse criado DEPOIS da mensagem", async () => {
    const s = await seedOrg();
    const before = Date.now() - 30_000;
    const handoffId = await requestHandoff(s);
    // Webhook atrasado: a mensagem do celular é de antes do repasse.
    await fromPhone(s, "oi, já estou vendo", { sentAt: before });
    expect((await getHandoff(handoffId)).status).toBe("pending");
  });

  test("mensagem da IA e de automação (sem humanReply) pela porta de saída", async () => {
    const s = await seedOrg();
    const handoffId = await requestHandoff(s);
    await t.run(async (ctx) => {
      const conversation = (await ctx.db.get(s.conversationId))!;
      for (const memberId of [s.agentId, s.sellerId]) {
        const member = (await ctx.db.get(memberId))!;
        const messageId = await ctx.db.insert("messages", {
          organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId,
          direction: "outbound", senderId: memberId, senderType: member.type === "ai" ? "ai" : "human",
          content: "automática", contentType: "text", isInternal: false,
          metadata: member.type === "ai" ? {} : { campaign: {} }, createdAt: Date.now(),
        });
        await applyOutboundMessageSideEffects(ctx, { conversation, member, messageId, now: Date.now(), contact: member.type === "ai" ? "ai" : "automated" });
      }
    });
    expect((await getHandoff(handoffId)).status).toBe("pending");
  });

  test("grupo", async () => {
    const s = await seedOrg();
    const result = await t.run(async (ctx) => {
      const groupConversationId = await ctx.db.insert("conversations", {
        organizationId: s.organizationId, channel: "whatsapp", kind: "group",
        status: "active", messageCount: 0, createdAt: Date.now(), updatedAt: Date.now(),
      });
      await ctx.db.insert("handoffs", {
        organizationId: s.organizationId, conversationId: groupConversationId, fromMemberId: s.agentId,
        reason: "sala", suggestedActions: [], status: "pending", createdAt: Date.now() - 60_000,
      });
      const conversation = (await ctx.db.get(groupConversationId))!;
      return await maybeAcceptHandoffOnReply(ctx, {
        conversation, via: "reply_app", at: Date.now(), senderMemberId: s.sellerId,
      });
    });
    expect(result).toEqual({ accepted: false, reason: "not_one_to_one" });
  });

  test("env desligada: repasse, lead, conversa e trilhas iguais às de hoje", async () => {
    vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "");
    const s = await seedOrg();
    const handoffId = await requestHandoff(s, { toMemberId: s.sellerId });
    const snapshot = async () =>
      await t.run(async (ctx) => {
        const lead = (await ctx.db.get(s.leadId))!;
        const conversation = (await ctx.db.get(s.conversationId))!;
        return {
          handoff: await ctx.db.get(handoffId),
          leadAssignedTo: lead.assignedTo,
          leadHandoffState: lead.handoffState,
          aiPausedUntil: conversation.aiPausedUntil,
          handoffAudits: (await ctx.db.query("auditLogs").collect()).filter((a) => a.entityType === "handoff").length,
          handoffActivities: (await ctx.db.query("activities").collect()).filter((a) => a.type === "handoff").length,
          resolvedNotifications: (await ctx.db.query("notifications").collect()).filter((n) => n.type === "handoff_resolved").length,
        };
      });
    const before = await snapshot();
    await asUser(s.sellerUserId).mutation(api.conversations.sendMessage, {
      conversationId: s.conversationId, content: "Oi, vou te ajudar",
    });
    await fromPhone(s, "pode deixar");
    expect(await snapshot()).toEqual(before);
    expect(before.handoff!.status).toBe("pending");
  });
});

describe("estado da IA", () => {
  test("aceitar respondendo produz o mesmo estado que o botão; Devolver à IA funciona depois", async () => {
    const a = await seedOrg("Botão");
    const b = await seedOrg("Resposta");
    const ha = await requestHandoff(a);
    const hb = await requestHandoff(b);
    await asUser(a.sellerUserId).mutation(api.handoffs.acceptHandoff, { handoffId: ha });
    await asUser(b.sellerUserId).mutation(api.conversations.sendMessage, {
      conversationId: b.conversationId, content: "Oi, vou te ajudar",
    });
    const state = async (s: Seed, h: Id<"handoffs">) =>
      await t.run(async (ctx) => {
        const lead = (await ctx.db.get(s.leadId))!;
        const conversation = (await ctx.db.get(s.conversationId))!;
        const handoff = (await ctx.db.get(h))!;
        return {
          status: handoff.status,
          acceptedByIsSeller: handoff.acceptedBy === s.sellerId,
          leadAssignedToSeller: lead.assignedTo === s.sellerId,
          handoffState: lead.handoffState?.status,
          aiPausedUntil: conversation.aiPausedUntil,
          archivedAt: conversation.archivedAt,
        };
      });
    const sa = await state(a, ha);
    expect(await state(b, hb)).toEqual(sa);
    expect(sa.aiPausedUntil).toBe(Number.MAX_SAFE_INTEGER);

    await asUser(b.sellerUserId).mutation(api.attendant.returnToAi, { conversationId: b.conversationId });
    const after = await t.run(async (ctx) => ({
      lead: (await ctx.db.get(b.leadId))!,
      conversation: (await ctx.db.get(b.conversationId))!,
    }));
    expect(after.conversation.aiPausedUntil).toBeUndefined();
    expect(after.lead.assignedTo).toBe(b.agentId);
    expect(after.lead.handoffState).toBeUndefined();
  });
});

describe("op internalAcceptAnsweredHandoffs", () => {
  /** Repasse antigo respondido (env desligada na hora da resposta, como em PROD hoje). */
  async function legacyAnswered(s: Seed, opts?: { from?: Id<"teamMembers"> }) {
    const handoffId = await requestHandoff(s, opts);
    vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "");
    await fromPhone(s, "oi, já estou vendo");
    vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "on");
    return handoffId;
  }

  test("dry run não escreve; real aceita só os respondidos, em silêncio; idempotente; respeita a org", async () => {
    const a = await seedOrg("A");
    const answered = await legacyAnswered(a, { from: a.ownerId });
    // Segundo lead da conta A, sem resposta humana (só a despedida da IA).
    const unanswered = await t.run(async (ctx) => {
      const lead = (await ctx.db.get(a.leadId))!;
      const leadId = await ctx.db.insert("leads", { ...stripSystem(lead), handoffState: undefined, assignedTo: a.agentId });
      const conversationId = await ctx.db.insert("conversations", {
        organizationId: a.organizationId, leadId, channel: "whatsapp", channelConfigId: a.configId,
        status: "active", messageCount: 0, createdAt: Date.now(), updatedAt: Date.now(),
      });
      return { leadId, conversationId };
    });
    const unansweredId = await t.mutation(internal.handoffs.internalRequestHandoff, {
      leadId: unanswered.leadId, conversationId: unanswered.conversationId, reason: "x", suggestedActions: [],
      teamMemberId: a.agentId, origin: "ai_tool",
    });
    vi.setSystemTime(Date.now() + 60_000);
    await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId: a.organizationId, conversationId: unanswered.conversationId, leadId: unanswered.leadId,
        direction: "outbound", senderId: a.agentId, senderType: "ai", content: "Vou chamar alguém da equipe.",
        contentType: "text", isInternal: false, createdAt: Date.now(),
      })
    );
    const b = await seedOrg("B");
    const otherOrg = await legacyAnswered(b);

    const dry = await t.mutation(internal.opsHandoffs.internalAcceptAnsweredHandoffs, { organizationId: a.organizationId });
    expect(dry.dryRun).toBe(true);
    expect(dry.byOrganization).toEqual([
      expect.objectContaining({ organizationId: a.organizationId, pending: 2, answered: 1, accepted: 1, unanswered: 1 }),
    ]);
    expect(dry.acceptedHandoffIds).toEqual([answered]);
    expect((await getHandoff(answered)).status).toBe("pending");

    const real = await t.mutation(internal.opsHandoffs.internalAcceptAnsweredHandoffs, {
      organizationId: a.organizationId, dryRun: false,
    });
    expect(real.totals[0]).toMatchObject({ accepted: 1, unanswered: 1 });
    const h = await getHandoff(answered);
    expect(h.status).toBe("accepted");
    expect(h.acceptedBy).toBe(a.adminId); // aparelho, sem destinatário nem responsável
    expect((await handoffAudit(answered))[0].metadata).toMatchObject({
      via: "reply_device", op: "opsHandoffs.internalAcceptAnsweredHandoffs",
    });
    const acceptActivity = await t.run(async (ctx) =>
      (await ctx.db.query("activities").collect()).find((x) => x.type === "handoff" && x.metadata?.handoffId === answered && x.metadata?.via)
    );
    expect(acceptActivity!.metadata?.op).toBe("opsHandoffs.internalAcceptAnsweredHandoffs");
    expect((await getHandoff(unansweredId)).status).toBe("pending");
    expect((await getHandoff(otherOrg)).status).toBe("pending");

    const { resolvedNotifications, opAudits } = await t.run(async (ctx) => ({
      resolvedNotifications: (await ctx.db.query("notifications").collect()).filter((n) => n.type === "handoff_resolved"),
      opAudits: (await ctx.db.query("auditLogs").collect()).filter(
        (x) => x.entityType === "organization" && x.metadata?.op === "opsHandoffs.internalAcceptAnsweredHandoffs"
      ),
    }));
    expect(resolvedNotifications).toHaveLength(0); // silenciosa (quem pediu era humano)
    expect(opAudits).toHaveLength(1);
    expect(opAudits[0].organizationId).toBe(a.organizationId);

    const again = await t.mutation(internal.opsHandoffs.internalAcceptAnsweredHandoffs, {
      organizationId: a.organizationId, dryRun: false,
    });
    expect(again.totals[0]).toMatchObject({ pending: 1, accepted: 0, unanswered: 1 });
  });

  test("env desligada: dry run mostra o que seria aceito; real só conta e pula", async () => {
    const a = await seedOrg("A");
    const handoffId = await legacyAnswered(a);
    vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "orgs:outra");
    const dry = await t.mutation(internal.opsHandoffs.internalAcceptAnsweredHandoffs, {});
    expect(dry.totals[0]).toMatchObject({ pending: 1, flagOff: 1, answered: 1, accepted: 1 });
    expect(dry.acceptedHandoffIds).toEqual([handoffId]);
    const real = await t.mutation(internal.opsHandoffs.internalAcceptAnsweredHandoffs, { dryRun: false });
    expect(real.totals[0]).toMatchObject({ pending: 1, flagOff: 1, accepted: 0 });
    expect((await getHandoff(handoffId)).status).toBe("pending");
  });

  test("mensagem da agenda e saída sem remetente fora do aparelho não contam como resposta", async () => {
    const a = await seedOrg("A");
    const handoffId = await requestHandoff(a);
    await t.run(async (ctx) => {
      const base = {
        organizationId: a.organizationId, conversationId: a.conversationId, leadId: a.leadId,
        direction: "outbound" as const, senderType: "human" as const, contentType: "text" as const, isInternal: false,
      };
      // Lembrete/presença confirmada da agenda (lib/schedReminderOps.ts): sem `senderId`, só `schedNotice`.
      await ctx.db.insert("messages", {
        ...base, content: "Presença confirmada!", createdAt: Date.now(),
        metadata: { schedNotice: { event: "presence_confirmed" } },
      });
      // Saída "da empresa" sem remetente e sem `via: "device"`.
      await ctx.db.insert("messages", { ...base, content: "Mensagem automática", createdAt: Date.now() + 1 });
    });
    const real = await t.mutation(internal.opsHandoffs.internalAcceptAnsweredHandoffs, {
      organizationId: a.organizationId, dryRun: false,
    });
    expect(real.totals[0]).toMatchObject({ pending: 1, answered: 0, accepted: 0, unanswered: 1 });
    expect((await getHandoff(handoffId)).status).toBe("pending");
  });
});

function stripSystem<T extends { _id: unknown; _creationTime: unknown }>(doc: T): Omit<T, "_id" | "_creationTime"> {
  const { _id, _creationTime, ...rest } = doc;
  void _id;
  void _creationTime;
  return rest;
}
