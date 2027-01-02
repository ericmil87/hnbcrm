/// <reference types="vite/client" />
/**
 * O que a REST (e o MCP, que a consome) entrega sobre uma pessoa da equipe embutida em outro registro: o cartão
 * de `lib/memberView.ts` (`apiMemberCard`), com `removed` e, só para chave com `team: view`, e-mail. A varredura do fim chama
 * TODA rota GET de `ROUTE_PERMISSIONS`: rota nova entra em `PARAMS` e, se devolver o cadastro, cai aqui.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { OPENAPI_SPEC } from "./openapiSpec";
import { ROUTE_PERMISSIONS } from "./router";
import { seedMatrix, type Seed, type T } from "./lib/memberScopeMatrix.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const EMAIL = "pessoa.exemplo@example.test";
const CAPABILITY = "capacidade-de-teste";
const TEAM_KEY = "hnb_test_member_fields_team";
const NO_TEAM_KEY = "hnb_test_member_fields_no_team";
const ALL_BUT_TEAM = {
  leads: "full", contacts: "full", inbox: "full", tasks: "full", reports: "full", team: "none", settings: "manage",
  auditLogs: "view", apiKeys: "manage", campaigns: "full", agenda: "manage", catalog: "manage",
} as const;
const CARD_KEYS = ["_id", "agentProfile", "name", "removed", "role", "status", "type"];
const KEYS = [
  ["sem team:view", NO_TEAM_KEY, CARD_KEYS],
  ["com team:view", TEAM_KEY, [...CARD_KEYS, "email"].sort()],
] as const;

type Row = Record<string, unknown>;
type Params = Record<string, string>;

type TestCtx = Parameters<Parameters<T["run"]>[0]>[0];
const day = () => new Date(Date.now()).toISOString().slice(0, 10);

let t: T;
let s: Seed;
let p: Awaited<ReturnType<typeof seedRecords>>;

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Campanha, publicação, exportação, importação, catálogo e agenda com recursos: só ids de pessoas, para a varredura. */
async function seedModules(ctx: TestCtx, now: number) {
  const { organizationId } = s;
  const A = s.A.memberId;
  const stamps = { createdAt: now, updatedAt: now };
  const campaignId = await ctx.db.insert("campaigns", {
    organizationId, name: "Campanha", status: "draft", channelConfigId: s.chB, provider: "bridge",
    content: { kind: "text", variants: [{ text: "Oi" }] }, audience: { source: "manual" },
    schedule: { timezone: "America/Sao_Paulo", windowStartHour: 9, windowEndHour: 20, days: [1, 2, 3, 4, 5] },
    pacing: { minDelaySec: 1, maxDelaySec: 3, batchSize: 0, batchPauseMin: 0, maxPerHour: 100, maxPerDay: 200 },
    safeMode: true, safety: { checkNumbersFirst: false },
    stats: { total: 1, pending: 1, queued: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0, optedOut: 0, consecutiveFailures: 0 },
    createdBy: A, ...stamps,
  } as never);
  const groupPostId = await ctx.db.insert("groupPosts", {
    organizationId, name: "Bom dia", status: "active", channelConfigId: s.chA, targets: [{ groupChatId: s.groupChatId }],
    schedule: { times: ["09:00"], days: [1, 2, 3, 4, 5], timezone: "America/Sao_Paulo" },
    content: { kind: "library", library: { items: [{ text: "bom dia" }], order: "sequential" } },
    stats: { sent: 0, skipped: 0, failed: 0 }, createdBy: A, ...stamps,
  });
  const exportJobId = await ctx.db.insert("exportJobs", {
    organizationId, requestedBy: A, entity: "leads", status: "completed", format: "csv", scope: "entity", progress: { processed: 0, total: 0 },
    expiresAt: now + 86_400_000, createdAt: now,
  } as never);
  const importJobId = await ctx.db.insert("importJobs", {
    organizationId, requestedBy: A, status: "completed", entity: "contacts", fileName: "contatos.csv", duplicateStrategy: "skip",
    progress: { processed: 0, total: 0, created: 0, updated: 0, skipped: 0, failed: 0 }, createdAt: now,
  } as never);
  const itemId = await ctx.db.insert("catalogItems", {
    organizationId, code: "X1", name: "Item", aliases: [], priceCents: 100, availability: "available", visible: true, imageUrls: [],
    tags: [], attributes: [], variants: [], sortName: "item", searchText: "item", scopeKey: "org", ownerMemberId: A, ...stamps,
  } as never);
  const weekly = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, startMin: 480, endMin: 1080 }));
  const resourceId = await ctx.db.insert("schedResources", {
    organizationId, kind: "person", name: "AgenteA", capacity: 1, weekly, tags: [], sortOrder: 0, active: true, teamMemberId: A, ...stamps,
  } as never);
  const serviceId = await ctx.db.insert("schedServices", {
    organizationId, name: "Corte", durationMin: 60, bufferBeforeMin: 0, bufferAfterMin: 0,
    requirements: [{ role: "Profissional", kind: "person", resourceIds: [resourceId] }], sortOrder: 0, active: true, ...stamps,
  } as never);
  const appointmentId = await ctx.db.insert("schedAppointments", {
    organizationId, serviceId, serviceName: "Corte", kind: "normal", startTime: now, endTime: now + 3_600_000, blockStart: now,
    blockEnd: now + 3_600_000, localDate: day(), status: "scheduled", origin: "staff", createdBy: A,
    contactId: s.tB.contactId, leadId: s.tB.leadId, conversationId: s.tB.conversationId, contactName: "Cliente",
    resources: [{ resourceId, role: "Profissional", name: "AgenteA", allocated: true }], statusChangedAt: now, ...stamps,
  } as never);
  const runId = await ctx.db.insert("schedClosureRuns", {
    organizationId, kind: "resource_closed", resourceId, fromLocalDate: day(), toLocalDate: day(), status: "done", total: 0,
    totalIsPartial: false, processed: 0, reallocated: 0, conflicts: 0, failed: 0, createdBy: A, ...stamps,
  } as never);
  return { campaignId, groupPostId, exportJobId, importJobId, itemId, serviceId, appointmentId, runId };
}

