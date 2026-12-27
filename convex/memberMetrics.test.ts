/// <reference types="vite/client" />
/**
 * Equipe, Relatórios e Painel: rollup por pessoa `metricsMemberDaily` atrás da env `METRICS_MEMBER_ROLLUP`.
 *
 *  1. Env desligada: nenhum agendamento a mais e nenhuma linha.
 *  2. Env ligada: um agendamento por mensagem humana individual, em cada porta; IA, agente pela API, Copiloto,
 *     automática, grupo, nota interna e contato fora do comercial não agendam.
 *  3. A tarefa grava a linha certa: pessoa/aparelho, faixas de resposta, dia no fuso da conta.
 *  4. Ganhos e perdidos: pessoa do fechamento, valor por moeda, reabertura não desconta.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { getFunctionName } from "convex/server";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import type { OutboundContact } from "./lib/leadContact";
import { bumpMemberDaily } from "./lib/memberMetrics";
import { CLOSURES_PER_TASK, scheduleMemberClosures, type MemberClosure } from "./lib/metricsHooks";
import { withMessageSearch } from "./lib/messageSearch";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const at = (iso: string) => Date.parse(iso);
const DAY = "2026-12-08";

vi.setConfig({ testTimeout: 30_000 });

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at("2026-12-08T13:00:00Z"));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await cancelPendingJobs();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const enable = (value = "on") => {
  vi.stubEnv("METRICS_ROLLUP", "on"); // abre a espera (`awaitingReplySince`)
  vi.stubEnv("METRICS_MEMBER_ROLLUP", value);
};

async function seed(timezone = "America/Sao_Paulo") {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Equipe", slug: `org-equipe-${Math.random().toString(36).slice(2)}`,
      settings: { timezone, currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const member = async (name: string, role: "admin" | "agent" | "ai") => {
      const userId = role === "ai" ? undefined : await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, ...(userId ? { userId } : {}), name, role, type: role === "ai" ? "ai" : "human",
        status: "active", createdAt: now, updatedAt: now,
      });
      return { userId, memberId };
    };
    const admin = await member("Admin", "admin");
    const admin2 = await member("Outro admin", "admin");
    const agent = await member("Atendente", "agent");
    const ai = await member("Ana (IA)", "ai");
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stage = (name: string, order: number, isClosedWon = false, isClosedLost = false) =>
      ctx.db.insert("stages", { organizationId, boardId, name, color: "#6366f1", order, isClosedWon, isClosedLost, createdAt: now, updatedAt: now });
    const openStageId = await stage("Novo", 0);
    const wonStageId = await stage("Ganho", 1, true);
    const lostStageId = await stage("Perdido", 2, false, true);
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Alice", tags: [], phone: "15550000001", whatsappNumber: "15550000001", createdAt: now, updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead Alice", contactId, boardId, stageId: openStageId, value: 0, currency: "BRL",
      priority: "medium", temperature: "cold", tags: [], customFields: {}, conversationStatus: "new",
      stageEnteredAt: now, lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Número", status: "active", createdAt: now, updatedAt: now,
    });
    return { organizationId, admin, admin2, agent, ai, openStageId, wonStageId, lostStageId, contactId, leadId, configId };
  });
  const as = (userId: Id<"users"> | undefined) => t.withIdentity({ subject: `${userId}|s1` });
  return { ...s, asAdmin: as(s.admin.userId), asAgent: as(s.agent.userId) };
}
type Seed = Awaited<ReturnType<typeof seed>>;

// ── Agendados ───────────────────────────────────────────────────────────────

async function pendingJobs() {
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return jobs.filter((job) => job.state.kind === "pending");
}
async function cancelPendingJobs() {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
}
const isMemberJob = (job: { name: string }) => job.name.includes("internalBumpMemberDaily");
/** Quantos agendamentos `act` criou: todos, e os do rollup por pessoa. */
async function scheduledBy(act: () => Promise<unknown>) {
  const before = new Set((await pendingJobs()).map((j) => j._id));
  await act();
  const created = (await pendingJobs()).filter((j) => !before.has(j._id));
  return { all: created.length, member: created.filter(isMemberJob).length };
}
/** Executa só as tarefas do rollup (as demais, de envio e IA, são canceladas: não são o assunto aqui). */
async function runMemberJobs() {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending" && !isMemberJob(job)) await ctx.scheduler.cancel(job._id);
    }
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}
async function rows(s: Seed): Promise<Doc<"metricsMemberDaily">[]> {
  return await t.run((ctx) =>
    ctx.db.query("metricsMemberDaily").withIndex("by_organization_and_day_and_member", (q) => q.eq("organizationId", s.organizationId)).collect()
  );
}
const row = async (s: Seed, memberKey: string, day = DAY) => (await rows(s)).find((r) => r.memberKey === memberKey && r.day === day);

