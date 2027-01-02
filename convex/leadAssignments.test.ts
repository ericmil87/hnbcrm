/// <reference types="vite/client" />
/**
 * Registro de atribuição (`leadAssignments`, porta `lib/leadAssign.ts`), atrás da env `LEAD_ASSIGNMENT_LEDGER`.
 *
 *  1. Env desligada: atribuir, enviar e fechar não leem nem escrevem a tabela, não gravam os campos novos e não
 *     agendam nada a mais.
 *  2. Env ligada: um teste por caso de borda da medição "tempo até a primeira resposta".
 *  3. Fechamento (`closedOwnerId`), exclusão do lead, isolamento entre contas e backup.
 * O Desfazer pelo Telegram de verdade está em `telegramF3.test.ts`; a guarda de fonte, em `leadAssignmentsPort.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import schema from "./schema";
import { trackT } from "./lib/pendingJobs.test-helper";
import { assignLeadCore, firstReplyPatch, initialAssignmentFields, recordInitialAssignment, type LeadAssignVia } from "./lib/leadAssign";
import { insertImportedLead } from "./lib/importJobOps";
import { moveLeadToStageCore } from "./lib/leadStageMove";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import type { OutboundContact } from "./lib/leadContact";
import { withMessageSearch } from "./lib/messageSearch";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const T0 = Date.UTC(2026, 11, 14, 15);
const MIN = 60_000;

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  t = trackT(convexTest(schema, modules));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const enable = (value = "on") => vi.stubEnv("LEAD_ASSIGNMENT_LEDGER", value);
const later = (minutes: number) => vi.setSystemTime(T0 + minutes * MIN);

async function seed(slug = "conta") {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const stamp = { createdAt: now, updatedAt: now };
    const organizationId = await ctx.db.insert("organizations", {
      name: slug, slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, ...stamp,
    });
    const member = async (name: string, role: "admin" | "agent" | "ai") => {
      const userId = role === "ai" ? undefined : await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, ...(userId ? { userId } : {}), name, role, type: role === "ai" ? "ai" : "human", status: "active",
        ...(role === "ai" ? { agentProfile: { kind: "attendant" as const, mode: "suggest" as const } } : {}), ...stamp,
      });
      return { userId, memberId };
    };
    const admin = await member("Admin", "admin");
    const admin2 = await member("Outro admin", "admin");
    const bia = await member("Bia", "agent");
    const caio = await member("Caio", "agent");
    const ai = await member("Atendente", "ai");
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Número", status: "active", ...stamp,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Funil", color: "#000", isDefault: true, order: 0, ...stamp });
    const stage = (name: string, order: number, isClosedWon = false, isClosedLost = false) =>
      ctx.db.insert("stages", { organizationId, boardId, name, color: "#000", order, isClosedWon, isClosedLost, ...stamp });
    const openStageId = await stage("Novo", 0);
    const wonStageId = await stage("Ganho", 1, true);
    const lostStageId = await stage("Perdido", 2, false, true);
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Cliente", tags: [], ...stamp });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead", contactId, boardId, stageId: openStageId, value: 0, currency: "BRL", priority: "medium",
      temperature: "cold", tags: [], customFields: {}, conversationStatus: "new", lastActivityAt: now, ...stamp,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active", messageCount: 0, ...stamp,
    });
    return { organizationId, admin, admin2, bia, caio, ai, configId, boardId, openStageId, wonStageId, lostStageId, contactId, leadId, conversationId };
  });
  return s;
}
type Seed = Awaited<ReturnType<typeof seed>>;
type Member = { userId?: Id<"users">; memberId: Id<"teamMembers"> };

const as = (m: Member) => t.withIdentity({ subject: `${m.userId}|s1` });
const leadOf = async (s: Seed) => (await t.run((ctx) => ctx.db.get(s.leadId)))!;
const rowsOf = (leadId: Id<"leads">) =>
  t.run((ctx) => ctx.db.query("leadAssignments").withIndex("by_lead", (q) => q.eq("leadId", leadId)).collect());
const assign = (s: Seed, to: Member | null, by: Member = s.admin) =>
  as(by).mutation(api.leads.assignLead, { leadId: s.leadId, ...(to ? { assignedTo: to.memberId } : {}) });
const send = (s: Seed, by: Member, extra: Record<string, unknown> = {}) =>
  as(by).mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "Olá", ...extra });
const sendRest = (s: Seed, by: Member, extra: Record<string, unknown> = {}) =>
  t.mutation(internal.conversations.internalSendMessage, { conversationId: s.conversationId, content: "Olá", teamMemberId: by.memberId, ...extra });
let ext = 0;
const device = (s: Seed, extra: Record<string, unknown> = {}) =>
  t.mutation(internal.conversations.internalReceiveDeviceMessage, {
    organizationId: s.organizationId, leadId: s.leadId, channelConfigId: s.configId, content: "Pode falar", externalId: `EXT-${++ext}`, ...extra,
  });
const viaPort = (s: Seed, by: Member, contact: OutboundContact) =>
  t.run(async (ctx) => {
    const now = Date.now();
    const member = (await ctx.db.get(by.memberId))!;
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: s.organizationId, conversationId: s.conversationId, direction: "outbound" as const, senderId: by.memberId,
      senderType: member.type, content: "x", contentType: "text" as const, isInternal: false, createdAt: now,
    }));
    await applyOutboundMessageSideEffects(ctx, { conversation: (await ctx.db.get(s.conversationId))!, member, messageId, now, contact });
  });
const setOwners = (s: Seed, owners: Member[]) => t.run((ctx) => ctx.db.patch(s.configId, { ownerMemberIds: owners.map((m) => m.memberId) }));
const move = (s: Seed, stageId: Id<"stages">) => as(s.admin).mutation(api.leads.moveLeadToStage, { leadId: s.leadId, stageId });
const handoff = (s: Seed, toMemberId?: Id<"teamMembers">) =>
  t.run(async (ctx) => {
    const now = Date.now();
    const base = { fromMemberId: s.ai.memberId, ...(toMemberId ? { toMemberId } : {}), reason: "pediu desconto" };
    await ctx.db.patch(s.leadId, { assignedTo: s.ai.memberId, handoffState: { ...base, status: "requested", requestedAt: now } });
    return await ctx.db.insert("handoffs", {
      ...base, organizationId: s.organizationId, leadId: s.leadId, conversationId: s.conversationId, suggestedActions: [], origin: "ai_tool", status: "pending", createdAt: now,
    });
  });
const portAssign = (s: Seed, to: Member | null, via: LeadAssignVia, actor: Member = s.admin) =>
  t.run(async (ctx) => {
    await assignLeadCore(ctx, {
      lead: (await ctx.db.get(s.leadId))!, toMemberId: to?.memberId, actor: (await ctx.db.get(actor.memberId))!, via, notify: "none",
    });
  });

/** `ctx` que anota cada tabela/documento tocado, para contar leituras e escritas. */
function spied(ctx: MutationCtx) {
  const calls: string[] = [];
  const db = new Proxy(ctx.db, {
    get(target, prop) {
      const value = (target as any)[prop];
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        calls.push(`${String(prop)}:${String(args[0])}`);
        return value.apply(target, args);
      };
    },
  });
  return { ctx: { ...ctx, db } as MutationCtx, calls };
}

