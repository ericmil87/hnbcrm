/// <reference types="vite/client" />
/**
 * Copiloto × permissões que a tela já aplica.
 *
 *  1. Confirmar `sendGroupMessage` passa por `assertGroupConversationSendable` (porta única de envio a
 *     grupo): o estado da sala pode mudar entre a proposta e o clique.
 *  2. "Próprio × de outros" (`lib/recordAccess.ts`): quem foi rebaixado para `edit_own` não altera, pelo
 *     Copiloto, lead ou tarefa de colega. Cada caso confere antes que a mutation da tela também recusa.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { OTHERS_RECORD_DENIED } from "./lib/recordAccess";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 27, 15));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const asUser = (t: T, userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const stamps = { createdAt: now, updatedAt: now };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Estúdio Aurora",
      slug: "estudio-aurora",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      ...stamps,
    });
    const member = async (name: string, role: "admin" | "manager" | "agent", permissions?: typeof DEFAULT_PERMISSIONS.manager) => {
      const userId = await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active",
        ...(permissions ? { permissions } : {}),
        ...stamps,
      });
      return { userId, memberId };
    };
    const admin = await member("Admin", "admin");
    // O alvo da regra: gerente rebaixada de `edit_all` para `edit_own`.
    const marta = await member("Marta", "manager", {
      ...DEFAULT_PERMISSIONS.manager, leads: "edit_own", tasks: "edit_own",
    });
    const luz = await member("Luz", "agent");
    const plainManager = await member("Gerente", "manager");

    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, ...stamps,
    });
    const stage = (name: string, order: number) =>
      ctx.db.insert("stages", {
        organizationId, boardId, name, color: "#6366f1", order, isClosedWon: false, isClosedLost: false, ...stamps,
      });
    const stageNew = await stage("Novo", 0);
    const stageNext = await stage("Proposta", 1);
    const lead = (title: string, assignedTo?: Id<"teamMembers">) =>
      ctx.db.insert("leads", {
        organizationId, title, boardId, stageId: stageNew, assignedTo, value: 100, currency: "BRL",
        priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "new",
        lastActivityAt: now, ...stamps,
      });
    const luzLead = await lead("Lead da Luz", luz.memberId);
    const martaLead = await lead("Lead da Marta", marta.memberId);
    const queueLead = await lead("Lead da fila");

    const channelConfigId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge", status: "active",
      bridgeGroupsEnabled: true, ...stamps,
    });
    const groupChatId = await ctx.db.insert("groupChats", {
      organizationId, channelConfigId, jid: "12036343@g.us", subject: "Alunas", monitored: true, ...stamps,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, kind: "group", externalChatId: "12036343@g.us", groupChatId, channel: "whatsapp",
      channelConfigId, status: "active", messageCount: 0, ...stamps,
    });
    await ctx.db.patch(groupChatId, { conversationId });

    return {
      organizationId, admin, marta, luz, plainManager, stageNew, stageNext, luzLead, martaLead, queueLead,
      channelConfigId, groupChatId, conversationId,
    };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const write = (t: T, s: Seed, memberId: Id<"teamMembers">, name: string, args: unknown) =>
  t.mutation(internal.copilot.internalRunCopilotWriteTool, {
    name, argsJson: JSON.stringify(args), organizationId: s.organizationId, memberId,
  }) as Promise<Record<string, any>>;

const confirm = (t: T, s: Seed, pendingActionId: Id<"pendingActions">) =>
  asUser(t, s.admin.userId).mutation(api.copilot.confirmPendingAction, { pendingActionId });

/** Mudanças entre a proposta e o clique que o guarda de grupo recusa. */
const BLOCKED_STATES: Array<[string, (t: T, s: Seed) => Promise<void>, RegExp]> = [
  ["o número saiu do grupo", (t, s) => t.run((ctx) => ctx.db.patch(s.groupChatId, { leftAt: Date.now() })), /não faz mais parte/],
  ["o número foi removido do grupo", (t, s) => t.run((ctx) => ctx.db.patch(s.groupChatId, { removedAt: Date.now() })), /não faz mais parte/],
  ["grupos desligados no número", (t, s) => t.run((ctx) => ctx.db.patch(s.channelConfigId, { bridgeGroupsEnabled: false })), /desligados neste número/],
];

describe("caso 42: publicar em grupo reconfere a sala na confirmação", () => {
  const cases: typeof BLOCKED_STATES = [
    ...BLOCKED_STATES,
    ["canal apagado", (t, s) => t.run((ctx) => ctx.db.delete(s.channelConfigId)), /Canal do grupo não encontrado/],
    ["conversa sem sala vinculada", (t, s) => t.run((ctx) => ctx.db.patch(s.conversationId, { groupChatId: undefined })), /sem sala vinculada/],
  ];
  test.each(cases)("%s: recusa, nada gravado, proposta continua pendente", async (_name, change, message) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const proposal = await write(t, s, s.admin.memberId, "sendGroupMessage", { groupChatId: s.groupChatId, text: "Aula às 10h" });
    expect(proposal.status).toBe("confirmacao_necessaria");
    await change(t, s);

    await expect(confirm(t, s, proposal.pendingActionId)).rejects.toThrow(message);
    expect(await t.run((ctx) => ctx.db.query("messages").collect())).toHaveLength(0);
    const pending = await t.run((ctx) => ctx.db.get(proposal.pendingActionId as Id<"pendingActions">));
    expect(pending!.status).toBe("pending");
  });
});

