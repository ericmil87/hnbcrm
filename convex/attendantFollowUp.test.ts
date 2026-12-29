/// <reference types="vite/client" />
/**
 * Follow-up que o próprio Atendente IA executa (v0.60).
 *
 * O que estes testes protegem, na ordem em que a revisão adversarial achou os
 * furos:
 *  - a tool v2 agenda de verdade (tarefa + `aiFollowUps` + `runAt`) e devolve a
 *    HORA EFETIVA, empurrando para a próxima abertura da janela;
 *  - o `fire` tem cadeia de guardas completa e é IDEMPOTENTE (duplo armamento
 *    não manda duas mensagens);
 *  - nenhuma saída da fila deixa a tarefa órfã em `queued` — ou ela volta a
 *    `scheduled` ou vira `needs_human` com aviso no sino;
 *  - no turno de follow-up, "não mandar nada" é SUCESSO: texto puro não vira
 *    mensagem, a recuperação não força resposta e não há 4 retries;
 *  - o turno REATIVO sempre vence o proativo (os dois coalescings);
 *  - o vínculo do rascunho sobrevive ao coaching, e aceite conclui a tarefa;
 *  - Meta fora da janela de 24h degrada para RASCUNHO em vez de falhar.
 *
 * Padrão de execução: as mutations rodam sob FAKE timers e o `fire` é chamado
 * explicitamente — nada de `finishAllScheduledFunctions`, que entraria em laço
 * com um job que se re-arma no futuro.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { DEFAULT_LOST_REASONS } from "./lib/lostReasons";
import { FOLLOW_UP_REASON_CODES, describeFollowUpReason, resolveFollowUpOutcome } from "./lib/followUpOps";
import { describeAttendantAction, SIM_FOLLOW_UP_TEAM_ACTION } from "./attendant";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
  // Segunda-feira, 21/09/2026, 12:00 em São Paulo (15:00 UTC) — dentro de
  // qualquer janela 8–20h, para o caso feliz não depender do relógio da CI.
  vi.setSystemTime(new Date("2026-09-21T15:00:00.000Z"));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function setup() {
  return convexTest(schema, modules);
}

type FollowUpConfig = {
  mode: "off" | "draft" | "send";
  maxChain?: number;
  quietStartHour?: number;
  quietEndHour?: number;
  dailyCap?: number;
  eventDateField?: string;
};

async function seedFollowUpOrg(
  t: TestConvex<typeof schema>,
  opts?: {
    mode?: "suggest" | "autopilot";
    followUps?: FollowUpConfig;
    provider?: "meta" | "bridge";
    schedule?: { timezone: string; startHour: number; endHour: number; days?: number[] };
    leadOwner?: "ai" | "human";
  }
) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const adminUserId = await ctx.db.insert("users", {});
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Follow-up",
      slug: "org-follow-up",
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 },
      },
      createdAt: now,
      updatedAt: now,
    });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId,
      userId: adminUserId,
      name: "Admin",
      role: "admin",
      type: "human",
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: {
        ...org.settings,
        aiConfig: {
          ...org.settings.aiConfig!,
          lgpdAck: { acceptedAt: now, acceptedBy: adminId },
          ...(opts?.provider === "bridge"
            ? { bridgeAiAck: { acceptedAt: now, acceptedBy: adminId } }
            : {}),
        },
      },
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId,
      name: "Ana (IA)",
      role: "ai",
      type: "ai",
      status: "active",
      agentProfile: {
        kind: "attendant",
        mode: opts?.mode ?? "suggest",
        ...(opts?.schedule ? { schedule: opts.schedule } : {}),
        ...(opts?.followUps ? { followUps: opts.followUps } : {}),
      },
      createdAt: now,
      updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId,
      channel: "whatsapp",
      provider: opts?.provider ?? "meta",
      displayName: "Número principal",
      ...(opts?.provider === "bridge"
        ? {
            bridgeBaseUrl: "https://wuzapi.example.com",
            bridgeInstanceId: "inst-1",
            bridgeSessionState: "connected" as const,
          }
        : { phoneNumberId: "555000111" }),
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId,
      name: "Vendas",
      color: "#6366f1",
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
    const contactId = await ctx.db.insert("contacts", {
      organizationId,
      firstName: "Marina",
      phone: "5511988887777",
      tags: [],
      createdAt: now,
      updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId,
      title: "Marina — Vivência Maré Nova",
      contactId,
      boardId,
      stageId,
      assignedTo: opts?.leadOwner === "human" ? adminId : agentId,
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
    const conversationId = await ctx.db.insert("conversations", {
      organizationId,
      leadId,
      channel: "whatsapp",
      channelConfigId: configId,
      status: "active",
      lastInboundAt: now,
      messageCount: 1,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("messages", {
      organizationId,
      conversationId,
      leadId,
      direction: "inbound",
      senderType: "contact",
      content: "já já faço o teu pix",
      contentType: "text",
      isInternal: false,
      createdAt: now,
    });
    return {
      organizationId,
      adminUserId,
      adminId,
      agentId,
      configId,
      boardId,
      stageId,
      contactId,
      leadId,
      conversationId,
    };
  });
}

type Seed = Awaited<ReturnType<typeof seedFollowUpOrg>>;

const asUser = (t: TestConvex<typeof schema>, userId: Id<"users">) =>
  t.withIdentity({ subject: `${userId}|s1` });

/** Chama a tool do atendente como o runtime chamaria (mesmo executor gated). */
async function scheduleFollowUp(
  t: TestConvex<typeof schema>,
  seed: Seed,
  args: Record<string, unknown>
): Promise<Record<string, unknown>> {
  return await t.mutation(internal.attendant.internalExecuteAttendantTool, {
    name: "scheduleFollowUp",
    argsJson: JSON.stringify(args),
    organizationId: seed.organizationId,
    agentMemberId: seed.agentId,
    conversationId: seed.conversationId,
    leadId: seed.leadId,
  });
}

async function followUpsOf(t: TestConvex<typeof schema>): Promise<Doc<"aiFollowUps">[]> {
  return await t.run(async (ctx) => ctx.db.query("aiFollowUps").collect());
}

async function onlyFollowUp(t: TestConvex<typeof schema>): Promise<Doc<"aiFollowUps">> {
  const rows = await followUpsOf(t);
  expect(rows).toHaveLength(1);
  return rows[0];
}

async function tasksOf(t: TestConvex<typeof schema>): Promise<Doc<"tasks">[]> {
  return await t.run(async (ctx) => ctx.db.query("tasks").collect());
}

async function queueItems(t: TestConvex<typeof schema>): Promise<Doc<"aiReplyQueue">[]> {
  return await t.run(async (ctx) => ctx.db.query("aiReplyQueue").collect());
}

async function notificationsOf(t: TestConvex<typeof schema>): Promise<Doc<"notifications">[]> {
  return await t.run(async (ctx) => ctx.db.query("notifications").collect());
}

async function scheduledNamed(t: TestConvex<typeof schema>, needle: string) {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (f) => f.name.includes(needle) && f.state.kind === "pending"
    )
  );
}

/**
 * Avança o relógio para o instante em que o job de fato acordaria.
 *
 * O jitter de até 10 min é ALEATÓRIO e `nextFireAt` é o que o guard de disparo
 * antecipado compara — cravar `dueAt` faria o teste falhar em ~90% das
 * execuções, e por motivo certo (o job teria acordado cedo demais).
 */
async function advanceToFireTime(t: TestConvex<typeof schema>, followUp: Doc<"aiFollowUps">) {
  const fresh = await t.run(async (ctx) => ctx.db.get(followUp._id));
  vi.setSystemTime(fresh?.nextFireAt ?? followUp.dueAt);
}

/** Cria o follow-up padrão dos testes: amanhã às 9h locais. */
async function armDefault(
  t: TestConvex<typeof schema>,
  seed: Seed,
  args?: Record<string, unknown>
) {
  const result = await scheduleFollowUp(t, seed, {
    title: "Cobrar comprovante",
    dueAtLocal: "2026-09-22T09:00",
    note: "conferir se o comprovante chegou",
    ...args,
  });
  return result;
}

// ── Mock de LLM ──
// Cada resposta da sequência é consumida por uma chamada de `chat/completions`.

type StubResponse =
  | { kind: "text"; content: string }
  | { kind: "tool"; name: string; args: Record<string, unknown>; truncated?: boolean; hitCap?: number }
  /** Várias tool calls na MESMA rodada (ex.: replyToCustomer + requestHandoff). */
  | { kind: "tools"; calls: Array<{ name: string; args: Record<string, unknown> }> }
  | { kind: "empty" };