describe("env desligada", () => {
  test("atribuir, responder, fechar, criar e importar: tabela vazia, lead sem os campos novos, mesmos agendamentos", async () => {
    const scheduled = async (slug: string) => {
      const s = await seed(slug);
      const jobs = () => t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).length);
      const before = await jobs();
      await assign(s, s.bia);
      await send(s, s.bia);
      await device(s);
      await move(s, s.wonStageId);
      const created = await as(s.admin).mutation(api.leads.createLead, {
        organizationId: s.organizationId, title: "Novo", contactId: s.contactId, boardId: s.boardId, stageId: s.openStageId, assignedTo: s.bia.memberId,
      });
      return { s, created, count: (await jobs()) - before };
    };
    const off = await scheduled("desligada");
    for (const id of [off.s.leadId, off.created]) {
      const lead = (await t.run((ctx) => ctx.db.get(id)))!;
      for (const field of ["assignedAt", "pendingAssignmentId", "closedOwnerId"]) expect(lead).not.toHaveProperty(field);
      expect(await rowsOf(id)).toEqual([]);
    }
    enable();
    const on = await scheduled("ligada");
    expect(on.count).toBe(off.count);
    expect(await rowsOf(on.s.leadId)).toHaveLength(1);
  });

  test("atribuir e fechar não leem a tabela, nem membro a mais; o carimbo da resposta não toca no banco", async () => {
    const s = await seed();
    const run = () =>
      t.run(async (ctx) => {
        const spy = spied(ctx);
        const actor = (await ctx.db.get(s.admin.memberId))!;
        await assignLeadCore(spy.ctx, { lead: (await ctx.db.get(s.leadId))!, toMemberId: s.bia.memberId, actor, via: "app", notify: "none" });
        const lead = (await ctx.db.get(s.leadId))!;
        const before = spy.calls.length;
        expect(await firstReplyPatch(spy.ctx, { lead: { ...lead, pendingAssignmentId: undefined }, at: Date.now(), author: { via: "app", memberId: s.bia.memberId } })).toEqual({});
        expect(spy.calls).toHaveLength(before);
        await moveLeadToStageCore(spy.ctx, { lead, newStageId: s.wonStageId, actor: { type: "human", memberId: s.admin.memberId } });
        // Volta ao começo para a segunda rodada.
        await ctx.db.patch(s.leadId, { assignedTo: undefined, stageId: s.openStageId, closedAt: undefined, closedType: undefined });
        return spy.calls;
      });
    const off = await run();
    expect(off.filter((c) => c.includes("leadAssignments"))).toEqual([]);
    enable();
    const on = await run();
    // Controle: o mesmo roteiro ligado lê a tabela uma vez por ato, abre a linha e a encerra. Nada além disso.
    expect(on.filter((c) => c.includes("leadAssignments"))).toEqual([
      "query:leadAssignments", "insert:leadAssignments", "query:leadAssignments", expect.stringMatching(/^patch:.*leadAssignments$/),
    ]);
    expect(on.length - off.length).toBe(4);
    // Um patch só no lead por ato.
    expect(on.filter((c) => c === `patch:${s.leadId}`)).toHaveLength(2);
  });

  test("desligar depois de ligada: a próxima atribuição ou mensagem limpa a sobra no patch que já existe", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    enable("off");
    await send(s, s.bia);
    expect(await leadOf(s)).not.toHaveProperty("pendingAssignmentId");
    await assign(s, s.caio);
    expect(await leadOf(s)).not.toHaveProperty("assignedAt");
    expect(await rowsOf(s.leadId)).toEqual([expect.not.objectContaining({ firstReplyAt: expect.anything() })]);
    // Religada: a linha que ficou aberta é encerrada na próxima troca.
    enable();
    await assign(s, s.admin);
    expect((await rowsOf(s.leadId)).filter((r) => r.endedAt === undefined).map((r) => r.memberId)).toEqual([s.admin.memberId]);
  });
});

