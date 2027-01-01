/// <reference types="vite/client" />
/**
 * Validade e recusas das propostas do Copiloto (`pendingActions`).
 *
 * Casos 21 (a proposta vence sozinha e sai da lista) e 23a (toda recusa da
 * confirmação chega como `ConvexError` em português) do plano do Copiloto, mais a
 * op que baixa o estoque de propostas vencidas que ficaram `pending`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { ConvexError } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 14, 15);
const MIN = 60_000;
const EXPIRED_MESSAGE = "Essa confirmação venceu; peça de novo ao Copiloto";

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  t = convexTest(schema, modules);
});
afterEach(async () => {
  // Toda proposta agenda o vencimento: nada pode sobrar para o teste seguinte.
  await cancelPendingJobs();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function cancelPendingJobs() {
  await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    for (const job of jobs) if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
  });
  await t.finishInProgressScheduledFunctions();
}
const drain = () => t.finishAllScheduledFunctions(vi.runAllTimers);
const as = (userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

async function seed() {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const base = { createdAt: now, updatedAt: now };
    const settings = { timezone: "America/Sao_Paulo", currency: "BRL" };
    const organizationId = await ctx.db.insert("organizations", { name: "Estúdio Aurora", slug: "estudio-aurora", settings, ...base });
    const human = async (name: string) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.com` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role: "admin", type: "human", status: "active", ...base,
      });
      return { userId, memberId };
    };
    const marta = await human("Marta");
    const luz = await human("Luz");
    await ctx.db.patch(organizationId, {
      settings: {
        ...settings,
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: now, acceptedBy: marta.memberId } },
      },
    });
    const attendantId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Sofia", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "suggest", language: "pt-BR" }, ...base,
    });
    const channelConfigId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Recepção", status: "active",
      bridgeGroupsEnabled: true, ...base,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, ...base });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, ...base,
    });
    const contactId = await ctx.db.insert("contacts", { organizationId, firstName: "Bia", phone: "5511900000001", tags: [], ...base });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Bia", contactId, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
      tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, ...base,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active", messageCount: 0, ...base,
    });
    const groupChatId = await ctx.db.insert("groupChats", {
      organizationId, channelConfigId, jid: "120363000000@g.us", subject: "Alunos", monitored: true, participantsCount: 0,
      participants: [], ...base,
    });
    const groupConversationId = await ctx.db.insert("conversations", {
      organizationId, kind: "group", externalChatId: "120363000000@g.us", groupChatId, channel: "whatsapp", channelConfigId,
      status: "active", messageCount: 0, ...base,
    });
    await ctx.db.patch(groupChatId, { conversationId: groupConversationId });
    return { organizationId, marta, luz, attendantId, channelConfigId, leadId, conversationId, groupChatId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

async function propose(s: Seed, name: string, args: Record<string, unknown>): Promise<Id<"pendingActions">> {
  const r = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
    name, argsJson: JSON.stringify(args), organizationId: s.organizationId, memberId: s.marta.memberId, focusConversationId: s.conversationId,
  });
  expect(r).toMatchObject({ status: "confirmacao_necessaria" });
  return r.pendingActionId as Id<"pendingActions">;
}
async function campaign(s: Seed) {
  const draft = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
    name: "createCampaignDraft",
    argsJson: JSON.stringify({ name: "Aula aberta", variants: ["Oi!", "Olá!"], audience: { kind: "manual", phones: ["5511900000002"] } }),
    organizationId: s.organizationId, memberId: s.marta.memberId,
  });
  await t.run((ctx) => ctx.db.patch(draft.campaignId as Id<"campaigns">, { status: "paused" }));
  return draft.campaignId as Id<"campaigns">;
}
const statusOf = async (id: Id<"pendingActions">) => (await t.run((ctx) => ctx.db.get(id)))?.status;
const list = (s: Seed, who = s.marta) => as(who.userId).query(api.copilot.listPendingActions, { organizationId: s.organizationId });
const confirm = (s: Seed, id: Id<"pendingActions">, who = s.marta) =>
  as(who.userId).mutation(api.copilot.confirmPendingAction, { pendingActionId: id, acceptsExpired: true });
const confirmTelegram = (s: Seed, id: Id<"pendingActions">) =>
  t.mutation(internal.copilot.internalConfirmPendingAction, { pendingActionId: id, memberId: s.marta.memberId });
/** Venceu, mas o job do vencimento ainda não rodou. */
async function overdueWithoutJob(id: Id<"pendingActions">) {
  await cancelPendingJobs();
  await t.run((ctx) => ctx.db.patch(id, { expiresAt: Date.now() - 1 }));
}

