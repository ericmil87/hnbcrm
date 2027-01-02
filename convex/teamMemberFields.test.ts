/// <reference types="vite/client" />
/**
 * O que o app recebe sobre os colegas (`lib/memberView.ts`): sem `team:view`, só o que serve para mostrar e
 * escolher a pessoa. A varredura do fim chama as queries públicas uma a uma: query nova que devolver o
 * cadastro de um colega cai aqui.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { teamMemberRowValidator } from "./lib/memberView";
import { asMember, seedMatrix, type Seed, type T, type Who } from "./lib/memberScopeMatrix.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const EMAIL = "colega.reservado@example.test";
const CAPABILITY = "capacidade-reservada";
/** Tudo no nível mais alto, menos a equipe: só `team` decide o que se vê dos colegas. */
const ALL_BUT_TEAM = {
  leads: "full", contacts: "full", inbox: "full", tasks: "full", reports: "full", team: "none", settings: "manage",
  auditLogs: "view", apiKeys: "manage", campaigns: "full", agenda: "manage", catalog: "manage",
} as const;
const ONLY_AGENDA = {
  leads: "none", contacts: "none", inbox: "none", tasks: "none", reports: "none", team: "none", settings: "none",
  auditLogs: "none", apiKeys: "none", campaigns: "none", agenda: "view_own", catalog: "none",
} as const;
const COLLEAGUE_KEYS = ["_id", "avatarUrl", "name", "organizationId", "pending", "removed", "role", "status", "type"];
const CARD_KEYS = ["_id", "name", "role", "status", "type"];

let t: T;
let s: Seed;

beforeEach(async () => {
  vi.useFakeTimers();
  t = convexTest(schema, modules);
  s = await seedMatrix(t, { moduleOn: false });
  await t.run(async (ctx) => {
    await ctx.db.patch(s.A.memberId, {
      email: EMAIL, capabilities: [CAPABILITY], permissions: ONLY_AGENDA, mustChangePassword: true,
      invitedBy: s.admin.memberId, uiTheme: "dark", uiLocale: "en",
    });
    await ctx.db.patch(s.ai.memberId, {
      type: "ai", role: "ai", agentProfile: { kind: "attendant", mode: "suggest" },
    });
  });
});
afterEach(() => vi.useRealTimers());

type Row = Record<string, unknown>;
const list = async (who: Who) =>
  (await asMember(t, who).query(api.teamMembers.getTeamMembers, { organizationId: s.organizationId })) as unknown as Row[];
const rowOf = (rows: Row[], who: Who) => rows.find((r) => r._id === who.memberId)!;