function stubLlmSequence(responses: StubResponse[]) {
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
  let call = 0;
  const fetchMock = vi.fn(async () => {
    const response = responses[Math.min(call, responses.length - 1)];
    call += 1;
    const message =
      response.kind === "tool"
        ? {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: `call_${call}`,
                type: "function",
                function: { name: response.name, arguments: JSON.stringify(response.args) },
              },
            ],
          }
        : response.kind === "tools"
          ? {
              role: "assistant",
              content: null,
              tool_calls: response.calls.map((c, i) => ({
                id: `call_${call}_${i}`,
                type: "function",
                function: { name: c.name, arguments: JSON.stringify(c.args) },
              })),
            }
          : { role: "assistant", content: response.kind === "text" ? response.content : "" };
    return new Response(
      JSON.stringify({
        choices: [
          {
            message,
            finish_reason:
              response.kind === "tool"
                ? response.truncated ? "length" : "tool_calls"
                : response.kind === "tools" ? "tool_calls" : "stop",
          },
        ],
        usage: {
          prompt_tokens: 50,
          completion_tokens: response.kind === "tool" && response.hitCap ? response.hitCap : 10,
        },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function userMessageOf(fetchMock: ReturnType<typeof vi.fn>, call = 0): string {
  const init = fetchMock.mock.calls[call]?.[1] as { body?: string } | undefined;
  const body = JSON.parse(init?.body ?? "{}");
  return body.messages?.[1]?.content ?? "";
}

/** Nomes das tools oferecidas ao modelo numa chamada. */
function toolNamesOf(fetchMock: ReturnType<typeof vi.fn>, call = 0): string[] {
  const init = fetchMock.mock.calls[call]?.[1] as { body?: string } | undefined;
  const body = JSON.parse(init?.body ?? "{}");
  return (body.tools ?? []).map((tool: { function: { name: string } }) => tool.function.name);
}

function systemPromptOf(fetchMock: ReturnType<typeof vi.fn>, call = 0): string {
  const init = fetchMock.mock.calls[call]?.[1] as { body?: string } | undefined;
  const body = JSON.parse(init?.body ?? "{}");
  return body.messages?.[0]?.content ?? "";
}

/**
 * Roda o turno enfileirado pelo `fire`.
 *
 * Fica sob FAKE timers de propósito: o relógio destes testes é 21/09/2026 (para
 * a janela de silêncio não depender da hora da CI), e voltar para o relógio real
 * jogaria o `nextAttemptAt` do item para o futuro — o claim adiaria e nenhuma
 * inferência aconteceria. O mock de fetch resolve na hora, então nada espera
 * timer de verdade.
 */
async function runQueuedTurn(t: TestConvex<typeof schema>, responses: StubResponse[]) {
  const items = await queueItems(t);
  const item = items.find((i) => i.origin === "follow_up" && i.status === "pending");
  expect(item, "o fire precisa ter enfileirado um item follow_up").toBeTruthy();
  const fetchMock = stubLlmSequence(responses);
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item!._id });
  return { fetchMock, itemId: item!._id };
}

// ═══════════════════════════════════════════════════════════════════════════
describe("tool scheduleFollowUp v2", () => {
  test("cria tarefa + follow-up armado e devolve a hora efetiva em texto", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t);

    const result = await armDefault(t, seed);

    expect(result.status).toBe("agendado");
    expect(result.executor).toBe("ai");
    // "ter 22/09 09:00" — é ESTA hora que a IA repete ao cliente.
    expect(result.quando).toBe("ter 22/09 09:00");

    const followUp = await onlyFollowUp(t);
    expect(followUp).toMatchObject({
      status: "scheduled",
      chainIndex: 0,
      deferrals: 0,
      agentMemberId: seed.agentId,
      conversationId: seed.conversationId,
      note: "conferir se o comprovante chegou",
    });

    const tasks = await tasksOf(t);
    expect(tasks).toHaveLength(1);
    // A tarefa é a VITRINE: mesmo prazo, responsável = o atendente.
    expect(tasks[0].dueDate).toBe(followUp.dueAt);
    expect(tasks[0].assignedTo).toBe(seed.agentId);
    expect(tasks[0].searchText).toContain("Cobrar comprovante");

    // A v1 não gravava nada; agora há audit + webhook task.created.
    const audits = await t.run(async (ctx) => ctx.db.query("auditLogs").collect());
    expect(audits.some((a) => a.entityType === "task" && a.action === "create")).toBe(true);
    expect(await scheduledNamed(t, "attendantFollowUp")).toHaveLength(1);
  });

  test("fora da janela de silêncio: empurra para a próxima abertura e AVISA", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t);

    // 3h da manhã: a janela default é 8–20h.
    const result = await armDefault(t, seed, { dueAtLocal: "2026-09-22T03:00" });

    expect(result.quando).toBe("ter 22/09 08:00");
    expect(String(result.aviso)).toContain("fora do horário de atendimento");
  });

  test("janela de silêncio vale mesmo com atendente 24h (interseção)", async () => {
    const t = setup();
    // O caso real: o atendente do Eric roda 0–24h. Sem a interseção, o
    // follow-up sairia às 3h da manhã.
    const seed = await seedFollowUpOrg(t, {
      schedule: { timezone: "America/Sao_Paulo", startHour: 0, endHour: 24 },
    });

    const result = await armDefault(t, seed, { dueAtLocal: "2026-09-22T03:00" });
    expect(result.quando).toBe("ter 22/09 08:00");
  });

  test("Meta: prazo além da janela de 24h avisa que vai virar rascunho", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t);
    const result = await armDefault(t, seed, { dueAtLocal: "2026-09-24T09:00" });
    expect(String(result.aviso)).toContain("janela de 24h");
  });

  test("dedupe por propósito: o mesmo título atualiza em vez de duplicar", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t);
    await armDefault(t, seed);
    const again = await armDefault(t, seed, { dueAtLocal: "2026-09-23T10:00" });

    expect(again.status).toBe("atualizado");
    const followUp = await onlyFollowUp(t);
    expect(await tasksOf(t)).toHaveLength(1);
    const task = (await tasksOf(t))[0];
    expect(task.dueDate).toBe(followUp.dueAt);
  });

  test("teto de 3 pendentes por conversa", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t);
    for (const title of ["Um", "Dois", "Três"]) {
      await armDefault(t, seed, { title });
    }
    const quarto = await armDefault(t, seed, { title: "Quatro" });
    expect(String(quarto.error)).toContain("3 follow-ups pendentes");
    expect(await followUpsOf(t)).toHaveLength(3);
  });

  test('executor "team" cria tarefa comum, sem execução automática', async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { leadOwner: "human" });
    const result = await armDefault(t, seed, { executor: "team" });

    expect(result.status).toBe("tarefa_criada");
    expect(result.executor).toBe("team");
    expect(await followUpsOf(t)).toHaveLength(0);
    // Vai para o dono HUMANO do lead — nunca para o membro IA (tarefa zumbi).
    expect((await tasksOf(t))[0].assignedTo).toBe(seed.adminId);
  });

  test('executor "team" avisa o dono humano com task_assigned (nunca a IA)', async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { leadOwner: "human" });
    await armDefault(t, seed, { executor: "team" });
    const rows = (await notificationsOf(t)).filter((n) => n.type === "task_assigned");
    expect(rows).toHaveLength(1);
    expect(rows[0].memberId).toBe(seed.adminId);
    expect(rows[0].taskId).toBe((await tasksOf(t))[0]._id);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  test('quem aprovou o card é o responsável: sem task_assigned; mode "off": sem aviso novo', async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { leadOwner: "human" });
    await t.run(async (ctx) => {
      const { executeAttendantToolCore } = await import("./attendant");
      await executeAttendantToolCore(ctx, {
        name: "scheduleFollowUp",
        argsJson: JSON.stringify({ title: "X", dueAtLocal: "2026-09-22T09:00", executor: "team" }),
        organizationId: seed.organizationId,
        agentMemberId: seed.agentId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        approvedBy: seed.adminId,
      });
    });
    expect((await tasksOf(t))).toHaveLength(1);
    expect((await notificationsOf(t)).filter((n) => n.type === "task_assigned")).toHaveLength(0);

    const t2 = setup();
    const seed2 = await seedFollowUpOrg(t2, { leadOwner: "human", followUps: { mode: "off" } });
    await armDefault(t2, seed2);
    expect(await tasksOf(t2)).toHaveLength(1);
    expect((await notificationsOf(t2)).filter((n) => n.type === "task_assigned")).toHaveLength(0);
  });

  test('executor "team" sem dono humano não gera task_assigned', async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t);
    await armDefault(t, seed, { executor: "team" });
    expect((await notificationsOf(t)).filter((n) => n.type === "task_assigned")).toHaveLength(0);
  });

  test('mode "off": comportamento da v1 (tarefa comum), sem aiFollowUps', async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "off" } });
    const result = await armDefault(t, seed);

    expect(result.status).toBe("tarefa_criada");
    expect(await followUpsOf(t)).toHaveLength(0);
    expect(await tasksOf(t)).toHaveLength(1);
  });

  test("prazo no passado e além de 30 dias são recusados", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t);
    const passado = await armDefault(t, seed, { dueAtLocal: "2026-09-20T09:00" });
    expect(String(passado.error)).toContain("já passou");
    const longe = await armDefault(t, seed, { dueAtLocal: "2027-09-20T09:00" });
    expect(String(longe.error)).toContain("30 dias");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("fire — cadeia de guardas", () => {
  async function arm(t: TestConvex<typeof schema>, seed: Seed, args?: Record<string, unknown>) {
    await armDefault(t, seed, args);
    return await onlyFollowUp(t);
  }

  test("caminho feliz: enfileira turno follow_up e marca queued", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" }, mode: "autopilot" });
    const followUp = await arm(t, seed);

    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result.ok).toBe(true);

    const items = await queueItems(t);
    const item = items.find((i) => i.origin === "follow_up")!;
    expect(item).toMatchObject({ status: "pending", followUpId: followUp._id });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("queued");
    expect(updated!.firedAt).toBe(Date.now());
  });

  test("duplo armamento: o segundo fire é no-op (nada de duas mensagens)", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" }, mode: "autopilot" });
    const followUp = await arm(t, seed);
    await advanceToFireTime(t, followUp);

    await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    const second = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(second).toEqual({ ok: false, reason: "nao_agendado" });
    expect((await queueItems(t)).filter((i) => i.origin === "follow_up")).toHaveLength(1);
  });

  test("tarefa remarcada enquanto o job dormia: re-arma no prazo novo", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    const novoPrazo = followUp.dueAt + 3 * HOUR_MS;
    // Escrita direta: simula um escritor de `tasks` que esqueceu o sync.
    await t.run(async (ctx) => ctx.db.patch(followUp.taskId, { dueDate: novoPrazo }));

    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("remarcado");
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.dueAt).toBe(novoPrazo);
    expect(updated!.status).toBe("scheduled");
    expect((await queueItems(t)).length).toBe(0);
  });

  test("tarefa adiada pela equipe (snooze): re-arma para o fim do soneca", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    const snoozedUntil = followUp.dueAt + 6 * HOUR_MS;
    await asUser(t, seed.adminUserId).mutation(api.tasks.snoozeTask, {
      taskId: followUp.taskId,
      snoozedUntil,
    });

    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("adiada_pela_equipe");
    expect((await queueItems(t)).length).toBe(0);
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("scheduled");
  });

  test("LEAD arquivado → canceled (arquivar lead não arquiva a conversa)", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    // Só o LEAD é arquivado — a conversa segue ativa, que é o que o
    // `bulkArchiveLeads` faz de verdade.
    await t.run(async (ctx) => ctx.db.patch(seed.leadId, { archivedAt: Date.now() }));

    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("lead_arquivado");
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("canceled");
    expect(updated!.reasonCode).toBe("lead_arquivado");
    expect((await queueItems(t)).length).toBe(0);
  });

  test("arquivar o lead pela tela já cancela os follow-ups ativos", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    await armDefault(t, seed, { title: "Cobrar comprovante" });
    await armDefault(t, seed, { title: "Confirmar endereço" });
    expect(await followUpsOf(t)).toHaveLength(2);

    await asUser(t, seed.adminUserId).mutation(api.leads.bulkArchiveLeads, {
      organizationId: seed.organizationId,
      leadIds: [seed.leadId],
      archived: true,
    });

    const rows = await followUpsOf(t);
    expect(rows.every((f) => f.status === "canceled")).toBe(true);
    expect(rows.every((f) => f.reasonCode === "lead_arquivado")).toBe(true);
  });

  test("conversa arquivada → canceled", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    await t.run(async (ctx) =>
      ctx.db.patch(seed.conversationId, { archivedAt: Date.now() })
    );

    await advanceToFireTime(t, followUp);
    await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("canceled");
    expect(updated!.reason).toContain("arquivada");
  });

  test("opt-out por TELEFONE (SAIR) cancela — o atendente só olhava aiOptOut", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    await t.run(async (ctx) =>
      ctx.db.insert("optOuts", {
        organizationId: seed.organizationId,
        phone: "5511988887777",
        source: "keyword",
        createdAt: Date.now(),
      })
    );

    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("opt_out");
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("canceled");
  });

  test("opt-out de IA do contato também cancela (pela elegibilidade)", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    await t.run(async (ctx) => ctx.db.patch(seed.contactId, { aiOptOut: true }));

    await advanceToFireTime(t, followUp);
    await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("canceled");
  });

  test("bridge caído: adia com backoff e, no teto, vira tarefa de gente", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, {
      provider: "bridge",
      followUps: { mode: "send" },
    });
    const followUp = await arm(t, seed);
    await t.run(async (ctx) =>
      ctx.db.patch(seed.configId, { bridgeSessionState: "disconnected" })
    );
    await advanceToFireTime(t, followUp);

    for (let i = 0; i < 3; i++) {
      const r = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
      expect(r.reason).toBe("adiado_bridge_offline");
      // Cada adiamento re-arma para daqui a 2/5/15 min: sem andar o relógio, a
      // chamada seguinte seria (com razão) recusada como disparo antecipado.
      vi.setSystemTime(Date.now() + 20 * 60_000);
    }
    const quarta = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(quarta.reason).toBe("bridge_offline");

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
    // A tarefa volta para gente e alguém é avisado — nunca silêncio.
    expect((await notificationsOf(t)).some((n) => n.type === "ai_followup_needs_human")).toBe(true);
  });

  test("fora da janela no momento do disparo: re-arma na próxima abertura", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    // Armado para 19:00 locais (dentro da janela 8–20h)…
    const followUp = await arm(t, seed, { dueAtLocal: "2026-09-22T19:00" });

    // …mas o job só acorda às 20:30 locais, já fora dela (o jitter e o pacing
    // atrasam de verdade; é este o caso que a guarda existe para cobrir).
    vi.setSystemTime(new Date("2026-09-22T23:30:00.000Z"));
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("fora_da_janela");
    expect((await queueItems(t)).length).toBe(0);
    const jobs = await scheduledNamed(t, "attendantFollowUp");
    expect(jobs.length).toBeGreaterThan(0);
  });

  test("fila ocupada (turno reativo em voo): adia sem enfileirar", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    // O item reativo entra na hora do disparo: um `pending` vencido há horas seria um
    // zumbi (`lib/aiQueueZombies.ts`) e não ocuparia a fila.
    await advanceToFireTime(t, followUp);
    await t.run(async (ctx) =>
      ctx.db.insert("aiReplyQueue", {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        triggerMessageId: (
          await ctx.db
            .query("messages")
            .withIndex("by_conversation_and_created", (q) =>
              q.eq("conversationId", seed.conversationId)
            )
            .first()
        )!._id,
        agentMemberId: seed.agentId,
        status: "pending",
        attempts: 0,
        nextAttemptAt: Date.now(),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );

    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("adiado_fila_ocupada");
    expect((await queueItems(t)).filter((i) => i.origin === "follow_up")).toHaveLength(0);
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.deferrals).toBe(1);
  });

  test("anti-insistência: cadeia estourada vira needs_human", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, {
      followUps: { mode: "send", maxChain: 1 },
    });
    const followUp = await arm(t, seed);
    // Um follow-up anterior já disparou e o cliente não falou desde então.
    await t.run(async (ctx) =>
      ctx.db.insert("aiFollowUps", {
        organizationId: seed.organizationId,
        taskId: followUp.taskId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        agentMemberId: seed.agentId,
        status: "done",
        dueAt: Date.now(),
        chainIndex: 0,
        deferrals: 0,
        firedAt: Date.now() + HOUR_MS,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );

    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("cadeia_maxima");
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
  });

  test.each([
    { replies: 1, reason: null },
    { replies: 2, reason: "teto_hora" },
  ])("resposta em 4 balões conta 1 no teto por hora ($replies resposta(s), teto 2)", async ({ replies, reason }) => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    await advanceToFireTime(t, followUp);
    await t.run(async (ctx) => {
      const agent = (await ctx.db.get(seed.agentId))!;
      await ctx.db.patch(agent._id, { agentProfile: { ...agent.agentProfile!, maxRepliesPerHour: 2 } });
      for (let i = 0; i < replies * 4; i++) {
        await ctx.db.insert("messages", {
          organizationId: seed.organizationId, conversationId: seed.conversationId, leadId: seed.leadId, direction: "outbound",
          senderId: seed.agentId, senderType: "ai", content: `b${i}`, contentType: "text", isInternal: false,
          ...(i % 4 > 0 ? { metadata: { replyPart: i % 4 } } : {}), createdAt: Date.now() - 1000 + i,
        });
      }
    });

    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result.reason).toBe(reason);
    expect((await queueItems(t)).length).toBe(reason ? 0 : 1);
  });

  test("teto diário por número: re-arma em vez de enfileirar", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send", dailyCap: 1 } });
    const followUp = await arm(t, seed);
    await advanceToFireTime(t, followUp);
    await t.run(async (ctx) =>
      ctx.db.insert("channelPacing", {
        organizationId: seed.organizationId,
        channelConfigId: seed.configId,
        nextDispatchAt: Date.now(),
        followUpDaily: { day: new Date(Date.now()).toISOString().slice(0, 10), sent: 1 },
      })
    );

    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result.reason).toBe("teto_diario");
    expect((await queueItems(t)).length).toBe(0);
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("scheduled");
  });

  test("job órfão do 'Executar agora' NÃO dispara antes da hora remarcada", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    const jobOriginal = followUp.nextFireAt!;

    // Humano manda executar AGORA (muito antes do prazo) e a IA remarca para
    // depois — era aqui que o `runAt` do prazo original ficava órfão.
    await asUser(t, seed.adminUserId).mutation(api.attendantFollowUp.runNow, {
      followUpId: followUp._id,
    });
    const item = (await queueItems(t)).find((i) => i.origin === "follow_up")!;
    // O turno rodou e a IA remarcou para MAIS TARDE ("me chama na sexta").
    await t.run(async (ctx) => ctx.db.patch(item._id, { status: "done" }));
    await t.mutation(internal.attendant.internalExecuteAttendantTool, {
      name: "resolveFollowUp",
      argsJson: JSON.stringify({ outcome: "reschedule", dueAtLocal: "2026-09-25T09:00" }),
      organizationId: seed.organizationId,
      agentMemberId: seed.agentId,
      conversationId: seed.conversationId,
      leadId: seed.leadId,
      followUpId: followUp._id,
    });
    const remarcado = (await t.run(async (ctx) => ctx.db.get(followUp._id)))!;
    expect(remarcado.status).toBe("scheduled");
    expect(remarcado.nextFireAt!).toBeGreaterThan(jobOriginal);

    // O job do prazo ORIGINAL acorda: ele não pode mandar a mensagem dias antes.
    vi.setSystemTime(jobOriginal);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("disparo_antecipado");
    expect((await queueItems(t)).filter((i) => i.origin === "follow_up")).toHaveLength(1);
    const depois = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(depois!.status).toBe("scheduled");
  });

  test('mode "off" no vencimento escala para humano (nada vence calado)', async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const followUp = await arm(t, seed);
    await t.run(async (ctx) => {
      const agent = (await ctx.db.get(seed.agentId))!;
      await ctx.db.patch(seed.agentId, {
        agentProfile: { ...agent.agentProfile!, followUps: { mode: "off" } },
      });
    });

    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("modo_desligado");
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("turno de follow-up", () => {
  async function fireReady(
    t: TestConvex<typeof schema>,
    opts?: Parameters<typeof seedFollowUpOrg>[1]
  ) {
    const seed = await seedFollowUpOrg(t, opts);
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    return { seed, followUp };
  }

  test("autopilot + send: envia, marca a mensagem e NÃO conclui a tarefa no commit", async () => {
    const t = setup();
    const { seed, followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });

    const { fetchMock } = await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi Marina! Conseguiu fazer o pix?" } },
    ]);

    // O user message é o do turno PROATIVO, não "responda ao cliente agora".
    expect(userMessageOf(fetchMock)).toContain("follow-up que VOCÊ agendou");
    // Título e nota entram DENTRO do envelope não-confiável.
    expect(userMessageOf(fetchMock)).toContain("follow_up_de_agora");
    expect(userMessageOf(fetchMock)).toContain("conferir se o comprovante chegou");
    expect(systemPromptOf(fetchMock)).toContain("10. FOLLOW-UP");
    // `resolveFollowUp` só é oferecida quando existe alvo — aqui existe.
    expect(toolNamesOf(fetchMock)).toContain("resolveFollowUp");

    const sent = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find(
        (m) => m.direction === "outbound" && m.senderType === "ai"
      )
    );
    expect(sent).toBeTruthy();
    expect((sent!.metadata?.followUp as { followUpId?: string })?.followUpId).toBe(followUp._id);

    // Carimbos de contato (PR-B): o follow-up da IA conta como `ai`, não como `human`.
    const followLead = await t.run(async (ctx) => (await ctx.db.get(seed.leadId))!);
    expect(followLead.lastAiMessageAt).toBeGreaterThan(0);
    expect(followLead.lastTeamContactAt).toBe(followLead.lastAiMessageAt);
    expect(followLead.lastHumanMessageAt).toBeUndefined();

    // Commit ≠ entregue: a tarefa só conclui no gancho de entrega.
    const afterCommit = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(afterCommit!.status).toBe("queued");
    expect((await tasksOf(t))[0].status).toBe("pending");

    // Gancho de entrega (o mesmo ponto onde as campanhas penduram).
    await t.mutation(internal.whatsapp.internalMarkDispatched, {
      messageId: sent!._id,
      wamid: "wamid.TEST",
    });
    const done = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(done!.status).toBe("done");
    expect((await tasksOf(t))[0].status).toBe("completed");
    // Comentário da IA na tarefa, com link da conversa.
    const comments = await t.run(async (ctx) => ctx.db.query("taskComments").collect());
    expect(comments[0].authorType).toBe("ai");
    expect(comments[0].content).toContain("Follow-up executado pela IA");
    void seed;
  });

  test("atendente 9–18h + Executar agora às 19h: o commit NÃO mata o follow-up", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
      schedule: { timezone: "America/Sao_Paulo", startHour: 9, endHour: 18 },
    });
    await armDefault(t, seed, { dueAtLocal: "2026-09-22T10:00" });
    const followUp = await onlyFollowUp(t);

    // 19:00 locais de 21/09 — fora do horário de atendimento do perfil.
    vi.setSystemTime(new Date("2026-09-21T22:00:00.000Z"));
    const fired = await asUser(t, seed.adminUserId).mutation(
      api.attendantFollowUp.runNow,
      { followUpId: followUp._id }
    );
    expect(fired.ok, "o humano mandou executar agora — o horário é decisão dele").toBe(true);

    await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);

    const sent = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find(
        (m) => m.direction === "outbound" && m.senderType === "ai"
      )
    );
    expect(sent, "sem a exceção, o commit abortava com fora_do_horario").toBeTruthy();
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("queued"); // esperando a confirmação de entrega
  });

  test("re-run do mesmo item depois do commit não manda uma SEGUNDA mensagem", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });
    const { itemId } = await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);

    // Um retry do scheduler recoloca o MESMO item para processar.
    await t.run(async (ctx) =>
      ctx.db.patch(itemId, { status: "pending", nextAttemptAt: Date.now() })
    );
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: itemId });

    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter(
        (m) => m.direction === "outbound" && m.senderType === "ai"
      )
    );
    expect(outbound, "a mensagem deste follow-up já tinha sido comprometida").toHaveLength(1);
    const item = await t.run(async (ctx) => ctx.db.get(itemId));
    expect(item!.error).toBe("follow_up_ja_enviado");
    // Skip PURO: o desfecho do follow-up não foi atropelado.
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("queued");
  });

  test("falha de entrega vira needs_human — nunca tarefa concluída sem mensagem", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });
    await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);
    const sent = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find(
        (m) => m.direction === "outbound" && m.senderType === "ai"
      )
    );

    await t.mutation(internal.whatsapp.internalMarkDispatchFailed, {
      messageId: sent!._id,
      errorCode: 131026,
      detail: "Fora da janela de 24h",
    });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
    expect((await tasksOf(t))[0].status).toBe("pending");
  });

  test("modo rascunho: vira AiDraft com o vínculo do follow-up", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, { followUps: { mode: "draft" } });

    await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);

    const draft = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((m) => m.isInternal && m.metadata?.aiDraft)
    );
    expect(draft).toBeTruthy();
    expect((draft!.metadata!.aiDraft as { followUpId?: string }).followUpId).toBe(followUp._id);

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("drafted");
    expect(updated!.draftMessageId).toBe(draft!._id);
    // Nada saiu para o cliente.
    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(outbound).toHaveLength(0);
  });

  test("Meta fora da janela de 24h: degrada para RASCUNHO mesmo em autopilot+send", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { mode: "autopilot", followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    // Último inbound ficou velho: a janela do Meta fechou.
    await t.run(async (ctx) =>
      ctx.db.patch(seed.conversationId, { lastInboundAt: Date.now() - 2 * DAY_MS })
    );
    await advanceToFireTime(t, followUp);

    const fired = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(fired.ok, "a janela fechada NÃO pode barrar o caminho do rascunho").toBe(true);

    await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);

    const draft = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((m) => m.isInternal && m.metadata?.aiDraft)
    );
    expect(draft, "o texto tem de ficar pronto para quando a janela reabrir").toBeTruthy();
    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(outbound).toHaveLength(0);
  });

  test("resolveFollowUp not_needed: nenhuma mensagem, tarefa concluída", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });

    await runQueuedTurn(t, [
      { kind: "tool", name: "resolveFollowUp", args: { outcome: "not_needed", reason: "o comprovante já chegou" } },
      { kind: "empty" },
    ]);

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("not_needed");
    expect((await tasksOf(t))[0].status).toBe("completed");
    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(outbound).toHaveLength(0);
  });

  test("texto puro NÃO vira mensagem: raciocínio da IA nunca chega ao cliente", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });

    await runQueuedTurn(t, [
      { kind: "text", content: "O comprovante já chegou, então não preciso mandar nada." },
    ]);

    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction !== "inbound")
    );
    expect(outbound).toHaveLength(0);
    // Sem decisão por ferramenta, a tarefa vira de gente (e ninguém fica no escuro).
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
  });

  test("modelo não chamou NADA: needs_human terminal, sem retry", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });

    const { itemId } = await runQueuedTurn(t, [{ kind: "empty" }]);

    const item = await t.run(async (ctx) => ctx.db.get(itemId));
    expect(item!.status).toBe("skipped");
    expect(item!.attempts).toBe(0); // nada de 4 tentativas
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
    // E nenhum repasse foi aberto (isso silenciaria a IA para o próximo cliente).
    expect(await t.run(async (ctx) => ctx.db.query("handoffs").collect())).toHaveLength(0);
  });

  // E2E de 19/09/2026: o deepseek-v4-flash gastou os 1200 tokens pensando e
  // devolveu 0 tool calls — o follow-up morria em needs_human sem decisão.
  test("segunda chance: resposta vazia ganha UMA rodada corretiva e a mensagem sai", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });

    const { fetchMock } = await runQueuedTurn(t, [
      { kind: "empty" },
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);

    const bodies = fetchMock.mock.calls.map(
      (c) => JSON.parse(((c as unknown[])[1] as { body: string }).body) as {
        max_tokens: number;
        tool_choice: string;
        messages: { role: string; content: string | null }[];
      }
    );
    expect(bodies[0].max_tokens).toBe(3000); // folga para o reasoning
    expect(bodies[0].tool_choice).toBe("auto");
    expect(bodies[1].tool_choice).toBe("required");
    // A mensagem vazia do assistant saiu do histórico; entrou a cobrança de decisão.
    expect(bodies[1].messages.some((m) => m.role === "assistant")).toBe(false);
    expect(bodies[1].messages.at(-1)!.content).toContain("Você não chamou nenhuma ferramenta");

    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(outbound).toHaveLength(1);
    expect(outbound[0].content).toContain("Conseguiu fazer o pix?");
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.resultMessageId).toBe(outbound[0]._id);
  });

  // E2E de 19/09/2026: a mensagem chegou ao cliente como "…me manda o comprov".
  test("resposta CORTADA pelo teto de tokens é descartada inteira e refeita uma vez", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });

    const { fetchMock } = await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Assim que fizer, me manda o comprov" }, truncated: true },
      { kind: "tool", name: "replyToCustomer", args: { text: "Assim que fizer, me manda o comprovante 😊" } },
    ]);

    expect(fetchMock.mock.calls).toHaveLength(2);
    const second = JSON.parse(((fetchMock.mock.calls[1] as unknown[])[1] as { body: string }).body) as {
      messages: { role: string; content: string | null }[];
    };
    expect(second.messages.at(-1)!.content).toContain("CORTADA");
    // A resposta truncada não entrou no histórico nem virou mensagem.
    expect(second.messages.some((m) => m.role === "assistant")).toBe(false);

    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(outbound).toHaveLength(1);
    expect(outbound[0].content).toContain("comprovante 😊");
    expect((await t.run(async (ctx) => ctx.db.get(followUp._id)))!.resultMessageId).toBe(outbound[0]._id);
  });

  // Medido em 28/09/2026 (OpenRouter): completion_tokens == teto e
  // finish_reason "tool_calls" — o provedor FECHOU o JSON no corte e não disse
  // "length". Bater o teto também é corte.
  test("resposta que BATE o teto com finish_reason tool_calls também é tratada como cortada", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });

    const { fetchMock } = await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Sobre o pet: a *Pousada Beta não acei" }, hitCap: 3000 },
      { kind: "tool", name: "replyToCustomer", args: { text: "A Pousada Beta não aceita pets 🐾" } },
    ]);

    expect(fetchMock.mock.calls).toHaveLength(2);
    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(outbound).toHaveLength(1);
    expect(outbound[0].content).toContain("não aceita pets");
    expect((await t.run(async (ctx) => ctx.db.get(followUp._id)))!.resultMessageId).toBe(outbound[0]._id);
  });

  test("cortada DUAS vezes: nada sai para o cliente (falha com retry, sem mensagem truncada)", async () => {
    const t = setup();
    await fireReady(t, { mode: "autopilot", followUps: { mode: "send" } });

    await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "me manda o comprov" }, truncated: true },
    ]);

    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(outbound).toHaveLength(0);
  });

  test("turno de follow-up pede reasoning.effort baixo só na rota OpenRouter", async () => {
    const t = setup();
    await fireReady(t, { mode: "autopilot", followUps: { mode: "send" } });
    const { fetchMock } = await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi!" } },
    ]);
    // Nos testes só existe a rota OpenCode Go (stubEnv) — ela NÃO recebe o parâmetro.
    const body = JSON.parse(((fetchMock.mock.calls[0] as unknown[])[1] as { body: string }).body);
    expect(body.reasoning).toBeUndefined();
  });

  test("encadear no turno de follow-up cria um follow-up NOVO (não remarca o que está sendo executado)", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });
    const task = await t.run(async (ctx) => ctx.db.get(followUp.taskId));

    await runQueuedTurn(t, [
      // Mesmo título do follow-up em execução: é o caso que a dedupe engolia.
      { kind: "tool", name: "scheduleFollowUp", args: { title: task!.title, dueInHours: 24, note: "Conferir de novo amanhã" } },
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);

    const all = await t.run(async (ctx) => ctx.db.query("aiFollowUps").collect());
    expect(all).toHaveLength(2);
    const current = all.find((f) => f._id === followUp._id)!;
    const chained = all.find((f) => f._id !== followUp._id)!;
    expect(current.dueAt).toBe(followUp.dueAt); // o que está em execução não foi remarcado
    expect(current.resultMessageId).toBeDefined();
    expect(chained.status).toBe("scheduled");
    expect(chained.taskId).not.toBe(followUp.taskId);
    expect(chained.note).toBe("Conferir de novo amanhã");
  });

  test("segunda chance: raciocínio em texto solto vira decisão por ferramenta, sem mensagem", async () => {
    const t = setup();
    const { followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });

    await runQueuedTurn(t, [
      { kind: "text", content: "O comprovante já chegou, então não preciso mandar nada." },
      { kind: "tool", name: "resolveFollowUp", args: { outcome: "not_needed", reason: "Comprovante já recebido" } },
      { kind: "empty" },
    ]);

    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(outbound).toHaveLength(0); // o raciocínio NUNCA chega ao cliente
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("not_needed");
  });

  test("cliente falou durante a geração: aborta e devolve o follow-up a scheduled", async () => {
    const t = setup();
    const { seed, followUp } = await fireReady(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
    });

    stubLlmSequence([
      { kind: "tool", name: "replyToCustomer", args: { text: "Conseguiu fazer o pix?" } },
    ]);
    // O inbound chega ENQUANTO a IA gera (o commit relê a conversa).
    const item = (await queueItems(t)).find((i) => i.origin === "follow_up")!;
    await t.run(async (ctx) => {
      await ctx.db.patch(seed.conversationId, { lastInboundAt: Date.now() + 5_000 });
    });
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });

    const outbound = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(outbound, "duas mensagens fora de ordem é o pior resultado").toHaveLength(0);
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("scheduled");
  });

  test("run de follow-up é `proactive` e fica fora do gate do autopilot", async () => {
    const t = setup();
    const { seed } = await fireReady(t, { followUps: { mode: "draft" } });
    await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);

    const runs = await t.run(async (ctx) => ctx.db.query("agentRuns").collect());
    expect(runs[0].proactive).toBe(true);

    const metrics = await asUser(t, seed.adminUserId).query(api.aiSettings.getAttendantMetrics, {
      organizationId: seed.organizationId,
      agentMemberId: seed.agentId,
    });
    expect(metrics.proactive).toBe(1);
    expect(metrics.pending).toBe(0); // não conta como sugestão à espera de revisão
    expect(metrics.reviewed).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("modo sugestão: a ação proposta já sabe a hora efetiva", () => {
  test("o modelo recebe `quando`/`aviso` e o card mostra a hora reservada", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "draft" } });
    // Inbound novo → turno REATIVO normal em modo sugestão.
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        direction: "inbound",
        senderType: "contact",
        content: "me chama amanhã de madrugada que eu resolvo",
        contentType: "text",
        isInternal: false,
        createdAt: Date.now(),
      })
    );
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    const item = (await queueItems(t))[0];
    vi.setSystemTime(Date.now() + 10_000);

    stubLlmSequence([
      {
        kind: "tool",
        name: "scheduleFollowUp",
        // 03:00 da manhã: a janela de silêncio empurra para as 08:00.
        args: { title: "Cobrar comprovante", dueAtLocal: "2026-09-22T03:00" },
      },
      { kind: "tool", name: "replyToCustomer", args: { text: "Combinado, te chamo!" } },
    ]);
    const fetchMock = vi.mocked(globalThis.fetch);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });

    // O resultado da tool que volta ao modelo (2ª chamada carrega o histórico).
    const secondBody = JSON.parse(
      (fetchMock.mock.calls[1]?.[1] as { body?: string })?.body ?? "{}"
    );
    const toolResult = (secondBody.messages ?? []).find(
      (m: { role: string }) => m.role === "tool"
    );
    expect(toolResult?.content).toContain("ter 22/09 08:00");
    expect(toolResult?.content).toContain("fora do horário de atendimento");

    // E o card do rascunho mostra a hora EFETIVA, não a pedida.
    const draft = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((m) => m.isInternal && m.metadata?.aiDraft)
    );
    const actions = (draft!.metadata!.aiDraft as { proposedActions: { label: string }[] })
      .proposedActions;
    expect(actions[0].label).toContain("ter 22/09 08:00");
    // Nada foi criado ainda: quem cria é a aprovação humana.
    expect(await followUpsOf(t)).toHaveLength(0);
  });

  test("sem follow-up pendente, `resolveFollowUp` nem é oferecida ao modelo", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "draft" } });
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        direction: "inbound",
        senderType: "contact",
        content: "oi, tudo bem?",
        contentType: "text",
        isInternal: false,
        createdAt: Date.now(),
      })
    );
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    const item = (await queueItems(t))[0];
    vi.setSystemTime(Date.now() + 10_000);

    const fetchMock = stubLlmSequence([
      { kind: "tool", name: "replyToCustomer", args: { text: "Tudo ótimo!" } },
    ]);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });

    expect(toolNamesOf(fetchMock)).not.toContain("resolveFollowUp");
    expect(toolNamesOf(fetchMock)).toContain("scheduleFollowUp");
  });

  test("aprovar a ação DEPOIS da hora combinada dá erro claro (não agenda no passado)", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "draft" } });
    // A ação proposta pede 22/09 09:00…
    const result = await scheduleFollowUp(t, seed, {
      title: "Cobrar comprovante",
      dueAtLocal: "2026-09-22T09:00",
    });
    expect(result.status).toBe("agendado");

    // …e o humano só aprova três dias depois.
    vi.setSystemTime(new Date("2026-09-25T15:00:00.000Z"));
    const tardio = await scheduleFollowUp(t, seed, {
      title: "Outro assunto",
      dueAtLocal: "2026-09-22T09:00",
    });
    expect(String(tardio.error)).toContain("já passou");
  });
});