/** Texto da recusa; falha se não for `ConvexError` (em produção um `Error` comum vira "Server Error"). */
async function refusal(p: Promise<unknown>): Promise<string> {
  const e = await p.then(
    () => null,
    (err: unknown) => err
  );
  expect(e).toBeInstanceOf(ConvexError);
  const data: unknown = (e as ConvexError<string>).data;
  if (typeof data !== "string") return String((data as { message?: unknown }).message);
  try {
    // O convex-test entrega `data` serializado.
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === "string" ? parsed : String((parsed as { message?: unknown }).message);
  } catch {
    return data;
  }
}

describe("caso 21: a proposta vence sozinha", () => {
  const creators: Array<[string, (s: Seed) => Promise<Id<"pendingActions">>]> = [
    ["deleteLead", (s) => propose(s, "deleteLead", { leadId: s.leadId })],
    ["cancelCampaign", async (s) => propose(s, "cancelCampaign", { campaignId: await campaign(s) })],
    ["configuração (setFollowUpSettings)", (s) => propose(s, "setFollowUpSettings", { mode: "off" })],
    ["atendimento (sendCustomerReply)", (s) => propose(s, "sendCustomerReply", { text: "A aula é às 19h" })],
    ["grupo (sendGroupMessage)", (s) => propose(s, "sendGroupMessage", { groupChatId: s.groupChatId, text: "Aula às 19h" })],
  ];
  test.each(creators)("%s: 16 minutos depois está expired e fora da lista", async (_name, create) => {
    const s = await seed();
    const id = await create(s);
    expect((await list(s)).map((p) => p._id)).toEqual([id]);

    vi.advanceTimersByTime(14 * MIN);
    await t.finishInProgressScheduledFunctions();
    expect(await statusOf(id)).toBe("pending");

    vi.advanceTimersByTime(2 * MIN);
    await drain();
    expect(await statusOf(id)).toBe("expired");
    expect(await list(s)).toEqual([]);
  });

  test("sugestão do Telegram (30 minutos)", async () => {
    const s = await seed();
    const id = await t.mutation(internal.telegramCopilot.internalCreateSuggestion, {
      organizationId: s.organizationId, memberId: s.marta.memberId, conversationId: s.conversationId,
      tool: "acceptHandoff", args: {}, preview: "aceitar o repasse",
    });
    vi.advanceTimersByTime(29 * MIN);
    await t.finishInProgressScheduledFunctions();
    expect(await statusOf(id)).toBe("pending");
    vi.advanceTimersByTime(2 * MIN);
    await drain();
    expect(await statusOf(id)).toBe("expired");
    expect(await list(s)).toEqual([]);
  });

  test("proposta já cancelada ou executada não vira expired", async () => {
    const s = await seed();
    const canceled = await propose(s, "deleteLead", { leadId: s.leadId });
    await as(s.marta.userId).mutation(api.copilot.cancelPendingAction, { pendingActionId: canceled });
    const executed = await propose(s, "setFollowUpSettings", { mode: "off" });
    expect(await confirm(s, executed)).toMatchObject({ ok: true });
    await drain();
    expect(await statusOf(canceled)).toBe("canceled");
    expect(await statusOf(executed)).toBe("executed");
  });

  test("validade estendida: o job antigo não vence antes da hora, e ela ainda vence na hora nova", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    await t.run((ctx) => ctx.db.patch(id, { expiresAt: NOW + 60 * MIN }));
    vi.advanceTimersByTime(16 * MIN);
    await t.finishInProgressScheduledFunctions();
    expect(await statusOf(id)).toBe("pending");
    await drain();
    expect(Date.now()).toBeGreaterThanOrEqual(NOW + 60 * MIN);
    expect(await statusOf(id)).toBe("expired");
  });

  test("a lista só traz as propostas de quem pediu, da mais antiga para a mais nova", async () => {
    const s = await seed();
    const first = await propose(s, "deleteLead", { leadId: s.leadId });
    const second = await propose(s, "setFollowUpSettings", { mode: "off" });
    expect((await list(s)).map((p) => p._id)).toEqual([first, second]);
    expect(await list(s, s.luz)).toEqual([]);
  });
});