/** Um registro de cada tipo, todos com a mesma pessoa (A), e as duas chaves do admin: uma sem `team`. */
async function seedRecords() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const { organizationId } = s;
    const { leadId, contactId, conversationId, fileId } = s.tB;
    const A = s.A.memberId;
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, { settings: { ...org.settings, modules: { ...org.settings.modules, catalog: true } } });
    await ctx.db.insert("eventFeedSettings", { organizationId, enabled: true, updatedAt: now } as never);
    await ctx.db.patch(A, {
      email: EMAIL, capabilities: [CAPABILITY], permissions: ALL_BUT_TEAM, mustChangePassword: true,
      invitedBy: s.admin.memberId, uiTheme: "dark", uiLocale: "en",
      agentProfile: { kind: "attendant", mode: "suggest" },
    });
    for (const [key, permissions] of [[TEAM_KEY, undefined], [NO_TEAM_KEY, ALL_BUT_TEAM]] as const) {
      await ctx.db.insert("apiKeys", {
        organizationId, teamMemberId: s.admin.memberId, name: key, keyHash: await sha256Hex(key), isActive: true,
        createdAt: now, ...(permissions ? { permissions } : {}),
      });
    }
    await ctx.db.patch(leadId, { assignedTo: A });
    await ctx.db.patch(conversationId, { assignedTo: A });
    await ctx.db.insert("messages", {
      organizationId, conversationId, leadId, direction: "outbound", senderType: "human", senderId: A,
      content: "Oi", contentType: "text", isInternal: false, createdAt: now,
    } as never);
    await ctx.db.insert("messages", {
      organizationId, conversationId: s.groupConversationId, direction: "outbound", senderType: "human", senderId: A,
      content: "Oi, sala", contentType: "text", isInternal: false, createdAt: now,
    } as never);
    await ctx.db.patch(s.taskA, { searchText: "Retornar" }); // O buscador do convex-test não aceita o campo ausente.
    const taskId = await ctx.db.insert("tasks", {
      organizationId, title: "Ligar", searchText: "Ligar", type: "task", status: "pending", priority: "medium", leadId, contactId,
      createdBy: A, assignedTo: A, assigneeIds: [A, s.admin.memberId], dueDate: now - 3_600_000, createdAt: now, updatedAt: now,
    } as never);
    await ctx.db.insert("taskComments", {
      organizationId, taskId, authorId: A, authorType: "human", content: "Feito", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("handoffs", {
      organizationId, leadId, conversationId, fromMemberId: A, toMemberId: A, acceptedBy: A,
      reason: "Preço", suggestedActions: [], status: "pending", createdAt: now,
    });
    await ctx.db.insert("activities", {
      organizationId, leadId, type: "note", actorId: A, actorType: "human", content: "Nota", createdAt: now,
    });
    const eventId = await ctx.db.insert("calendarEvents", {
      organizationId, title: "Visita", eventType: "meeting", startTime: now + 3_600_000, endTime: now + 7_200_000, allDay: false,
      status: "scheduled", leadId, contactId, createdBy: A, assignedTo: A, attendees: [A], createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("auditLogs", {
      organizationId, entityType: "lead", entityId: leadId, action: "update", actorId: A, actorType: "human",
      description: "Atualizou", severity: "low", createdAt: now,
    } as never);
    return { leadId, contactId, conversationId, fileId, taskId, eventId, ...(await seedModules(ctx, now)) };
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("REPORTS_V2", "on");
  vi.stubEnv("METRICS_ROLLUP", "on");
  t = convexTest(schema, modules);
  s = await seedMatrix(t, { moduleOn: false });
  p = await seedRecords();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function get(key: string, path: string, params: Params = {}) {
  const query = new URLSearchParams(params).toString();
  const res = await t.fetch(`${path}${query ? `?${query}` : ""}`, { method: "GET", headers: { "X-API-Key": key } });
  return { status: res.status, text: await res.text() };
}

/** Toda pessoa (objeto com `_id` de membro) numa resposta, e o que ela traz além do permitido. */
function inspect(value: unknown, memberIds: Set<string>, allowed: readonly string[], out = { people: [] as Row[], leaks: [] as string[] }) {
  if (typeof value === "string") {
    if (value === CAPABILITY || value === s.A.userId) out.leaks.push(value);
    if (value.includes(EMAIL) && !allowed.includes("email")) out.leaks.push(value);
  } else if (Array.isArray(value)) {
    for (const item of value) inspect(item, memberIds, allowed, out);
  } else if (value && typeof value === "object") {
    const row = value as Row;
    if (typeof row._id === "string" && memberIds.has(row._id)) {
      out.people.push(row);
      out.leaks.push(...Object.keys(row).filter((k) => !allowed.includes(k)));
      if (row.agentProfile) out.leaks.push(...Object.keys(row.agentProfile).filter((k) => k !== "kind").map((k) => `agentProfile.${k}`));
    }
    for (const item of Object.values(row)) inspect(item, memberIds, allowed, out);
  }
  return out;
}

const memberIdsOf = async () =>
  new Set<string>(await t.run(async (ctx) => (await ctx.db.query("teamMembers").collect()).map((m) => m._id)));

/** Rotas que embutem pessoas: caminho, parâmetros e quantas vezes a pessoa A aparece (pelo menos). */
const EMBEDDING: [name: string, path: string, params: () => Params, people: number][] = [
  ["lista de leads", "/api/v1/leads", () => ({}), 1],
  ["leads da etapa", "/api/v1/leads", () => ({ stageId: s.stageId }), 1],
  ["leads do contato", "/api/v1/leads", () => ({ contactId: p.contactId }), 1],
  ["lead", "/api/v1/leads/get", () => ({ id: p.leadId }), 1],
  ["conversas", "/api/v1/conversations", () => ({}), 1],
  ["fila de conversas", "/api/v1/conversations", () => ({ order: "lastMessage" }), 1],
  ["mensagens", "/api/v1/conversations/messages", () => ({ conversationId: p.conversationId }), 1],
  ["repasses", "/api/v1/handoffs", () => ({}), 3],
  ["repasses do lead", "/api/v1/handoffs", () => ({ leadId: p.leadId }), 3],
  ["repasses pendentes", "/api/v1/handoffs/pending", () => ({}), 3],
  ["tarefas", "/api/v1/tasks", () => ({}), 1],
  ["tarefas do responsável", "/api/v1/tasks", () => ({ assignedTo: s.A.memberId }), 1],
  ["tarefa", "/api/v1/tasks/get", () => ({ id: p.taskId }), 2],
  ["tarefas atrasadas", "/api/v1/tasks/overdue", () => ({}), 1],
  ["busca de tarefas", "/api/v1/tasks/search", () => ({ q: "Ligar" }), 1],
  ["comentários", "/api/v1/tasks/comments", () => ({ taskId: p.taskId }), 1],
];

describe.each(KEYS)("chave %s", (_label, key, allowed) => {
  test.each(EMBEDDING)("%s: a pessoa vem em cartão", async (_name, path, params, people) => {
    const res = await get(key, path, params());
    expect(res.status, res.text).toBe(200);
    const found = inspect(JSON.parse(res.text), new Set([s.A.memberId]), allowed);
    expect(found.leaks).toEqual([]);
    expect(found.people.length).toBeGreaterThanOrEqual(people);
    for (const person of found.people) {
      expect(Object.keys(person).sort()).toEqual(allowed);
      expect(person).toMatchObject({
        _id: s.A.memberId, name: "AgenteA", type: "human", role: "agent", status: "active", removed: false, agentProfile: { kind: "attendant" },
      });
      expect(person.email).toBe(allowed.includes("email") ? EMAIL : undefined);
    }
  });
});

test.each([
  ["removedAt", { removedAt: 1 }],
  ["inactive legado", { status: "inactive" as const }],
])("quem saiu da equipe (%s) vem com removed, igual a GET /team-members", async (_label, patch) => {
  await t.run((ctx) => ctx.db.patch(s.A.memberId, patch));
  for (const key of [NO_TEAM_KEY, TEAM_KEY]) {
    const { lead } = JSON.parse((await get(key, "/api/v1/leads/get", { id: p.leadId })).text);
    const { members } = JSON.parse((await get(key, "/api/v1/team-members")).text);
    expect(lead.assignee.removed).toBe(true);
    expect((members as Row[]).find((m) => m._id === s.A.memberId)?.removed).toBe(true);
    expect(lead.assignee).not.toHaveProperty("removedAt");
  }
});

test("a spec documenta cada pessoa embutida como MemberCard, com os campos do cartão", async () => {
  const { schemas } = JSON.parse(OPENAPI_SPEC).components;
  expect(Object.keys(schemas.MemberCard.properties).sort()).toEqual([...CARD_KEYS, "email"].sort());
  const where = { Lead: ["assignee"], Conversation: ["assignee"], Message: ["sender"], Handoff: ["fromMember", "toMember", "acceptedBy"], Task: ["assignee", "creator"], TaskComment: ["author"] };
  for (const [schemaName, fields] of Object.entries(where)) {
    for (const field of fields) {
      expect(schemas[schemaName].properties[field]?.oneOf, `${schemaName}.${field}`).toEqual([
        { $ref: "#/components/schemas/MemberCard" }, { type: "null" },
      ]);
    }
  }
});

test("GET /team-members mantém o contrato: cadastro com team:view, o básico sem", async () => {
  const row = async (key: string) =>
    (JSON.parse((await get(key, "/api/v1/team-members")).text).members as Row[]).find((m) => m._id === s.A.memberId)!;
  expect(await row(TEAM_KEY)).toMatchObject({ email: EMAIL, permissions: ALL_BUT_TEAM, capabilities: [CAPABILITY] });
  expect(Object.keys(await row(NO_TEAM_KEY)).sort()).toEqual(["_id", "name", "removed", "role", "status", "type"]);
});

/** Parâmetros das rotas GET que exigem algum; as demais respondem sem nada. */
const PARAMS: Record<string, () => Params> = {
  "/api/v1/leads/get": () => ({ id: p.leadId }),
  "/api/v1/contacts/get": () => ({ id: p.contactId }),
  "/api/v1/contacts/gaps": () => ({ id: p.contactId }),
  "/api/v1/contacts/search": () => ({ q: "Contato" }),
  "/api/v1/contacts/lookup": () => ({ phone: "5511988880002" }),
  "/api/v1/conversations/messages": () => ({ conversationId: p.conversationId }),
  "/api/v1/conversations/ai-state": () => ({ conversationId: p.conversationId }),
  "/api/v1/files/url": () => ({ fileId: p.fileId }),
  "/api/v1/activities": () => ({ leadId: p.leadId }),
  "/api/v1/tasks/get": () => ({ id: p.taskId }),
  "/api/v1/tasks/search": () => ({ q: "Ligar" }),
  "/api/v1/tasks/comments": () => ({ taskId: p.taskId }),
  "/api/v1/calendar/events": () => ({ startDate: String(Date.now() - 86_400_000), endDate: String(Date.now() + 86_400_000) }),
  "/api/v1/calendar/events/get": () => ({ id: p.eventId }),
  "/api/v1/scheduling/appointments": () => ({ from: day() }),
  "/api/v1/scheduling/appointments/get": () => ({ id: p.appointmentId }),
  "/api/v1/scheduling/slots": () => ({ serviceId: p.serviceId, from: day() }),
  "/api/v1/scheduling/closures/get": () => ({ runId: p.runId }),
  "/api/v1/exports/get": () => ({ id: p.exportJobId }),
  "/api/v1/imports/get": () => ({ id: p.importJobId }),
  "/api/v1/catalog/items/get": () => ({ id: p.itemId }),
  "/api/v1/campaigns/get": () => ({ campaignId: p.campaignId }),
  "/api/v1/campaigns/report": () => ({ campaignId: p.campaignId }),
  "/api/v1/campaigns/recipients": () => ({ campaignId: p.campaignId }),
  "/api/v1/campaigns/safe-defaults": () => ({ channelConfigId: s.chB }),
  "/api/v1/whatsapp/templates": () => ({ channelConfigId: s.chB }),
  "/api/v1/group-posts/get": () => ({ groupPostId: p.groupPostId }),
  "/api/v1/groups/get": () => ({ groupChatId: s.groupChatId }),
  "/api/v1/groups/messages": () => ({ groupChatId: s.groupChatId }),
};
/** Rotas que não respondem 200 aqui, com o motivo. */
const NOT_ANSWERED: Record<string, string> = {
  "/api/v1/exports/download": "arquivo pronto; as colunas são lista fechada em lib/exportColumns.ts",
  "/api/v1/imports/failed-rows": "linhas do arquivo que o próprio cliente enviou",
  "/api/v1/whatsapp/tier": "consulta a Meta; devolve só o limite do número",
};

test.each(KEYS)("varredura das rotas GET, chave %s: ninguém sai com o cadastro", async (_label, key, allowed) => {
  const memberIds = await memberIdsOf();
  const leaks: string[] = [];
  const unanswered: string[] = [];
  let answered = 0;
  for (const route of Object.keys(ROUTE_PERMISSIONS)) {
    if (!route.startsWith("GET ")) continue;
    const path = route.slice(4);
    if (path === "/api/v1/team-members") continue; // Contrato próprio (teste acima).
    const res = await get(key, path, PARAMS[path]?.() ?? {});
    if (res.status !== 200) {
      unanswered.push(`${path} (${res.status}: ${res.text.slice(0, 120)})`);
      continue;
    }
    answered++;
    let body: unknown = res.text;
    try {
      body = JSON.parse(res.text);
    } catch {
      // CSV ou texto: conferido como texto.
    }
    const found = inspect(body, memberIds, allowed).leaks;
    if (found.length > 0) leaks.push(`${path}: ${[...new Set(found)].join(", ")}`);
  }
  expect(leaks).toEqual([]);
  // Rota que não respondeu não foi conferida: ganhe parâmetros em `PARAMS` ou um motivo em `NOT_ANSWERED`.
  expect(unanswered.filter((u) => !(u.split(" ")[0] in NOT_ANSWERED))).toEqual([]);
  expect(answered).toBeGreaterThan(40);
}, 180_000);