describe("atribuição e primeira resposta", () => {
  test("atribuiu e respondeu: linha com a primeira resposta; a segunda mensagem não lê nem escreve a linha", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    const [opened] = await rowsOf(s.leadId);
    expect(opened).toMatchObject({ organizationId: s.organizationId, memberId: s.bia.memberId, assignedAt: T0, assignedBy: s.admin.memberId, via: "app" });
    expect(await leadOf(s)).toMatchObject({ assignedAt: T0, pendingAssignmentId: opened._id });

    later(5);
    await send(s, s.bia, { isInternal: true });
    expect((await leadOf(s)).pendingAssignmentId).toBe(opened._id);
    await send(s, s.bia);
    const [answered] = await rowsOf(s.leadId);
    expect(answered).toMatchObject({ firstReplyAt: T0 + 5 * MIN, firstReplyBy: s.bia.memberId, firstReplyVia: "app" });
    expect(answered).not.toHaveProperty("endedAt");
    const lead = await leadOf(s);
    expect(lead).not.toHaveProperty("pendingAssignmentId");
    expect(lead.assignedAt).toBe(T0);

    later(9);
    await send(s, s.bia);
    expect(await rowsOf(s.leadId)).toEqual([answered]);
    await t.run(async (ctx) => {
      const spy = spied(ctx);
      expect(await firstReplyPatch(spy.ctx, { lead, at: Date.now(), author: { via: "app", memberId: s.bia.memberId } })).toEqual({});
      expect(spy.calls).toEqual([]);
    });
  });

  test("mesmo responsável: nenhuma linha nova e o relógio não recomeça", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    later(3);
    await assign(s, s.bia);
    expect(await rowsOf(s.leadId)).toHaveLength(1);
    expect((await leadOf(s)).assignedAt).toBe(T0);
  });

  test("trocou de responsável antes de responder: a primeira sai sem resposta, relógio novo para a segunda", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    later(10);
    await assign(s, s.caio);
    later(12);
    await send(s, s.caio);
    const [first, second] = await rowsOf(s.leadId);
    expect(first).toMatchObject({ memberId: s.bia.memberId, endedAt: T0 + 10 * MIN, endReason: "reassigned" });
    expect(first).not.toHaveProperty("firstReplyAt");
    expect(second).toMatchObject({ memberId: s.caio.memberId, assignedAt: T0 + 10 * MIN, firstReplyAt: T0 + 12 * MIN, firstReplyBy: s.caio.memberId });
  });

  test("outra pessoa respondeu primeiro: firstReplyBy é quem respondeu", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    later(1);
    await send(s, s.admin);
    later(2);
    await send(s, s.bia);
    expect(await rowsOf(s.leadId)).toEqual([expect.objectContaining({ memberId: s.bia.memberId, firstReplyBy: s.admin.memberId, firstReplyAt: T0 + MIN })]);
  });

  test("lead já atendido pela IA: o relógio conta da atribuição, e a IA não responde por ninguém", async () => {
    const s = await seed();
    enable();
    await portAssign(s, s.ai, "return_to_ai");
    expect(await rowsOf(s.leadId)).toEqual([]);
    await viaPort(s, s.ai, "ai");
    later(20);
    await assign(s, s.bia);
    later(21);
    await viaPort(s, s.ai, "ai");
    later(25);
    await send(s, s.bia);
    expect(await rowsOf(s.leadId)).toEqual([expect.objectContaining({ assignedAt: T0 + 20 * MIN, firstReplyAt: T0 + 25 * MIN })]);
  });

  test("devolver à IA e tirar o responsável encerram a linha da pessoa e não abrem outra", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    await portAssign(s, s.ai, "return_to_ai", s.bia);
    expect(await leadOf(s)).toMatchObject({ assignedTo: s.ai.memberId });
    later(1);
    await assign(s, s.caio);
    later(2);
    await assign(s, null);
    const rows = await rowsOf(s.leadId);
    expect(rows.map((r) => [r.memberId, r.endReason])).toEqual([[s.bia.memberId, "returned_to_ai"], [s.caio.memberId, "unassigned"]]);
    const lead = await leadOf(s);
    for (const field of ["assignedTo", "assignedAt", "pendingAssignmentId"]) expect(lead).not.toHaveProperty(field);
  });

  test("pessoa assumiu sozinha: o via fica gravado (iniciar conversa: startConversation.test.ts)", async () => {
    const s = await seed();
    enable();
    await as(s.bia).mutation(api.conversations.assumeConversation, { conversationId: s.conversationId });
    expect(await rowsOf(s.leadId)).toEqual([expect.objectContaining({ via: "assume", memberId: s.bia.memberId, assignedBy: s.bia.memberId })]);
  });

  test("lead que nasce atribuído pela tela ou por formulário; IA não ganha linha", async () => {
    const s = await seed();
    enable();
    const base = { organizationId: s.organizationId, title: "Novo", contactId: s.contactId, boardId: s.boardId, stageId: s.openStageId };
    const app = await as(s.admin).mutation(api.leads.createLead, { ...base, assignedTo: s.bia.memberId });
    const form = await t.mutation(internal.leads.internalCreateLead, { ...base, assignedTo: s.caio.memberId, teamMemberId: s.admin.memberId, systemIngest: true, assignmentVia: "form" });
    const ai = await as(s.admin).mutation(api.leads.createLead, { ...base, assignedTo: s.ai.memberId });
    const [row] = await rowsOf(app);
    expect(row).toMatchObject({ via: "create", memberId: s.bia.memberId, assignedBy: s.admin.memberId, assignedAt: T0 });
    expect(await t.run((ctx) => ctx.db.get(app))).toMatchObject({ assignedAt: T0, pendingAssignmentId: row._id });
    expect(await rowsOf(form)).toEqual([expect.objectContaining({ via: "form", memberId: s.caio.memberId })]);
    expect(await rowsOf(ai)).toEqual([]);
    expect(await t.run((ctx) => ctx.db.get(ai))).not.toHaveProperty("assignedAt");
  });

  test("lead importado: só assignedAt, sem linha nem espera", async () => {
    const s = await seed();
    enable();
    const leadId = await t.run(async (ctx) =>
      insertImportedLead(ctx, {
        organizationId: s.organizationId, title: "Importado", board: (await ctx.db.get(s.boardId))!, stage: (await ctx.db.get(s.openStageId))!,
        currency: "BRL", now: T0, assignedTo: s.bia.memberId,
      })
    );
    const lead = (await t.run((ctx) => ctx.db.get(leadId)))!;
    expect(lead.assignedAt).toBe(T0);
    expect(lead).not.toHaveProperty("pendingAssignmentId");
    expect(await rowsOf(leadId)).toEqual([]);
  });
});