// ── Atos ────────────────────────────────────────────────────────────────────

let ext = 0;
const nextExt = () => `EXT-${++ext}`;
const receive = (s: Seed) =>
  t.mutation(internal.conversations.internalReceiveMessage, {
    organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", channelConfigId: s.configId, content: "oi", externalId: nextExt(),
  });
const device = (s: Seed, extra: Record<string, unknown> = {}) =>
  t.mutation(internal.conversations.internalReceiveDeviceMessage, {
    organizationId: s.organizationId, leadId: s.leadId, channelConfigId: s.configId, content: "Pode falar", externalId: nextExt(), ...extra,
  });
const conversationOf = async (s: Seed) =>
  (await t.run((ctx) => ctx.db.query("conversations").withIndex("by_lead_and_channel", (q) => q.eq("leadId", s.leadId)).first()))!;
async function send(s: Seed, extra: Record<string, unknown> = {}) {
  const conversationId = (await conversationOf(s))._id;
  return await s.asAgent.mutation(api.conversations.sendMessage, { conversationId, content: "Olá!", ...extra });
}
async function sendRest(s: Seed, extra: Record<string, unknown> = {}) {
  const conversationId = (await conversationOf(s))._id;
  return await t.mutation(internal.conversations.internalSendMessage, {
    conversationId, content: "Olá!", teamMemberId: s.agent.memberId, ...extra,
  });
}
async function viaPort(s: Seed, memberId: Id<"teamMembers">, contact: OutboundContact, extra: { continuation?: boolean } = {}) {
  const conversationId = (await conversationOf(s))._id;
  await t.run(async (ctx) => {
    const conversation = (await ctx.db.get(conversationId))!;
    const member = (await ctx.db.get(memberId))!;
    const now = Date.now();
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: s.organizationId, conversationId, direction: "outbound" as const, senderId: memberId,
      senderType: member.type, content: "x", contentType: "text" as const, isInternal: false, createdAt: now,
    }));
    await applyOutboundMessageSideEffects(ctx, { conversation, member, messageId, now, contact, ...extra });
  });
}
const setOwners = (s: Seed, ownerMemberIds: Id<"teamMembers">[]) => t.run((ctx) => ctx.db.patch(s.configId, { ownerMemberIds }));
const patchLead = (s: Seed, patch: Partial<Doc<"leads">>) => t.run((ctx) => ctx.db.patch(s.leadId, patch));
const move = (s: Seed, stageId: Id<"stages">, finalValue?: number) =>
  s.asAdmin.mutation(api.leads.moveLeadToStage, { leadId: s.leadId, stageId, ...(finalValue !== undefined ? { finalValue } : {}) });

// ── Testes ──────────────────────────────────────────────────────────────────

describe("interruptor", () => {
  test("desligada: nada agendado e nada escrito; ligada: exatamente um agendamento a mais por mensagem", async () => {
    const s = await seed();
    vi.stubEnv("METRICS_ROLLUP", "on");
    await receive(s);
    const appOff = await scheduledBy(() => send(s));
    const deviceOff = await scheduledBy(() => device(s));
    expect([appOff.member, deviceOff.member]).toEqual([0, 0]);
    expect((await scheduledBy(() => move(s, s.wonStageId, 100))).member).toBe(0);
    await move(s, s.openStageId);
    await runMemberJobs();
    expect(await rows(s)).toEqual([]);

    enable();
    expect(await scheduledBy(() => send(s))).toEqual({ all: appOff.all + 1, member: 1 });
    expect(await scheduledBy(() => device(s))).toEqual({ all: deviceOff.all + 1, member: 1 });
    // A transação só agenda: a linha nasce na tarefa.
    expect(await rows(s)).toEqual([]);
  });

  test("a porta e a tarefa recusam com a env desligada", async () => {
    const s = await seed();
    await t.run((ctx) =>
      bumpMemberDaily(ctx, { organizationId: s.organizationId, day: DAY, memberKey: s.agent.memberId, events: [{ kind: "message", via: "app" }] })
    );
    await t.mutation(internal.memberMetrics.internalBumpMemberDaily, {
      organizationId: s.organizationId, at: Date.now(), event: { kind: "app_message", memberId: s.agent.memberId },
    });
    expect(await rows(s)).toEqual([]);
  });

  test("`orgs:` liga só a conta listada", async () => {
    const s = await seed();
    const other = await seed();
    enable(`orgs:${s.organizationId}`);
    await receive(s);
    await receive(other);
    expect((await scheduledBy(() => send(s))).member).toBe(1);
    expect((await scheduledBy(() => send(other))).member).toBe(0);
    await runMemberJobs();
    expect(await rows(s)).toHaveLength(1);
    expect(await rows(other)).toEqual([]);
  });

  test("independe de METRICS_ROLLUP: sem ela contam as mensagens, sem tempo de resposta", async () => {
    const s = await seed();
    vi.stubEnv("METRICS_MEMBER_ROLLUP", "on");
    await receive(s);
    await send(s);
    await runMemberJobs();
    expect(await row(s, s.agent.memberId)).toMatchObject({ msgsApp: 1, replyCount: 0 });
  });
});

