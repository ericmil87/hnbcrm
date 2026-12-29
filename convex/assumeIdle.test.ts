/// <reference types="vite/client" />
/**
 * "A IA retoma quando quem assumiu deixa o cliente sem resposta" (`lib/assumeIdle.ts`,
 * `humanHold.internalAssumeIdleWake`).
 *
 * Trava: opção desligada não agenda nem escreve; o relógio começa na primeira mensagem sem resposta (ou no
 * "assumir", se posterior); o passivo não acorda; só pausa de PESSOA volta; repasse pendente fica com a equipe.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { resolvePermissions } from "./lib/permissions";
import { trackT } from "./lib/pendingJobs.test-helper";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

// 12h em São Paulo, terça-feira.
const NOW = Date.UTC(2026, 11, 1, 15, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;
const FOREVER = Number.MAX_SAFE_INTEGER;

let t: TestConvex<typeof schema>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("HANDOFF_ACCEPT_ON_REPLY", "");
  t = trackT(convexTest(schema, modules));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

type SeedOpts = {
  /** `null` = opção desligada. */
  idle?: number | null;
  provider?: "meta" | "bridge";
  schedule?: { timezone: string; startHour: number; endHour: number };
};

let seeded = 0;
async function seed(opts: SeedOpts = {}) {
  const n = ++seeded;
  const idle = opts.idle === undefined ? 60 : opts.idle;
  return await t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", { email: `davi${n}@exemplo.test` });
    const organizationId = await ctx.db.insert("organizations", {
      name: "Conta", slug: `conta-volta-${n}`,
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now, updatedAt: now,
    });
    const humanId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Davi Moreira", role: "admin", type: "human",
      status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(organizationId, {
      settings: {
        timezone: "America/Sao_Paulo", currency: "BRL",
        aiConfig: {
          enabled: true, autoAssign: false, handoffThreshold: 0.8,
          lgpdAck: { acceptedAt: now, acceptedBy: humanId },
          bridgeAiAck: { acceptedAt: now, acceptedBy: humanId },
          // Ligada um dia antes: o passivo é o que veio antes disso.
          ...(idle !== null ? { humanHold: { assumeIdleMinutes: idle, assumeIdleSince: now - 24 * HOUR } } : {}),
        },
      },
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Atendente", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "autopilot", ...(opts.schedule ? { schedule: opts.schedule } : {}) },
      createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: opts.provider ?? "bridge", displayName: "Numero", status: "active",
      phoneNumberId: `pn_idle_${n}`, createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Davi", lastName: "Moreira", tags: [], createdAt: now, updatedAt: now });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Davi Moreira", contactId, boardId, stageId, assignedTo: agentId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
      lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active",
      lastInboundAt: now, messageCount: 0, createdAt: now, updatedAt: now,
    });
    return { organizationId, userId, humanId, agentId, configId, contactId, leadId, conversationId, boardId, stageId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

const asUser = (s: Seed) => t.withIdentity({ subject: `${s.userId}|s1` });
const conversationOf = (s: Seed) => t.run(async (ctx) => (await ctx.db.get(s.conversationId))!);
const leadOf = (s: Seed) => t.run(async (ctx) => (await ctx.db.get(s.leadId))!);
const runtimeOf = (s: Seed) =>
  t.run(async (ctx) =>
    ctx.db.query("conversationRuntime").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).first()
  );
const scheduled = (needle: string) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (f) => f.name.includes(needle) && f.state.kind === "pending"
    )
  );
const wakes = () => scheduled("internalAssumeIdleWake");
const requeued = async () => (await scheduled("internalEnqueueFromInbound")).map((f) => (f.args[0] as any).messageId);
const notices = () =>
  t.run(async (ctx) =>
    (await ctx.db.query("notifications").collect()).filter((n) => n.type === "conversation_returned_to_ai")
  );
const returnAudits = () =>
  t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((a) => a.metadata?.source === "assume_idle"));

/** Mensagem do cliente + o gatilho da IA (o que o ingest agenda). */
async function fromClient(s: Seed, content = "Quanto custa?") {
  const messageId = await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(s.conversationId, { lastInboundAt: now });
    // leadContact: customer (teste)
    return await ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "inbound",
      senderType: "contact", content, contentType: "text", isInternal: false, createdAt: now,
    });
  });
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  return messageId;
}