describe("o que é resposta", () => {
  test("pessoa em cada porta: REST, efeitos comuns, agendada e modelo", async () => {
    const s = await seed();
    enable();
    const scheduled = async () => {
      const scheduledMessageId = await t.run((ctx) =>
        ctx.db.insert("scheduledMessages", {
          organizationId: s.organizationId, conversationId: s.conversationId, content: "Bom dia", scheduledAt: Date.now(),
          status: "pending", createdBy: s.bia.memberId, createdAt: Date.now(),
        } as any)
      );
      await t.mutation(internal.scheduledMessages.deliver, { scheduledMessageId });
    };
    const template = async () => {
      await t.run((ctx) => ctx.db.patch(s.configId, { provider: "meta" }));
      await t.mutation(internal.conversations.internalSendTemplate, {
        conversationId: s.conversationId, teamMemberId: s.bia.memberId, templateName: "ola", languageCode: "pt_BR",
      });
    };
    const ports = { rest: () => sendRest(s, s.bia), comuns: () => viaPort(s, s.bia, "human"), agendada: scheduled, modelo: template };
    for (const [name, act] of Object.entries(ports)) {
      await assign(s, null);
      await assign(s, s.bia);
      await act();
      expect((await rowsOf(s.leadId)).at(-1), name).toMatchObject({ firstReplyBy: s.bia.memberId, firstReplyVia: "app" });
      expect(await leadOf(s), name).not.toHaveProperty("pendingAssignmentId");
    }
  });

  test("não é: nota interna, IA, agente pela API, Copiloto, entrada de sistema, automática, campanha, eco e histórico", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    const { internalSendMessageCore } = await import("./conversations");
    const acts: Record<string, () => Promise<unknown>> = {
      "nota interna": () => sendRest(s, s.bia, { isInternal: true }),
      "membro IA": () => sendRest(s, s.ai),
      "chave que age como agente": () => sendRest(s, s.bia, { apiKeyActsAs: "agent" }),
      "entrada de sistema": () => sendRest(s, s.bia, { systemIngest: true }),
      "Copiloto confirmado por pessoa": () =>
        t.run((ctx) => internalSendMessageCore(ctx, { conversationId: s.conversationId, content: "x", teamMemberId: s.bia.memberId, via: "copilot", contactAs: "ai" })),
      "rascunho da IA": () => viaPort(s, s.bia, "ai"),
      "campanha/boas-vindas": () => viaPort(s, s.bia, "automated"),
      "saudação do aparelho": () => device(s, { metadata: { autoReply: true } }),
      "eco de outro app": () => device(s, { metadata: { viaApp: "other" } }),
      "histórico importado": () => device(s, { metadata: { importedFromHistory: true } }),
      "digitada antes da atribuição": () => device(s, { sentAt: T0 - MIN }),
    };
    const before = await rowsOf(s.leadId);
    for (const [name, act] of Object.entries(acts)) {
      await act();
      expect(await rowsOf(s.leadId), name).toEqual(before);
      expect((await leadOf(s)).pendingAssignmentId, name).toBe(before[0]._id);
    }
  });

  test("aparelho com dono efetivo: resposta dele; número compartilhado ou sem dono: encerra a espera sem autor", async () => {
    const s = await seed();
    enable();
    await setOwners(s, [s.admin, s.admin2, s.bia]);
    await assign(s, s.bia);
    later(4);
    await device(s, { sentAt: T0 + 3 * MIN });
    expect((await rowsOf(s.leadId))[0]).toMatchObject({ firstReplyAt: T0 + 3 * MIN, firstReplyBy: s.bia.memberId, firstReplyVia: "device" });

    for (const owners of [[s.admin, s.admin2], []]) {
      await setOwners(s, owners);
      await assign(s, null);
      await assign(s, s.bia);
      later(8);
      await device(s);
      const row = (await rowsOf(s.leadId)).at(-1)!;
      expect(row).toMatchObject({ firstReplyAt: T0 + 8 * MIN, firstReplyVia: "device" });
      expect(row).not.toHaveProperty("firstReplyBy");
      expect(await leadOf(s)).not.toHaveProperty("pendingAssignmentId");
    }
  });

  test("falha ao ler a linha não derruba o envio", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const broken = { db: { get: async () => { throw new Error("x"); } } } as unknown as MutationCtx;
      expect(await firstReplyPatch(broken, { lead: await leadOf(s), at: T0, author: { via: "app", memberId: s.bia.memberId } })).toEqual({});
      expect(log).toHaveBeenCalledWith("[leadAssign] first_reply: Error");
    } finally {
      log.mockRestore();
    }
  });
});

describe("repasse", () => {
  test("aceito pelo botão: requestedAt do repasse, e a espera abre", async () => {
    const s = await seed();
    enable();
    const handoffId = await handoff(s);
    later(6);
    await as(s.admin).mutation(api.handoffs.acceptHandoff, { handoffId });
    const [row] = await rowsOf(s.leadId);
    expect(row).toMatchObject({ via: "handoff", handoffId, requestedAt: T0, assignedAt: T0 + 6 * MIN, memberId: s.admin.memberId });
    expect((await leadOf(s)).pendingAssignmentId).toBe(row._id);
  });

  test("aceito respondendo pelo app: a linha nasce com a resposta e sem espera", async () => {
    const s = await seed();
    enable();
    vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "on");
    const handoffId = await handoff(s);
    later(7);
    await send(s, s.bia);
    expect(await rowsOf(s.leadId)).toEqual([
      expect.objectContaining({
        via: "handoff_reply", handoffId, memberId: s.bia.memberId, requestedAt: T0, assignedAt: T0 + 7 * MIN,
        firstReplyAt: T0 + 7 * MIN, firstReplyBy: s.bia.memberId, firstReplyVia: "app",
      }),
    ]);
    expect(await leadOf(s)).not.toHaveProperty("pendingAssignmentId");
  });

  test("aceito pelo celular compartilhado: cai no admin, marcado para não creditar, sem autor", async () => {
    const s = await seed();
    enable();
    vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "on");
    await setOwners(s, [s.admin, s.admin2]);
    await handoff(s);
    later(9);
    await device(s, { sentAt: T0 + 8 * MIN });
    const [row] = await rowsOf(s.leadId);
    expect(row).toMatchObject({
      via: "handoff_reply", memberId: s.admin.memberId, creditFallback: "admin", requestedAt: T0, firstReplyAt: T0 + 8 * MIN, firstReplyVia: "device",
    });
    expect(row).not.toHaveProperty("firstReplyBy");
  });

  test("op em massa de repasses já respondidos: a linha nasce aproximada, com a hora real da resposta", async () => {
    const s = await seed();
    await handoff(s);
    later(3);
    await send(s, s.bia); // sem a env do aceite por resposta: o repasse fica pendente
    enable();
    vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "on");
    later(500);
    await t.mutation(internal.opsHandoffs.internalAcceptAnsweredHandoffs, { dryRun: false, organizationId: s.organizationId });
    expect(await rowsOf(s.leadId)).toEqual([
      expect.objectContaining({ via: "handoff_reply", approx: true, requestedAt: T0, assignedAt: T0 + 500 * MIN, firstReplyAt: T0 + 3 * MIN, firstReplyBy: s.bia.memberId }),
    ]);
  });

  test("destinatário do repasse com resposta por celular de outra pessoa: o autor é o dono do número", async () => {
    const s = await seed();
    enable();
    vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "on");
    await setOwners(s, [s.caio]);
    await handoff(s, s.bia.memberId);
    later(2);
    await device(s);
    const [row] = await rowsOf(s.leadId);
    expect(row).toMatchObject({ via: "handoff_reply", memberId: s.bia.memberId, firstReplyBy: s.caio.memberId, firstReplyVia: "device" });
    expect(row).not.toHaveProperty("creditFallback");
  });
});