describe("quem agenda", () => {
  test("pessoa em cada porta: tela, REST, efeitos comuns, modelo e agendada", async () => {
    const s = await seed();
    enable();
    await receive(s);
    expect((await scheduledBy(() => send(s))).member).toBe(1);
    expect((await scheduledBy(() => sendRest(s))).member).toBe(1);
    expect((await scheduledBy(() => viaPort(s, s.agent.memberId, "human"))).member).toBe(1);

    const conversationId = (await conversationOf(s))._id;
    const scheduledMessageId = await t.run((ctx) =>
      ctx.db.insert("scheduledMessages", {
        organizationId: s.organizationId, conversationId, content: "Bom dia", scheduledAt: Date.now(),
        status: "pending", createdBy: s.agent.memberId, createdAt: Date.now(),
      } as any)
    );
    expect((await scheduledBy(() => t.mutation(internal.scheduledMessages.deliver, { scheduledMessageId }))).member).toBe(1);

    // Modelo: só no WhatsApp oficial.
    await t.run((ctx) => ctx.db.patch(s.configId, { provider: "meta" } as any));
    const template = (apiKeyActsAs?: "agent" | "person") =>
      t.mutation(internal.conversations.internalSendTemplate, {
        conversationId, teamMemberId: s.agent.memberId, templateName: "ola", languageCode: "pt_BR", ...(apiKeyActsAs ? { apiKeyActsAs } : {}),
      });
    expect((await scheduledBy(() => template())).member).toBe(1);

    await runMemberJobs();
    expect(await rows(s)).toHaveLength(1);
    expect(await row(s, s.agent.memberId)).toMatchObject({ msgsApp: 5, msgsDevice: 0, replyCount: 1 });
  });

  test("não agendam: nota interna, IA, agente pela API, Copiloto, entrada de sistema, automática, campanha e balão", async () => {
    const s = await seed();
    enable();
    await receive(s);
    const conversationId = (await conversationOf(s))._id;
    const { internalSendMessageCore } = await import("./conversations");
    const acts: Record<string, () => Promise<unknown>> = {
      "nota interna (tela)": () => send(s, { isInternal: true }),
      "nota interna (REST)": () => sendRest(s, { isInternal: true }),
      "membro IA (REST)": () => sendRest(s, { teamMemberId: s.ai.memberId }),
      "chave que age como agente": () => sendRest(s, { apiKeyActsAs: "agent" }),
      "entrada de sistema": () => sendRest(s, { systemIngest: true }),
      "Copiloto confirmado por pessoa": () =>
        t.run((ctx) => internalSendMessageCore(ctx, { conversationId, content: "x", teamMemberId: s.agent.memberId, via: "copilot", contactAs: "ai" })),
      "IA (efeitos comuns)": () => viaPort(s, s.ai.memberId, "ai"),
      "rascunho da IA com membro humano": () => viaPort(s, s.agent.memberId, "ai"),
      "campanha/boas-vindas": () => viaPort(s, s.admin.memberId, "automated"),
      "balão seguinte": () => viaPort(s, s.agent.memberId, "human", { continuation: true }),
      "saudação do aparelho": () => device(s, { metadata: { autoReply: true } }),
      "eco de outro app": () => device(s, { metadata: { viaApp: "other" } }),
      "histórico importado": () => device(s, { metadata: { importedFromHistory: true } }),
    };
    for (const [name, act] of Object.entries(acts)) expect((await scheduledBy(act)).member, name).toBe(0);
  });

  test("não agendam: grupo e contato marcado como não cliente", async () => {
    const s = await seed();
    enable();
    await receive(s);
    const conversationId = (await conversationOf(s))._id;
    await t.run((ctx) => ctx.db.patch(conversationId, { contactRelation: "personal" } as any));
    expect((await scheduledBy(() => viaPort(s, s.agent.memberId, "human"))).member).toBe(0);
    await t.run((ctx) => ctx.db.patch(conversationId, { contactRelation: undefined, kind: "group" }));
    expect((await scheduledBy(() => viaPort(s, s.agent.memberId, "human"))).member).toBe(0);
  });
});