describe("coalescing: o turno reativo sempre vence", () => {
  async function queuedFollowUp(t: TestConvex<typeof schema>) {
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" }, mode: "autopilot" });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    return { seed, followUp };
  }

  test("inbound sequestra o item pendente → vira turno normal e o follow-up re-arma", async () => {
    const t = setup();
    const { seed, followUp } = await queuedFollowUp(t);

    const messageId = await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.patch(seed.conversationId, { lastInboundAt: now });
      return await ctx.db.insert("messages", {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        direction: "inbound",
        senderType: "contact",
        content: "oi, mudei de ideia",
        contentType: "text",
        isInternal: false,
        createdAt: now,
      });
    });
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });

    const items = await queueItems(t);
    expect(items).toHaveLength(1);
    expect(items[0].origin).toBeUndefined();
    expect(items[0].followUpId).toBeUndefined();
    expect(items[0].triggerMessageId).toBe(messageId);

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("scheduled");
    expect(updated!.dueAt).toBeGreaterThan(Date.now());
  });

  test("returnToAi sequestra igual (turno instruído vence)", async () => {
    const t = setup();
    const { seed, followUp } = await queuedFollowUp(t);

    await asUser(t, seed.adminUserId).mutation(api.attendant.returnToAi, {
      conversationId: seed.conversationId,
      instruction: "A chave Pix é 1234 — pode informar",
    });

    const items = await queueItems(t);
    expect(items).toHaveLength(1);
    expect(items[0].origin).toBe("return_to_ai");
    expect(items[0].followUpId).toBeUndefined();

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("scheduled");
  });

  test("getConversationAiState ignora itens de follow-up", async () => {
    const t = setup();
    const { seed } = await queuedFollowUp(t);
    const state = await asUser(t, seed.adminUserId).query(
      api.attendant.getConversationAiState,
      { conversationId: seed.conversationId }
    );
    expect(state, "o chip do inbox fala da última mensagem do cliente").toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("rascunho: coaching, aceite e descarte", () => {
  async function draftedFollowUp(t: TestConvex<typeof schema>) {
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "draft" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);
    const draft = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find(
        (m) => m.isInternal && (m.metadata?.aiDraft as { status?: string })?.status === "pending"
      )
    );
    return { seed, followUp, draft: draft! };
  }

  test("aceitar o rascunho conclui a tarefa", async () => {
    const t = setup();
    const { seed, followUp, draft } = await draftedFollowUp(t);

    await asUser(t, seed.adminUserId).mutation(api.attendant.acceptAiDraft, {
      draftMessageId: draft._id,
    });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("done");
    expect((await tasksOf(t))[0].status).toBe("completed");
    const sent = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((m) => m.direction === "outbound")
    );
    expect((sent!.metadata?.followUp as { followUpId?: string })?.followUpId).toBe(followUp._id);

    // Carimbos de contato (PR-B): rascunho da IA aprovado por pessoa (Davi) conta como `ai`.
    const acceptedLead = await t.run(async (ctx) => (await ctx.db.get(seed.leadId))!);
    expect(acceptedLead.lastAiMessageAt).toBeGreaterThan(0);
    expect(acceptedLead.lastTeamContactAt).toBe(acceptedLead.lastAiMessageAt);
    expect(acceptedLead.lastHumanMessageAt).toBeUndefined();

    // O teto diário conta mensagens que SAEM: em modo rascunho quem manda é o
    // aceite, e sem isto o teto valeria só para orgs em autopilot.
    const pacing = await t.run(async (ctx) =>
      ctx.db
        .query("channelPacing")
        .withIndex("by_channel_config", (q) => q.eq("channelConfigId", seed.configId))
        .first()
    );
    expect(pacing?.followUpDaily?.sent).toBe(1);
  });

  test("descartar cancela o follow-up e a tarefa fica com quem descartou (D7)", async () => {
    const t = setup();
    const { seed, followUp, draft } = await draftedFollowUp(t);

    await asUser(t, seed.adminUserId).mutation(api.attendant.discardAiDraft, {
      draftMessageId: draft._id,
    });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("canceled");
    const task = (await tasksOf(t))[0];
    expect(task.status).toBe("pending");
    expect(task.assignedTo).toBe(seed.adminId);
  });

  test("coaching: o rascunho B herda o vínculo e o aceite conclui a tarefa", async () => {
    const t = setup();
    const { seed, followUp, draft } = await draftedFollowUp(t);

    vi.setSystemTime(Date.now() + 60_000);
    await asUser(t, seed.adminUserId).mutation(api.attendant.requestAiDraft, {
      conversationId: seed.conversationId,
      instruction: "seja mais direto",
      sourceDraftId: draft._id,
    });
    const coachItem = (await queueItems(t)).find((i) => i.origin === "coach")!;
    // Item de coach NÃO carrega followUpId: o vínculo vem do rascunho de origem.
    expect(coachItem.followUpId).toBeUndefined();
    await t.run(async (ctx) => {
      const pacing = await ctx.db
        .query("aiPacing")
        .withIndex("by_organization", (q) => q.eq("organizationId", seed.organizationId))
        .first();
      if (pacing) await ctx.db.patch(pacing._id, { nextInferenceAt: 0 });
    });

    stubLlmSequence([
      { kind: "tool", name: "replyToCustomer", args: { text: "Marina, conseguiu o pix?" } },
    ]);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: coachItem._id });

    const draftB = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find(
        (m) => m.isInternal && (m.metadata?.aiDraft as { status?: string })?.status === "pending"
      )
    );
    expect((draftB!.metadata!.aiDraft as { followUpId?: string }).followUpId).toBe(followUp._id);

    await asUser(t, seed.adminUserId).mutation(api.attendant.acceptAiDraft, {
      draftMessageId: draftB!._id,
    });
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("done");
    expect((await tasksOf(t))[0].status).toBe("completed");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("guardas de estado", () => {
  test("aceitar repasse escala os follow-ups da conversa para quem assumiu", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);

    const handoffId = await t.run(async (ctx) =>
      ctx.db.insert("handoffs", {
        organizationId: seed.organizationId,
        leadId: seed.leadId,
        conversationId: seed.conversationId,
        fromMemberId: seed.agentId,
        reason: "Cliente pediu humano",
        suggestedActions: [],
        status: "pending",
        createdAt: Date.now(),
      })
    );
    await asUser(t, seed.adminUserId).mutation(api.handoffs.acceptHandoff, { handoffId });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
    expect((await tasksOf(t))[0].assignedTo).toBe(seed.adminId);
  });

  test('"Assumir conversa" também escala', async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);

    await asUser(t, seed.adminUserId).mutation(api.conversations.assumeConversation, {
      conversationId: seed.conversationId,
    });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
  });

  test("escalar conversa com VÁRIOS follow-ups: todos viram tarefa de gente, sem auto-aviso", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    await armDefault(t, seed, { title: "Cobrar comprovante" });
    await armDefault(t, seed, { title: "Confirmar endereço" });
    expect(await followUpsOf(t)).toHaveLength(2);

    await asUser(t, seed.adminUserId).mutation(api.conversations.assumeConversation, {
      conversationId: seed.conversationId,
    });

    const rows = await followUpsOf(t);
    expect(rows.every((f) => f.status === "needs_human")).toBe(true);
    expect((await tasksOf(t)).every((task) => task.assignedTo === seed.adminId)).toBe(true);
    // Quem assumiu acabou de agir: nada de aviso sobre a própria ação.
    const avisos = (await notificationsOf(t)).filter(
      (n) => n.type === "ai_followup_needs_human"
    );
    expect(avisos).toHaveLength(0);
  });

  test("cascata de exclusão de lead apaga o follow-up (e mata o agendamento)", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    await armDefault(t, seed);
    expect(await followUpsOf(t)).toHaveLength(1);

    await asUser(t, seed.adminUserId).mutation(api.leads.deleteLead, { leadId: seed.leadId });
    // O job de cascata é chamado direto: `finishAllScheduledFunctions` também
    // acordaria o `fire` armado para amanhã, e um job que se re-arma no futuro
    // nunca deixa a fila vazia (laço no teste).
    await t.mutation(internal.leads.internalCascadeDeleteLeads, {
      organizationId: seed.organizationId,
      leadIds: [seed.leadId],
      contactIds: [],
    });

    expect(await followUpsOf(t)).toHaveLength(0);
    // A TAREFA sobrevive à cascata (perde só o lead) — ela não pode ficar
    // pendente com a IA para sempre.
    const task = (await tasksOf(t))[0];
    expect(task.status).toBe("cancelled");
    const comments = await t.run(async (ctx) => ctx.db.query("taskComments").collect());
    expect(comments.some((c) => /lead foi excluído/i.test(c.content))).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("sincronia tarefa → follow-up", () => {
  async function armed(t: TestConvex<typeof schema>) {
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    await armDefault(t, seed);
    return { seed, followUp: await onlyFollowUp(t) };
  }

  test("remarcar a tarefa remarca o follow-up", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);
    const novo = followUp.dueAt + 5 * HOUR_MS;

    await asUser(t, seed.adminUserId).mutation(api.tasks.updateTask, {
      taskId: followUp.taskId,
      dueDate: novo,
    });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.dueAt).toBe(novo);
    expect(updated!.status).toBe("scheduled");
  });

  test("concluir, cancelar ou excluir a tarefa desarma o follow-up", async () => {
    for (const acao of ["complete", "cancel", "delete"] as const) {
      const t = setup();
      const { seed, followUp } = await armed(t);
      const asAdmin = asUser(t, seed.adminUserId);

      if (acao === "complete") {
        await asAdmin.mutation(api.tasks.completeTask, { taskId: followUp.taskId });
      } else if (acao === "cancel") {
        await asAdmin.mutation(api.tasks.cancelTask, { taskId: followUp.taskId });
      } else {
        await asAdmin.mutation(api.tasks.deleteTask, { taskId: followUp.taskId });
      }

      const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
      expect(updated!.status, `ação ${acao}`).toBe("canceled");
    }
  });

  test("bulkUpdateTasks (cancelar/atribuir/excluir) também desarma o follow-up", async () => {
    for (const acao of ["cancel", "assign", "delete"] as const) {
      const t = setup();
      const { seed, followUp } = await armed(t);

      await asUser(t, seed.adminUserId).mutation(api.tasks.bulkUpdateTasks, {
        taskIds: [followUp.taskId],
        action: acao,
        ...(acao === "assign" ? { assignedTo: seed.adminId } : {}),
      });

      const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
      expect(updated!.status, `bulk ${acao}`).toBe("canceled");
    }
  });

  test("trocar o responsável tira a tarefa da IA", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);

    await asUser(t, seed.adminUserId).mutation(api.tasks.assignTask, {
      taskId: followUp.taskId,
      assignedTo: seed.adminId,
    });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("canceled");
  });

  test("recorrência é recusada em tarefa com follow-up ativo", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);

    await expect(
      asUser(t, seed.adminUserId).mutation(api.tasks.updateTask, {
        taskId: followUp.taskId,
        recurrence: { pattern: "weekly" },
      })
    ).rejects.toThrow(/execução automática/i);
  });

  test("GET de tarefa (REST/MCP) devolve o resumo do follow-up", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);
    const task = await t.query(internal.tasks.internalGetTask, {
      taskId: followUp.taskId,
      organizationId: seed.organizationId,
    });
    expect(task!.aiFollowUp).toMatchObject({
      status: "scheduled",
      dueAt: followUp.dueAt,
      note: "conferir se o comprovante chegou",
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("API pública (a tela consome só isto)", () => {
  async function armed(t: TestConvex<typeof schema>) {
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    await armDefault(t, seed);
    return { seed, followUp: await onlyFollowUp(t) };
  }

  test("getForTask e listForConversation", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);
    const asAdmin = asUser(t, seed.adminUserId);

    const summary = await asAdmin.query(api.attendantFollowUp.getForTask, {
      taskId: followUp.taskId,
    });
    expect(summary).toMatchObject({
      status: "scheduled",
      dueAt: followUp.dueAt,
      note: "conferir se o comprovante chegou",
      agentName: "Ana (IA)",
      effectiveMode: "send",
    });
    // F3: nome do canal para as cópias da tela da tarefa.
    expect(summary?.channelLabel).toBe("WhatsApp");

    const list = await asAdmin.query(api.attendantFollowUp.listForConversation, {
      conversationId: seed.conversationId,
    });
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("Cobrar comprovante");
  });

  test("runNow ignora a janela de silêncio mas mantém as outras guardas", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);
    // 04:00 locais — muito fora da janela 8–20h.
    vi.setSystemTime(new Date("2026-09-22T07:00:00.000Z"));

    const ok = await asUser(t, seed.adminUserId).mutation(api.attendantFollowUp.runNow, {
      followUpId: followUp._id,
    });
    expect(ok.ok).toBe(true);
    expect((await queueItems(t)).filter((i) => i.origin === "follow_up")).toHaveLength(1);
  });

  test("runNow NÃO é atalho: opt-out continua barrando", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);
    await t.run(async (ctx) =>
      ctx.db.insert("optOuts", {
        organizationId: seed.organizationId,
        phone: "5511988887777",
        source: "keyword",
        createdAt: Date.now(),
      })
    );

    const result = await asUser(t, seed.adminUserId).mutation(api.attendantFollowUp.runNow, {
      followUpId: followUp._id,
    });
    expect(result.ok).toBe(false);
    expect((await queueItems(t)).length).toBe(0);
  });

  test("cancelAuto vira tarefa comum de quem cancelou", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);

    await asUser(t, seed.adminUserId).mutation(api.attendantFollowUp.cancelAuto, {
      followUpId: followUp._id,
    });

    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("canceled");
    const task = (await tasksOf(t))[0];
    expect(task.status).toBe("pending");
    expect(task.assignedTo).toBe(seed.adminId);
  });

  test("adoptTask adota uma tarefa existente do atendente", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const taskId = await t.run(async (ctx) =>
      ctx.db.insert("tasks", {
        organizationId: seed.organizationId,
        title: "Cobrar comprovante — Vivência Maré Nova",
        type: "task",
        status: "pending",
        priority: "medium",
        activityType: "follow_up",
        dueDate: Date.now() + DAY_MS,
        leadId: seed.leadId,
        contactId: seed.contactId,
        assignedTo: seed.agentId,
        createdBy: seed.agentId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );

    const result = await asUser(t, seed.adminUserId).mutation(
      api.attendantFollowUp.adoptTask,
      { taskId }
    );
    expect(result.ok).toBe(true);
    const followUp = await onlyFollowUp(t);
    expect(followUp.taskId).toBe(taskId);
    expect(followUp.conversationId).toBe(seed.conversationId);
    expect(await scheduledNamed(t, "attendantFollowUp")).toHaveLength(1);
  });

  test("adoptTask recusa com mensagem clara: sem lead, sem prazo futuro, já adotada", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" } });
    const asAdmin = asUser(t, seed.adminUserId);

    const semLead = await t.run(async (ctx) =>
      ctx.db.insert("tasks", {
        organizationId: seed.organizationId,
        title: "Sem lead",
        type: "task",
        status: "pending",
        priority: "medium",
        dueDate: Date.now() + DAY_MS,
        assignedTo: seed.agentId,
        createdBy: seed.agentId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );
    expect(await asAdmin.mutation(api.attendantFollowUp.adoptTask, { taskId: semLead })).toEqual({
      ok: false,
      reason: "A tarefa precisa estar ligada a um lead",
    });

    const vencida = await t.run(async (ctx) =>
      ctx.db.insert("tasks", {
        organizationId: seed.organizationId,
        title: "Vencida",
        type: "task",
        status: "pending",
        priority: "medium",
        dueDate: Date.now() - HOUR_MS,
        leadId: seed.leadId,
        assignedTo: seed.agentId,
        createdBy: seed.agentId,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );
    const r = await asAdmin.mutation(api.attendantFollowUp.adoptTask, { taskId: vencida });
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toContain("futuro");

    await armDefault(t, seed);
    const existente = await onlyFollowUp(t);
    const jaAdotada = await asAdmin.mutation(api.attendantFollowUp.adoptTask, {
      taskId: existente.taskId,
    });
    expect(jaAdotada).toEqual({ ok: false, reason: "Esta tarefa já é executada pela IA" });
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("motivos (teste de build)", () => {
  test("todo motivo vira frase humana — nenhum token cru chega ao sino", () => {
    for (const code of FOLLOW_UP_REASON_CODES) {
      const phrase = describeFollowUpReason(code);
      expect(phrase, code).not.toBe(code);
      expect(/[a-z]_[a-z]/.test(phrase), `${code} devolveu um token cru`).toBe(false);
    }
    // Pedido de equipe da própria IA no follow-up (nunca repasse): frase própria.
    expect(FOLLOW_UP_REASON_CODES).toContain("ia_pediu_equipe");
    expect(describeFollowUpReason("ia_pediu_equipe")).toBe("a IA pediu ajuda da equipe");
    // Motivo desconhecido não pode virar "undefined" nem vazar o código.
    expect(describeFollowUpReason("algo_novo_do_futuro")).toMatch(/não conseguiu/i);
  });

  test("todos os motivos de elegibilidade do atendente estão mapeados", () => {
    // Se alguém acrescentar uma condição em `evaluateEligibility`, o motivo
    // dela chega até a notificação do follow-up — e precisa ter frase.
    const eligibilityReasons = [
      "conversa_de_grupo", "ia_desativada", "atendente_desativado", "sem_atendente",
      "ia_pausada", "handoff_pendente", "lead_de_humano", "opt_out", "fora_do_horario",
      "teto_conversa", "teto_hora", "bridge_sem_aceite", "janela_24h",
      "suspeita_de_bot",
    ];
    for (const reason of eligibilityReasons) {
      expect(FOLLOW_UP_REASON_CODES, reason).toContain(reason);
    }
  });
});

describe("watchdog", () => {
  test("mensagem já comprometida: não escala em 30 min, escala em 6 h, e a entrega tardia ainda conclui", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { mode: "autopilot", followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! Conseguiu fazer o pix?" } },
    ]);
    const sent = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find(
        (m) => m.direction === "outbound" && m.senderType === "ai"
      )
    );
    const committed = (await t.run(async (ctx) => ctx.db.get(followUp._id)))!;
    expect(committed.resultMessageId).toBe(sent!._id);

    // 45 min depois: o dispatch tem pacing, retry e congelamento de 30 min por
    // qualidade — chamar um humano aqui seria alarme falso.
    vi.setSystemTime(Date.now() + 45 * 60_000);
    await t.mutation(internal.attendantFollowUp.internalWatchdog, {});
    expect((await t.run(async (ctx) => ctx.db.get(followUp._id)))!.status).toBe("queued");

    // 7 h depois: aí sim alguém precisa olhar.
    vi.setSystemTime(Date.now() + 7 * HOUR_MS);
    await t.mutation(internal.attendantFollowUp.internalWatchdog, {});
    const escalado = (await t.run(async (ctx) => ctx.db.get(followUp._id)))!;
    expect(escalado.status).toBe("needs_human");
    expect(escalado.reasonCode).toBe("envio_sem_confirmacao");

    // A confirmação chega atrasada: a mensagem SAIU, então a tarefa conclui.
    await t.mutation(internal.whatsapp.internalMarkDispatched, {
      messageId: sent!._id,
      wamid: "wamid.LATE",
    });
    const final = (await t.run(async (ctx) => ctx.db.get(followUp._id)))!;
    expect(final.status).toBe("done");
    expect((await tasksOf(t))[0].status).toBe("completed");
  });

  test("agendamento perdido é re-disparado; item preso vira needs_human", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" }, mode: "autopilot" });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);

    // Passou muito do prazo e o `runAt` nunca rodou (deploy, restore…).
    vi.setSystemTime(followUp.dueAt + 2 * HOUR_MS);
    await t.mutation(internal.attendantFollowUp.internalWatchdog, {});
    let updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("queued");

    // Agora o turno morreu no caminho: o item ficou preso em `queued`.
    vi.setSystemTime(Date.now() + 2 * HOUR_MS);
    await t.mutation(internal.attendantFollowUp.internalWatchdog, {});
    updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
    expect((await notificationsOf(t)).some((n) => n.type === "ai_followup_needs_human")).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("data do evento alvo (v0.64)", () => {
  const FIELD = "data_evento";

  async function setEvent(t: TestConvex<typeof schema>, seed: Seed, value: unknown) {
    await t.run(async (ctx) => {
      const lead = await ctx.db.get(seed.leadId);
      await ctx.db.patch(seed.leadId, { customFields: { ...(lead?.customFields ?? {}), [FIELD]: value } });
    });
  }

  async function armAndFire(t: TestConvex<typeof schema>, seed: Seed) {
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    return { followUp, result, fetchMock };
  }

  test("evento já passado (ISO) → canceled evento_passado, tarefa cancelada, sem fila nem LLM", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, {
      followUps: { mode: "send", eventDateField: FIELD },
      mode: "autopilot",
    });
    await armDefault(t, seed);
    await setEvent(t, seed, "2026-09-20");
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

    expect(result.reason).toBe("evento_passado");
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("canceled");
    expect(updated!.reasonCode).toBe("evento_passado");
    expect((await tasksOf(t))[0].status).toBe("cancelled");
    expect(await queueItems(t)).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("evento no futuro → dispara normalmente", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, {
      followUps: { mode: "send", eventDateField: FIELD },
      mode: "autopilot",
    });
    await armDefault(t, seed);
    await setEvent(t, seed, "2026-10-10");
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result.ok).toBe(true);
    expect((await queueItems(t)).some((i) => i.origin === "follow_up")).toBe(true);
  });

  test("data só-data no próprio dia do evento ainda dispara; timestamp passado cancela", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, {
      followUps: { mode: "send", eventDateField: FIELD },
      mode: "autopilot",
    });
    await armDefault(t, seed);
    await setEvent(t, seed, "2026-09-22");
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result.ok).toBe(true);
  });

  test("epoch numérico no passado: compara como está", async () => {
    const t2 = setup();
    const seed2 = await seedFollowUpOrg(t2, {
      followUps: { mode: "send", eventDateField: FIELD },
      mode: "autopilot",
    });
    await armDefault(t2, seed2);
    await setEvent(t2, seed2, Date.parse("2026-09-22T08:00:00Z"));
    const f2 = await onlyFollowUp(t2);
    await advanceToFireTime(t2, f2);
    const r2 = await t2.mutation(internal.attendantFollowUp.fire, { followUpId: f2._id });
    expect(r2.reason).toBe("evento_passado");
  });

  test("valor ilegível = sem guarda", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, {
      followUps: { mode: "send", eventDateField: FIELD },
      mode: "autopilot",
    });
    await armDefault(t, seed);
    await setEvent(t, seed, "em breve");
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result.ok).toBe(true);
  });

  test("scheduleFollowUp com prazo depois do evento → erro e nada agendado", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send", eventDateField: FIELD } });
    await setEvent(t, seed, "2026-09-25");

    const result = await scheduleFollowUp(t, seed, {
      title: "Cobrar",
      dueAtLocal: "2026-09-28T09:00",
    });

    expect(String(result.error)).toContain("não agende depois do evento (25/09/2026)");
    expect(await followUpsOf(t)).toHaveLength(0);
    expect(await tasksOf(t)).toHaveLength(0);

    // Antes do evento passa.
    const ok = await scheduleFollowUp(t, seed, { title: "Cobrar", dueAtLocal: "2026-09-24T09:00" });
    expect(ok.status).toBe("agendado");
  });

  test("sem eventDateField configurado o comportamento não muda", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" }, mode: "autopilot" });
    await setEvent(t, seed, "2026-09-20");
    const r = await scheduleFollowUp(t, seed, { title: "Cobrar", dueAtLocal: "2026-09-28T09:00" });
    expect(r.status).toBe("agendado");
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result.ok).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// T03 — moveThisLead em modo sugestão: perda sem motivo NÃO vira card (o
// humano aprovaria e receberia um erro escrito para o modelo); com motivo, o
// rótulo do card mostra o motivo.
describe("modo sugestão: moveThisLead para etapa de perda", () => {
  test("o cartão só mostra a chave do motivo quando o destino é de perda", () => {
    const stages = [{ name: "Ganho", isClosedLost: false }, { name: "Perdido", isClosedLost: true }];
    const label = (args: object) => describeAttendantAction("moveThisLead", JSON.stringify(args), undefined, stages);
    expect(label({ stageName: "Ganho", lossReasonKey: "price" })).toBe('Mover o lead para "Ganho"');
    expect(label({ stageName: "Ganho", lossReasonKey: "price", reason: "fechou hoje" })).toBe('Mover o lead para "Ganho" — motivo: fechou hoje');
    expect(label({ stageName: "perdido ", lossReasonKey: "price" })).toBe('Mover o lead para "perdido " — motivo: Preço');
  });

  async function runSuggestTurn(t: TestConvex<typeof schema>, responses: StubResponse[]) {
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "draft" } });
    await t.run(async (ctx) =>
      ctx.db.insert("stages", {
        organizationId: seed.organizationId,
        boardId: seed.boardId,
        name: "Perdido",
        color: "#ef4444",
        order: 9,
        isClosedWon: false,
        isClosedLost: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })
    );
    const messageId = await t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        direction: "inbound",
        senderType: "contact",
        content: "achei caro, vou fechar com outro",
        contentType: "text",
        isInternal: false,
        createdAt: Date.now(),
      })
    );
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    const item = (await queueItems(t))[0];
    vi.setSystemTime(Date.now() + 10_000);
    stubLlmSequence(responses);
    const fetchMock = vi.mocked(globalThis.fetch);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });
    const secondBody = JSON.parse((fetchMock.mock.calls[1]?.[1] as { body?: string })?.body ?? "{}");
    const toolResult = (secondBody.messages ?? []).find((m: { role: string }) => m.role === "tool");
    const draft = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((m) => m.isInternal && m.metadata?.aiDraft)
    );
    const actions =
      ((draft?.metadata?.aiDraft as { proposedActions?: { name: string; label: string }[] } | undefined)
        ?.proposedActions ?? []);
    const lead = await t.run(async (ctx) => ctx.db.get(seed.leadId));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const moveTool = (secondBody.tools ?? []).find((x: any) => x.function.name === "moveThisLead")?.function;
    return { seed, toolResult, actions, lead, moveTool };
  }

  test("sem reason: erro instrutivo volta ao modelo e nenhuma ação é proposta", async () => {
    const t = setup();
    const { seed, toolResult, actions, lead } = await runSuggestTurn(t, [
      { kind: "tool", name: "moveThisLead", args: { stageName: "Perdido" } },
      { kind: "tool", name: "replyToCustomer", args: { text: "Entendo, obrigado pelo retorno!" } },
    ]);
    expect(toolResult?.content).toContain("reason");
    expect(actions.filter((a) => a.name === "moveThisLead")).toHaveLength(0);
    expect(lead!.stageId).toBe(seed.stageId);
  });

  test("com reason: vira proposta e o rótulo do card mostra o motivo", async () => {
    const t = setup();
    const { seed, toolResult, actions, lead } = await runSuggestTurn(t, [
      { kind: "tool", name: "moveThisLead", args: { stageName: "Perdido", reason: "achou caro" } },
      { kind: "tool", name: "replyToCustomer", args: { text: "Entendo, obrigado pelo retorno!" } },
    ]);
    expect(toolResult?.content).toContain("proposto_para_aprovacao_humana");
    const move = actions.find((a) => a.name === "moveThisLead");
    expect(move?.label).toBe('Mover o lead para "Perdido" — motivo: achou caro');
    // Proposta não move nada: quem move é a aprovação humana.
    expect(lead!.stageId).toBe(seed.stageId);
  });

  test("chave de motivo: só é oferecida com REPORTS_V2 ligada; desconhecida não impede a proposta", async () => {
    const responses = (lossReasonKey: string): StubResponse[] => [
      { kind: "tool", name: "moveThisLead", args: { stageName: "Perdido", reason: "achou caro", lossReasonKey } },
      { kind: "tool", name: "replyToCustomer", args: { text: "Entendo, obrigado pelo retorno!" } },
    ];
    const off = await runSuggestTurn(setup(), responses("caro"));
    expect(Object.keys(off.moveTool.parameters.properties)).toEqual(["stageName", "reason"]);
    expect(off.moveTool.description).toContain("(lead perdido) o campo reason é obrigatório.");
    expect(off.actions.find((a) => a.name === "moveThisLead")?.label).toBe('Mover o lead para "Perdido" — motivo: achou caro');

    vi.stubEnv("REPORTS_V2", "on");
    const on = await runSuggestTurn(setup(), responses("price"));
    expect(on.moveTool.parameters.properties.lossReasonKey.enum).toEqual([...DEFAULT_LOST_REASONS]);
    expect(on.actions.find((a) => a.name === "moveThisLead")?.label).toBe('Mover o lead para "Perdido" — motivo: Preço · achou caro');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Meta Messaging F3: follow-up no Instagram/Messenger — janela com margem,
// cap próprio (50), opt-out por IDENTIDADE e "pare" que não silencia o
// atendente.
describe("follow-up no Instagram/Messenger (F3)", () => {
  const IG_ID = "1000000000000003";
  const IGSID = "1000000000000004";
  const PAGE_ID = "1000000000000001";

  /** Converte a conversa do seed padrão para Instagram (contato SEM telefone). */
  async function seedInstagram(
    t: TestConvex<typeof schema>,
    opts?: Parameters<typeof seedFollowUpOrg>[1] & { withIdentity?: boolean }
  ) {
    const seed = await seedFollowUpOrg(t, opts);
    const extra = await t.run(async (ctx) => {
      const now = Date.now();
      const org = (await ctx.db.get(seed.organizationId))!;
      await ctx.db.patch(seed.organizationId, {
        settings: { ...org.settings, modules: { metaMessaging: true } },
      });
      const connectionId = await ctx.db.insert("metaConnections", {
        organizationId: seed.organizationId,
        authMethod: "facebook_login",
        tokenKind: "page",
        tokenEncrypted: "fake-ciphertext",
        tokenLast4: "oken",
        pageId: PAGE_ID,
        pageName: "Página",
        igAccountId: IG_ID,
        scopes: [],
        authState: "ok",
        connectedByMemberId: seed.adminId,
        createdAt: now,
        updatedAt: now,
      });
      const instagramId = await ctx.db.insert("channelConfigs", {
        organizationId: seed.organizationId,
        channel: "instagram",
        displayName: "@conta",
        status: "active",
        metaConnectionId: connectionId,
        instagramAccountId: IG_ID,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.patch(seed.contactId, { phone: undefined });
      const identityId =
        opts?.withIdentity === false
          ? null
          : await ctx.db.insert("contactChannelIdentities", {
              organizationId: seed.organizationId,
              contactId: seed.contactId,
              channelConfigId: instagramId,
              kind: "instagram",
              externalId: IGSID,
              profileFetchedAt: now,
              createdAt: now,
            });
      await ctx.db.patch(seed.conversationId, {
        channel: "instagram",
        channelConfigId: instagramId,
        channelProvider: "instagram",
      });
      return { instagramId, identityId, connectionId };
    });
    return {
      ...seed,
      configId: extra.instagramId,
      identityId: extra.identityId,
      connectionId: extra.connectionId,
    };
  }

  const PSID = "1000000000000002";

  /** Mesmo contato também no Messenger da mesma Página: 2ª identidade e 2ª conversa. */
  async function addMessenger(t: TestConvex<typeof schema>, seed: Awaited<ReturnType<typeof seedInstagram>>) {
    const extra = await t.run(async (ctx) => {
      const now = Date.now();
      const messengerId = await ctx.db.insert("channelConfigs", {
        organizationId: seed.organizationId,
        channel: "messenger",
        displayName: "Página",
        status: "active",
        metaConnectionId: seed.connectionId,
        messengerPageId: PAGE_ID,
        createdAt: now,
        updatedAt: now,
      });
      const messengerIdentityId = await ctx.db.insert("contactChannelIdentities", {
        organizationId: seed.organizationId,
        contactId: seed.contactId,
        channelConfigId: messengerId,
        kind: "messenger",
        externalId: PSID,
        profileFetchedAt: now,
        createdAt: now,
      });
      const messengerConversationId = await ctx.db.insert("conversations", {
        organizationId: seed.organizationId,
        leadId: seed.leadId,
        channel: "messenger",
        channelConfigId: messengerId,
        channelProvider: "messenger",
        status: "active",
        lastInboundAt: now,
        messageCount: 1,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("messages", {
        organizationId: seed.organizationId,
        conversationId: messengerConversationId,
        leadId: seed.leadId,
        direction: "inbound",
        senderType: "contact",
        content: "oi pelo messenger",
        contentType: "text",
        isInternal: false,
        createdAt: now,
      });
      return { messengerId, messengerIdentityId, messengerConversationId };
    });
    return extra;
  }

  async function followUpOfConversation(t: TestConvex<typeof schema>, conversationId: Id<"conversations">) {
    const rows = (await followUpsOf(t)).filter((f) => f.conversationId === conversationId);
    expect(rows).toHaveLength(1);
    return rows[0];
  }

  test("cap diário próprio: 50 no Instagram/Messenger, WhatsApp intacto", async () => {
    const { resolveFollowUpSettings, DEFAULT_DAILY_CAP_META_MESSAGING } = await import("./lib/followUpSettings");
    expect(DEFAULT_DAILY_CAP_META_MESSAGING).toBe(50);
    expect(resolveFollowUpSettings(undefined, "instagram").dailyCap).toBe(50);
    expect(resolveFollowUpSettings(undefined, "messenger").dailyCap).toBe(50);
    expect(resolveFollowUpSettings(undefined, "meta").dailyCap).toBe(100);
    expect(resolveFollowUpSettings(undefined, "bridge").dailyCap).toBe(30);
    expect(resolveFollowUpSettings({ followUps: { mode: "send", dailyCap: 7 } }, "instagram").dailyCap).toBe(7);
  });

  test("cap 50 é aplicado no fire do Instagram", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { followUps: { mode: "send" }, mode: "autopilot" });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    await t.run(async (ctx) =>
      ctx.db.insert("channelPacing", {
        organizationId: seed.organizationId,
        channelConfigId: seed.configId,
        nextDispatchAt: Date.now(),
        followUpDaily: { day: new Date(Date.now()).toISOString().slice(0, 10), sent: 50 },
      })
    );
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result.reason).toBe("teto_diario");
    expect(await queueItems(t)).toHaveLength(0);
  });

  test("fire fora da janela: degrada para RASCUNHO (nada sai)", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { mode: "autopilot", followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await t.run(async (ctx) => ctx.db.patch(seed.conversationId, { lastInboundAt: Date.now() - 2 * DAY_MS }));
    await advanceToFireTime(t, followUp);

    const fired = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(fired.ok).toBe(true);
    await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi! **Conseguiu** fazer o pix?" } },
    ]);
    const all = await t.run(async (ctx) => ctx.db.query("messages").collect());
    const draft = all.find((m) => m.isInternal && m.metadata?.aiDraft);
    expect(draft).toBeTruthy();
    expect(draft!.content).toContain("Oi! Conseguiu fazer o pix?");
    expect(all.filter((m) => m.direction === "outbound" && !m.isInternal)).toHaveLength(0);
  });

  test("fire dentro da margem de 15 min também vira rascunho", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { mode: "autopilot", followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    // Janela da Meta ainda aberta por 10 min — mas dentro da margem da IA.
    await t.run(async (ctx) =>
      ctx.db.patch(seed.conversationId, { lastInboundAt: Date.now() - (DAY_MS - 10 * 60 * 1000) })
    );
    const fired = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(fired.ok).toBe(true);
    await runQueuedTurn(t, [{ kind: "tool", name: "replyToCustomer", args: { text: "Oi! Tudo certo?" } }]);
    const all = await t.run(async (ctx) => ctx.db.query("messages").collect());
    expect(all.find((m) => m.isInternal && m.metadata?.aiDraft)).toBeTruthy();
    expect(all.filter((m) => m.direction === "outbound" && !m.isInternal)).toHaveLength(0);
  });

  test("planner avisa com a cópia do canal quando o prazo cai fora da janela", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { followUps: { mode: "send" } });
    const result = await armDefault(t, seed, { dueAtLocal: "2026-09-24T09:00" });
    expect(String(result.aviso)).toContain("janela da Meta (24 h, ou 7 dias por anúncio) do Instagram");
    expect(String(result.aviso)).toContain("a IA só envia se o cliente escrever de novo");
  });

  test("contato SEM telefone e identidade com opt-out: cancela, não pula em silêncio", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { mode: "autopilot", followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await t.run(async (ctx) => ctx.db.patch(seed.identityId!, { optedOutAt: Date.now(), optOutSource: "keyword" }));
    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result).toEqual({ ok: false, reason: "opt_out" });
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated).toMatchObject({ status: "canceled", reasonCode: "opt_out" });
    expect(await queueItems(t)).toHaveLength(0);
  });

  test("contato SEM telefone e sem opt-out: segue a cadeia normalmente", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { mode: "autopilot", followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    // A conversa precisa estar dentro da janela da Meta no disparo.
    await t.run(async (ctx) => ctx.db.patch(seed.conversationId, { lastInboundAt: Date.now() - HOUR_MS }));
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result).toEqual({ ok: true, reason: null });
  });

  test("sem identidade no config da conversa: falha fechado (needs_human)", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { mode: "autopilot", followUps: { mode: "send" }, withIdentity: false });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(result).toEqual({ ok: false, reason: "sem_identidade" });
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated!.status).toBe("needs_human");
    expect(describeFollowUpReason("sem_identidade")).not.toBe("sem_identidade");
  });

  test('"pare" no Instagram: marca a identidade, cancela o follow-up e NÃO silencia o atendente', async () => {
    const t = setup();
    const seed = await seedInstagram(t, { mode: "autopilot", followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    expect(followUp.schedulerFnId).toBeTruthy();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        throw new Error(`fetch inesperado: ${String(input)}`);
      })
    );

    await t.action(internal.metaMessaging.internalIngestEvent, {
      configId: seed.configId,
      event: {
        surface: "instagram",
        accountId: IG_ID,
        kind: "message",
        userId: IGSID,
        mid: "mid_pare_0001",
        timestamp: Date.now(),
        text: "Pare",
        attachments: [],
      },
    });

    const identity = await t.run(async (ctx) => ctx.db.get(seed.identityId!));
    expect(identity).toMatchObject({ optOutSource: "keyword" });
    expect(identity!.optedOutAt).toBeTypeOf("number");
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated).toMatchObject({ status: "canceled", reasonCode: "opt_out" });
    // O runAt armado foi cancelado junto (desfecho único).
    const fireJobs = await scheduledNamed(t, "attendantFollowUp");
    expect(fireJobs.filter((j) => j._id === followUp.schedulerFnId)).toHaveLength(0);

    // O atendente NÃO foi silenciado: o contato não ganhou aiOptOut e o
    // próprio "pare" ainda entra na fila do turno reativo.
    const contact = await t.run(async (ctx) => ctx.db.get(seed.contactId));
    expect(contact!.aiOptOut).toBeUndefined();
    const pare = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((m) => m.externalId === "mid_pare_0001")
    );
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: pare!._id });
    expect((await queueItems(t)).filter((i) => i.status === "pending" && i.origin !== "follow_up")).toHaveLength(1);

    // Audit sem o id inteiro do cliente.
    const audit = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").collect()).find((a) => a.entityType === "contact")
    );
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toContain(IGSID);

    // Inbound posterior NÃO reverte; só o caminho manual.
    await t.action(internal.metaMessaging.internalIngestEvent, {
      configId: seed.configId,
      event: {
        surface: "instagram", accountId: IG_ID, kind: "message", userId: IGSID,
        mid: "mid_depois_0002", timestamp: Date.now(), text: "na verdade quero saber o preço", attachments: [],
      },
    });
    expect((await t.run(async (ctx) => ctx.db.get(seed.identityId!)))!.optedOutAt).toBeTypeOf("number");
    const cleared = await t.mutation(internal.metaMessaging.internalClearIdentityOptOut, {
      identityId: seed.identityId!,
    });
    expect(cleared).toEqual({ cleared: true });
    expect((await t.run(async (ctx) => ctx.db.get(seed.identityId!)))!.optedOutAt).toBeUndefined();
  });

  test("palavra de opt-out só vale sozinha na mensagem", async () => {
    const { isMetaOptOutKeyword } = await import("./metaMessaging");
    expect(isMetaOptOutKeyword("PARE")).toBe(true);
    expect(isMetaOptOutKeyword(" parar! ")).toBe(true);
    expect(isMetaOptOutKeyword("Stop")).toBe(true);
    expect(isMetaOptOutKeyword("sair")).toBe(true);
    expect(isMetaOptOutKeyword("pare de me mandar promoção amanhã? não, pode mandar")).toBe(false);
    expect(isMetaOptOutKeyword("quero sair às 18h")).toBe(false);
  });

  test("duas identidades do mesmo contato: opt-out no Instagram não afeta o Messenger no fire", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { mode: "autopilot", followUps: { mode: "send" } });
    const ms = await addMessenger(t, seed);
    await armDefault(t, seed);
    await armDefault(t, { ...seed, conversationId: ms.messengerConversationId });
    const igFollowUp = await followUpOfConversation(t, seed.conversationId);
    const msFollowUp = await followUpOfConversation(t, ms.messengerConversationId);
    await t.run(async (ctx) => ctx.db.patch(seed.identityId!, { optedOutAt: Date.now(), optOutSource: "keyword" }));

    await advanceToFireTime(t, msFollowUp);
    await t.run(async (ctx) => {
      await ctx.db.patch(ms.messengerConversationId, { lastInboundAt: Date.now() - HOUR_MS });
      await ctx.db.patch(seed.conversationId, { lastInboundAt: Date.now() - HOUR_MS });
    });
    const msResult = await t.mutation(internal.attendantFollowUp.fire, { followUpId: msFollowUp._id });
    expect(msResult).toEqual({ ok: true, reason: null });

    await advanceToFireTime(t, igFollowUp);
    const igResult = await t.mutation(internal.attendantFollowUp.fire, { followUpId: igFollowUp._id });
    expect(igResult).toEqual({ ok: false, reason: "opt_out" });
  });

  test("duas identidades: internalMarkIdentityOptOut cancela só o follow-up do config daquela identidade", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { followUps: { mode: "send" } });
    const ms = await addMessenger(t, seed);
    await armDefault(t, seed);
    await armDefault(t, { ...seed, conversationId: ms.messengerConversationId });

    const result = await t.mutation(internal.metaMessaging.internalMarkIdentityOptOut, {
      identityId: seed.identityId!,
      source: "keyword",
    });
    expect(result).toEqual({ marked: true, canceledFollowUps: 1 });
    expect((await followUpOfConversation(t, seed.conversationId)).status).toBe("canceled");
    expect((await followUpOfConversation(t, ms.messengerConversationId)).status).toBe("scheduled");
    const msIdentity = await t.run(async (ctx) => ctx.db.get(ms.messengerIdentityId));
    expect(msIdentity!.optedOutAt).toBeUndefined();

    // Idempotente: marcar de novo não duplica audit nem acha mais nada.
    const again = await t.mutation(internal.metaMessaging.internalMarkIdentityOptOut, {
      identityId: seed.identityId!,
      source: "keyword",
    });
    expect(again).toEqual({ marked: false, canceledFollowUps: 0 });
    const audits = await t.run(async (ctx) =>
      (await ctx.db.query("auditLogs").collect()).filter((a) => a.entityType === "contact")
    );
    expect(audits).toHaveLength(1);
  });

  test('"pare" no Messenger: marca a identidade do Messenger e não toca a do Instagram', async () => {
    const t = setup();
    const seed = await seedInstagram(t, { followUps: { mode: "send" } });
    const ms = await addMessenger(t, seed);
    await armDefault(t, seed);
    await armDefault(t, { ...seed, conversationId: ms.messengerConversationId });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: unknown) => {
        throw new Error(`fetch inesperado: ${String(input)}`);
      })
    );

    await t.action(internal.metaMessaging.internalIngestEvent, {
      configId: ms.messengerId,
      event: {
        surface: "messenger",
        accountId: PAGE_ID,
        kind: "message",
        userId: PSID,
        mid: "mid_pare_ms_0001",
        timestamp: Date.now(),
        text: "PARAR",
        attachments: [],
      },
    });

    const msIdentity = await t.run(async (ctx) => ctx.db.get(ms.messengerIdentityId));
    expect(msIdentity).toMatchObject({ optOutSource: "keyword" });
    expect(msIdentity!.optedOutAt).toBeTypeOf("number");
    const igIdentity = await t.run(async (ctx) => ctx.db.get(seed.identityId!));
    expect(igIdentity!.optedOutAt).toBeUndefined();
    expect((await followUpOfConversation(t, ms.messengerConversationId))).toMatchObject({
      status: "canceled",
      reasonCode: "opt_out",
    });
    expect((await followUpOfConversation(t, seed.conversationId)).status).toBe("scheduled");
  });

  test("cópia por canal: janela_24h do Instagram no follow-up, no comentário e na notificação", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { followUps: { mode: "send" } });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await t.run(async (ctx) => {
      await resolveFollowUpOutcome(ctx as never, followUp._id, { kind: "needs_human", reason: "janela_24h" });
    });
    const updated = await t.run(async (ctx) => ctx.db.get(followUp._id));
    expect(updated).toMatchObject({
      status: "needs_human",
      reasonCode: "janela_24h",
      reason: "a janela de atendimento do Instagram está fechada",
    });
    const comments = await t.run(async (ctx) => ctx.db.query("taskComments").collect());
    expect(comments.some((c) => c.content.includes("janela de atendimento do Instagram"))).toBe(true);
    expect(comments.some((c) => c.content.includes("WhatsApp"))).toBe(false);
    const notes = await notificationsOf(t);
    expect(notes.length).toBeGreaterThan(0);
    expect(notes.every((n) => (n.body ?? "").includes("janela de atendimento do Instagram"))).toBe(true);

    // A tela da tarefa recebe o nome do canal.
    const summary = await asUser(t, seed.adminUserId).query(api.attendantFollowUp.getForTask, {
      taskId: followUp.taskId,
    });
    expect(summary?.channelLabel).toBe("Instagram");

    // WhatsApp mantém a cópia de sempre.
    expect(describeFollowUpReason("janela_24h")).toBe("a janela de 24h do WhatsApp está fechada");
    expect(describeFollowUpReason("janela_24h", "WhatsApp")).toBe("a janela de 24h do WhatsApp está fechada");
    expect(describeFollowUpReason("janela_24h", "Messenger")).toBe("a janela de atendimento do Messenger está fechada");
  });

  test("planner do Messenger cita a janela da Meta (24 h, ou 7 dias por anúncio)", async () => {
    const t = setup();
    const seed = await seedInstagram(t, { followUps: { mode: "send" } });
    const ms = await addMessenger(t, seed);
    const result = await armDefault(t, { ...seed, conversationId: ms.messengerConversationId }, {
      dueAtLocal: "2026-09-24T09:00",
    });
    expect(String(result.aviso)).toContain("janela da Meta (24 h, ou 7 dias por anúncio) do Messenger");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Caso de PROD (19/12/2026): no turno de follow-up a IA chamou `requestHandoff`;
// o repasse pendente acionou `handoff_pendente` e a IA ficou ~35 h muda para o
// cliente. No follow-up, pedir a equipe vira TAREFA (`needs_human`,
// `ia_pediu_equipe`) pela porta única — nunca repasse.
describe("follow-up: pedir a equipe vira tarefa, nunca repasse", () => {
  async function seedWebhook(t: TestConvex<typeof schema>, organizationId: Id<"organizations">) {
    await t.run(async (ctx) => {
      await ctx.db.insert("webhooks", {
        organizationId,
        name: "Assinante de teste",
        url: "https://example.test/hook",
        events: ["*"],
        secret: "segredo-de-teste",
        isActive: true,
        createdAt: Date.now(),
      });
    });
  }

  async function cancelPendingJobs(t: TestConvex<typeof schema>) {
    await t.run(async (ctx) => {
      const jobs = await ctx.db.system.query("_scheduled_functions").collect();
      for (const job of jobs) {
        if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
      }
    });
    await t.finishInProgressScheduledFunctions();
  }

  async function fireFollowUp(
    t: TestConvex<typeof schema>,
    opts?: Parameters<typeof seedFollowUpOrg>[1] & { scheduling?: boolean }
  ) {
    const seed = await seedFollowUpOrg(t, opts);
    if (opts?.scheduling) {
      // Módulo de agenda ligado: o guard de afirmação vale em todo turno 1:1, inclusive o de follow-up (as tools de horário não).
      await t.run(async (ctx) => {
        const org = (await ctx.db.get(seed.organizationId))!;
        await ctx.db.patch(seed.organizationId, {
          settings: { ...org.settings, modules: { ...(org.settings.modules ?? {}), scheduling: true } },
        });
        await ctx.db.insert("schedSettings", {
          organizationId: seed.organizationId,
          ai: { claimJudge: false },
          updatedAt: Date.now(),
        });
      });
    }
    await seedWebhook(t, seed.organizationId);
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    const fired = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    expect(fired.ok).toBe(true);
    return { seed, followUp };
  }

  const handoffsOf = (t: TestConvex<typeof schema>) => t.run(async (ctx) => ctx.db.query("handoffs").collect());
  const aiOutbound = (t: TestConvex<typeof schema>) =>
    t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound" && m.senderType === "ai")
    );
  const leadOf = (t: TestConvex<typeof schema>, seed: Seed) => t.run(async (ctx) => ctx.db.get(seed.leadId));
  const webhookEvents = (t: TestConvex<typeof schema>) =>
    t.run(async (ctx) =>
      (await ctx.db.system.query("_scheduled_functions").collect())
        .filter((f) => f.name.includes("webhookTrigger") && f.state.kind === "pending")
        .map((f) => (f.args[0] as { event?: string }).event)
    );
  /** Resultados das tools que voltaram ao modelo (mensagens `role:"tool"` da última chamada). */
  const toolResultsOf = (fetchMock: ReturnType<typeof vi.fn>): Array<Record<string, unknown>> => {
    const last = fetchMock.mock.calls.at(-1)?.[1] as { body?: string } | undefined;
    const body = JSON.parse(last?.body ?? "{}");
    return (body.messages ?? [])
      .filter((m: { role: string }) => m.role === "tool")
      .map((m: { content: string }) => JSON.parse(m.content));
  };

  /** O cliente escreve de novo depois do follow-up: o inbound é ELEGÍVEL (nada de `handoff_pendente`)? */
  async function customerWritesAgain(t: TestConvex<typeof schema>, seed: Seed) {
    vi.setSystemTime(Date.now() + 5 * 60_000);
    const messageId = await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.patch(seed.conversationId, { lastInboundAt: now });
      return await ctx.db.insert("messages", {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        direction: "inbound",
        senderType: "contact",
        content: "oi, pode me ajudar com outra coisa?",
        contentType: "text",
        isInternal: false,
        createdAt: now,
      });
    });
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    return (await queueItems(t)).find((i) => i.triggerMessageId === messageId);
  }

  async function expectTeamNotified(t: TestConvex<typeof schema>, seed: Seed, followUpId: Id<"aiFollowUps">) {
    expect(await handoffsOf(t), "follow-up NUNCA abre repasse").toHaveLength(0);
    expect((await leadOf(t, seed))!.handoffState).toBeUndefined();
    const fu = (await t.run(async (ctx) => ctx.db.get(followUpId)))!;
    expect(fu.status).toBe("needs_human");
    expect(fu.reasonCode).toBe("ia_pediu_equipe");
    expect(fu.reason).toMatch(/^a IA pediu ajuda da equipe/);
    expect(fu.reason).not.toContain("ia_pediu_equipe");
    const task = (await tasksOf(t))[0];
    expect(task.status).toBe("pending");
    // Lead da IA, sem dono humano: a tarefa sai da IA e fica sem responsável (o sino avisa quem responde o inbox).
    expect(task.assignedTo).toBeUndefined();
    const bell = (await notificationsOf(t)).filter((n) => n.type === "ai_followup_needs_human");
    expect(bell.length).toBeGreaterThan(0);
    expect(bell[0].memberId).toBe(seed.adminId);
    expect(bell[0].title).toBe("A IA pediu ajuda da equipe no follow-up");
    expect(bell[0].body).not.toContain("ia_pediu_equipe");
    const comments = await t.run(async (ctx) => ctx.db.query("taskComments").collect());
    const comment = comments.find((c) => c.content.startsWith("A IA pediu ajuda da equipe"));
    expect(comment, "comentário com o motivo novo, não 'não conseguiu'").toBeTruthy();
    expect(comment!.content).toContain("Se a IA também respondeu o cliente, confira a conversa");
    expect(comment!.content).not.toMatch(/mensagem enviada/i);
    expect(await webhookEvents(t)).toContain("task.followup_needs_human");
    return { fu, comment: comment!, bell: bell[0] };
  }

  test("autopilot: requestHandoff sozinho → equipe avisada por tarefa, sem repasse, e o próximo inbound é ELEGÍVEL", async () => {
    const t = setup();
    const { seed, followUp } = await fireFollowUp(t, { mode: "autopilot", followUps: { mode: "send" } });

    const { fetchMock, itemId } = await runQueuedTurn(t, [
      {
        kind: "tool",
        name: "requestHandoff",
        args: {
          reason: "Cliente quer falar com o dono sobre desconto. Contato https://exemplo.com.br/x ou 11 98888-7777.",
          // Pontuação final ("?") sai antes de compor a frase: nada de "…?. A tarefa voltou".
          summary: "Davi Moreira pediu condição especial, dá pra ver?",
        },
      },
      { kind: "empty" },
    ]);

    const { fu, bell, comment } = await expectTeamNotified(t, seed, followUp._id);
    expect(fu.reason).toMatch(/Davi Moreira pediu condição especial, dá pra ver$/);
    expect(comment.content).toContain("dá pra ver. A tarefa voltou para a equipe.");
    expect(comment.content).not.toMatch(/[?!]\./);
    // Texto do modelo saneado NO EXECUTOR: sem URL nem telefone, e no corpo do sino também.
    expect(fu.reason).toContain("Cliente quer falar com o dono sobre desconto");
    expect(fu.reason).not.toContain("exemplo.com.br");
    expect(fu.reason).not.toContain("98888");
    expect(bell.body).not.toContain("98888");
    // O modelo é informado do que aconteceu (não "repasse_criado").
    expect(toolResultsOf(fetchMock)).toContainEqual({ status: "equipe_avisada" });
    // Turno sem mensagem, mas DECIDIDO: item `done`, sem `modelo_sem_resposta` por cima, sem nudge.
    const item = (await t.run(async (ctx) => ctx.db.get(itemId)))!;
    expect(item.status).toBe("done");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await aiOutbound(t)).toHaveLength(0);

    // O cliente responde: a IA atende (antes: item `skipped` com `handoff_pendente`).
    const next = await customerWritesAgain(t, seed);
    expect(next).toBeTruthy();
    expect(next!.error).not.toBe("handoff_pendente");
    expect(next!.status).toBe("pending");
    await cancelPendingJobs(t);
  });

  test("CENTRAL: resposta + requestHandoff na mesma rodada, entrega confirmada → sai UMA mensagem e o follow-up fica needs_human", async () => {
    const t = setup();
    const { seed, followUp } = await fireFollowUp(t, { mode: "autopilot", followUps: { mode: "send" } });

    await runQueuedTurn(t, [
      {
        kind: "tools",
        calls: [
          { name: "replyToCustomer", args: { text: "Oi! Vou chamar alguém da equipe para falar com você sobre o desconto." } },
          { name: "requestHandoff", args: { reason: "Cliente quer condição especial", summary: "Pediu desconto" } },
        ],
      },
      { kind: "empty" },
    ]);

    // A resposta do turno SAI mesmo com o follow-up já terminal: o commit não olha o estado do follow-up.
    const sent = await aiOutbound(t);
    expect(sent).toHaveLength(1);
    expect(sent[0].content).toContain("Vou chamar alguém da equipe");
    expect((sent[0].metadata?.followUp as { followUpId?: string })?.followUpId).toBe(followUp._id);
    const committed = (await t.run(async (ctx) => ctx.db.get(followUp._id)))!;
    expect(committed.status).toBe("needs_human");
    expect(committed.resultMessageId).toBe(sent[0]._id);

    // Gancho de entrega: sem a recusa, `lateOk` reabriria needs_human → done e o pedido de gente sumiria.
    await t.mutation(internal.whatsapp.internalMarkDispatched, { messageId: sent[0]._id, wamid: "wamid.CENTRAL" });
    await t.mutation(internal.whatsapp.internalMarkDispatched, { messageId: sent[0]._id, wamid: "wamid.CENTRAL" });

    await expectTeamNotified(t, seed, followUp._id);
    expect(await aiOutbound(t), "nada de mensagem duplicada").toHaveLength(1);
    // A porta também recusa a entrega tardia forçada para este motivo (defesa em profundidade).
    await t.run(async (ctx) =>
      resolveFollowUpOutcome(ctx, followUp._id, { kind: "done", messageId: sent[0]._id, force: true })
    );
    expect((await t.run(async (ctx) => ctx.db.get(followUp._id)))!.status).toBe("needs_human");
    expect((await tasksOf(t))[0].status).toBe("pending");
    await cancelPendingJobs(t);
  });

  test("modo rascunho: resposta + requestHandoff → rascunho com o texto, tarefa com a equipe; aceitar envia e NÃO conclui", async () => {
    const t = setup();
    const { seed, followUp } = await fireFollowUp(t, { followUps: { mode: "draft" } });

    await runQueuedTurn(t, [
      {
        kind: "tools",
        calls: [
          { name: "replyToCustomer", args: { text: "Oi! Vou pedir para a equipe te chamar." } },
          { name: "requestHandoff", args: { reason: "Cliente pediu um humano", summary: "Quer falar com uma pessoa" } },
        ],
      },
      { kind: "empty" },
    ]);

    await expectTeamNotified(t, seed, followUp._id);
    const draft = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).find((m) => m.isInternal && m.metadata?.aiDraft)
    );
    expect(draft, "a resposta do turno vira rascunho mesmo com o follow-up já terminal").toBeTruthy();
    expect(draft!.content).toContain("Vou pedir para a equipe te chamar");
    expect(await aiOutbound(t)).toHaveLength(0);

    await asUser(t, seed.adminUserId).mutation(api.attendant.acceptAiDraft, { draftMessageId: draft!._id });
    const sent = await t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter((m) => m.direction === "outbound")
    );
    expect(sent).toHaveLength(1);
    await t.mutation(internal.whatsapp.internalMarkDispatched, { messageId: sent[0]._id, wamid: "wamid.DRAFT" });
    const fu = (await t.run(async (ctx) => ctx.db.get(followUp._id)))!;
    expect(fu.status).toBe("needs_human");
    expect((await tasksOf(t))[0].status).toBe("pending");

    const next = await customerWritesAgain(t, seed);
    expect(next!.status).toBe("pending");
    await cancelPendingJobs(t);
  });

  test("resolveFollowUp(not_needed) e depois requestHandoff na MESMA run → needs_human vence (tarefa reaberta)", async () => {
    const t = setup();
    const { seed, followUp } = await fireFollowUp(t, { mode: "autopilot", followUps: { mode: "send" } });

    await runQueuedTurn(t, [
      { kind: "tool", name: "resolveFollowUp", args: { outcome: "not_needed", reason: "parece resolvido" } },
      { kind: "tool", name: "requestHandoff", args: { reason: "Na verdade o cliente quer falar com alguém", summary: "Pediu gente" } },
      { kind: "empty" },
    ]);

    await expectTeamNotified(t, seed, followUp._id);
    const task = (await tasksOf(t))[0];
    expect(task.completedAt).toBeUndefined();
    await cancelPendingJobs(t);
  });

  test("not_needed de uma run ANTERIOR não é reaberto (terminal continua terminal fora da mesma run)", async () => {
    const t = setup();
    const { followUp } = await fireFollowUp(t, { mode: "autopilot", followUps: { mode: "send" } });
    await t.run(async (ctx) => resolveFollowUpOutcome(ctx, followUp._id, { kind: "not_needed", reason: "resolvido" }));
    vi.setSystemTime(Date.now() + 60_000);
    await t.run(async (ctx) =>
      resolveFollowUpOutcome(ctx, followUp._id, {
        kind: "needs_human",
        reason: "ia_pediu_equipe",
        sameRunSince: Date.now(),
      })
    );
    const fu = (await t.run(async (ctx) => ctx.db.get(followUp._id)))!;
    expect(fu.status).toBe("not_needed");
    expect((await tasksOf(t))[0].status).toBe("completed");
    await cancelPendingJobs(t);
  });

  test("agenda: requestHandoff numa rodada, 'já passei seu pedido para a equipe' na seguinte → passa o guard (equipe avisada)", async () => {
    const t = setup();
    const { seed, followUp } = await fireFollowUp(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
      scheduling: true,
    });

    const { fetchMock } = await runQueuedTurn(t, [
      { kind: "tool", name: "requestHandoff", args: { reason: "Cliente quer remarcar", summary: "Pediu outro dia" } },
      { kind: "tool", name: "replyToCustomer", args: { text: "Já passei seu pedido para a equipe, eles te chamam em breve." } },
    ]);

    const sent = await aiOutbound(t);
    expect(sent).toHaveLength(1);
    expect(sent[0].content).toContain("Já passei seu pedido para a equipe, eles te chamam em breve.");
    expect(fetchMock, "sem rodada descartada pelo guard (handoff_claim)").toHaveBeenCalledTimes(2);
    await expectTeamNotified(t, seed, followUp._id);
    await cancelPendingJobs(t);
  });

  test("agenda: afirmação barrada DUAS vezes no follow-up → texto seguro sai, equipe avisada por tarefa, sem repasse", async () => {
    const t = setup();
    const { seed, followUp } = await fireFollowUp(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
      scheduling: true,
    });

    const { fetchMock } = await runQueuedTurn(t, [
      { kind: "tool", name: "replyToCustomer", args: { text: "Pronto, seu horário está marcado para segunda às 10h!" } },
      { kind: "tool", name: "replyToCustomer", args: { text: "Agendado para segunda às 10h, te espero." } },
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const sent = await aiOutbound(t);
    expect(sent).toHaveLength(1);
    expect(sent[0].content).not.toContain("marcado para segunda");
    const { fu } = await expectTeamNotified(t, seed, followUp._id);
    expect(fu.reason).toContain("guard de agenda");

    await t.mutation(internal.whatsapp.internalMarkDispatched, { messageId: sent[0]._id, wamid: "wamid.SAFE" });
    expect((await t.run(async (ctx) => ctx.db.get(followUp._id)))!.status).toBe("needs_human");
    const next = await customerWritesAgain(t, seed);
    expect(next!.status).toBe("pending");
    await cancelPendingJobs(t);
  });

  test("follow-up CANCELADO no meio da run: requestHandoff devolve erro, ninguém é dado como avisado e 'já passei para a equipe' é barrado", async () => {
    const t = setup();
    const { seed, followUp } = await fireFollowUp(t, {
      mode: "autopilot",
      followUps: { mode: "send" },
      scheduling: true,
    });
    const item = (await queueItems(t)).find((i) => i.origin === "follow_up" && i.status === "pending")!;
    const fetchMock = stubLlmSequence([
      { kind: "tool", name: "requestHandoff", args: { reason: "Cliente quer remarcar", summary: "Pediu outro dia" } },
      { kind: "tool", name: "replyToCustomer", args: { text: "Já passei seu pedido para a equipe, eles te chamam em breve." } },
      { kind: "tool", name: "replyToCustomer", args: { text: "Já passei seu pedido para a equipe, eles te chamam em breve." } },
    ]);
    // A equipe cancela a tarefa DEPOIS do claim, enquanto o modelo pensa (1ª chamada): o follow-up vira `canceled`.
    const inner = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementationOnce(async (...callArgs: unknown[]) => {
      await t.run(async (ctx) =>
        resolveFollowUpOutcome(ctx, followUp._id, { kind: "canceled", reason: "tarefa_cancelada" })
      );
      return (inner as (...a: unknown[]) => Promise<Response>)(...callArgs);
    });
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });

    // O modelo ouviu o erro (não `equipe_avisada`).
    const secondCall = JSON.parse(((fetchMock.mock.calls[1] as unknown[] | undefined)?.[1] as { body: string }).body);
    const results = secondCall.messages.filter((m: { role: string }) => m.role === "tool").map((m: { content: string }) => JSON.parse(m.content));
    expect(results).toContainEqual({ error: "Falha ao avisar a equipe" });
    // Sem lastro, o guard descarta "já passei para a equipe" (rodada 2) e a nova tentativa (rodada 3): a frase nunca sai.
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect((await aiOutbound(t)).some((m) => m.content.includes("Já passei seu pedido"))).toBe(false);
    const fu = (await t.run(async (ctx) => ctx.db.get(followUp._id)))!;
    expect(fu.status).toBe("canceled");
    expect(await handoffsOf(t)).toHaveLength(0);
    expect((await notificationsOf(t)).filter((n) => n.type === "ai_followup_needs_human")).toHaveLength(0);
    void seed;
    await cancelPendingJobs(t);
  });

  test("internalFollowUpAskTeam: true só com needs_human gravado; false fora do escopo ou com follow-up já encerrado", async () => {
    const t = setup();
    const { seed, followUp } = await fireFollowUp(t, { mode: "autopilot", followUps: { mode: "send" } });
    const other = await t.run(async (ctx) => {
      const now = Date.now();
      const organizationId = await ctx.db.insert("organizations", {
        name: "Outra org",
        slug: "outra-org",
        settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
        createdAt: now,
        updatedAt: now,
      });
      const conversationId = await ctx.db.insert("conversations", {
        organizationId: seed.organizationId,
        leadId: seed.leadId,
        channel: "whatsapp",
        channelConfigId: seed.configId,
        status: "active",
        messageCount: 0,
        createdAt: now,
        updatedAt: now,
      });
      return { organizationId, conversationId };
    });
    const ask = (organizationId: Id<"organizations">, conversationId: Id<"conversations">) =>
      t.mutation(internal.attendantFollowUp.internalFollowUpAskTeam, {
        organizationId,
        conversationId,
        followUpId: followUp._id,
        detail: "quer falar com o dono",
        runStartedAt: Date.now(),
      });
    expect(await ask(other.organizationId, seed.conversationId), "outra org").toBe(false);
    expect(await ask(seed.organizationId, other.conversationId), "outra conversa").toBe(false);
    expect((await t.run(async (ctx) => ctx.db.get(followUp._id)))!.status).toBe("queued");

    expect(await ask(seed.organizationId, seed.conversationId)).toBe(true);
    // Já `needs_human` (pedido repetido na mesma run): continua verdade que a equipe tem a tarefa; o segundo detalhe é descartado.
    expect(await ask(seed.organizationId, seed.conversationId)).toBe(true);

    // Encerrado sem ser needs_human (ex.: tarefa cancelada): ninguém foi avisado.
    await armDefault(t, seed, { title: "Confirmar presença", dueAtLocal: "2026-09-23T09:00" });
    const second = (await followUpsOf(t)).find((f) => f._id !== followUp._id)!;
    await t.run(async (ctx) => resolveFollowUpOutcome(ctx, second._id, { kind: "canceled", reason: "tarefa_cancelada" }));
    expect(
      await t.mutation(internal.attendantFollowUp.internalFollowUpAskTeam, {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        followUpId: second._id,
        runStartedAt: Date.now(),
      })
    ).toBe(false);
    await cancelPendingJobs(t);
  });

  test("regressão: turno REATIVO (inbound) continua criando repasse ai_tool", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { mode: "autopilot" });
    const messageId = await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.patch(seed.conversationId, { lastInboundAt: now });
      return await ctx.db.insert("messages", {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        direction: "inbound",
        senderType: "contact",
        content: "quero falar com o responsável pelo financeiro",
        contentType: "text",
        isInternal: false,
        createdAt: now,
      });
    });
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    const item = (await queueItems(t)).find((i) => i.status === "pending")!;
    expect(item.origin).toBeUndefined();
    await t.run(async (ctx) => ctx.db.patch(item._id, { nextAttemptAt: Date.now() - 1_000 }));
    stubLlmSequence([
      { kind: "tool", name: "requestHandoff", args: { reason: "Assunto financeiro", summary: "Cliente pediu o financeiro" } },
      { kind: "empty" },
    ]);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });

    const hs = await handoffsOf(t);
    expect(hs).toHaveLength(1);
    expect(hs[0].origin).toBe("ai_tool");
    await cancelPendingJobs(t);
  });

  test("regressão: turno reativo que ABSORVEU um follow-up coalescido também cria repasse (e o follow-up re-arma)", async () => {
    const t = setup();
    const { seed, followUp } = await fireFollowUp(t, { mode: "autopilot", followUps: { mode: "send" } });
    const messageId = await t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.patch(seed.conversationId, { lastInboundAt: now });
      return await ctx.db.insert("messages", {
        organizationId: seed.organizationId,
        conversationId: seed.conversationId,
        leadId: seed.leadId,
        direction: "inbound",
        senderType: "contact",
        // Sem palavra-chave de repasse: o turno precisa chegar ao modelo.
        content: "oi, mudei de ideia sobre o pacote",
        contentType: "text",
        isInternal: false,
        createdAt: now,
      });
    });
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    const items = await queueItems(t);
    expect(items).toHaveLength(1);
    expect(items[0].origin, "o item do follow-up virou turno normal").toBeUndefined();
    await t.run(async (ctx) => ctx.db.patch(items[0]._id, { nextAttemptAt: Date.now() - 1_000 }));
    stubLlmSequence([
      { kind: "tool", name: "requestHandoff", args: { reason: "Cliente pediu uma pessoa", summary: "Quer atendimento humano" } },
      { kind: "empty" },
    ]);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: items[0]._id });

    const hs = await handoffsOf(t);
    expect(hs).toHaveLength(1);
    expect(hs[0].origin).toBe("ai_tool");
    const fu = (await t.run(async (ctx) => ctx.db.get(followUp._id)))!;
    expect(fu.reasonCode).not.toBe("ia_pediu_equipe");
    await cancelPendingJobs(t);
  });

  test("simulador com followUp: requestHandoff não cria repasse e o rótulo diz que a equipe é avisada por tarefa", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t, { mode: "autopilot", followUps: { mode: "send" } });
    stubLlmSequence([
      {
        kind: "tools",
        calls: [
          { name: "replyToCustomer", args: { text: "Oi! Vou chamar alguém da equipe para você." } },
          { name: "requestHandoff", args: { reason: "Cliente pediu um humano", summary: "Quer falar com uma pessoa" } },
        ],
      },
    ]);
    const result = await asUser(t, seed.adminUserId).action(api.attendant.simulateAttendant, {
      organizationId: seed.organizationId,
      agentMemberId: seed.agentId,
      transcript: [{ role: "customer" as const, content: "quero falar com uma pessoa" }],
      followUp: { title: "Retomar contato", note: "ver se ainda tem interesse" },
    });
    expect(result.error).toBeNull();
    expect(result.reply).toContain("Vou chamar alguém da equipe");
    expect(result.actions).toContain(SIM_FOLLOW_UP_TEAM_ACTION);
    expect(await handoffsOf(t)).toHaveLength(0);
    expect(await followUpsOf(t)).toHaveLength(0);
  });

  test("textos por motivo: comentário e sino de 'ia_pediu_equipe' × falha comum", async () => {
    const t = setup();
    const seed = await seedFollowUpOrg(t);
    await armDefault(t, seed);
    await armDefault(t, seed, { title: "Confirmar presença", dueAtLocal: "2026-09-23T09:00" });
    const [a, b] = (await followUpsOf(t)).sort((x, y) => x.dueAt - y.dueAt);
    await t.run(async (ctx) => {
      await resolveFollowUpOutcome(ctx, a._id, { kind: "needs_human", reason: "ia_pediu_equipe", detail: "quer falar com o dono" });
      await resolveFollowUpOutcome(ctx, b._id, { kind: "needs_human", reason: "falha_tecnica" });
    });
    const comments = await t.run(async (ctx) => ctx.db.query("taskComments").collect());
    const asked = comments.find((c) => c.taskId === a.taskId)!;
    const failed = comments.find((c) => c.taskId === b.taskId)!;
    expect(asked.content).toMatch(/^A IA pediu ajuda da equipe: quer falar com o dono\. A tarefa voltou para a equipe\. Se a IA também respondeu o cliente, confira a conversa: /);
    expect(failed.content).toBe("A IA não conseguiu fazer este follow-up: falha técnica na geração da resposta. A tarefa voltou para a equipe.");
    const bells = (await notificationsOf(t)).filter((n) => n.type === "ai_followup_needs_human");
    const askedBell = bells.find((n) => n.taskId === a.taskId)!;
    const failedBell = bells.find((n) => n.taskId === b.taskId)!;
    expect(askedBell.title).toBe("A IA pediu ajuda da equipe no follow-up");
    expect(askedBell.body).toBe("Cobrar comprovante · a IA pediu ajuda da equipe: quer falar com o dono");
    expect(failedBell.title).toBe("A IA não conseguiu fazer o follow-up");
    const fa = (await t.run(async (ctx) => ctx.db.get(a._id)))!;
    expect(fa.reasonCode).toBe("ia_pediu_equipe");
    expect(fa.reason).toBe("a IA pediu ajuda da equipe: quer falar com o dono");
    await cancelPendingJobs(t);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("fire durante a espera por resposta humana", () => {
  async function held(t: TestConvex<typeof schema>, hold: number | "until_returned") {
    const seed = await seedFollowUpOrg(t, { followUps: { mode: "send" }, mode: "autopilot" });
    await armDefault(t, seed);
    const followUp = await onlyFollowUp(t);
    await advanceToFireTime(t, followUp);
    const until = hold === "until_returned" ? Number.MAX_SAFE_INTEGER : Date.now() + hold * 60_000;
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(seed.organizationId))!;
      await ctx.db.patch(seed.organizationId, {
        settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, humanHold: { replyHoldMinutes: hold } } },
      });
      await ctx.db.patch(seed.conversationId, {
        aiPausedUntil: until,
        aiPauseInfo: { source: "human_reply", via: "device", at: Date.now() },
      });
    });
    const result = await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
    return { seed, result, until, updated: await onlyFollowUp(t) };
  }

  test("espera com prazo: adia para o vencimento em vez de virar tarefa de gente", async () => {
    const { result, until, updated } = await held(setup(), 30);
    expect(result.reason).toBe("adiado_ia_pausada");
    expect(updated.status).toBe("scheduled");
    expect(updated.nextFireAt).toBeGreaterThanOrEqual(until);
    expect(updated.deferrals).toBe(0);
  });

  test("'Executar agora' durante a espera: não enfileira, não remarca e não vira tarefa de gente", async () => {
    const t = setup();
    const { seed, updated: deferred } = await held(t, 30);
    const before = (await queueItems(t)).length;
    const result = await asUser(t, seed.adminUserId).mutation(api.attendantFollowUp.runNow, { followUpId: deferred._id });
    expect(result.ok).toBe(false);
    const after = await onlyFollowUp(t);
    expect(after.status).toBe("scheduled");
    expect(after.nextFireAt).toBe(deferred.nextFireAt);
    expect((await queueItems(t)).length).toBe(before);
  });

  test("até devolver: segue como antes, needs_human", async () => {
    const { result, updated } = await held(setup(), "until_returned");
    expect(result.reason).toBe("ia_pausada");
    expect(updated.status).toBe("needs_human");
  });
});