describe("confirmar cartão vencido", () => {
  test("painel: não lança, avisa e o status fica gravado", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    await overdueWithoutJob(id);
    expect(await confirm(s, id)).toEqual({ ok: false, expired: true, message: EXPIRED_MESSAGE });
    expect(await statusOf(id)).toBe("expired");
    expect(await t.run((ctx) => ctx.db.get(s.leadId))).not.toBeNull();
  });

  test("Telegram: mesmo resultado, gravação persistida", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    await overdueWithoutJob(id);
    expect(await confirmTelegram(s, id)).toEqual({ ok: false, expired: true, message: EXPIRED_MESSAGE });
    expect(await statusOf(id)).toBe("expired");
  });

  test("painel antigo (sem acceptsExpired): recusa com erro, como antes", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    await overdueWithoutJob(id);
    const old = () => as(s.marta.userId).mutation(api.copilot.confirmPendingAction, { pendingActionId: id });
    expect(await refusal(old())).toBe(EXPIRED_MESSAGE);
    await t.run((ctx) => ctx.db.patch(id, { status: "expired" }));
    expect(await refusal(old())).toBe(EXPIRED_MESSAGE);
  });

  test("o job já rodou: a pessoa lê que venceu, não que já foi resolvida", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    await drain();
    expect(await statusOf(id)).toBe("expired");
    expect(await confirm(s, id)).toEqual({ ok: false, expired: true, message: EXPIRED_MESSAGE });
  });
});

describe("caso 23a: toda recusa chega em português", () => {
  test("proposta que não existe", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    await t.run((ctx) => ctx.db.delete(id));
    expect(await refusal(confirm(s, id))).toBe("Ação não encontrada");
  });

  test("em conflito: a configuração mudou depois da proposta", async () => {
    const s = await seed();
    const id = await propose(s, "setFollowUpSettings", { mode: "off" });
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(s.attendantId))!;
      await ctx.db.patch(s.attendantId, { agentProfile: { ...a.agentProfile!, followUps: { mode: "send" } } });
    });
    expect(await refusal(confirm(s, id))).toMatch(/^A configuração mudou desde a proposta/);
  });

  test("grupo que não existe mais", async () => {
    const s = await seed();
    const id = await propose(s, "sendGroupMessage", { groupChatId: s.groupChatId, text: "Aula às 19h" });
    await t.run((ctx) => ctx.db.delete(s.groupChatId));
    expect(await refusal(confirm(s, id))).toBe("Grupo não existe mais");
  });

  test("atendimento: a porta recusa com Error comum (nenhum atendente no canal)", async () => {
    const s = await seed();
    const id = await t.mutation(internal.telegramCopilot.internalCreateSuggestion, {
      organizationId: s.organizationId, memberId: s.marta.memberId, conversationId: s.conversationId,
      tool: "regenerateAiReply", args: { reason: "mais curta" }, preview: "pedir nova versão",
    });
    expect(await refusal(confirm(s, id))).toBe("Nenhum atendente IA configurado para este canal");
  });

  test.each([
    ["deleteLead", (s: Seed) => propose(s, "deleteLead", { leadId: s.leadId })],
    ["sendGroupMessage", (s: Seed) => propose(s, "sendGroupMessage", { groupChatId: s.groupChatId, text: "Aula às 19h" })],
    ["setFollowUpSettings", (s: Seed) => propose(s, "setFollowUpSettings", { mode: "off" })],
    ["sendCustomerReply", (s: Seed) => propose(s, "sendCustomerReply", { text: "A aula é às 19h" })],
  ] as Array<[string, (s: Seed) => Promise<Id<"pendingActions">>]>)("sem permissão depois da proposta: %s", async (_name, create) => {
    const s = await seed();
    const id = await create(s);
    await t.run((ctx) =>
      ctx.db.patch(s.marta.memberId, {
        role: "agent",
        permissions: {
          leads: "view_own", contacts: "view", inbox: "view_own", tasks: "view_own", reports: "none",
          team: "view", settings: "none", auditLogs: "none", apiKeys: "none", campaigns: "none",
        },
      })
    );
    const text = await refusal(confirm(s, id));
    expect(text).toMatch(/^Você não tem mais permissão para .+; peça a um administrador$/);
    expect(await statusOf(id)).toBe("pending");
  });

  test("quem não pediu não confirma nem cancela", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    expect(await refusal(confirm(s, id, s.luz))).toBe("Apenas quem solicitou pode confirmar esta ação");
    expect(await refusal(as(s.luz.userId).mutation(api.copilot.cancelPendingAction, { pendingActionId: id }))).toBe(
      "Apenas quem solicitou pode cancelar esta ação"
    );
  });

  test("o lead foi excluído depois da proposta: diz o que fazer", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    await t.run((ctx) => ctx.db.delete(s.leadId));
    expect(await refusal(confirm(s, id))).toBe("Lead não existe mais; confira no Funil e peça de novo se ainda precisar");
  });

  test("membro de outra organização não confirma nem cancela, pelo painel nem pelo Telegram", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    const rui = await t.run(async (ctx) => {
      const base = { createdAt: Date.now(), updatedAt: Date.now() };
      const organizationId = await ctx.db.insert("organizations", { name: "Outro Estúdio", slug: "outro-estudio", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, ...base });
      const userId = await ctx.db.insert("users", { email: "rui@example.com" });
      const memberId = await ctx.db.insert("teamMembers", { organizationId, userId, name: "Rui", role: "admin", type: "human", status: "active", ...base });
      return { userId, memberId };
    });
    const attempts = [
      as(rui.userId).mutation(api.copilot.confirmPendingAction, { pendingActionId: id, acceptsExpired: true }),
      as(rui.userId).mutation(api.copilot.cancelPendingAction, { pendingActionId: id }),
      t.mutation(internal.copilot.internalConfirmPendingAction, { pendingActionId: id, memberId: rui.memberId }),
      t.mutation(internal.copilot.internalCancelPendingAction, { pendingActionId: id, memberId: rui.memberId }),
    ];
    expect((await Promise.allSettled(attempts)).map((r) => r.status)).toEqual(["rejected", "rejected", "rejected", "rejected"]);
    expect(await statusOf(id)).toBe("pending");
    expect(await t.run((ctx) => ctx.db.get(s.leadId))).not.toBeNull();
    // Quem pediu continua podendo.
    expect(await confirm(s, id)).toMatchObject({ ok: true });
  });

  test("já cancelada diz que foi cancelada; já executada diz para pedir de novo", async () => {
    const s = await seed();
    const id = await propose(s, "deleteLead", { leadId: s.leadId });
    await as(s.marta.userId).mutation(api.copilot.cancelPendingAction, { pendingActionId: id });
    expect(await refusal(confirm(s, id))).toBe("Essa proposta foi cancelada; nada foi alterado");
    await t.run((ctx) => ctx.db.patch(id, { status: "executed" }));
    expect(await refusal(confirm(s, id))).toBe("Proposta já resolvida; peça de novo se ainda precisar");
  });
});