describe("outras portas", () => {
  test("encaminhar mensagem agenda uma vez para quem encaminhou", async () => {
    const s = await seed();
    enable();
    const messageId = (await receive(s))!;
    const targetConversationId = (await conversationOf(s))._id;
    expect((await scheduledBy(() => s.asAgent.mutation(api.conversations.forwardMessage, { messageId, targetConversationId }))).member).toBe(1);
    await runMemberJobs();
    expect(await row(s, s.agent.memberId)).toMatchObject({ msgsApp: 1 });
  });

  test("sala de grupo pela tela e pelo aparelho: a mensagem sai e nada é agendado", async () => {
    const s = await seed();
    enable();
    const groupChatId = await t.run(async (ctx) => {
      await ctx.db.patch(s.configId, { bridgeGroupsEnabled: true });
      return await ctx.db.insert("groupChats", {
        organizationId: s.organizationId, channelConfigId: s.configId, jid: "120363000000000077@g.us", subject: "Sala",
        participants: [], participantsCount: 0, monitored: false, createdAt: Date.now(), updatedAt: Date.now(),
      } as any);
    });
    await s.asAdmin.mutation(api.groupChats.setMonitored, { groupChatId, monitored: true });
    const conversationId = (await t.run((ctx) => ctx.db.get(groupChatId)))!.conversationId!;
    const app = await scheduledBy(() => s.asAdmin.mutation(api.conversations.sendMessage, { conversationId, content: "bom dia" }));
    const phone = await scheduledBy(() =>
      t.mutation(internal.conversations.internalReceiveGroupDeviceMessage, {
        organizationId: s.organizationId, groupChatId, channelConfigId: s.configId, externalId: nextExt(), content: "do celular",
      })
    );
    expect([app.member, phone.member]).toEqual([0, 0]);
    expect((await t.run((ctx) => ctx.db.get(conversationId)))!.messageCount).toBe(2);
  });

  test("falha ao agendar o crédito não derruba a mensagem", async () => {
    const s = await seed();
    enable();
    await receive(s);
    const conversationId = (await conversationOf(s))._id;
    const { internalSendMessageCore } = await import("./conversations");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      let refused = 0;
      const messageId = await t.run((ctx) => {
        const runAfter = ((delay: number, fn: any, ...rest: any[]) => {
          if (getFunctionName(fn) === "memberMetrics:internalBumpMemberDaily") {
            refused++;
            throw new Error("agendador fora do ar");
          }
          return (ctx.scheduler.runAfter as any)(delay, fn, ...rest);
        }) as typeof ctx.scheduler.runAfter;
        const scheduler = { runAfter, runAt: ctx.scheduler.runAt, cancel: ctx.scheduler.cancel };
        return internalSendMessageCore({ ...ctx, scheduler } as typeof ctx, { conversationId, content: "sai assim mesmo", teamMemberId: s.agent.memberId });
      });
      expect(refused).toBe(1);
      expect(await t.run((ctx) => ctx.db.get(messageId))).toMatchObject({ content: "sai assim mesmo", direction: "outbound" });
      // O resto do gancho seguiu: a espera foi fechada no patch da conversa.
      expect(await conversationOf(s)).not.toHaveProperty("awaitingReplySince");
      expect(log).toHaveBeenCalledWith("[metrics] member_message: Error");
    } finally {
      log.mockRestore();
    }
  });
});

