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