// ═══════════════════════════════════════════════════════════════════════════
describe("lead perdido não recebe retorno; ganho segue igual", () => {
  const SEND = { followUps: { mode: "send" as const }, mode: "autopilot" as const };

  async function armed(t: TestConvex<typeof schema>) {
    const seed = await seedFollowUpOrg(t, SEND);
    const closedStage = (name: string, order: number, won: boolean) =>
      t.run(async (ctx) =>
        ctx.db.insert("stages", {
          organizationId: seed.organizationId,
          boardId: seed.boardId,
          name,
          color: "#6366f1",
          order,
          isClosedWon: won,
          isClosedLost: !won,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      );
    const wonStageId = await closedStage("Ganho", 1, true);
    const lostStageId = await closedStage("Perdido", 2, false);
    await armDefault(t, seed);
    return { seed, wonStageId, lostStageId, followUp: await onlyFollowUp(t) };
  }

  const fire = (t: TestConvex<typeof schema>, followUp: Doc<"aiFollowUps">) =>
    t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });

  const sentByAi = (t: TestConvex<typeof schema>) =>
    t.run(async (ctx) =>
      (await ctx.db.query("messages").collect()).filter(
        (m) => m.direction === "outbound" && m.senderType === "ai"
      )
    );

  /** Fecha por escrita direta: prova o disparo sem a limpeza da porta de etapa. */
  const closeDirectly = (
    t: TestConvex<typeof schema>, leadId: Id<"leads">, stageId: Id<"stages">, closedType: "won" | "lost"
  ) => t.run(async (ctx) => ctx.db.patch(leadId, { stageId, closedAt: Date.now(), closedType }));

  const move = (t: TestConvex<typeof schema>, seed: Seed, stageId: Id<"stages">) =>
    asUser(t, seed.adminUserId).mutation(api.leads.moveLeadToStage, { leadId: seed.leadId, stageId });

  const aiMovesToLost = (t: TestConvex<typeof schema>, seed: Seed) =>
    t.mutation(internal.attendant.internalExecuteAttendantTool, {
      name: "moveThisLead",
      argsJson: JSON.stringify({ stageName: "Perdido", reason: "sem resposta" }),
      organizationId: seed.organizationId,
      agentMemberId: seed.agentId,
      conversationId: seed.conversationId,
      leadId: seed.leadId,
    });

  /** O retorno não saiu, e a equipe foi avisada com a tarefa em aberto. */
  async function expectBackToTeam(t: TestConvex<typeof schema>) {
    expect(await onlyFollowUp(t)).toMatchObject({ status: "needs_human", reasonCode: "lead_perdido" });
    expect(await queueItems(t)).toHaveLength(0);
    expect((await tasksOf(t))[0].status).toBe("pending");
    expect((await notificationsOf(t)).some((n) => n.type === "ai_followup_needs_human")).toBe(true);
  }

  test("disparo relê o lead: perdido por qualquer caminho = nada na fila, desfecho lead_perdido", async () => {
    const t = setup();
    const { seed, lostStageId, followUp } = await armed(t);
    vi.setSystemTime(Date.now() + HOUR_MS);
    await closeDirectly(t, seed.leadId, lostStageId, "lost");

    await advanceToFireTime(t, followUp);
    expect(await fire(t, followUp)).toEqual({ ok: false, reason: "lead_perdido" });

    expect(await onlyFollowUp(t)).toMatchObject({ status: "canceled", reasonCode: "lead_perdido" });
    expect(await queueItems(t)).toHaveLength(0);
    const task = (await tasksOf(t))[0];
    expect(task.status).toBe("cancelled");
    const comments = await t.run(async (ctx) => ctx.db.query("taskComments").collect());
    expect(comments.some((c) => c.taskId === task._id && c.content.includes("perdido"))).toBe(true);
  });

  test("mover para Perdido pela tela já cancela o retorno agendado", async () => {
    const t = setup();
    const { seed, lostStageId, followUp } = await armed(t);
    await move(t, seed, lostStageId);

    expect(await onlyFollowUp(t)).toMatchObject({ status: "canceled", reasonCode: "lead_perdido" });
    expect(await scheduledNamed(t, "attendantFollowUp")).toHaveLength(0);
    vi.setSystemTime(followUp.dueAt + HOUR_MS);
    expect((await fire(t, followUp)).ok).toBe(false);
    expect(await queueItems(t)).toHaveLength(0);
  });

  test("lead GANHO: nada é cancelado e o retorno é enviado (pós-venda)", async () => {
    const t = setup();
    const { seed, wonStageId, followUp } = await armed(t);
    await move(t, seed, wonStageId);
    expect((await onlyFollowUp(t)).status).toBe("scheduled");
    expect((await tasksOf(t))[0].status).toBe("pending");

    await advanceToFireTime(t, followUp);
    expect(await fire(t, followUp)).toEqual({ ok: true, reason: null });
    await runQueuedTurn(t, [{ kind: "tool", name: "replyToCustomer", args: { text: "Oi Marina! Conseguiu o pix?" } }]);
    expect(await sentByAi(t)).toHaveLength(1);
  });

  test("etapa desmarcada como perda, com closedAt antigo no lead: o retorno dispara", async () => {
    const t = setup();
    const { seed, lostStageId, followUp } = await armed(t);
    await closeDirectly(t, seed.leadId, lostStageId, "lost");
    await asUser(t, seed.adminUserId).mutation(api.boards.updateStage, { stageId: lostStageId, isClosedLost: false });
    expect((await t.run(async (ctx) => ctx.db.get(seed.leadId)))!.closedAt).toBeDefined();

    await advanceToFireTime(t, followUp);
    expect(await fire(t, followUp)).toEqual({ ok: true, reason: null });
  });

  test("a IA agenda e, no mesmo turno, fecha como perdido: a promessa volta para a equipe", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);
    vi.setSystemTime(Date.now() + 5_000);
    expect((await aiMovesToLost(t, seed)).status).toBe("movido");
    expect((await onlyFollowUp(t)).status).toBe("scheduled");

    await advanceToFireTime(t, followUp);
    expect((await fire(t, followUp)).reason).toBe("lead_perdido");
    await expectBackToTeam(t);
  });

  test("retorno antigo num lead que a IA fechou depois: cancelado no disparo", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);
    vi.setSystemTime(Date.now() + 2 * HOUR_MS);
    await aiMovesToLost(t, seed);
    await advanceToFireTime(t, followUp);
    await fire(t, followUp);
    expect((await onlyFollowUp(t)).status).toBe("canceled");
  });

  test("a IA fecha como perdido e, no mesmo turno, agenda: a tarefa já nasce da equipe", async () => {
    const t = setup();
    const { seed, lostStageId } = await armed(t);
    await t.run(async (ctx) => {
      for (const f of await ctx.db.query("aiFollowUps").collect()) await ctx.db.delete(f._id);
      for (const task of await ctx.db.query("tasks").collect()) await ctx.db.delete(task._id);
    });
    await aiMovesToLost(t, seed);
    expect((await t.run(async (ctx) => ctx.db.get(seed.leadId)))!.stageId).toBe(lostStageId);

    // O card do modo sugestão usa a mesma decisão.
    const preview = await t.query(internal.attendant.internalPreviewFollowUpSchedule, {
      organizationId: seed.organizationId,
      agentMemberId: seed.agentId,
      conversationId: seed.conversationId,
      argsJson: JSON.stringify({ title: "Cobrar comprovante", dueAtLocal: "2026-09-22T09:00" }),
      now: Date.now(),
    });
    expect(preview).toMatchObject({ aiExecutes: false });
    expect(describeAttendantAction("scheduleFollowUp", "{}", undefined, [], true)).toContain("para a equipe");

    const result = await armDefault(t, seed);
    expect(result).toMatchObject({ status: "tarefa_criada", executor: "team" });
    expect(String(result.aviso)).toContain("perdido");
    expect(await followUpsOf(t)).toHaveLength(0);
    const task = (await tasksOf(t))[0];
    expect(task.status).toBe("pending");
    expect(task.assignedTo).not.toBe(seed.agentId);
  });

  test("mesmo instante (relógio congelado): agendado junto com o fechamento volta para a equipe", async () => {
    const t = setup();
    const { seed, lostStageId, followUp } = await armed(t);
    await closeDirectly(t, seed.leadId, lostStageId, "lost");
    expect((await t.run(async (ctx) => ctx.db.get(seed.leadId)))!.closedAt).toBe(followUp.createdAt);

    await advanceToFireTime(t, followUp);
    expect((await fire(t, followUp)).reason).toBe("lead_perdido");
    await expectBackToTeam(t);
  });

  test("remarcado depois do fechamento é promessa nova: volta para a equipe", async () => {
    const t = setup();
    const { seed, lostStageId, followUp } = await armed(t);
    vi.setSystemTime(Date.now() + 2 * HOUR_MS);
    await closeDirectly(t, seed.leadId, lostStageId, "lost");
    vi.setSystemTime(Date.now() + 2 * HOUR_MS);
    const remarcado = await t.mutation(internal.attendant.internalExecuteAttendantTool, {
      name: "resolveFollowUp",
      argsJson: JSON.stringify({ index: 1, outcome: "reschedule", dueAtLocal: "2026-09-23T09:00" }),
      organizationId: seed.organizationId,
      agentMemberId: seed.agentId,
      conversationId: seed.conversationId,
      leadId: seed.leadId,
    });
    expect(remarcado.status).toBe("remarcado");

    await advanceToFireTime(t, followUp);
    expect((await fire(t, followUp)).reason).toBe("lead_perdido");
    await expectBackToTeam(t);
  });

  test("tarefa criada por pessoa e entregue à IA volta para quem criou, com aviso", async () => {
    const t = setup();
    const { seed, lostStageId, followUp } = await armed(t);
    await t.run(async (ctx) => ctx.db.patch(followUp.taskId, { createdBy: seed.adminId }));
    vi.setSystemTime(Date.now() + 2 * HOUR_MS);
    await move(t, seed, lostStageId);

    await expectBackToTeam(t);
    expect((await tasksOf(t))[0].assignedTo).toBe(seed.adminId);
  });

  test("adoptTask recusa em lead perdido", async () => {
    const t = setup();
    const { seed, lostStageId, followUp } = await armed(t);
    await t.run(async (ctx) => ctx.db.delete(followUp._id));
    await closeDirectly(t, seed.leadId, lostStageId, "lost");
    const result = await asUser(t, seed.adminUserId).mutation(api.attendantFollowUp.adoptTask, { taskId: followUp.taskId });
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("perdido") });
  });

  test("mover entre etapas abertas não mexe no retorno, e ele dispara", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);
    const openStageId = await t.run(async (ctx) =>
      ctx.db.insert("stages", {
        organizationId: seed.organizationId, boardId: seed.boardId, name: "Proposta", color: "#6366f1", order: 3,
        isClosedWon: false, isClosedLost: false, createdAt: Date.now(), updatedAt: Date.now(),
      })
    );
    await asUser(t, seed.adminUserId).mutation(api.leads.moveLeadToStage, { leadId: seed.leadId, stageId: openStageId });

    await advanceToFireTime(t, followUp);
    expect(await fire(t, followUp)).toEqual({ ok: true, reason: null });
    await runQueuedTurn(t, [{ kind: "tool", name: "replyToCustomer", args: { text: "Oi Marina! Conseguiu?" } }]);
    expect(await sentByAi(t)).toHaveLength(1);
  });

  /** Dispara, e roda `during` no meio da geração (depois do claim, antes do commit). */
  async function runWithEventDuringTurn(
    t: TestConvex<typeof schema>,
    followUp: Doc<"aiFollowUps">,
    during: () => Promise<unknown>
  ) {
    await advanceToFireTime(t, followUp);
    expect((await fire(t, followUp)).ok).toBe(true);
    const item = (await queueItems(t)).find((i) => i.origin === "follow_up")!;
    const llm = stubLlmSequence([
      { kind: "tool", name: "replyToCustomer", args: { text: "Oi Marina! Conseguiu fazer o pix?" } },
    ]);
    let ran = false;
    vi.stubGlobal("fetch", async () => {
      if (!ran) {
        ran = true;
        await during();
      }
      return await llm();
    });
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });
    expect(ran).toBe(true);
    return item._id;
  }

  test.each(["perdido", "arquivado"] as const)(
    "lead %s enquanto a IA escrevia o retorno: a mensagem não sai",
    async (how) => {
      const t = setup();
      const { seed, lostStageId, followUp } = await armed(t);
      const asAdmin = asUser(t, seed.adminUserId);
      const itemId = await runWithEventDuringTurn(t, followUp, () =>
        how === "perdido"
          ? asAdmin.mutation(api.leads.moveLeadToStage, { leadId: seed.leadId, stageId: lostStageId })
          : asAdmin.mutation(api.leads.bulkArchiveLeads, {
              organizationId: seed.organizationId, leadIds: [seed.leadId], archived: true,
            })
      );

      expect(await sentByAi(t)).toHaveLength(0);
      const reasonCode = how === "perdido" ? "lead_perdido" : "lead_arquivado";
      expect(await onlyFollowUp(t)).toMatchObject({ status: "canceled", reasonCode });
      const item = await t.run(async (ctx) => ctx.db.get(itemId));
      expect(item).toMatchObject({ status: "skipped", error: reasonCode });
      const runtime = await t.run(async (ctx) =>
        ctx.db.query("conversationRuntime").withIndex("by_conversation", (q) => q.eq("conversationId", seed.conversationId)).first()
      );
      expect(runtime?.aiTurnLock).toBeUndefined();
    }
  );

  test("a própria IA fecha o lead no turno do retorno: a despedida dela ainda sai", async () => {
    const t = setup();
    const { seed, followUp } = await armed(t);
    await advanceToFireTime(t, followUp);
    await fire(t, followUp);
    await runQueuedTurn(t, [
      {
        kind: "tools",
        calls: [
          { name: "moveThisLead", args: { stageName: "Perdido", reason: "sem resposta" } },
          { name: "replyToCustomer", args: { text: "Tudo bem, Marina. Fico à disposição!" } },
        ],
      },
    ]);

    const lead = await t.run(async (ctx) => ctx.db.get(seed.leadId));
    expect(lead!.closedType).toBe("lost");
    expect(await sentByAi(t)).toHaveLength(1);
    expect((await onlyFollowUp(t)).status).toBe("queued"); // conclui na entrega
  });

  test("fechar o lead com a mensagem já comprometida não troca o desfecho da entrega", async () => {
    const t = setup();
    const { seed, lostStageId, followUp } = await armed(t);
    await advanceToFireTime(t, followUp);
    await fire(t, followUp);
    await runQueuedTurn(t, [{ kind: "tool", name: "replyToCustomer", args: { text: "Oi Marina!" } }]);
    await move(t, seed, lostStageId);
    expect((await onlyFollowUp(t)).status).toBe("queued");
  });
});