describe("linha do dia", () => {
  test("mensagens, contagem, soma e faixa do tempo de resposta", async () => {
    const s = await seed();
    enable();
    await receive(s);
    vi.setSystemTime(at("2026-12-08T13:03:00Z")); // 3 min: faixa 1 a 5 min
    await send(s);
    await send(s); // não responde espera nenhuma
    vi.setSystemTime(at("2026-12-08T14:00:00Z"));
    await receive(s);
    vi.setSystemTime(at("2026-12-08T16:00:00Z")); // 2 h: faixa 1 a 4 h
    await send(s);
    await runMemberJobs();
    const saved = await rows(s);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      day: DAY, memberKey: s.agent.memberId, msgsApp: 3, msgsDevice: 0,
      replyCount: 2, replySumMs: 3 * 60_000 + 2 * 3_600_000, replyBuckets: [0, 1, 0, 0, 1, 0, 0], won: 0, lost: 0,
    });
    expect(saved[0]).not.toHaveProperty("wonValue");
  });

  test("dia local: 01:00 UTC em São Paulo cai no dia anterior; em UTC fica no dia", async () => {
    vi.setSystemTime(at("2026-12-08T00:50:00Z"));
    const sp = await seed();
    const utc = await seed("UTC");
    enable();
    await receive(sp);
    await receive(utc);
    vi.setSystemTime(at("2026-12-08T01:00:00Z"));
    await send(sp);
    await send(utc);
    vi.setSystemTime(at("2026-12-08T09:00:00Z")); // a tarefa atrasou: vale a hora do evento
    await runMemberJobs();
    expect((await rows(sp)).map((r) => r.day)).toEqual(["2026-12-07"]);
    expect((await rows(utc)).map((r) => r.day)).toEqual(["2026-12-08"]);
  });

  test("aparelho: dono efetivo leva em msgsDevice; compartilhado e sem dono vão para a linha device", async () => {
    const s = await seed();
    enable();
    await setOwners(s, [s.admin.memberId, s.admin2.memberId, s.agent.memberId]);
    await receive(s);
    vi.setSystemTime(at("2026-12-08T13:00:30Z"));
    await device(s);
    await runMemberJobs();
    expect(await row(s, s.agent.memberId)).toMatchObject({ msgsApp: 0, msgsDevice: 1, replyCount: 1, replySumMs: 30_000, replyBuckets: [1, 0, 0, 0, 0, 0, 0] });

    vi.setSystemTime(at("2026-12-08T15:00:00Z"));
    await setOwners(s, [s.admin.memberId, s.admin2.memberId]);
    await device(s);
    await runMemberJobs();
    await setOwners(s, []);
    await device(s);
    await runMemberJobs();
    expect(await row(s, "device")).toMatchObject({ msgsApp: 0, msgsDevice: 2 });
    expect(await rows(s)).toHaveLength(2);
  });
});

describe("ganhos e perdidos", () => {
  test("creditados ao responsável, com valor por moeda; reabrir não desconta", async () => {
    const s = await seed();
    enable();
    await patchLead(s, { assignedTo: s.agent.memberId });
    expect((await scheduledBy(() => move(s, s.wonStageId, 750))).member).toBe(1);
    expect((await scheduledBy(() => move(s, s.openStageId))).member).toBe(0);
    await patchLead(s, { currency: "USD" });
    await move(s, s.wonStageId, 100.5);
    await move(s, s.lostStageId);
    await runMemberJobs();
    expect(await rows(s)).toHaveLength(1);
    expect(await row(s, s.agent.memberId)).toMatchObject({ won: 2, lost: 1, wonValue: { BRL: 750, USD: 100.5 }, msgsApp: 0 });
  });

  test("vale o responsável na hora do fechamento, mesmo reatribuído ou removido depois", async () => {
    const s = await seed();
    enable();
    await patchLead(s, { assignedTo: s.agent.memberId });
    await move(s, s.wonStageId, 10);
    await patchLead(s, { assignedTo: s.admin.memberId });
    await t.run((ctx) => ctx.db.patch(s.agent.memberId, { removedAt: Date.now(), status: "inactive" }));
    await runMemberJobs();
    expect((await rows(s)).map((r) => r.memberKey)).toEqual([s.agent.memberId]);
  });

  test("sem pessoa: dono efetivo do número, shared ou none; responsável IA segue a mesma regra", async () => {
    const s = await seed();
    enable();
    const closeWith = async (lead: Partial<Doc<"leads">>, owners: Id<"teamMembers">[]) => {
      await patchLead(s, lead);
      await setOwners(s, owners);
      await move(s, s.lostStageId);
      await runMemberJobs();
      await move(s, s.openStageId);
    };
    await closeWith({ assignedTo: undefined, channelConfigId: undefined }, [s.agent.memberId]);
    expect(await row(s, "none")).toMatchObject({ lost: 1 });
    await closeWith({ channelConfigId: s.configId }, [s.admin.memberId, s.admin2.memberId]);
    expect(await row(s, "shared")).toMatchObject({ lost: 1 });
    await closeWith({ assignedTo: s.ai.memberId }, [s.admin.memberId, s.agent.memberId]);
    expect(await row(s, s.agent.memberId)).toMatchObject({ lost: 1 });
    expect(await rows(s)).toHaveLength(3);
  });

  test("moeda que não serve de chave não perde o ganho; valor zero não cria wonValue; arquivado não conta", async () => {
    const s = await seed();
    enable();
    await patchLead(s, { assignedTo: s.agent.memberId, currency: "€" });
    await move(s, s.wonStageId, 5);
    await move(s, s.openStageId);
    await patchLead(s, { assignedTo: s.admin.memberId });
    await move(s, s.wonStageId, 0);
    await move(s, s.openStageId);
    await runMemberJobs();
    expect(await row(s, s.agent.memberId)).toMatchObject({ won: 1, wonValue: { XXX: 5 } });
    expect(await row(s, s.admin.memberId)).not.toHaveProperty("wonValue");
    await patchLead(s, { archivedAt: Date.now() });
    expect((await scheduledBy(() => move(s, s.wonStageId, 9))).member).toBe(0);
  });
});