const assume = (s: Seed) => asUser(s).mutation(api.conversations.assumeConversation, { conversationId: s.conversationId });
const reply = (s: Seed) =>
  asUser(s).mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "Já respondo.", isInternal: false });

/** Assume e, um minuto depois, o cliente escreve: o caso comum. */
async function assumedWithWaitingClient(opts: SeedOpts = {}) {
  const s = await seed(opts);
  await assume(s);
  vi.setSystemTime(NOW + MIN);
  const messageId = await fromClient(s);
  return { s, messageId, due: NOW + MIN + (opts.idle ?? 60) * MIN };
}

/** Roda o despertar armado no instante dele (ou depois). */
async function fire(s: Seed, at?: number) {
  const wakeAt = (await runtimeOf(s))!.assumeIdle!.wakeAt!;
  vi.setSystemTime(at ?? wakeAt);
  await t.mutation(internal.humanHold.internalAssumeIdleWake, { conversationId: s.conversationId, wakeAt });
}

async function expectStillWithPerson(s: Seed) {
  expect((await conversationOf(s)).aiPausedUntil).toBe(FOREVER);
  expect((await leadOf(s)).assignedTo).toBe(s.humanId);
  expect(await notices()).toEqual([]);
  expect(await returnAudits()).toEqual([]);
}

describe("opção desligada", () => {
  test("assumir com o cliente esperando não agenda nem escreve nada da volta", async () => {
    const s = await seed({ idle: null });
    await fromClient(s);
    await assume(s);
    vi.setSystemTime(NOW + MIN);
    await fromClient(s);
    expect(await wakes()).toEqual([]);
    expect((await runtimeOf(s))?.assumeIdle).toBeUndefined();
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
  });
});