describe("lista da equipe", () => {
  test.each([
    ["papel padrão de atendente", undefined],
    ["só agenda", ONLY_AGENDA],
    ["todo o resto liberado", ALL_BUT_TEAM],
  ] as const)("sem team:view (%s): só nome, foto, tipo, papel e situação dos colegas", async (_label, permissions) => {
    if (permissions) await t.run((ctx) => ctx.db.patch(s.B.memberId, { permissions }));
    const rows = await list(s.B);
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      if (row._id === s.B.memberId) continue;
      expect(Object.keys(row).sort()).toEqual(COLLEAGUE_KEYS);
    }
    expect(rowOf(rows, s.A)).toMatchObject({ name: "AgenteA", type: "human", role: "agent", status: "active", removed: false, pending: false, avatarUrl: null });
    expect(JSON.stringify(rows)).not.toContain(EMAIL);
  });

  test("o próprio cadastro vem inteiro", async () => {
    const own = rowOf(await list(s.A), s.A);
    expect(own).toMatchObject({ email: EMAIL, userId: s.A.userId, permissions: ONLY_AGENDA, capabilities: [CAPABILITY], uiTheme: "dark" });
    expect(own.createdAt).toBeTypeOf("number");
  });

  test.each(["admin", "manager"] as const)("%s segue recebendo o cadastro dos colegas", async (role) => {
    const row = rowOf(await list(s[role]), s.A);
    expect(row).toMatchObject({
      email: EMAIL, userId: s.A.userId, permissions: ONLY_AGENDA, capabilities: [CAPABILITY],
      mustChangePassword: true, invitedBy: s.admin.memberId, removed: false, pending: false, avatarUrl: null,
    });
    expect(row.createdAt).toBeTypeOf("number");
    expect(row).not.toHaveProperty("uiTheme");
    expect(row).not.toHaveProperty("uiLocale");
  });

  test("atendente com team:view concedido recebe o cadastro", async () => {
    await t.run((ctx) => ctx.db.patch(s.B.memberId, { permissions: { ...ONLY_AGENDA, team: "view" } }));
    expect(rowOf(await list(s.B), s.A)).toMatchObject({ email: EMAIL });
  });

  test("colega removido: continua na lista, marcado, sem quem removeu nem quando; e ele não entra mais", async () => {
    await t.run((ctx) => ctx.db.patch(s.A.memberId, { status: "inactive", removedAt: Date.now(), removedBy: s.admin.memberId }));
    const row = rowOf(await list(s.B), s.A);
    expect(Object.keys(row).sort()).toEqual(COLLEAGUE_KEYS);
    expect(row).toMatchObject({ name: "AgenteA", removed: true });
    expect(rowOf(await list(s.admin), s.A)).toMatchObject({ removed: true, removedBy: s.admin.memberId });
    await expect(list(s.A)).rejects.toThrow();
  });

  test("convite sem conta: o colega vê só a marca de pendente", async () => {
    await t.run((ctx) => ctx.db.patch(s.C.memberId, { userId: undefined }));
    expect(rowOf(await list(s.B), s.C)).toMatchObject({ pending: true, removed: false });
  });

  test("quem é de outra organização é recusado", async () => {
    await expect(list(s.outsider)).rejects.toThrow();
  });

  test("o validador de retorno aceita as duas formas (convex-test não o aplica)", async () => {
    const fields = teamMemberRowValidator.fields as Record<string, { isOptional: string }>;
    const required = Object.keys(fields).filter((k) => fields[k].isOptional === "required");
    for (const row of [...(await list(s.B)), ...(await list(s.admin))]) {
      expect(Object.keys(row).filter((k) => !(k in fields))).toEqual([]);
      expect(required.filter((k) => !(k in row))).toEqual([]);
    }
  });
});

/** Um registro de cada tipo que embute pessoas, todos com o colega A. */
async function seedPeople() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const { organizationId } = s;
    const { leadId, contactId, conversationId } = s.tB;
    await ctx.db.patch(leadId, { assignedTo: s.A.memberId });
    await ctx.db.patch(conversationId, { assignedTo: s.A.memberId });
    await ctx.db.insert("messages", {
      organizationId, conversationId, leadId, direction: "outbound", senderType: "human", senderId: s.A.memberId,
      content: "Oi", contentType: "text", isInternal: false, createdAt: now,
    } as never);
    const taskId = await ctx.db.insert("tasks", {
      organizationId, title: "Ligar", type: "task", status: "pending", priority: "medium", leadId, contactId,
      createdBy: s.A.memberId, assignedTo: s.A.memberId, assigneeIds: [s.A.memberId], dueDate: now + 3_600_000, createdAt: now, updatedAt: now,
    } as never);
    await ctx.db.insert("tasks", {
      organizationId, title: "Ligar: parte 1", type: "task", status: "pending", priority: "medium", parentTaskId: taskId,
      createdBy: s.A.memberId, assignedTo: s.A.memberId, dueDate: now + 3_600_000, createdAt: now, updatedAt: now,
    } as never);
    const commentId = await ctx.db.insert("taskComments", {
      organizationId, taskId, authorId: s.A.memberId, authorType: "human", content: "Feito", createdAt: now, updatedAt: now,
    });
    const handoffId = await ctx.db.insert("handoffs", {
      organizationId, leadId, conversationId, fromMemberId: s.A.memberId, toMemberId: s.A.memberId, acceptedBy: s.A.memberId,
      reason: "Preço", suggestedActions: [], status: "pending", createdAt: now,
    });
    const activityId = await ctx.db.insert("activities", {
      organizationId, leadId, type: "note", actorId: s.A.memberId, actorType: "human", content: "Nota", createdAt: now,
    });
    const eventId = await ctx.db.insert("calendarEvents", {
      organizationId, title: "Visita", eventType: "meeting", startTime: now + 3_600_000, endTime: now + 7_200_000, allDay: false,
      status: "scheduled", leadId, contactId, createdBy: s.A.memberId, assignedTo: s.A.memberId, attendees: [s.A.memberId],
      createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId, entityType: "lead", entityId: leadId, action: "update", actorId: s.A.memberId, actorType: "human",
      description: "Atualizou", severity: "low", createdAt: now,
    } as never);
    return { taskId, commentId, handoffId, activityId, eventId };
  });
}