describe("ativar publicação programada já reconfere a sala", () => {
  test.each(BLOCKED_STATES)("%s: recusa e a publicação continua rascunho", async (_name, change, message) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const draft = await write(t, s, s.admin.memberId, "createGroupPostDraft", {
      name: "Bom dia", groupChatIds: [s.groupChatId], times: ["12:00"], messages: ["Bom dia!"],
    });
    const proposal = await write(t, s, s.admin.memberId, "activateGroupPost", { groupPostId: draft.groupPostId });
    expect(proposal.status).toBe("confirmacao_necessaria");
    await change(t, s);

    await expect(confirm(t, s, proposal.pendingActionId)).rejects.toThrow(message);
    const post = await t.run((ctx) => ctx.db.get(draft.groupPostId as Id<"groupPosts">));
    expect(post!.status).toBe("draft");
  });
});

describe("caso 40: lead de colega com `leads: edit_own`", () => {
  test("moveLead: recusa igual à tela e o lead não muda de etapa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await expect(
      asUser(t, s.marta.userId).mutation(api.leads.moveLeadToStage, { leadId: s.luzLead, stageId: s.stageNext }),
    ).rejects.toThrow(OTHERS_RECORD_DENIED);

    const result = await write(t, s, s.marta.memberId, "moveLead", { leadId: s.luzLead, stageName: "Proposta" });
    expect(result).toEqual({ error: OTHERS_RECORD_DENIED });
    expect((await t.run((ctx) => ctx.db.get(s.luzLead)))!.stageId).toBe(s.stageNew);
  });

  test("updateLead: recusa igual à tela e o lead não muda", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await expect(
      asUser(t, s.marta.userId).mutation(api.leads.updateLead, { leadId: s.luzLead, value: 999 }),
    ).rejects.toThrow(OTHERS_RECORD_DENIED);

    const result = await write(t, s, s.marta.memberId, "updateLead", { leadId: s.luzLead, value: 999 });
    expect(result).toEqual({ error: OTHERS_RECORD_DENIED });
    expect((await t.run((ctx) => ctx.db.get(s.luzLead)))!.value).toBe(100);
  });

  test("o próprio lead e o lead da fila continuam liberados", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    for (const leadId of [s.martaLead, s.queueLead]) {
      expect((await write(t, s, s.marta.memberId, "updateLead", { leadId, value: 999 })).status).toBe("atualizado");
      expect((await write(t, s, s.marta.memberId, "moveLead", { leadId, stageName: "Proposta" })).status).toBe("movido");
    }
  });

  test("atendente (padrão `edit_own`) e gerente com `edit_all` continuam alterando o lead de colega", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    expect((await write(t, s, s.luz.memberId, "updateLead", { leadId: s.martaLead, value: 999 })).status).toBe("atualizado");
    expect((await write(t, s, s.luz.memberId, "moveLead", { leadId: s.martaLead, stageName: "Proposta" })).status).toBe("movido");
    expect((await write(t, s, s.plainManager.memberId, "updateLead", { leadId: s.luzLead, value: 999 })).status).toBe("atualizado");
    expect((await write(t, s, s.plainManager.memberId, "moveLead", { leadId: s.luzLead, stageName: "Proposta" })).status).toBe("movido");
  });
});

describe("caso 40b: tarefa de colega com `tasks: edit_own`", () => {
  test("completeTask só alcança as tarefas atribuídas a quem pede", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const task = (title: string, owner: Id<"teamMembers">) =>
      t.run((ctx) =>
        ctx.db.insert("tasks", {
          organizationId: s.organizationId, title, type: "task", status: "pending", priority: "medium",
          assignedTo: owner, createdBy: owner, createdAt: Date.now(), updatedAt: Date.now(),
        }),
      );
    const luzTask = await task("Tarefa da Luz", s.luz.memberId);
    await expect(
      asUser(t, s.marta.userId).mutation(api.tasks.completeTask, { taskId: luzTask }),
    ).rejects.toThrow(OTHERS_RECORD_DENIED);

    // O id da tarefa não é parâmetro da ferramenta: se o modelo mandar, é ignorado.
    const refused = await write(t, s, s.marta.memberId, "completeTask", { taskNumber: 1, currentTitle: "Tarefa da Marta", taskId: luzTask });
    expect(refused).toMatchObject({ status: "revisar", tasks: [] });

    const martaTask = await task("Tarefa da Marta", s.marta.memberId);
    expect((await write(t, s, s.marta.memberId, "completeTask", { taskNumber: 1, currentTitle: "Tarefa da Marta" })).title).toBe("Tarefa da Marta");
    expect((await t.run((ctx) => ctx.db.get(martaTask)))!.status).toBe("completed");
    expect(await write(t, s, s.marta.memberId, "completeTask", { taskNumber: 1, currentTitle: "Tarefa da Marta" })).toMatchObject({ status: "revisar", tasks: [] });
    expect((await t.run((ctx) => ctx.db.get(luzTask)))!.status).toBe("pending");
  });
});