describe("vencimento", () => {
  test("devolve pela porta de sempre, avisa o dono, registra e enfileira a resposta", async () => {
    const { s, messageId, due } = await assumedWithWaitingClient();
    expect(await wakes()).toHaveLength(1);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(due);
    const enqueuedBefore = (await requeued()).length;

    await fire(s);

    const conversation = await conversationOf(s);
    expect(conversation.aiPausedUntil).toBeUndefined();
    expect(conversation.aiResumedAt).toBe(due);
    expect(conversation.aiAutoReturnAt).toBeUndefined();
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
    expect((await requeued()).slice(enqueuedBefore)).toEqual([messageId]);

    const [notice] = await notices();
    expect(notice.memberId).toBe(s.humanId);
    expect(notice.title).toBe("A IA voltou a atender Davi Moreira");

    const [audit] = await returnAudits();
    expect(audit.actorType).toBe("system");
    expect(audit.actorId).toBeUndefined();
    expect(audit.changes).toEqual({ before: { assignedTo: s.humanId }, after: { assignedTo: s.agentId } });
    const activity = await t.run(async (ctx) =>
      (await ctx.db.query("activities").collect()).find((a) => a.metadata?.source === "assume_idle")
    );
    expect(activity!.actorType).toBe("system");

    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
    const pending = await t.run(async (ctx) =>
      (await ctx.db.query("aiReplyQueue").collect()).filter((i) => i.status === "pending")
    );
    expect(pending).toHaveLength(1);
    vi.setSystemTime(pending[0].nextAttemptAt);
    const claimed: any = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: pending[0]._id, runId: "r1" });
    expect(claimed.kind).toBe("run");
  });

  test("o cliente já esperando conta a partir do assumir", async () => {
    const s = await seed();
    await fromClient(s);
    vi.setSystemTime(NOW + 3 * HOUR);
    await assume(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 4 * HOUR);
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
  });

  test("aceitar um repasse com o cliente esperando também começa a contar", async () => {
    const s = await seed();
    await fromClient(s);
    const handoffId = await t.run(async (ctx) =>
      ctx.db.insert("handoffs", {
        organizationId: s.organizationId, leadId: s.leadId, conversationId: s.conversationId,
        fromMemberId: s.agentId, reason: "Pediu uma pessoa", status: "pending", suggestedActions: [], createdAt: Date.now(),
      })
    );
    vi.setSystemTime(NOW + 5 * MIN);
    await asUser(s).mutation(api.handoffs.acceptHandoff, { handoffId });
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 65 * MIN);
  });

  test("o cliente escreve de novo: o relógio fica na primeira mensagem sem resposta", async () => {
    const { s, due } = await assumedWithWaitingClient();
    vi.setSystemTime(NOW + 40 * MIN);
    const second = await fromClient(s, "Alguém aí?");
    expect(await wakes()).toHaveLength(1);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(due);
    const before = (await requeued()).length;
    await fire(s);
    expect((await requeued()).slice(before)).toEqual([second]);
  });

  test("resposta humana zera: nada volta, e a próxima pergunta recomeça a contagem", async () => {
    const { s } = await assumedWithWaitingClient();
    vi.setSystemTime(NOW + 10 * MIN);
    await reply(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
    await fire(s);
    await expectStillWithPerson(s);
    expect((await runtimeOf(s))!.assumeIdle!.wakeAt).toBeUndefined();

    vi.setSystemTime(NOW + 2 * HOUR);
    await fromClient(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 3 * HOUR);
  });

  test("respondeu e o cliente escreveu antes do despertar antigo: ele rearma no prazo novo", async () => {
    const { s } = await assumedWithWaitingClient();
    vi.setSystemTime(NOW + 10 * MIN);
    await reply(s);
    vi.setSystemTime(NOW + 30 * MIN);
    await fromClient(s);
    await fire(s);
    await expectStillWithPerson(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 90 * MIN);
  });

  test("assumir de novo reinicia a contagem", async () => {
    const { s } = await assumedWithWaitingClient();
    vi.setSystemTime(NOW + 50 * MIN);
    await assume(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 110 * MIN);
    await fire(s);
    await expectStillWithPerson(s);
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
  });

  test("24 h: a mensagem com mais de 12 h ainda é respondida no vencimento", async () => {
    const { s } = await assumedWithWaitingClient({ idle: 1440 });
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
  });

  test("fora do horário espera a abertura", async () => {
    // Expediente 8h–13h (São Paulo); o prazo de 12 h venceria às 0h01 e a abertura é às 8h.
    const { s } = await assumedWithWaitingClient({ idle: 720, schedule: { timezone: "America/Sao_Paulo", startHour: 8, endHour: 13 } });
    const opening = Date.UTC(2026, 11, 2, 11, 0);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(opening);
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
  });

  test("abertura longe demais da mensagem (mais de prazo + 12 h): não promete", async () => {
    const { s } = await assumedWithWaitingClient({ schedule: { timezone: "America/Sao_Paulo", startHour: 8, endHour: 13 } });
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
    expect(await wakes()).toEqual([]);
  });
});

describe("não acorda o passivo", () => {
  test("mensagem anterior à opção ligada nunca volta, mesmo assumindo depois", async () => {
    const s = await seed({ idle: null });
    await fromClient(s);
    vi.setSystemTime(NOW + HOUR);
    await asUser(s).mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, assumeIdleMinutes: 60 });
    await assume(s);
    expect(await wakes()).toEqual([]);
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();

    vi.setSystemTime(NOW + 2 * HOUR);
    await fromClient(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 3 * HOUR);
  });

  test("desligar com o despertar armado cancela", async () => {
    const { s } = await assumedWithWaitingClient();
    await asUser(s).mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, assumeIdleMinutes: null });
    const view = await asUser(s).query(api.conversations.getConversationById, { conversationId: s.conversationId });
    expect(view!.aiAutoReturnAt).toBeUndefined();
    await fire(s);
    await expectStillWithPerson(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
  });
});

