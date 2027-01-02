/// <reference types="vite/client" />
/**
 * Ferramentas de tarefa do Copiloto: `createTask` (tarefa ou lembrete, guarda de duplicada), `updateTask`,
 * numeração de `listMyOpenTasks` e o aviso de tarefas no cartão de `deleteLead`. Inclui a regressão dos
 * payloads de `tasks.updateTask`/`internalUpdateTask`, que delegam ao mesmo núcleo (`lib/taskOps.ts`).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const NOW = Date.UTC(2027, 0, 5, 15, 0, 0); // 12:00 em America/Sao_Paulo
const MIN = 60_000;
const HOUR = 60 * MIN;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  for (const level of ["log", "warn", "error", "info"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

type T = TestConvex<typeof schema>;

async function seed(t: T) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-tarefas", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const userId = await ctx.db.insert("users", { email: "admin@example.test" });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const leadOf = (title: string) =>
      ctx.db.insert("leads", {
        organizationId, title, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm", tags: [],
        customFields: {}, conversationStatus: "new", lastActivityAt: now, createdAt: now, updatedAt: now,
      });
    const leadId = await leadOf("Bia");
    const otherLeadId = await leadOf("Caio");
    await ctx.db.insert("webhooks", {
      organizationId, name: "Tudo", url: "https://example.test/hook", events: ["*"], secret: "s", isActive: true, createdAt: now,
    });
    return { organizationId, userId, memberId, leadId, otherLeadId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const write = (t: T, s: Seed, name: string, args: Record<string, unknown>, extra: { turnStartedAt?: number; via?: "telegram_auto" } = {}): Promise<any> =>
  t.mutation(internal.copilot.internalRunCopilotWriteTool, {
    name, argsJson: JSON.stringify(args), organizationId: s.organizationId, memberId: s.memberId, ...extra,
  });
const list = async (t: T, s: Seed, turnStartedAt?: number): Promise<any[]> =>
  ((await t.query(internal.copilot.internalRunCopilotReadTool, {
    name: "listMyOpenTasks", argsJson: "{}", organizationId: s.organizationId, memberId: s.memberId,
    ...(turnStartedAt !== undefined ? { turnStartedAt } : {}),
  } as any)) as any).tasks;

const tasks = (t: T): Promise<Doc<"tasks">[]> => t.run((ctx) => ctx.db.query("tasks").collect());
const taskOf = async (t: T, id: Id<"tasks">) => (await t.run((ctx) => ctx.db.get(id)))!;
const jobs = (t: T) => t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
const jobsNamed = async (t: T, part: string) => (await jobs(t)).filter((j) => j.name.includes(part));
const hooks = async (t: T, event: string) =>
  (await jobsNamed(t, "internalEnqueueEvent")).map((j) => j.args[0] as any).filter((a) => a.event === event);
const audits = async (t: T, entityId: string) =>
  (await t.run((ctx) => ctx.db.query("auditLogs").collect())).filter((a) => a.entityId === entityId);
const dueNotices = async (t: T) =>
  (await t.run((ctx) => ctx.db.query("notifications").collect())).filter((n) => n.type === "task_due_soon");
const advance = async (t: T, ms: number) => {
  vi.advanceTimersByTime(ms);
  await t.finishInProgressScheduledFunctions();
};

const insertTask = (t: T, s: Seed, extra: Partial<Doc<"tasks">> & { title: string }) =>
  t.run((ctx) =>
    ctx.db.insert("tasks", {
      organizationId: s.organizationId, type: "task", status: "pending", priority: "medium", assignedTo: s.memberId,
      assigneeIds: [s.memberId], createdBy: s.memberId, searchText: extra.title, createdAt: Date.now(), updatedAt: Date.now(), ...extra,
    })
  );

describe("createTask", () => {
  test("lembrete em 30 min: tipo reminder, disparo agendado, um aviso no sino na hora", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const r = await write(t, s, "createTask", { title: "Testar o copiloto", reminder: true, dueInHours: 0.5, description: "abrir o chat" });
    expect(r).toEqual({ status: "criada", taskId: expect.any(String), type: "reminder", dueDate: "hoje 12:30" });

    const task = await taskOf(t, r.taskId);
    expect(task).toMatchObject({ type: "reminder", dueDate: NOW + 30 * MIN, assigneeIds: [s.memberId], description: "abrir o chat" });
    expect(task.searchText).toContain("abrir o chat");
    expect(await jobsNamed(t, "triggerReminder")).toHaveLength(1);
    const [audit] = await audits(t, r.taskId);
    expect(audit).toMatchObject({ action: "create", metadata: { title: "Testar o copiloto", type: "reminder", via: "copilot" } });
    const [hook] = await hooks(t, "task.created");
    expect(hook.payload).toMatchObject({
      taskId: r.taskId, title: "Testar o copiloto", type: "reminder", priority: "medium", dueDate: NOW + 30 * MIN,
      assignedTo: s.memberId, assigneeIds: [s.memberId],
    });

    await advance(t, 29 * MIN);
    expect(await dueNotices(t)).toHaveLength(0);
    await advance(t, 2 * MIN);
    expect(await dueNotices(t)).toHaveLength(1);
    expect((await taskOf(t, r.taskId)).reminderTriggered).toBe(true);
  });

  test("lembrete sem prazo não grava; tarefa comum não agenda nada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    expect((await write(t, s, "createTask", { title: "Sem hora", reminder: true })).status).toBe("revisar");
    expect(await tasks(t)).toEqual([]);

    const r = await write(t, s, "createTask", { title: "Comum", dueInHours: 1 });
    expect(r.type).toBe("task");
    expect(await jobsNamed(t, "triggerReminder")).toEqual([]);
    expect(await jobsNamed(t, "triggerPreDueReminder")).toEqual([]);
  });

  test("duplicada: mesmo título e lead há pouco não grava; as exceções gravam", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const first = await write(t, s, "createTask", { title: "Ligar  para a Bia" });
    const again = await write(t, s, "createTask", { title: " ligar para a bia " });
    expect(again).toMatchObject({ status: "ja_existe", taskId: first.taskId });
    expect(await tasks(t)).toHaveLength(1);

    expect((await write(t, s, "createTask", { title: "Ligar para a Bia", allowDuplicate: true })).status).toBe("criada");
    expect((await write(t, s, "createTask", { title: "Ligar para a Bia", leadId: s.leadId })).status).toBe("criada");
    expect((await write(t, s, "createTask", { title: "Ligar para a Bia", leadId: s.otherLeadId })).status).toBe("criada");
    expect((await write(t, s, "createTask", { title: "Ligar para a Bia", leadId: s.leadId })).status).toBe("ja_existe");

    const done = await write(t, s, "createTask", { title: "Enviar proposta" });
    await t.run((ctx) => ctx.db.patch(done.taskId as Id<"tasks">, { status: "completed" }));
    expect((await write(t, s, "createTask", { title: "Enviar proposta" })).status).toBe("criada");

    await write(t, s, "createTask", { title: "Revisar contrato" });
    vi.setSystemTime(NOW + 11 * MIN);
    expect((await write(t, s, "createTask", { title: "Revisar contrato" })).status).toBe("criada");
  });
});

describe("updateTask", () => {
  test("prazo novo num lembrete já disparado (e adiado) dispara de novo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { taskId } = await write(t, s, "createTask", { title: "Beber água", reminder: true, dueInHours: 0.25 });
    await advance(t, 16 * MIN);
    expect(await dueNotices(t)).toHaveLength(1);
    // Adiamento que terminaria DEPOIS do prazo novo: não pode calar o aviso.
    await t.run((ctx) => ctx.db.patch(taskId as Id<"tasks">, { snoozedUntil: Date.now() + 5 * HOUR }));

    const r = await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Beber água", dueInHours: 0.25 });
    expect(r).toEqual({
      status: "ok", message: "Tarefa atualizada.", taskNumber: 1, title: "Beber água", type: "reminder", priority: "medium",
      dueDate: "hoje 12:31", reminderMinutesBefore: null,
    });
    const task = await taskOf(t, taskId);
    expect(task.reminderTriggered).toBe(false);
    expect(task.snoozedUntil).toBeUndefined();

    await advance(t, 16 * MIN);
    expect(await dueNotices(t)).toHaveLength(2);
    expect((await taskOf(t, taskId)).reminderTriggered).toBe(true);

    const update = (await audits(t, taskId)).find((a) => a.action === "update")!;
    expect(update.metadata).toEqual({ title: "Beber água", via: "copilot" });
    expect((await hooks(t, "task.updated"))[0].payload.changes).toEqual({ dueDate: task.dueDate });
  });

  test("tarefa vira lembrete e agenda; volta a tarefa comum e não avisa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const taskId = await insertTask(t, s, { title: "Ligar" });
    expect((await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Ligar", reminder: true })).status).toBe("revisar");
    expect(await jobs(t)).toEqual([]);

    expect((await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Ligar", reminder: true, dueInHours: 1 })).type).toBe("reminder");
    expect(await jobsNamed(t, "triggerReminder")).toHaveLength(1);
    expect((await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Ligar", reminder: false })).type).toBe("task");
    await advance(t, 2 * HOUR);
    expect(await dueNotices(t)).toEqual([]);
    expect((await taskOf(t, taskId)).reminderTriggered).toBe(false);
  });

  test("lembrete antecipado agenda o aviso; título e descrição entram na busca", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const taskId = await insertTask(t, s, { title: "Reunião", dueDate: NOW + 2 * HOUR });
    const r = await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Reunião", reminderMinutesBefore: 30, title: "Reunião com Bia", description: "levar proposta", priority: "high" });
    expect(r).toMatchObject({ status: "ok", reminderMinutesBefore: 30, priority: "high" });
    expect((await taskOf(t, taskId)).searchText).toBe("Reunião com Bia levar proposta");
    expect(await jobsNamed(t, "triggerPreDueReminder")).toHaveLength(1);
    await advance(t, 91 * MIN);
    expect(await dueNotices(t)).toHaveLength(1);
    expect((await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Reunião com Bia", reminderMinutesBefore: 7 })).error).toMatch(/reminderMinutesBefore/);
  });

  test("texto com data passa pela conferência, sem cobrar o que já estava", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await insertTask(t, s, { title: "Ligar dia 31/12/2026" });
    expect((await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Ligar dia 31/12/2026", description: "Voltamos em 02/01/2026" })).avisosDeData).toHaveLength(1);
    expect((await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Ligar dia 31/12/2026", title: "Ligar cedo dia 31/12/2026" })).avisosDeData).toBeUndefined();
  });

  test("modo automático é recusado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const taskId = await insertTask(t, s, { title: "Ligar" });
    const r = await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Ligar", title: "x" }, { via: "telegram_auto" });
    expect(r.error).toMatch(/modo automático/);
    expect((await taskOf(t, taskId)).title).toBe("Ligar");
  });

  test("prazo novo no passado não rearma nem avisa; no futuro rearma", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const taskId = await insertTask(t, s, {
      title: "Lembrar", type: "reminder", dueDate: NOW - HOUR, reminderTriggered: true, reminderMinutesBefore: 10,
    });
    await t.mutation(internal.tasks.internalUpdateTask, { taskId, teamMemberId: s.memberId, dueDate: NOW - 2 * HOUR });
    expect(await taskOf(t, taskId)).toMatchObject({ dueDate: NOW - 2 * HOUR, reminderTriggered: true });
    expect(await jobsNamed(t, "triggerReminder")).toEqual([]);
    expect(await jobsNamed(t, "triggerPreDueReminder")).toEqual([]);

    await t.mutation(internal.tasks.internalUpdateTask, { taskId, teamMemberId: s.memberId, dueDate: NOW + HOUR });
    expect((await taskOf(t, taskId)).reminderTriggered).toBe(false);
    expect(await jobsNamed(t, "triggerReminder")).toHaveLength(1);
    expect(await jobsNamed(t, "triggerPreDueReminder")).toHaveLength(1);
  });
});

describe("número + título atual (complete, snooze e update)", () => {
  const CALLS = [
    ["completeTask", {}, (x: Doc<"tasks">) => x.status === "completed"],
    ["snoozeTask", { until: "1h" }, (x: Doc<"tasks">) => x.snoozedUntil !== undefined],
    ["updateTask", { priority: "urgent" }, (x: Doc<"tasks">) => x.priority === "urgent"],
  ] as const;

  async function two(t: T, s: Seed) {
    return {
      ana: await insertTask(t, s, { title: "Ligar para Ana", dueDate: NOW + HOUR }),
      bia: await insertTask(t, s, { title: "Ligar para Bia", dueDate: NOW + 2 * HOUR }),
    };
  }
  const changed = async (t: T, id: Id<"tasks">, did: (x: Doc<"tasks">) => boolean) => did(await taskOf(t, id));

  test.each(CALLS)("%s: número e título batem", async (name, extra, did) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { ana, bia } = await two(t, s);
    const r = await write(t, s, name, { taskNumber: 1, currentTitle: "  ligar   para ana ", ...extra });
    expect(r.status).toBe("ok");
    expect(r.message).not.toMatch(/pelo título/);
    expect(await changed(t, ana, did)).toBe(true);
    expect(await changed(t, bia, did)).toBe(false);
  });

  test.each(CALLS)("%s: número de um turno anterior, a lista reordenou: vale o título", async (name, extra, did) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { ana, bia } = await two(t, s);
    // A pessoa viu Ana = 1; outro turno jogou a Ana para depois da Bia.
    await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Ligar para Ana", dueInHours: 5 });
    vi.setSystemTime(NOW + MIN);
    const r = await write(t, s, name, { taskNumber: 1, currentTitle: "Ligar para Ana", ...extra }, { turnStartedAt: Date.now() });
    expect(r).toMatchObject({ status: "ok", taskNumber: 2, title: "Ligar para Ana" });
    expect(r.message).toMatch(/pelo título/);
    expect(await changed(t, ana, did)).toBe(true);
    expect(await changed(t, bia, did)).toBe(false);
  });

  test.each(CALLS)("%s: título que não existe ou repetido não grava e devolve a lista", async (name, extra, did) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { ana, bia } = await two(t, s);
    await insertTask(t, s, { title: "Ligar para Ana", dueDate: NOW + 3 * HOUR });
    for (const args of [
      { taskNumber: 2, currentTitle: "Ligar para Ana" },
      { taskNumber: 1, currentTitle: "Ligar para Caio" },
      { taskNumber: 9, currentTitle: "Ligar para Caio" },
      { taskNumber: 1 },
    ]) {
      const r = await write(t, s, name, { ...args, ...extra });
      expect(r.status).toBe("revisar");
      expect(r.tasks.map((x: any) => [x.number, x.title])).toEqual([[1, "Ligar para Ana"], [2, "Ligar para Bia"], [3, "Ligar para Ana"]]);
    }
    expect(await changed(t, ana, did)).toBe(false);
    expect(await changed(t, bia, did)).toBe(false);
    expect(await audits(t, ana)).toEqual([]);
    expect(await audits(t, bia)).toEqual([]);
  });

  test("o título também acha além das 20 mostradas, sem acento", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    for (let i = 0; i < 20; i++) await insertTask(t, s, { title: `T${i}`, dueDate: NOW + (i + 1) * HOUR });
    const far = await insertTask(t, s, { title: "Reunião anual" });
    const r = await write(t, s, "completeTask", { taskNumber: 1, currentTitle: "reuniao anual" });
    expect(r).toMatchObject({ status: "ok", title: "Reunião anual" });
    expect(r.taskNumber).toBeUndefined();
    expect((await taskOf(t, far)).status).toBe("completed");
  });
});

describe("listMyOpenTasks no meio do turno", () => {
  test("tarefa criada no turno entra por último; 1..N não mudam nem com prazo alterado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await insertTask(t, s, { title: "Um", dueDate: NOW + HOUR });
    await insertTask(t, s, { title: "Dois", dueDate: NOW + 2 * HOUR });
    await insertTask(t, s, { title: "Sem prazo" });
    vi.setSystemTime(NOW + MIN);
    const turnStartedAt = Date.now();
    vi.setSystemTime(NOW + 2 * MIN);

    const created = await write(t, s, "createTask", { title: "Nova", dueInHours: 0.1 }, { turnStartedAt });
    const rows = await list(t, s, turnStartedAt);
    expect(rows.map((r) => [r.number, r.title])).toEqual([[1, "Um"], [2, "Dois"], [3, "Sem prazo"], [4, "Nova"]]);
    expect(rows[3]).toMatchObject({ type: "task", reminderMinutesBefore: null, dueLabel: "hoje 12:08" });

    expect((await write(t, s, "updateTask", { taskNumber: 4, currentTitle: "Nova", title: "Nova editada" }, { turnStartedAt })).status).toBe("ok");
    expect((await taskOf(t, created.taskId)).title).toBe("Nova editada");
    // Mandar o #1 para depois do #2 não renumera o turno.
    await write(t, s, "updateTask", { taskNumber: 1, currentTitle: "Um", dueInHours: 10 }, { turnStartedAt });
    await write(t, s, "updateTask", { taskNumber: 3, currentTitle: "Sem prazo", dueInHours: 0.05 }, { turnStartedAt });
    expect((await list(t, s, turnStartedAt)).map((r) => r.title)).toEqual(["Um", "Dois", "Sem prazo", "Nova editada"]);
  });

  test("as criadas no turno ficam fora do teto de 20", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    for (let i = 0; i < 22; i++) await insertTask(t, s, { title: `T${i}`, dueDate: NOW + (i + 1) * HOUR });
    const turnStartedAt = Date.now() + 1;
    vi.setSystemTime(NOW + MIN);
    await write(t, s, "createTask", { title: "Nova" }, { turnStartedAt });
    const rows = await list(t, s, turnStartedAt);
    expect(rows).toHaveLength(21);
    expect(rows[20]).toMatchObject({ number: 21, title: "Nova" });
  });
});

describe("deleteLead: tarefas ligadas", () => {
  test("o cartão conta só as abertas do lead", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await insertTask(t, s, { title: "Aberta", leadId: s.leadId });
    await insertTask(t, s, { title: "Feita", leadId: s.leadId, status: "completed" });
    const base = 'Excluir permanentemente o lead "Bia" (esta ação não pode ser desfeita)';
    expect((await write(t, s, "deleteLead", { leadId: s.leadId })).preview).toBe(
      `${base} — 1 tarefa aberta ligada a ele continua existindo, sem o vínculo com o lead`
    );
    await insertTask(t, s, { title: "Outra", leadId: s.leadId });
    expect((await write(t, s, "deleteLead", { leadId: s.leadId })).preview).toBe(
      `${base} — 2 tarefas abertas ligadas a ele continuam existindo, sem o vínculo com o lead`
    );
  });
});

describe("regressão: app e REST pelo mesmo núcleo", () => {
  test("tasks.updateTask: um audit, um webhook, mesmo payload; conclusão por status", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const taskId = await insertTask(t, s, { title: "Antes", dueDate: NOW + HOUR });
    await t.withIdentity({ subject: `${s.userId}|s1` }).mutation(api.tasks.updateTask, {
      taskId, title: "Depois", status: "completed", leadId: s.leadId,
    });
    const [audit, ...rest] = await audits(t, taskId);
    expect(rest).toEqual([]);
    expect(audit).toMatchObject({ action: "update", severity: "low", metadata: { title: "Antes" } });
    expect(audit.changes!.before).toEqual({ title: "Antes", status: "pending" });
    expect(audit.changes!.after).toEqual({ title: "Depois", status: "completed", leadId: s.leadId, completedAt: NOW, searchText: "Depois" });
    const sent = await hooks(t, "task.updated");
    expect(sent).toHaveLength(1);
    expect(sent[0].payload).toEqual({ taskId, changes: audit.changes!.after });
    expect((await taskOf(t, taskId)).completedAt).toBe(NOW);
  });

  test("internalUpdateTask: payload igual, prazo novo rearma; sem mudança não grava", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const taskId = await insertTask(t, s, { title: "Lembrar", type: "reminder", dueDate: NOW - HOUR, reminderTriggered: true });
    await t.mutation(internal.tasks.internalUpdateTask, { taskId, teamMemberId: s.memberId, title: "Lembrar" });
    expect(await audits(t, taskId)).toEqual([]);
    await t.mutation(internal.tasks.internalUpdateTask, { taskId, teamMemberId: s.memberId, dueDate: NOW + HOUR });
    const [audit] = await audits(t, taskId);
    expect(audit).toMatchObject({ action: "update", metadata: { title: "Lembrar" } });
    expect(audit.changes).toEqual({ before: { dueDate: NOW - HOUR }, after: { dueDate: NOW + HOUR } });
    expect((await hooks(t, "task.updated"))[0].payload).toEqual({ taskId, changes: { dueDate: NOW + HOUR } });
    await advance(t, HOUR + MIN);
    expect(await dueNotices(t)).toHaveLength(1);
  });
});