describe("desfazer", () => {
  test("marca a linha desfeita e reabre a anterior com o relógio original", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    later(5);
    await portAssign(s, s.caio, "handoff");
    later(6);
    await portAssign(s, s.bia, "undo");
    const [first, undone] = await rowsOf(s.leadId);
    expect(undone).toMatchObject({ memberId: s.caio.memberId, endReason: "undone", endedAt: T0 + 6 * MIN });
    expect(first).not.toHaveProperty("endedAt");
    expect(first).not.toHaveProperty("endReason");
    expect(await leadOf(s)).toMatchObject({ assignedTo: s.bia.memberId, assignedAt: T0, pendingAssignmentId: first._id });
  });

  test("anterior já respondida reabre sem espera; anterior IA ou sem linha não cria nada", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    later(1);
    await send(s, s.bia);
    later(2);
    await portAssign(s, s.ai, "return_to_ai");
    later(3);
    await portAssign(s, s.bia, "undo");
    expect(await rowsOf(s.leadId)).toEqual([expect.not.objectContaining({ endedAt: expect.anything() })]);
    expect(await leadOf(s)).not.toHaveProperty("pendingAssignmentId");

    const other = await seed("outra");
    await t.run((ctx) => ctx.db.patch(other.leadId, { assignedTo: other.bia.memberId })); // antes do registro
    await portAssign(other, other.caio, "handoff", other.admin);
    await portAssign(other, other.bia, "undo", other.admin);
    expect((await rowsOf(other.leadId)).map((r) => [r.memberId, r.endReason])).toEqual([[other.caio.memberId, "undone"]]);
    expect(await leadOf(other)).not.toHaveProperty("assignedAt");
  });
});

describe("lead arquivado", () => {
  const archive = (s: Seed) => t.run((ctx) => ctx.db.patch(s.leadId, { archivedAt: Date.now() }));
  const openRows = async (s: Seed) => (await rowsOf(s.leadId)).filter((r) => r.endedAt === undefined);

  test("atribuir, assumir e atribuir em lote: sem linha nem espera, só `assignedAt`, e a anterior encerra", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    await archive(s);

    later(10);
    await assign(s, s.caio);
    expect(await openRows(s)).toEqual([]);
    expect(await rowsOf(s.leadId)).toMatchObject([{ memberId: s.bia.memberId, endReason: "reassigned", endedAt: T0 + 10 * MIN }]);
    expect(await leadOf(s)).toMatchObject({ assignedTo: s.caio.memberId, assignedAt: T0 + 10 * MIN });
    expect((await leadOf(s)).pendingAssignmentId).toBeUndefined();

    later(20);
    await as(s.bia).mutation(api.conversations.assumeConversation, { conversationId: s.conversationId });
    await send(s, s.bia);
    expect(await leadOf(s)).toMatchObject({ assignedTo: s.bia.memberId, assignedAt: T0 + 20 * MIN });

    later(30);
    await as(s.admin).mutation(api.leads.bulkAssignLeads, { organizationId: s.organizationId, leadIds: [s.leadId], assignedTo: s.caio.memberId });
    expect(await leadOf(s)).toMatchObject({ assignedTo: s.caio.memberId, assignedAt: T0 + 30 * MIN });
    expect(await rowsOf(s.leadId)).toHaveLength(1);
    expect((await leadOf(s)).pendingAssignmentId).toBeUndefined();
  });

  test("desfazer não reabre a espera; o que nasce arquivado não tem linha", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    await portAssign(s, s.caio, "app");
    await archive(s);
    await portAssign(s, s.bia, "undo");
    expect(await openRows(s)).toEqual([]);
    expect((await leadOf(s)).pendingAssignmentId).toBeUndefined();

    await t.run(async (ctx) => {
      const base = { organizationId: s.organizationId, stage: { isClosedWon: false, isClosedLost: false }, now: T0 + 5 * MIN };
      const initial = await initialAssignmentFields(ctx, { ...base, assignedTo: s.caio.memberId });
      expect(initial).toEqual({ assignedAt: T0 + 5 * MIN });
      const lead = { assignedTo: s.caio.memberId, archivedAt: T0, value: 0, currency: "BRL" };
      await recordInitialAssignment(ctx, { ...base, leadId: s.leadId, lead, initial, via: "inbound" });
    });
    expect(await rowsOf(s.leadId)).toHaveLength(2);
    expect((await leadOf(s)).pendingAssignmentId).toBeUndefined();
  });

  test("desarquivar não cria linha; a troca seguinte cria, como num lead que nunca foi arquivado", async () => {
    const s = await seed();
    enable();
    await archive(s);
    await assign(s, s.bia);
    await t.run((ctx) => ctx.db.patch(s.leadId, { archivedAt: undefined }));
    expect(await rowsOf(s.leadId)).toEqual([]);
    later(10);
    await assign(s, s.caio);
    const [row] = await rowsOf(s.leadId);
    expect(row).toMatchObject({ memberId: s.caio.memberId, via: "app" });
    expect(await leadOf(s)).toMatchObject({ pendingAssignmentId: row._id, assignedAt: T0 + 10 * MIN });
  });
});