describe("o que fica com a equipe", () => {
  type Change = (s: Seed) => Promise<void>;
  const cases: Array<[string, Change]> = [
    ["repasse pendente", async (s) => {
      await t.run(async (ctx) => {
        await ctx.db.insert("handoffs", {
          organizationId: s.organizationId, leadId: s.leadId, conversationId: s.conversationId,
          fromMemberId: s.agentId, reason: "Pediu uma pessoa", status: "pending", suggestedActions: [], createdAt: Date.now(),
        });
      });
    }],
    ["conversa arquivada", async (s) => {
      await t.run(async (ctx) => ctx.db.patch(s.conversationId, { archivedAt: Date.now() }));
    }],
    ["lead fechado", async (s) => {
      await t.run(async (ctx) => ctx.db.patch(s.leadId, { closedAt: Date.now(), closedType: "won" }));
    }],
    ["lead arquivado", async (s) => {
      await t.run(async (ctx) => ctx.db.patch(s.leadId, { archivedAt: Date.now() }));
    }],
    ["atendente em 'sugerir'", async (s) => {
      await t.run(async (ctx) => ctx.db.patch(s.agentId, { agentProfile: { kind: "attendant", mode: "suggest" } }));
    }],
    ["opt-out de IA", async (s) => {
      await t.run(async (ctx) => ctx.db.patch(s.contactId, { aiOptOut: true }));
    }],
    ["suspeita de robô", async (s) => {
      await t.run(async (ctx) =>
        ctx.db.patch(s.conversationId, {
          botSuspicion: { at: Date.now(), source: "heuristic", reason: "teste" },
        })
      );
    }],
  ];
  test.each(cases)("%s não volta", async (_name, change) => {
    const { s } = await assumedWithWaitingClient();
    await change(s);
    await fire(s);
    await expectStillWithPerson(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
  });

  test("API oficial com a janela de 24 h fechada no vencimento: não promete", async () => {
    const { s } = await assumedWithWaitingClient({ idle: 1440, provider: "meta" });
    expect(await wakes()).toEqual([]);
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
  });

  test("membro removido: a conversa volta e ninguém é avisado", async () => {
    const { s } = await assumedWithWaitingClient();
    await t.run(async (ctx) => ctx.db.patch(s.humanId, { status: "inactive", userId: undefined }));
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
    expect(await notices()).toEqual([]);
  });

  test("pausa de agente de integração não é 'assumir'", async () => {
    const s = await seed();
    const actor = await t.run(async (ctx) => (await ctx.db.get(s.humanId))!);
    const { setAiPausedCore } = await import("./conversations");
    await t.run(async (ctx) =>
      setAiPausedCore(ctx, { conversation: (await ctx.db.get(s.conversationId))!, member: actor, paused: true, via: "api", agent: true })
    );
    vi.setSystemTime(NOW + MIN);
    await fromClient(s);
    expect(await wakes()).toEqual([]);
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
  });

  test("'Pausar IA' de uma pessoa também conta", async () => {
    const s = await seed();
    await asUser(s).mutation(api.conversations.setAiPaused, { conversationId: s.conversationId, paused: true });
    vi.setSystemTime(NOW + MIN);
    await fromClient(s);
    await fire(s);
    expect((await conversationOf(s)).aiPausedUntil).toBeUndefined();
  });
});

describe("configuração e visões", () => {
  const set = (s: Seed, assumeIdleMinutes: number | null) =>
    asUser(s).mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, assumeIdleMinutes });
  const stored = (s: Seed) => t.run(async (ctx) => (await ctx.db.get(s.organizationId))!.settings.aiConfig!.humanHold);

  test("valores fora da lista são recusados; ligar grava o corte, trocar mantém, desligar remove", async () => {
    const s = await seed({ idle: null });
    for (const bad of [0, 15, 30, 90, 2880]) await expect(set(s, bad)).rejects.toThrow("Prazo inválido");
    await set(s, 60);
    expect(await stored(s)).toEqual({ assumeIdleMinutes: 60, assumeIdleSince: NOW });
    vi.setSystemTime(NOW + HOUR);
    await set(s, 240);
    expect(await stored(s)).toEqual({ assumeIdleMinutes: 240, assumeIdleSince: NOW });
    await asUser(s).mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, replyHoldMinutes: 30 });
    expect(await stored(s)).toEqual({ replyHoldMinutes: 30, assumeIdleMinutes: 240, assumeIdleSince: NOW });
    const status = await asUser(s).query(api.aiSettings.getAiStatus, { organizationId: s.organizationId });
    expect(status.humanHold).toEqual({ replyHoldMinutes: 30, assumeIdleMinutes: 240 });
    await set(s, null);
    expect(await stored(s)).toEqual({ replyHoldMinutes: 30 });
  });

  test("a lista e a conversa devolvem o instante; a outra conta não é afetada", async () => {
    const { s, due } = await assumedWithWaitingClient();
    const [row] = await asUser(s).query(api.conversations.getConversations, { organizationId: s.organizationId });
    expect((row as any).aiAutoReturnAt).toBe(due);
    const view = await asUser(s).query(api.conversations.getConversationById, { conversationId: s.conversationId });
    expect(view!.aiAutoReturnAt).toBe(due);

    const other = await seed({ idle: null });
    await expect(
      asUser(other).mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, assumeIdleMinutes: null })
    ).rejects.toThrow();
    await assume(other);
    await fromClient(other);
    expect((await runtimeOf(other))?.assumeIdle).toBeUndefined();
    expect(await wakes()).toHaveLength(1);
  });

  test("quem não gerencia configurações não liga", async () => {
    const s = await seed({ idle: null });
    await t.run(async (ctx) => ctx.db.patch(s.humanId, { role: "agent", permissions: resolvePermissions("agent") }));
    await expect(set(s, 60)).rejects.toThrow();
  });
});