describe("op internalExpireStalePendingActions", () => {
  async function stock() {
    const s = await seed();
    const ids = await t.run(async (ctx) => {
      const now = Date.now();
      const base = {
        organizationId: s.organizationId, requestedBy: s.marta.memberId, tool: "acceptHandoff", args: {}, preview: "Aceitar o repasse da Bia",
        createdAt: now - 60 * MIN,
      };
      return {
        stale: [
          await ctx.db.insert("pendingActions", { ...base, status: "pending", expiresAt: now - 30 * MIN }),
          await ctx.db.insert("pendingActions", { ...base, status: "pending", expiresAt: now - 1 }),
          await ctx.db.insert("pendingActions", { ...base, status: "pending", expiresAt: now - 2 }),
        ],
        valid: await ctx.db.insert("pendingActions", { ...base, status: "pending", expiresAt: now + 5 * MIN }),
        canceled: await ctx.db.insert("pendingActions", { ...base, status: "canceled", expiresAt: now - 30 * MIN }),
      };
    });
    return { s, ...ids };
  }
  const op = internal.copilot.internalExpireStalePendingActions;

  test("dryRun é o padrão: conta por organização e não grava", async () => {
    const x = await stock();
    const out = await t.mutation(op, {});
    expect(out).toMatchObject({ dryRun: true, scanned: 5, expired: 3, isDone: true, byOrganization: [{ organizationId: x.s.organizationId, expired: 3 }] });
    expect(JSON.stringify(out)).not.toMatch(/Bia|Marta/);
    for (const id of x.stale) expect(await statusOf(id)).toBe("pending");
  });

  test("aplicada em páginas: vence só as passadas, e rodar de novo não acha nada", async () => {
    const x = await stock();
    let cursor: string | null = null;
    let expired = 0;
    for (let i = 0; i < 10; i++) {
      const out: { expired: number; isDone: boolean; continueCursor: string | null } = await t.mutation(op, { dryRun: false, cursor, pageSize: 2 });
      expired += out.expired;
      cursor = out.continueCursor;
      if (out.isDone) break;
    }
    expect(expired).toBe(3);
    for (const id of x.stale) expect(await statusOf(id)).toBe("expired");
    expect(await statusOf(x.valid)).toBe("pending");
    expect(await statusOf(x.canceled)).toBe("canceled");
    expect(await t.mutation(op, { dryRun: false })).toMatchObject({ expired: 0, byOrganization: [], isDone: true });
  });
});