describe("fechamento em lote", () => {
  test("bulkMoveLeads: uma tarefa para o lote inteiro e uma linha por pessoa, com os totais certos", async () => {
    const s = await seed();
    enable();
    const leadIds = await t.run(async (ctx) => {
      const { _id, _creationTime, ...base } = (await ctx.db.get(s.leadId))!;
      const ids: Id<"leads">[] = [];
      for (let i = 0; i < 12; i++) {
        ids.push(await ctx.db.insert("leads", { ...base, value: 10, ...(i < 7 ? { assignedTo: s.agent.memberId } : i < 11 ? { assignedTo: s.admin.memberId } : {}) }));
      }
      return ids;
    });
    const bulk = (stageId: Id<"stages">) => s.asAdmin.mutation(api.leads.bulkMoveLeads, { organizationId: s.organizationId, leadIds, stageId });
    expect((await scheduledBy(() => bulk(s.wonStageId))).member).toBe(1);
    await runMemberJobs();
    expect(await rows(s)).toHaveLength(3);
    expect(await row(s, s.agent.memberId)).toMatchObject({ won: 7, wonValue: { BRL: 70 } });
    expect(await row(s, s.admin.memberId)).toMatchObject({ won: 4, wonValue: { BRL: 40 } });
    expect(await row(s, "none")).toMatchObject({ won: 1, wonValue: { BRL: 10 } });
    // Reabrir em lote não agenda; com a env desligada, fechar também não.
    expect((await scheduledBy(() => bulk(s.openStageId))).member).toBe(0);
    vi.stubEnv("METRICS_MEMBER_ROLLUP", "off");
    expect((await scheduledBy(() => bulk(s.lostStageId))).member).toBe(0);
  });

  test("lote maior que o teto vira tarefas espaçadas, sem perder fechamento", async () => {
    const s = await seed();
    enable();
    const total = 2 * CLOSURES_PER_TASK + 1;
    const closures: MemberClosure[] = Array.from({ length: total }, () => ({ closedType: "lost", assignedTo: s.agent.memberId, value: 0, currency: "BRL" }));
    await t.run((ctx) => scheduleMemberClosures(ctx, { organizationId: s.organizationId, closures, at: Date.now() }));
    const times = (await pendingJobs()).filter(isMemberJob).map((j) => j.scheduledTime).sort((a, b) => a - b);
    expect(times.map((time) => time - times[0])).toEqual([0, 250, 500]);
    await runMemberJobs();
    expect(await row(s, s.agent.memberId)).toMatchObject({ lost: total });
  });
});

test("purga de membro: linha com o id da pessoa é rastro e impede a purga", async () => {
  const s = await seed();
  enable();
  await t.run(async (ctx) => {
    await ctx.db.patch(s.agent.memberId, { removedAt: Date.now() });
    await bumpMemberDaily(ctx, { organizationId: s.organizationId, day: DAY, memberKey: s.agent.memberId, events: [{ kind: "message", via: "device" }] });
  });
  const result = await t.mutation(internal.opsMemberPurge.internalPurgeMistakenMember, { organizationId: s.organizationId, teamMemberId: s.agent.memberId });
  expect(result).toMatchObject({ ok: false, reason: "has_footprint", blocking: [{ table: "metricsMemberDaily", count: 1 }] });
});