// ── Na dúvida a conversa fica com a pessoa ──

const addHuman = (s: Seed, name: string, patch: Record<string, unknown> = {}) =>
  t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}${++seeded}@exemplo.test` });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId: s.organizationId, userId, name, role: "admin", type: "human", status: "active",
      createdAt: now, updatedAt: now, ...patch,
    });
    return { userId, memberId };
  });

const noWake = async (s: Seed) => {
  expect(await wakes()).toEqual([]);
  expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
};

/** Inbound pela porta de entrada de verdade (webchat: canal que a chave de agente ainda pode usar). */
async function receive(s: Seed, extra: Record<string, unknown>) {
  await t.run(async (ctx) => ctx.db.patch(s.conversationId, { channel: "webchat", channelConfigId: undefined }));
  return await t.mutation(internal.conversations.internalReceiveMessage, {
    organizationId: s.organizationId, leadId: s.leadId, channel: "webchat", content: "Quanto custa?", ...extra,
  });
}

describe("pediu uma pessoa e ainda espera", () => {
  test("aceitar o repasse sem escrever não devolve (senão abriria outro, em laço)", async () => {
    const s = await seed();
    await fromClient(s, "Quero falar com um atendente");
    const handoff = await t.run(async (ctx) => (await ctx.db.query("handoffs").collect())[0]);
    expect(handoff.status).toBe("pending");
    vi.setSystemTime(NOW + 5 * MIN);
    await asUser(s).mutation(api.handoffs.acceptHandoff, { handoffId: handoff._id });
    await noWake(s);
    vi.setSystemTime(NOW + 10 * MIN);
    await fromClient(s, "Oi?");
    await noWake(s);
    expect((await leadOf(s)).assignedTo).toBe(s.humanId);
  });
});

describe("mensagem que nunca iria à IA não é cliente esperando", () => {
  test.each([
    ["REST de chave agente", async (s: Seed) => ({ viaApiReceive: true, actorMemberId: s.agentId })],
    ["skipAiEnqueue", async () => ({ skipAiEnqueue: true })],
  ])("%s", async (_name, extra) => {
    const s = await seed();
    await receive(s, await extra(s));
    await assume(s);
    await noWake(s);
  });

  test("sem rastro na fila (ex.: 'sim' que só confirmou presença), mesmo depois de uma pergunta com rastro", async () => {
    const { s } = await assumedWithWaitingClient();
    vi.setSystemTime(NOW + 2 * MIN);
    await t.run(async (ctx) => {
      await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "inbound",
        senderType: "contact", content: "sim", contentType: "text", isInternal: false, createdAt: Date.now(),
      });
    });
    await fire(s);
    await expectStillWithPerson(s);
  });
});

describe("outra conversa do mesmo lead", () => {
  const sibling = (s: Seed, patch: Record<string, unknown>) =>
    t.run(async (ctx) =>
      ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: s.leadId, channel: "webchat", status: "active",
        messageCount: 0, createdAt: Date.now(), updatedAt: Date.now(), ...patch,
      })
    );
  const held = async (s: Seed) => {
    const { personHoldOnLead } = await import("./lib/personHold");
    return await t.run(async (ctx) => (await personHoldOnLead(ctx, (await ctx.db.get(s.leadId))!))?.kind ?? null);
  };

  test.each([
    ["assumida", { aiPausedUntil: FOREVER }],
    ["em espera por resposta", { aiPausedUntil: NOW + 5 * HOUR, aiPauseInfo: { source: "human_reply", via: "app", at: NOW } }],
  ])("%s: o lead não sai de quem a atende", async (_name, patch) => {
    const { s } = await assumedWithWaitingClient();
    await sibling(s, patch);
    await fire(s);
    await expectStillWithPerson(s);
    expect(await held(s)).toBe("held");
  });

  test("arquivada não conta, e depois da volta o lead deixa de estar com uma pessoa", async () => {
    const { s } = await assumedWithWaitingClient();
    await sibling(s, { aiPausedUntil: FOREVER, archivedAt: NOW });
    expect(await held(s)).toBe("held");
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
    expect(await held(s)).toBeNull();
  });
});

describe("teto de gastos e franquia do mês", () => {
  const usage = (s: Seed, patch: Record<string, unknown>) =>
    t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, {
        settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, ...patch } },
      });
      await ctx.db.insert("aiUsageMonthly", {
        organizationId: s.organizationId, month: "2026-12", costUsdMicros: 100_000_000,
        byKind: {}, promptTokens: 0, completionTokens: 0, runs: 1, conversations: 1, updatedAt: Date.now(),
      });
    });

  test.each([
    ["teto em R$ em 'block'", { spendCap: { mode: "block", monthlyBrl: 10 } }],
    ["limite mensal de conversas", { monthlyConversationBudget: 1 }],
  ])("%s: não devolve nem abre repasse", async (_name, patch) => {
    const { s } = await assumedWithWaitingClient();
    await usage(s, patch);
    await fire(s);
    await expectStillWithPerson(s);
    expect(await t.run(async (ctx) => ctx.db.query("handoffs").collect())).toEqual([]);
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
  });
});

describe("suspeita de robô que o enqueue marcaria", () => {
  test("o mesmo texto repetido pelo cliente: fica com a pessoa, sem marcar nada", async () => {
    const s = await seed();
    const text = "Seu atendimento foi registrado. Aguarde o retorno.";
    // Pingue-pongue com a IA antes de a pessoa assumir (direto no banco: o enqueue já marcaria).
    for (let i = 0; i < 3; i++) {
      await t.run(async (ctx) => {
        const base = { organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, contentType: "text" as const, isInternal: false };
        const at = NOW - (10 - 2 * i) * MIN;
        await ctx.db.insert("messages", { ...base, direction: "inbound", senderType: "contact", content: text, createdAt: at });
        await ctx.db.insert("messages", { ...base, direction: "outbound", senderType: "ai", senderId: s.agentId, content: "Posso ajudar?", createdAt: at + MIN });
      });
    }
    await assume(s);
    vi.setSystemTime(NOW + MIN);
    await fromClient(s, text);
    await fire(s);
    await expectStillWithPerson(s);
    expect((await conversationOf(s)).botSuspicion).toBeUndefined();
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
    expect(await t.run(async (ctx) => ctx.db.query("handoffs").collect())).toEqual([]);
  });
});

describe("rajada enquanto a IA gerava", () => {
  const insert = (s: Seed, content: string) =>
    t.run(async (ctx) =>
      ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "inbound",
        senderType: "contact", content, contentType: "text", isInternal: false, createdAt: Date.now(),
      })
    );

  test("B e C sem item na fila, o pós-turno re-enfileira só B: a volta arma e responde C", async () => {
    const s = await seed();
    await assume(s);
    vi.setSystemTime(NOW + MIN);
    await insert(s, "B: e o prazo?");
    vi.setSystemTime(NOW + 2 * MIN);
    const c = await insert(s, "C: e o valor?");
    vi.setSystemTime(NOW + 3 * MIN);
    await t.mutation(internal.attendant.internalCheckMissedInbound, { conversationId: s.conversationId, sinceTs: NOW });
    const [b] = await requeued();
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: b });
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 61 * MIN);
    const before = (await requeued()).length;
    await fire(s);
    expect((await requeued()).slice(before)).toEqual([c]);
  });
});

describe("pedido de pessoa por áudio", () => {
  test("a palavra-chave na transcrição também segura a volta", async () => {
    const { s, messageId } = await assumedWithWaitingClient();
    await t.run(async (ctx) =>
      ctx.db.patch(messageId, { content: "[áudio]", contentType: "audio", transcriptText: "quero falar com um atendente" })
    );
    await fire(s);
    await expectStillWithPerson(s);
  });
});

describe("atribuir responsável", () => {
  test("recomeça a contagem para quem recebeu", async () => {
    const { s } = await assumedWithWaitingClient();
    const other = await addHuman(s, "Bia");
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { departments: true } } });
    });
    vi.setSystemTime(NOW + 55 * MIN);
    await asUser(s).mutation(api.conversationRouting.assignConversation, {
      conversationId: s.conversationId, memberId: other.memberId,
    });
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 115 * MIN);
    await fire(s);
    await expectStillWithPerson(s);
  });
});

describe("transferência", () => {
  test("recomeça a contar para quem recebeu, e os dois são avisados", async () => {
    const { s } = await assumedWithWaitingClient();
    const other = await addHuman(s, "Bia");
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { departments: true } } });
    });
    vi.setSystemTime(NOW + 55 * MIN);
    await asUser(s).mutation(api.conversationRouting.transferConversation, {
      conversationId: s.conversationId, toMemberId: other.memberId,
    });
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 115 * MIN);
    await fire(s);
    await expectStillWithPerson(s);
    await fire(s);
    expect((await notices()).map((n) => n.memberId).sort()).toEqual([s.humanId, other.memberId].sort());
  });
});

describe("membro restrito (carteira)", () => {
  test("o aviso chega mesmo perdendo o acesso à conversa com a volta", async () => {
    const { s } = await assumedWithWaitingClient();
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { memberScope: true } } });
      await ctx.db.patch(s.humanId, { role: "agent" });
    });
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
    const list = await asUser(s).query(api.notifications.list, {
      organizationId: s.organizationId, paginationOpts: { numItems: 20, cursor: null },
    });
    const notice = list.page.find((n: any) => n.type === "conversation_returned_to_ai");
    expect(notice).toBeDefined();
    expect(notice!.conversationId).toBeUndefined();
    expect(notice!.body).toBe("O cliente ficou sem resposta por 1 h");
  });

  test("quem já não via a conversa antes da volta não recebe o nome do contato", async () => {
    const { s } = await assumedWithWaitingClient();
    await t.run(async (ctx) => {
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { memberScope: true } } });
      await ctx.db.patch(s.humanId, { role: "agent" });
      await ctx.db.patch(s.leadId, { assignedTo: s.agentId });
    });
    await fire(s);
    expect((await conversationOf(s)).aiPausedUntil).toBeUndefined();
    expect(await notices()).toEqual([]);
  });
});

describe("resposta agendada", () => {
  const schedule = (s: Seed, at: number) =>
    asUser(s).mutation(api.scheduledMessages.schedule, { conversationId: s.conversationId, content: "Mando às 14h.", scheduledAt: at });

  test("pendente: a volta espera por ela; cancelada, volta no despertar seguinte", async () => {
    const { s } = await assumedWithWaitingClient();
    const id = await schedule(s, NOW + 2 * HOUR);
    await fire(s);
    await expectStillWithPerson(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 2 * HOUR + 5 * MIN);
    await asUser(s).mutation(api.scheduledMessages.cancel, { scheduledMessageId: id });
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
  });

  test("entregue: apaga o 'volta às' e conta como resposta", async () => {
    const { s } = await assumedWithWaitingClient();
    const id = await schedule(s, NOW + 30 * MIN);
    vi.setSystemTime(NOW + 30 * MIN);
    await t.mutation(internal.scheduledMessages.deliver, { scheduledMessageId: id });
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
    await fire(s);
    await expectStillWithPerson(s);
  });
});

describe("Instagram", () => {
  const instagram = (idle: number) => async () => {
    const s = await seed({ idle });
    await t.run(async (ctx) => {
      const connectionId = await ctx.db.insert("metaConnections", {
        organizationId: s.organizationId, authMethod: "facebook_login", tokenKind: "page", tokenEncrypted: "fake-ciphertext",
        tokenLast4: "oken", pageId: "page-idle", pageName: "Página", igAccountId: "ig-idle", scopes: [], authState: "ok",
        connectedByMemberId: s.humanId, createdAt: Date.now(), updatedAt: Date.now(),
      });
      await ctx.db.patch(s.configId, { channel: "instagram", provider: undefined, metaConnectionId: connectionId });
      await ctx.db.patch(s.conversationId, { channel: "instagram" });
      const org = (await ctx.db.get(s.organizationId))!;
      await ctx.db.patch(s.organizationId, { settings: { ...org.settings, modules: { metaMessaging: true } } });
    });
    await assume(s);
    vi.setSystemTime(NOW + MIN);
    await fromClient(s);
    return s;
  };

  test("dentro da janela promete; no vencimento com a janela fechada, não", async () => {
    expect((await conversationOf(await instagram(60)())).aiAutoReturnAt).toBe(NOW + 61 * MIN);
    expect((await conversationOf(await instagram(1440)())).aiAutoReturnAt).toBeUndefined();
  });
});

describe("o que conta como resposta, e repetições", () => {
  test("resposta pelo celular zera", async () => {
    const { s } = await assumedWithWaitingClient();
    vi.setSystemTime(NOW + 10 * MIN);
    await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
      organizationId: s.organizationId, leadId: s.leadId, channelConfigId: s.configId,
      content: "Custa 100 reais.", externalId: "dev-idle-1", sentAt: Date.now(),
    });
    expect((await conversationOf(s)).aiAutoReturnAt).toBeUndefined();
    await fire(s);
    await expectStillWithPerson(s);
  });

  test("template zera", async () => {
    const { s } = await assumedWithWaitingClient({ provider: "meta" });
    vi.setSystemTime(NOW + 10 * MIN);
    await t.mutation(internal.conversations.internalSendTemplate, {
      conversationId: s.conversationId, teamMemberId: s.humanId, templateName: "retorno", languageCode: "pt_BR",
    });
    await fire(s);
    await expectStillWithPerson(s);
  });

  test("nota interna não conta: volta no mesmo prazo", async () => {
    const { s, due } = await assumedWithWaitingClient();
    vi.setSystemTime(NOW + 10 * MIN);
    await asUser(s).mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "Ver preço.", isInternal: true });
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(due);
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
  });

  test("o job rodando duas vezes com o mesmo wakeAt devolve uma vez só", async () => {
    const { s } = await assumedWithWaitingClient();
    const before = (await requeued()).length;
    const wakeAt = (await runtimeOf(s))!.assumeIdle!.wakeAt!;
    vi.setSystemTime(wakeAt);
    for (let i = 0; i < 2; i++) {
      await t.mutation(internal.humanHold.internalAssumeIdleWake, { conversationId: s.conversationId, wakeAt });
    }
    expect(await notices()).toHaveLength(1);
    expect(await returnAudits()).toHaveLength(1);
    expect((await requeued()).length).toBe(before + 1);
  });

  test("prazo trocado com o despertar armado: vale o novo", async () => {
    const { s } = await assumedWithWaitingClient();
    await asUser(s).mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, assumeIdleMinutes: 240 });
    await fire(s);
    await expectStillWithPerson(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 241 * MIN);
  });

  test("espera ao responder e volta depois de assumir na mesma conversa: a espera não arma a volta", async () => {
    const s = await seed();
    await asUser(s).mutation(api.aiSettings.setHumanHold, { organizationId: s.organizationId, replyHoldMinutes: 30 });
    await reply(s);
    vi.setSystemTime(NOW + MIN);
    await fromClient(s);
    await noWake(s);
    expect(await scheduled("humanHold:internalWake")).toHaveLength(1);
    await assume(s);
    expect((await conversationOf(s)).aiAutoReturnAt).toBe(NOW + 61 * MIN);
    await fire(s);
    expect((await leadOf(s)).assignedTo).toBe(s.agentId);
    expect((await conversationOf(s)).aiPausedUntil).toBeUndefined();
  });

  test("conversa de grupo nunca arma", async () => {
    const s = await seed();
    await t.run(async (ctx) => ctx.db.patch(s.conversationId, { kind: "group", aiPausedUntil: FOREVER }));
    const { armAssumeIdle } = await import("./lib/assumeIdle");
    await t.run(async (ctx) => armAssumeIdle(ctx, s.conversationId, { takeoverBy: s.humanId }));
    await noWake(s);
  });
});