describe("fechamento", () => {
  test("fechado sem resposta: lead_closed; reatribuir não muda closedOwnerId; reabrir tira e a linha não reabre", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    later(30);
    await move(s, s.wonStageId);
    const [row] = await rowsOf(s.leadId);
    expect(row).toMatchObject({ endedAt: T0 + 30 * MIN, endReason: "lead_closed" });
    expect(row).not.toHaveProperty("firstReplyAt");
    let lead = await leadOf(s);
    expect(lead.closedOwnerId).toBe(s.bia.memberId);
    expect(lead).not.toHaveProperty("pendingAssignmentId");

    later(40);
    await assign(s, s.caio);
    lead = await leadOf(s);
    expect(lead).toMatchObject({ closedOwnerId: s.bia.memberId, assignedTo: s.caio.memberId, assignedAt: T0 + 40 * MIN });
    // Reatribuir lead fechado: nem linha nem espera.
    expect(lead).not.toHaveProperty("pendingAssignmentId");
    expect(await rowsOf(s.leadId)).toEqual([row]);
    await move(s, s.openStageId);
    lead = await leadOf(s);
    expect(lead).not.toHaveProperty("closedOwnerId");
    expect((await rowsOf(s.leadId))[0].endReason).toBe("lead_closed");
    // Fechar de novo credita a pessoa do novo fechamento.
    await move(s, s.lostStageId);
    expect((await leadOf(s)).closedOwnerId).toBe(s.caio.memberId);
  });

  test("lead com a IA: a pessoa do fechamento é o dono efetivo do número; compartilhado e sem dono ficam explícitos", async () => {
    const s = await seed();
    enable();
    await t.run((ctx) => ctx.db.patch(s.leadId, { assignedTo: s.ai.memberId, channelConfigId: s.configId }));
    await setOwners(s, [s.admin, s.bia]);
    await move(s, s.wonStageId);
    expect((await leadOf(s)).closedOwnerId).toBe(s.bia.memberId);
    await setOwners(s, [s.admin, s.admin2]);
    await move(s, s.lostStageId); // ganho → perdido é fechamento novo
    expect((await leadOf(s)).closedOwnerId).toBe("shared");
    // Atribuir depois não passa o fechamento para a pessoa.
    await assign(s, s.caio);
    expect((await leadOf(s)).closedOwnerId).toBe("shared");
    await t.run((ctx) => ctx.db.patch(s.leadId, { assignedTo: undefined, channelConfigId: undefined }));
    await move(s, s.wonStageId);
    expect((await leadOf(s)).closedOwnerId).toBe("none");
  });

  test("lote de leads fechados: nenhuma linha nova nem espera", async () => {
    const s = await seed();
    enable();
    const other = await t.run(async (ctx) => {
      const { _id, _creationTime, ...lead } = (await ctx.db.get(s.leadId))!;
      return await ctx.db.insert("leads", { ...lead, title: "Outro" });
    });
    const leadIds = [s.leadId, other];
    await as(s.admin).mutation(api.leads.bulkMoveLeads, { organizationId: s.organizationId, leadIds, stageId: s.wonStageId });
    await as(s.admin).mutation(api.leads.bulkAssignLeads, { organizationId: s.organizationId, leadIds, assignedTo: s.bia.memberId });
    for (const id of leadIds) {
      const lead = await t.run((ctx) => ctx.db.get(id));
      expect(lead).toMatchObject({ assignedTo: s.bia.memberId, assignedAt: T0, closedOwnerId: "none" });
      expect(lead).not.toHaveProperty("pendingAssignmentId");
      expect(await rowsOf(id)).toEqual([]);
    }
  });

  test("lead que nasce em etapa de ganho: fechamento da pessoa, sem linha nem espera", async () => {
    const s = await seed();
    enable();
    const leadId = await as(s.admin).mutation(api.leads.createLead, {
      organizationId: s.organizationId, title: "Já ganho", contactId: s.contactId, boardId: s.boardId, stageId: s.wonStageId, assignedTo: s.bia.memberId,
    });
    const lead = await t.run((ctx) => ctx.db.get(leadId));
    expect(lead).toMatchObject({ closedType: "won", assignedAt: T0, closedOwnerId: s.bia.memberId });
    expect(lead).not.toHaveProperty("pendingAssignmentId");
    expect(await rowsOf(leadId)).toEqual([]);
  });

  test("nasce fechado: o ganho entra nos números por pessoa, com qualquer responsável; com a env desligada, nada", async () => {
    const s = await seed();
    vi.stubEnv("METRICS_MEMBER_ROLLUP", "on");
    const create = (assignedTo?: Id<"teamMembers">) =>
      as(s.admin).mutation(api.leads.createLead, {
        organizationId: s.organizationId, title: "Já ganho", contactId: s.contactId, boardId: s.boardId, stageId: s.wonStageId, value: 70,
        ...(assignedTo ? { assignedTo } : {}),
      });
    const totals = () =>
      t.run(async (ctx) => (await ctx.db.query("metricsMemberDaily").collect()).map((r) => [r.memberKey, r.won, r.wonValue?.BRL]));
    // Sem o registro de atribuição também conta: são envs separadas.
    await create(s.bia.memberId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await totals()).toEqual([[s.bia.memberId, 1, 70]]);
    enable();
    await create(s.bia.memberId);
    await create();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await totals()).toEqual([[s.bia.memberId, 2, 140], ["none", 1, 70]]);

    vi.stubEnv("METRICS_MEMBER_ROLLUP", "");
    await create(s.bia.memberId);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await totals()).toEqual([[s.bia.memberId, 2, 140], ["none", 1, 70]]);
  });

  test("lead que nasce atribuído: `assignedAt` vem no insert, sem reler o lead; um patch só, com a linha", async () => {
    const s = await seed();
    enable();
    await t.run(async (ctx) => {
      const { ctx: watched, calls } = spied(ctx);
      const base = { organizationId: s.organizationId, stage: { isClosedWon: false, isClosedLost: false }, now: T0 };
      const initial = await initialAssignmentFields(watched, { ...base, assignedTo: s.bia.memberId });
      const lead = { assignedTo: s.bia.memberId, value: 0, currency: "BRL" };
      await recordInitialAssignment(watched, { ...base, leadId: s.leadId, lead, initial, via: "inbound" });
      expect(calls).toEqual([`get:${s.bia.memberId}`, "insert:leadAssignments", `patch:${s.leadId}`]);
    });
  });

  test("lote de 100: uma verba de leitura para todos; o que não coube tem o crédito decidido depois, sem virar shared", async () => {
    const s = await seed();
    enable();
    vi.stubEnv("METRICS_MEMBER_ROLLUP", "on");
    later(60);
    const leadIds = await t.run(async (ctx) => {
      const { _id, _creationTime, ...template } = (await ctx.db.get(s.leadId))!;
      const ids: Id<"leads">[] = [];
      for (let i = 0; i < 100; i++) {
        const leadId = await ctx.db.insert("leads", { ...template, assignedTo: s.admin.memberId, assignedAt: T0, lastHumanMessageAt: T0 + 30 * MIN });
        ids.push(leadId);
        await ctx.db.insert("leadAssignments", {
          organizationId: s.organizationId, leadId, memberId: s.admin.memberId, assignedAt: T0, via: "handoff_reply", creditFallback: "admin",
        });
        const conversationId = await ctx.db.insert("conversations", {
          organizationId: s.organizationId, leadId, channel: "whatsapp", status: "active", messageCount: 0, createdAt: T0, updatedAt: T0,
        });
        // A resposta do admin é a mais ANTIGA: para achá-la é preciso ler as 20.
        for (let k = 0; k < 20; k++) {
          await ctx.db.insert("messages", withMessageSearch({
            organizationId: s.organizationId, conversationId, direction: "outbound" as const, senderType: "human" as const,
            senderId: k === 0 && i !== 98 ? s.admin.memberId : s.bia.memberId, content: "x", contentType: "text" as const, isInternal: false,
            createdAt: T0 + (k + 1) * MIN,
          }));
        }
      }
      return ids;
    });
    // Fecha OUTRO admin: se fosse o próprio, o crédito seria dele sem ler mensagem.
    expect(await as(s.admin2).mutation(api.leads.bulkMoveLeads, { organizationId: s.organizationId, leadIds, stageId: s.lostStageId })).toMatchObject({ moved: 100, skipped: 0 });
    const ownersNow = () => t.run(async (ctx) => Promise.all(leadIds.map(async (id) => (await ctx.db.get(id))!.closedOwnerId ?? null)));
    const owners = await ownersNow();
    const credited = owners.filter((o) => o === s.admin.memberId).length;
    expect(credited).toBeGreaterThan(50);
    expect(credited * 21).toBeLessThanOrEqual(1_500);
    // Provisório nos que não couberam, e ainda sem somar a ninguém.
    expect(owners.slice(credited).every((o) => o === "shared")).toBe(true);
    // Reaberto antes da decisão: o lead não é tocado, mas a perda aconteceu e conta.
    await as(s.admin2).mutation(api.leads.moveLeadToStage, { leadId: leadIds[99], stageId: s.openStageId });
    // Mensagem do admin DEPOIS do fechamento não muda de quem ele era.
    await t.run(async (ctx) => {
      const conversation = (await ctx.db.query("conversations").withIndex("by_lead", (q) => q.eq("leadId", leadIds[98])).first())!;
      await ctx.db.insert("messages", withMessageSearch({
        organizationId: s.organizationId, conversationId: conversation._id, direction: "outbound" as const, senderType: "human" as const,
        senderId: s.admin.memberId, content: "x", contentType: "text" as const, isInternal: false, createdAt: Date.now() + 1,
      }));
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const settled = await ownersNow();
    expect(settled.slice(0, 98).every((o) => o === s.admin.memberId)).toBe(true);
    expect(settled.slice(98)).toEqual(["shared", null]);
    const lost = await t.run(async (ctx) => (await ctx.db.query("metricsMemberDaily").collect()).map((r) => [r.memberKey, r.lost]));
    expect(new Map(lost as [string, number][])).toEqual(new Map<string, number>([[s.admin.memberId, 99], ["shared", 1]]));
  }, 60_000);

  test("desfazer com o lead já fechado não reabre a linha nem a espera", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    later(1);
    await portAssign(s, s.ai, "return_to_ai");
    await move(s, s.lostStageId);
    await portAssign(s, s.bia, "undo");
    expect((await rowsOf(s.leadId)).map((r) => r.endReason)).toEqual(["returned_to_ai"]);
    const lead = await leadOf(s);
    expect(lead).toMatchObject({ assignedTo: s.bia.memberId, assignedAt: T0 });
    expect(lead).not.toHaveProperty("pendingAssignmentId");
  });

  const won = async (s: Seed) => {
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const rows = await t.run((ctx) =>
      ctx.db.query("metricsMemberDaily").withIndex("by_organization_and_day_and_member", (q) => q.eq("organizationId", s.organizationId)).collect()
    );
    return Object.fromEntries(rows.filter((r) => r.won > 0).map((r) => [r.memberKey, r.won]));
  };
  const acceptedByPhone = async (slug: string) => {
    const s = await seed(slug);
    await setOwners(s, [s.admin, s.admin2]);
    await handoff(s);
    vi.advanceTimersByTime(MIN);
    await device(s);
    expect((await leadOf(s)).assignedTo).toBe(s.admin.memberId);
    return s;
  };
  const creditEnvs = () => {
    vi.stubEnv("METRICS_MEMBER_ROLLUP", "on");
    vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "on");
  };
  const closeBy = (s: Seed, by: Member, type: "human" | "api" = "human") =>
    t.run(async (ctx) => {
      await moveLeadToStageCore(ctx, { lead: (await ctx.db.get(s.leadId))!, newStageId: s.wonStageId, actor: { type, memberId: by.memberId } });
    });

  test("closedOwnerId e o rollup por pessoa dizem o mesmo; admin por falta de opção que não agiu não leva o ganho, nem ao fechar de novo", async () => {
    creditEnvs();
    enable();
    const s = await acceptedByPhone("ligada");
    await closeBy(s, s.bia);
    expect((await leadOf(s)).closedOwnerId).toBe("shared");
    await move(s, s.openStageId);
    await closeBy(s, s.bia);
    expect((await leadOf(s)).closedOwnerId).toBe("shared");
    expect(await won(s)).toEqual({ shared: 2 });
    // Atribuído de propósito a uma pessoa, o ganho seguinte é dela.
    await move(s, s.openStageId);
    await assign(s, s.bia);
    await closeBy(s, s.bia);
    expect((await leadOf(s)).closedOwnerId).toBe(s.bia.memberId);
    expect(await won(s)).toEqual({ shared: 2, [s.bia.memberId]: 1 });

    enable("off");
    const off = await acceptedByPhone("desligada");
    await closeBy(off, off.bia);
    expect(await leadOf(off)).not.toHaveProperty("closedOwnerId");
    expect(await won(off)).toEqual({ [off.admin.memberId]: 1 });
  });

  test.each<[string, (s: Seed) => Promise<unknown>, (s: Seed) => Promise<unknown>, "admin" | "shared"]>([
    ["respondeu pelo app e outro fechou: dele", (s) => send(s, s.admin), (s) => closeBy(s, s.bia), "admin"],
    ["respondeu, reabriu e outro fechou de novo: dele", async (s) => { await send(s, s.admin); await move(s, s.lostStageId); await move(s, s.openStageId); }, (s) => closeBy(s, s.bia), "admin"],
    ["não respondeu e ele mesmo fechou: dele", async () => {}, (s) => closeBy(s, s.admin), "admin"],
    ["não respondeu e outro fechou: shared", async () => {}, (s) => closeBy(s, s.bia), "shared"],
    ["só outra pessoa respondeu: shared", (s) => send(s, s.caio), (s) => closeBy(s, s.bia), "shared"],
    ["nota interna e texto da IA não são resposta: shared", async (s) => { await send(s, s.admin, { isInternal: true }); await viaPort(s, s.ai, "ai"); }, (s) => closeBy(s, s.bia), "shared"],
    ["fechado pela REST com a chave dele: shared", async () => {}, (s) => closeBy(s, s.admin, "api"), "shared"],
  ])("admin por falta de opção: %s", async (_name, act, close, expected) => {
    creditEnvs();
    enable();
    const s = await acceptedByPhone("conta");
    vi.advanceTimersByTime(MIN);
    await act(s);
    await close(s);
    const owner = expected === "admin" ? s.admin.memberId : "shared";
    expect((await leadOf(s)).closedOwnerId).toBe(owner);
    expect(await won(s)).toEqual({ [owner]: 1 });
    // A regra de "recebidos" não muda: a linha continua marcada, sem escrita do envio.
    expect((await rowsOf(s.leadId))[0]).toMatchObject({ creditFallback: "admin", endReason: "lead_closed" });
    expect((await rowsOf(s.leadId))[0]).not.toHaveProperty("firstReplyBy");
  });

  test("mensagem do admin anterior à atribuição não vale; sem marca, fechar não lê mensagens", async () => {
    creditEnvs();
    enable();
    const s = await seed();
    await send(s, s.admin);
    vi.advanceTimersByTime(MIN);
    await setOwners(s, [s.admin, s.admin2]);
    await handoff(s);
    vi.advanceTimersByTime(MIN);
    await device(s);
    await closeBy(s, s.bia);
    expect((await leadOf(s)).closedOwnerId).toBe("shared");

    const plain = await seed("comum");
    await assign(plain, plain.bia);
    const calls = await t.run(async (ctx) => {
      const spy = spied(ctx);
      await moveLeadToStageCore(spy.ctx, { lead: (await ctx.db.get(plain.leadId))!, newStageId: plain.wonStageId, actor: { type: "human", memberId: plain.admin.memberId } });
      return spy.calls;
    });
    expect(calls).not.toContain("query:messages");
  });

  test("dono do número muda entre o fechamento e a tarefa: o rollup usa o que foi gravado no lead", async () => {
    vi.stubEnv("METRICS_MEMBER_ROLLUP", "on");
    const s = await seed();
    enable();
    await t.run((ctx) => ctx.db.patch(s.leadId, { channelConfigId: s.configId }));
    await setOwners(s, [s.bia]);
    await move(s, s.wonStageId);
    await setOwners(s, [s.caio]);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await leadOf(s)).closedOwnerId).toBe(s.bia.memberId);
    const rows = await t.run((ctx) => ctx.db.query("metricsMemberDaily").withIndex("by_organization_and_day_and_member", (q) => q.eq("organizationId", s.organizationId)).collect());
    expect(rows.map((r) => [r.memberKey, r.won])).toEqual([[s.bia.memberId, 1]]);
  });

  test("responsável com linha aberta: fechar não lê o membro dele", async () => {
    const s = await seed();
    enable();
    await assign(s, s.bia);
    const calls = await t.run(async (ctx) => {
      const spy = spied(ctx);
      await moveLeadToStageCore(spy.ctx, { lead: (await ctx.db.get(s.leadId))!, newStageId: s.wonStageId, actor: { type: "human", memberId: s.admin.memberId } });
      return spy.calls;
    });
    expect(calls).not.toContain(`get:${s.bia.memberId}`);
    expect(calls.filter((c) => c === `patch:${s.leadId}`)).toHaveLength(1);
  });
});

describe("contas, exclusão e backup", () => {
  test("`orgs:` liga só a conta listada, e a exclusão do lead apaga só as linhas dele", async () => {
    const a = await seed("a");
    const b = await seed("b");
    enable(`orgs:${a.organizationId}`);
    await assign(a, a.bia);
    await assign(b, b.bia);
    expect(await rowsOf(a.leadId)).toHaveLength(1);
    expect(await rowsOf(b.leadId)).toEqual([]);
    enable();
    await assign(b, b.caio);
    const page = async (s: Seed) =>
      (await t.query(internal.exports.internalCollectPage, { organizationId: s.organizationId, table: "leadAssignments" })).docs as Doc<"leadAssignments">[];
    expect((await page(a)).map((r) => r.memberId)).toEqual([a.bia.memberId]);
    expect((await page(b)).map((r) => r.memberId)).toEqual([b.caio.memberId]);

    await as(a.admin).mutation(api.leads.deleteLead, { leadId: a.leadId });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await rowsOf(a.leadId)).toEqual([]);
    expect(await rowsOf(b.leadId)).toHaveLength(1);
  });
});