/** Cartões do colega A dentro de uma resposta, e o que não deveria estar nela. */
function inspect(value: unknown, cards: Row[] = [], leaks: string[] = []): { cards: Row[]; leaks: string[] } {
  if (typeof value === "string") {
    if (value.includes(EMAIL) || value === CAPABILITY || value === s.A.userId) leaks.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) inspect(item, cards, leaks);
  } else if (value && typeof value === "object") {
    const row = value as Row;
    if (row._id === s.A.memberId) {
      cards.push(row);
      for (const key of ["userId", "email", "permissions", "capabilities", "mustChangePassword", "invitedBy", "uiTheme", "uiLocale"]) {
        if (key in row) leaks.push(key);
      }
    }
    for (const item of Object.values(row)) inspect(item, cards, leaks);
  }
  return { cards, leaks };
}

describe("pessoas embutidas em outros registros", () => {
  test.each(["B2", "admin"] as const)("%s: responsável, autor, remetente e repasse vêm em cartão", async (who) => {
    await t.run((ctx) => ctx.db.patch(s.B2.memberId, { permissions: ALL_BUT_TEAM }));
    const p = await seedPeople();
    const caller = asMember(t, s[who]);
    const org = { organizationId: s.organizationId };
    const { leadId, contactId, conversationId } = s.tB;
    const answers: Record<string, unknown> = {
      getLeads: await caller.query(api.leads.getLeads, org),
      getLead: await caller.query(api.leads.getLead, { leadId }),
      getContactWithLeads: await caller.query(api.contacts.getContactWithLeads, { contactId }),
      getConversations: await caller.query(api.conversations.getConversations, org),
      getConversationById: await caller.query(api.conversations.getConversationById, { conversationId }),
      getMessages: await caller.query(api.conversations.getMessages, { conversationId }),
      getHandoffs: await caller.query(api.handoffs.getHandoffs, org),
      getTasks: await caller.query(api.tasks.getTasks, org),
      getTask: await caller.query(api.tasks.getTask, { taskId: p.taskId }),
      getSubtasks: await caller.query(api.tasks.getSubtasks, { taskId: p.taskId }),
      getTasksByLead: await caller.query(api.tasks.getTasksByLead, { leadId }),
      getTasksByContact: await caller.query(api.tasks.getTasksByContact, { contactId }),
      getComments: await caller.query(api.taskComments.getComments, { taskId: p.taskId }),
    };
    for (const [name, answer] of Object.entries(answers)) {
      const { cards, leaks } = inspect(answer);
      expect(leaks, name).toEqual([]);
      expect(cards.length, name).toBeGreaterThan(0);
      for (const card of cards) expect(Object.keys(card).sort(), name).toEqual(CARD_KEYS);
    }
    // Repasse: quem pediu, para quem e quem aceitou. Tarefa: responsável, responsáveis e quem criou.
    expect(inspect(answers.getHandoffs).cards).toHaveLength(3);
    expect(inspect(answers.getTask).cards).toHaveLength(3);
  });

  test("tarefa da IA: o cartão leva só o tipo do perfil (botão Pedir para a IA executar)", async () => {
    await t.run((ctx) => ctx.db.patch(s.taskA, { assignedTo: s.ai.memberId }));
    const task = await asMember(t, s.B2).query(api.tasks.getTask, { taskId: s.taskA });
    expect(task?.assignee).toMatchObject({ type: "ai", status: "active", agentProfile: { kind: "attendant" } });
    expect(Object.keys(task!.assignee!.agentProfile!)).toEqual(["kind"]);
  });

  test("a REST mantém o contrato dela", async () => {
    await seedPeople();
    const lead = await t.query(internal.leads.internalGetLeads, { organizationId: s.organizationId });
    expect(JSON.stringify(lead)).toContain(EMAIL);
    const handoffs = await t.query(internal.handoffs.internalGetHandoffs, { organizationId: s.organizationId });
    expect(JSON.stringify(handoffs)).toContain(EMAIL);
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any;

/** Um valor para cada tipo de argumento; `undefined` = não há o que passar. */
function valueFor(type: J, name: string, pool: Record<string, string>, now: number): unknown {
  switch (type.type) {
    case "id": return pool[type.tableName];
    case "string": return /timezone|tz/i.test(name) ? "America/Sao_Paulo" : /date|day/i.test(name) ? "2026-12-08" : "Agente";
    case "number":
      if (/limit|take|days|size/i.test(name)) return 50;
      if (/^(to|end|until|before)|(To|End|Until|Before)$/.test(name)) return now + 30 * 86_400_000;
      if (/^(from|start|since|after)|(From|Start|Since|After)$/.test(name)) return now - 30 * 86_400_000;
      return now;
    case "boolean": return true;
    case "null": return null;
    case "literal": return type.value;
    case "union": return type.value.map((m: J) => (m.type === "null" ? undefined : valueFor(m, name, pool, now))).find((x: unknown) => x !== undefined);
    case "array": {
      const item = valueFor(type.value, name, pool, now);
      return item === undefined ? [] : [item];
    }
    case "object": return type.value.numItems && type.value.cursor ? { numItems: 50, cursor: null } : argsFor(type, pool, now, false);
    case "record": case "any": return {};
    default: return undefined;
  }
}

function argsFor(type: J, pool: Record<string, string>, now: number, optional: boolean): Row | undefined {
  const out: Row = {};
  for (const [name, field] of Object.entries<J>(type.value ?? {})) {
    if (field.optional && !optional) continue;
    const value = valueFor(field.fieldType, name, pool, now);
    if (value !== undefined) out[name] = value;
    else if (!field.optional) return undefined;
  }
  return out;
}

test("varredura: nenhuma query pública devolve o cadastro de um colega a quem não vê a equipe", async () => {
  await t.run((ctx) => ctx.db.patch(s.B2.memberId, { permissions: ALL_BUT_TEAM }));
  const p = await seedPeople();
  const now = Date.now();
  const pool: Record<string, string> = {
    organizations: s.organizationId, teamMembers: s.A.memberId, users: s.A.userId, leads: s.tB.leadId, contacts: s.tB.contactId,
    conversations: s.tB.conversationId, messages: s.tB.messageId, files: s.tB.fileId, channelConfigs: s.chB, boards: s.boardId,
    stages: s.stageId, departments: s.departmentId, conversationLabels: s.labelId, groupChats: s.groupChatId,
    scheduledMessages: s.scheduledA, aiFollowUps: s.followUpA, schedInterpretations: s.interpretationA, tasks: p.taskId,
    taskComments: p.commentId, handoffs: p.handoffId, activities: p.activityId, calendarEvents: p.eventId,
  } satisfies Record<string, Id<J> | string>;
  const caller = asMember(t, s.B2);
  const leaks: string[] = [];
  let answered = 0;
  for (const [path, load] of Object.entries(modules)) {
    const mod = path.replace(/^\.\//, "").replace(/\.[jt]s$/, "");
    if (mod.includes("/") || mod.includes(".")) continue;
    const source = (await load()) as Record<string, J>;
    for (const [name, fn] of Object.entries(source)) {
      if (typeof fn !== "function" || !fn.isPublic || !fn.isQuery) continue;
      const type = JSON.parse(fn.exportArgs());
      for (const optional of [false, true]) {
        const args = argsFor(type, pool, now, optional);
        if (!args) break;
        let answer: unknown;
        try {
          answer = await caller.query((api as J)[mod][name], args);
        } catch {
          continue; // Recusa (permissão, argumento): nada saiu.
        }
        answered++;
        const found = inspect(answer).leaks;
        if (found.length > 0) leaks.push(`${mod}.${name}: ${[...new Set(found)].join(", ")}`);
      }
    }
  }
  expect([...new Set(leaks)]).toEqual([]);
  // A varredura só prova algo se as queries respondem.
  expect(answered).toBeGreaterThan(150);
}, 180_000);
