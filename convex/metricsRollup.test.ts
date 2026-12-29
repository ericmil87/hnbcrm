/// <reference types="vite/client" />
/**
 * Painel v2 (F1): rollup `metricsDaily` atrás da env `METRICS_ROLLUP`.
 *
 * O que estes testes protegem:
 *  1. Env desligada: NENHUMA escrita em `metricsDaily` e conversas sem os campos novos.
 *  2. Cada porta incrementa a métrica certa (lead, etapa, mensagem 1 a 1 e de grupo, saída pelo
 *     app/IA/aparelho, repasse), na hora UTC do evento.
 *  3. Nota interna, histórico importado, automática do aparelho e campanha não contam como resposta.
 *  4. Critério do plano: numa org semeada, rollup = contagem direta na origem (3 dias).
 *  5. Backfill idempotente e só com a env ligada; `internalVerifyMetrics` acusa divergência plantada.
 *  6. Consultas: permissão `reports:view`, carteira (restrito recebe `null`), tetos e chaves do retorno.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import schema from "./schema";
import type { Doc, Id } from "./_generated/dataModel";
import { applyOutboundMessageSideEffects } from "./lib/outboundSideEffects";
import { insertImportedLead } from "./lib/importJobOps";
import { withMessageSearch } from "./lib/messageSearch";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { returnsMismatch } from "./lib/returnsParity.test-helper";
import { METRIC_ROW_FIELDS, seriesReturns } from "./metrics";
import { bumpMetric, replaceMetricsDay } from "./lib/metricsRollup";
import { stageDaysDim, stageMoveDim } from "./lib/metricsCatalog";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const GROUP_JID = "120363000000000077@g.us";
const at = (iso: string) => Date.parse(iso);

// O primeiro teste carrega todos os módulos do backend; com a suíte inteira em paralelo passa de 5 s.
vi.setConfig({ testTimeout: 30_000 });

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(at("2026-12-08T13:00:00Z"));
  t = convexTest(schema, modules);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const enable = () => vi.stubEnv("METRICS_ROLLUP", "on");

/** Semeia em 06/12 (antes de todo cenário: o `_creationTime` do convex-test não volta no tempo) e deixa o relógio em 08/12 13h UTC. */
async function seed(opts: { memberScope?: boolean } = {}) {
  vi.setSystemTime(at("2026-12-06T12:00:00Z"));
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org Painel",
      slug: `org-painel-${Math.random().toString(36).slice(2)}`,
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        ...(opts.memberScope ? { modules: { memberScope: true } } : {}),
      },
      createdAt: now,
      updatedAt: now,
    } as any);
    const member = async (name: string, role: "admin" | "agent" | "ai", extra: Record<string, unknown> = {}) => {
      const userId = role === "ai" ? undefined : await ctx.db.insert("users", {});
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId,
        ...(userId ? { userId } : {}),
        name,
        role,
        type: role === "ai" ? "ai" : "human",
        status: "active",
        createdAt: now,
        updatedAt: now,
        ...extra,
      } as any);
      return { userId, memberId };
    };
    const admin = await member("Admin", "admin");
    const agent = await member("Corretora", "agent");
    const noReports = await member("Sem relatórios", "agent", { permissions: { ...DEFAULT_PERMISSIONS.agent, reports: "none" } });
    const ai = await member("Ana (IA)", "ai");
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stage = (name: string, order: number, won = false, lost = false) =>
      ctx.db.insert("stages", {
        organizationId, boardId, name, color: "#6366f1", order, isClosedWon: won, isClosedLost: lost, createdAt: now, updatedAt: now,
      });
    const openStageId = await stage("Novo", 0);
    const wonStageId = await stage("Ganho", 1, true);
    const lostStageId = await stage("Perdido", 2, false, true);
    const sourceId = await ctx.db.insert("leadSources", { organizationId, name: "Site", type: "website", isActive: true, createdAt: now });
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Alice", tags: [], phone: "15550000001", whatsappNumber: "15550000001", createdAt: now, updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Lead Alice", contactId, boardId, stageId: openStageId, value: 0, currency: "BRL",
      priority: "medium", temperature: "cold", tags: [], customFields: {}, conversationStatus: "new",
      stageEnteredAt: at("2026-12-08T13:00:00Z"), lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const bridgeConfigId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Bridge", status: "active",
      bridgeGroupsEnabled: true, createdAt: now, updatedAt: now,
    });
    return {
      organizationId, admin, agent, noReports, ai, boardId, openStageId, wonStageId, lostStageId, sourceId, contactId, leadId, bridgeConfigId,
    };
  });
  vi.setSystemTime(at("2026-12-08T13:00:00Z"));
  const as = (userId: Id<"users"> | undefined) => t.withIdentity({ subject: `${userId}|s1` });
  return { ...s, asAdmin: as(s.admin.userId), asAgent: as(s.agent.userId), asNoReports: as(s.noReports.userId) };
}
type Seed = Awaited<ReturnType<typeof seed>>;

// ── Atos ────────────────────────────────────────────────────────────────────

let ext = 0;
const nextExt = () => `EXT-${++ext}`;

async function receive(s: Seed, content = "oi", extra: Record<string, unknown> = {}) {
  return await t.mutation(internal.conversations.internalReceiveMessage, {
    organizationId: s.organizationId, leadId: s.leadId, channel: "whatsapp", channelConfigId: s.bridgeConfigId,
    content, externalId: nextExt(), ...extra,
  });
}
async function device(s: Seed, content: string, extra: Record<string, unknown> = {}) {
  return await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
    organizationId: s.organizationId, leadId: s.leadId, channelConfigId: s.bridgeConfigId, content, externalId: nextExt(), ...extra,
  });
}
async function conversationOf(s: Seed): Promise<Doc<"conversations">> {
  const conversation = await t.run((ctx) =>
    ctx.db.query("conversations").withIndex("by_lead_and_channel", (q) => q.eq("leadId", s.leadId)).first()
  );
  return conversation!;
}
async function send(s: Seed, content: string, extra: Record<string, unknown> = {}) {
  const conversation = await conversationOf(s);
  return await s.asAdmin.mutation(api.conversations.sendMessage, { conversationId: conversation._id, content, ...extra });
}
/** Saída pela porta comum (`applyOutboundMessageSideEffects`), como o atendente IA e a campanha fazem. */
async function sendViaPort(s: Seed, who: "ai" | "admin", content: string, metadata?: Record<string, unknown>, conversationId?: Id<"conversations">) {
  await t.run(async (ctx) => {
    const conversation = conversationId ? (await ctx.db.get(conversationId))! : (await ctx.db
      .query("conversations").withIndex("by_lead_and_channel", (q) => q.eq("leadId", s.leadId)).first())!;
    const member = (await ctx.db.get(who === "ai" ? s.ai.memberId : s.admin.memberId))!;
    const now = Date.now();
    const messageId = await ctx.db.insert("messages", withMessageSearch({
      organizationId: s.organizationId, conversationId: conversation._id,
      ...(conversation.leadId ? { leadId: conversation.leadId } : {}),
      direction: "outbound", senderId: member._id, senderType: who === "ai" ? "ai" : "human",
      content, contentType: "text", isInternal: false, ...(metadata ? { metadata } : {}), createdAt: now,
    }));
    await applyOutboundMessageSideEffects(ctx, { conversation, member, messageId, now, contact: who === "ai" ? "ai" : "human" });
  });
}
async function seedGroup(s: Seed) {
  const groupChatId = await t.run((ctx) =>
    ctx.db.insert("groupChats", {
      organizationId: s.organizationId, channelConfigId: s.bridgeConfigId, jid: GROUP_JID, subject: "Sala",
      participants: [{ lid: "1@lid", phone: "15550000011", isAdmin: false, isSuperAdmin: false }],
      participantsCount: 1, monitored: false, createdAt: Date.now(), updatedAt: Date.now(),
    } as any)
  );
  await s.asAdmin.mutation(api.groupChats.setMonitored, { groupChatId, monitored: true });
  const group = await t.run((ctx) => ctx.db.get(groupChatId));
  return { groupChatId, conversationId: group!.conversationId! };
}
async function receiveGroup(s: Seed, groupChatId: Id<"groupChats">, content: string, extra: Record<string, unknown> = {}) {
  return await t.mutation(internal.conversations.internalReceiveGroupMessage, {
    organizationId: s.organizationId, groupChatId, channelConfigId: s.bridgeConfigId, externalId: nextExt(), content,
    senderLid: "1@lid", senderPhone: "15550000011", senderName: "Membro", ...extra,
  });
}

// ── Leitura do rollup ───────────────────────────────────────────────────────

async function rollupRows(s: Seed): Promise<Doc<"metricsDaily">[]> {
  return await t.run((ctx) =>
    ctx.db.query("metricsDaily").withIndex("by_organization_and_metric_and_day_and_dim", (q) => q.eq("organizationId", s.organizationId)).collect()
  );
}
/** `{ "metric|dim|day": total }` para comparar de uma vez. */
async function totals(s: Seed): Promise<Record<string, number>> {
  return Object.fromEntries((await rollupRows(s)).map((r) => [`${r.metric}|${r.dim}|${r.day}`, r.total]));
}
async function rowOf(s: Seed, metric: string, dim: string, day: string) {
  return (await rollupRows(s)).find((r) => r.metric === metric && r.dim === dim && r.day === day);
}
const snapshot = (rows: Doc<"metricsDaily">[]) =>
  rows.map((r) => `${r.day}|${r.metric}|${r.dim}|${r.hours.join(",")}|${r.total}`).sort();

/** Um pouco de tudo em três dias (7, 8 e 9/12 UTC), sem importação. */
async function runScenario(s: Seed) {
  vi.setSystemTime(at("2026-12-07T20:00:00Z"));
  const group = await seedGroup(s);
  // Dia 7: cliente escreve à noite (áudio + texto), ninguém responde.
  vi.setSystemTime(at("2026-12-07T22:10:00Z"));
  await receive(s, "", { contentType: "audio" });
  vi.setSystemTime(at("2026-12-07T22:11:00Z"));
  await receive(s, "alguém aí?");
  // Dia 8: IA responde de manhã (espera herdada do dia 7), cliente volta, pessoa responde pelo app.
  vi.setSystemTime(at("2026-12-08T11:00:00Z"));
  await sendViaPort(s, "ai", "Bom dia! Como posso ajudar?");
  vi.setSystemTime(at("2026-12-08T11:05:00Z"));
  await receive(s, "quero um orçamento", { contentType: "image" });
  vi.setSystemTime(at("2026-12-08T11:07:00Z"));
  await send(s, "nota para a equipe", { isInternal: true });
  vi.setSystemTime(at("2026-12-08T11:08:00Z"));
  await send(s, "Claro, já envio.");
  vi.setSystemTime(at("2026-12-08T11:30:00Z"));
  await receiveGroup(s, group.groupChatId, "bom dia grupo");
  await sendViaPort(s, "admin", "aviso no grupo", undefined, group.conversationId);
  vi.setSystemTime(at("2026-12-08T12:00:00Z"));
  await sendViaPort(s, "admin", "Promoção de dezembro", { campaign: { campaignId: "c1" } });
  vi.setSystemTime(at("2026-12-08T15:00:00Z"));
  const leadId = await s.asAdmin.mutation(api.leads.createLead, {
    organizationId: s.organizationId, title: "Lead do site", boardId: s.boardId, sourceId: s.sourceId, value: 500,
  });
  await s.asAdmin.mutation(api.leads.createLead, { organizationId: s.organizationId, title: "Lead sem origem", boardId: s.boardId });
  await s.asAdmin.mutation(api.handoffs.requestHandoff, { leadId: s.leadId, reason: "cliente pediu humano", suggestedActions: [] });
  // Dia 9: cliente escreve, o aparelho manda a saudação automática, a pessoa responde pelo celular; ganho e perda.
  vi.setSystemTime(at("2026-12-09T14:00:00Z"));
  await receive(s, "oi de novo");
  vi.setSystemTime(at("2026-12-09T14:00:02Z"));
  await device(s, "Olá! Agradecemos seu contato, já vamos te atender.", { metadata: { autoReply: true } });
  vi.setSystemTime(at("2026-12-09T14:20:00Z"));
  await device(s, "histórico antigo", { sentAt: at("2026-12-09T13:00:00Z"), metadata: { importedFromHistory: true } });
  vi.setSystemTime(at("2026-12-09T16:30:00Z"));
  await device(s, "Oi! Sou eu, pode falar.");
  vi.setSystemTime(at("2026-12-09T17:00:00Z"));
  await s.asAdmin.mutation(api.leads.moveLeadToStage, { leadId, stageId: s.wonStageId, finalValue: 750 });
  await s.asAdmin.mutation(api.leads.moveLeadToStage, { leadId: s.leadId, stageId: s.lostStageId, closedReason: "sem resposta" });
  vi.setSystemTime(at("2026-12-10T09:00:00Z"));
  return { group, leadId };
}

// ── Testes ──────────────────────────────────────────────────────────────────

describe("env desligada", () => {
  test("nenhuma escrita em metricsDaily e conversas sem os campos novos", async () => {
    const s = await seed();
    await runScenario(s);
    expect(await rollupRows(s)).toEqual([]);
    const conversations = await t.run((ctx) =>
      ctx.db.query("conversations").withIndex("by_organization", (q) => q.eq("organizationId", s.organizationId)).collect()
    );
    expect(conversations.length).toBe(2);
    for (const conversation of conversations) {
      expect(conversation).not.toHaveProperty("awaitingReplySince");
      expect(conversation).not.toHaveProperty("dayStamp");
    }
  });

  test("a porta recusa: bumpMetric é no-op e replaceMetricsDay lança", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      await bumpMetric(ctx, { organizationId: s.organizationId, metric: "messages_in", dim: "whatsapp", at: Date.now() });
      await expect(
        replaceMetricsDay(ctx, { organizationId: s.organizationId, day: "2026-12-07", metrics: ["handoffs"], rows: [] })
      ).rejects.toThrow(/METRICS_ROLLUP/);
    });
    expect(await rollupRows(s)).toEqual([]);
  });

  test("`orgs:` liga só as contas listadas", async () => {
    const s = await seed();
    const other = await seed();
    vi.stubEnv("METRICS_ROLLUP", `orgs:${s.organizationId}`);
    await receive(s);
    await receive(other);
    expect((await rollupRows(s)).length).toBeGreaterThan(0);
    expect(await rollupRows(other)).toEqual([]);
    expect(await conversationOf(other)).not.toHaveProperty("awaitingReplySince");
  });

  test("ligada e depois desligada: a mensagem seguinte limpa os campos no patch que já existe", async () => {
    const s = await seed();
    enable();
    await receive(s);
    expect(await conversationOf(s)).toMatchObject({ awaitingReplySince: at("2026-12-08T13:00:00Z"), dayStamp: { day: "2026-12-08", flags: "c" } });
    vi.stubEnv("METRICS_ROLLUP", "off");
    const before = (await rollupRows(s)).length;
    vi.setSystemTime(at("2026-12-08T13:05:00Z"));
    await send(s, "nota interna não limpa", { isInternal: true });
    expect(await conversationOf(s)).toHaveProperty("awaitingReplySince");
    await send(s, "respondido com a env desligada");
    const conversation = await conversationOf(s);
    expect(conversation).not.toHaveProperty("awaitingReplySince");
    expect(conversation).not.toHaveProperty("dayStamp");
    expect((await rollupRows(s)).length).toBe(before);
  });
});

describe("mensagens recebidas", () => {
  test("1 a 1: messages_in por canal na hora UTC, media_in, conv_active uma vez por dia e espera aberta", async () => {
    const s = await seed();
    enable();
    vi.setSystemTime(at("2026-12-08T02:15:00Z")); // 23h15 do dia 7 em São Paulo
    await receive(s, "", { contentType: "audio" });
    vi.setSystemTime(at("2026-12-08T02:20:00Z"));
    await receive(s, "segunda");
    vi.setSystemTime(at("2026-12-08T13:00:00Z"));
    await receive(s, "", { contentType: "image" });

    expect(await totals(s)).toEqual({
      "messages_in|whatsapp|2026-12-08": 3,
      "media_in|audio|2026-12-08": 1,
      "media_in|image|2026-12-08": 1,
      "conv_active||2026-12-08": 1,
    });
    const row = (await rowOf(s, "messages_in", "whatsapp", "2026-12-08"))!;
    expect(row.hours).toHaveLength(24);
    expect(row.hours[2]).toBe(2);
    expect(row.hours[13]).toBe(1);
    expect(row.hours.reduce((a, b) => a + b, 0)).toBe(row.total);
    // Mensagens seguidas do cliente: a espera começa na PRIMEIRA sem resposta.
    expect(await conversationOf(s)).toMatchObject({ awaitingReplySince: at("2026-12-08T02:15:00Z"), dayStamp: { day: "2026-12-08", flags: "c" } });
  });

  test("grupo conta em métrica separada e não mexe na conversa", async () => {
    const s = await seed();
    enable();
    const group = await seedGroup(s);
    await receiveGroup(s, group.groupChatId, "oi grupo");
    await receiveGroup(s, group.groupChatId, "", { contentType: "image" });
    await receiveGroup(s, group.groupChatId, "antiga", { metadata: { importedFromHistory: true } });
    await sendViaPort(s, "admin", "resposta no grupo", undefined, group.conversationId);
    expect(await totals(s)).toEqual({ "group_messages_in|whatsapp|2026-12-08": 2, "group_messages_out|human|2026-12-08": 1 });
    const conversation = await t.run((ctx) => ctx.db.get(group.conversationId));
    expect(conversation).not.toHaveProperty("awaitingReplySince");
    expect(conversation).not.toHaveProperty("dayStamp");
  });

  test("histórico importado não conta e não abre espera", async () => {
    const s = await seed();
    enable();
    await receive(s, "mensagem antiga", { metadata: { importedFromHistory: true } });
    expect(await rollupRows(s)).toEqual([]);
    expect(await conversationOf(s)).not.toHaveProperty("awaitingReplySince");
  });

  test("contato marcado como não é cliente: a mensagem conta, a conversa não entra em ativas nem em espera", async () => {
    const s = await seed();
    enable();
    await receive(s);
    const conversation = await conversationOf(s);
    await t.run((ctx) => ctx.db.patch(conversation._id, { contactRelation: "supplier" }));
    vi.setSystemTime(at("2026-12-09T13:00:00Z"));
    await receive(s, "boleto do fornecedor");
    await send(s, "recebido");
    expect(await totals(s)).toEqual({
      "messages_in|whatsapp|2026-12-08": 1,
      "conv_active||2026-12-08": 1,
      "messages_in|whatsapp|2026-12-09": 1,
      "messages_out|human|2026-12-09": 1,
    });
    expect(await conversationOf(s)).not.toHaveProperty("awaitingReplySince");
  });
});

describe("mensagens enviadas", () => {
  test("pessoa pelo app: messages_out, tempo de resposta na faixa, conv_human; nota interna não conta", async () => {
    const s = await seed();
    enable();
    await receive(s);
    vi.setSystemTime(at("2026-12-08T13:02:00Z"));
    await send(s, "anotação", { isInternal: true });
    expect(await conversationOf(s)).toMatchObject({ awaitingReplySince: at("2026-12-08T13:00:00Z") });
    vi.setSystemTime(at("2026-12-08T13:03:00Z"));
    await send(s, "Olá!");
    vi.setSystemTime(at("2026-12-08T13:04:00Z"));
    await send(s, "Segue o orçamento."); // segunda saída seguida: não é outro tempo de resposta

    expect(await totals(s)).toEqual({
      "messages_in|whatsapp|2026-12-08": 1,
      "conv_active||2026-12-08": 1,
      "messages_out|human|2026-12-08": 2,
      "reply_time|human:lt5m|2026-12-08": 1,
      "conv_human||2026-12-08": 1,
    });
    const conversation = await conversationOf(s);
    expect(conversation).not.toHaveProperty("awaitingReplySince");
    expect(conversation.dayStamp).toEqual({ day: "2026-12-08", flags: "ch" });
  });

  test("IA pela porta comum: dimensão ai; IA + pessoa no mesmo dia = conv_both; dia novo zera", async () => {
    const s = await seed();
    enable();
    await receive(s);
    vi.setSystemTime(at("2026-12-08T13:00:20Z"));
    await sendViaPort(s, "ai", "Oi, sou a assistente.");
    vi.setSystemTime(at("2026-12-08T14:00:00Z"));
    await send(s, "Assumi daqui.");
    vi.setSystemTime(at("2026-12-09T10:00:00Z"));
    await sendViaPort(s, "ai", "Lembrete de amanhã.");

    expect(await totals(s)).toEqual({
      "messages_in|whatsapp|2026-12-08": 1,
      "conv_active||2026-12-08": 1,
      "messages_out|ai|2026-12-08": 1,
      "reply_time|ai:lt1m|2026-12-08": 1,
      "conv_ai||2026-12-08": 1,
      "messages_out|human|2026-12-08": 1,
      "conv_human||2026-12-08": 1,
      "conv_both||2026-12-08": 1,
      "messages_out|ai|2026-12-09": 1, // follow-up sem retorno do cliente: não entra em conv_ai
    });
    expect((await conversationOf(s)).dayStamp).toEqual({ day: "2026-12-09", flags: "a" });
  });

  test("envio pela REST/Telegram/Copiloto (internalSendMessage) passa pelo mesmo gancho", async () => {
    const s = await seed();
    enable();
    await receive(s);
    const conversation = await conversationOf(s);
    vi.setSystemTime(at("2026-12-08T13:20:00Z"));
    await t.mutation(internal.conversations.internalSendMessage, { conversationId: conversation._id, content: "nota", isInternal: true, teamMemberId: s.admin.memberId });
    await t.mutation(internal.conversations.internalSendMessage, { conversationId: conversation._id, content: "Oi pela API", teamMemberId: s.admin.memberId });
    expect(await totals(s)).toMatchObject({ "messages_out|human|2026-12-08": 1, "reply_time|human:lt1h|2026-12-08": 1, "conv_human||2026-12-08": 1 });
    expect(await conversationOf(s)).not.toHaveProperty("awaitingReplySince");
  });

  test("conversa iniciada pela equipe não gera tempo de resposta", async () => {
    const s = await seed();
    enable();
    await receive(s, "antiga", { metadata: { importedFromHistory: true } }); // só para a conversa existir
    await send(s, "Oi, tudo bem? Vi seu cadastro.");
    // Sem fala do cliente no dia a conversa não é ativa: a saída conta, "quem respondeu" não.
    expect(await totals(s)).toEqual({ "messages_out|human|2026-12-08": 1 });
    expect((await conversationOf(s)).dayStamp).toEqual({ day: "2026-12-08", flags: "h" });
    // O cliente responde depois: a conversa vira ativa e a resposta humana do dia passa a contar.
    vi.setSystemTime(at("2026-12-08T15:00:00Z"));
    await receive(s, "oi, pode falar");
    expect(await totals(s)).toEqual({
      "messages_out|human|2026-12-08": 1,
      "messages_in|whatsapp|2026-12-08": 1,
      "conv_active||2026-12-08": 1,
      "conv_human||2026-12-08": 1,
    });
  });

  test("campanha: dimensão própria, não é resposta e não fecha a espera", async () => {
    const s = await seed();
    enable();
    await receive(s);
    vi.setSystemTime(at("2026-12-08T13:10:00Z"));
    await sendViaPort(s, "admin", "Oferta da semana", { campaign: { campaignId: "c1" } });
    expect(await totals(s)).toEqual({
      "messages_in|whatsapp|2026-12-08": 1,
      "conv_active||2026-12-08": 1,
      "messages_out|campaign|2026-12-08": 1,
    });
    expect(await conversationOf(s)).toMatchObject({ awaitingReplySince: at("2026-12-08T13:00:00Z"), dayStamp: { flags: "c" } });
  });

  test("aparelho: automática vira `auto` e não fecha a espera; histórico não conta; resposta real conta como humana", async () => {
    const s = await seed();
    enable();
    await receive(s);
    vi.setSystemTime(at("2026-12-08T13:00:02Z"));
    await device(s, "Olá! Agradecemos seu contato, em breve retornaremos.", { metadata: { autoReply: true } });
    await device(s, "conversa de ontem", { sentAt: at("2026-12-07T10:00:00Z"), metadata: { importedFromHistory: true } });
    expect(await totals(s)).toEqual({
      "messages_in|whatsapp|2026-12-08": 1,
      "conv_active||2026-12-08": 1,
      "messages_out|auto|2026-12-08": 1,
    });
    expect(await conversationOf(s)).toMatchObject({ awaitingReplySince: at("2026-12-08T13:00:00Z"), dayStamp: { flags: "c" } });

    vi.setSystemTime(at("2026-12-08T13:40:00Z"));
    await device(s, "Oi, sou eu.");
    expect(await totals(s)).toMatchObject({
      "messages_out|human|2026-12-08": 1,
      "reply_time|human:lt1h|2026-12-08": 1,
      "conv_human||2026-12-08": 1,
    });
    expect(await conversationOf(s)).not.toHaveProperty("awaitingReplySince");
  });
});

describe("resposta do aparelho com relógio anterior ao do servidor", () => {
  test("a resposta fecha a espera mesmo com hora de envio anterior à da espera; o tempo não é contado", async () => {
    const s = await seed();
    enable();
    // O bridge ficou fora do ar: o servidor grava a mensagem do cliente às 13h (hora do servidor),
    // e a resposta digitada no celular chega depois com a hora do WhatsApp, 12h50.
    await receive(s);
    expect(await conversationOf(s)).toMatchObject({ awaitingReplySince: at("2026-12-08T13:00:00Z") });
    vi.setSystemTime(at("2026-12-08T13:05:00Z"));
    await device(s, "Já te respondo.", { sentAt: at("2026-12-08T12:50:00Z") });

    const conversation = await conversationOf(s);
    expect(conversation).not.toHaveProperty("awaitingReplySince");
    expect(conversation.dayStamp).toEqual({ day: "2026-12-08", flags: "ch" });
    expect(await totals(s)).toEqual({
      "messages_in|whatsapp|2026-12-08": 1,
      "conv_active||2026-12-08": 1,
      "messages_out|human|2026-12-08": 1,
      "conv_human||2026-12-08": 1,
    });
    // A recontagem segue a mesma regra (ordena pela hora da mensagem: a resposta vem antes).
    vi.setSystemTime(at("2026-12-09T09:00:00Z"));
    const report = await t.query(internal.opsMetrics.internalVerifyMetrics, { organizationId: s.organizationId, day: "2026-12-08", metric: "messages" });
    expect(report.divergences).toEqual([]);
    // E a próxima mensagem do cliente abre uma espera nova, com tempo de resposta normal.
    await receive(s, "e aí?");
    vi.setSystemTime(at("2026-12-09T09:02:00Z"));
    await device(s, "Pronto!");
    expect(await totals(s)).toMatchObject({ "reply_time|human:lt5m|2026-12-09": 1 });
  });
});

describe("leads, etapas e repasses", () => {
  test("lead criado por origem; importação em dimensão própria", async () => {
    const s = await seed();
    enable();
    await s.asAdmin.mutation(api.leads.createLead, { organizationId: s.organizationId, title: "A", boardId: s.boardId, sourceId: s.sourceId });
    await s.asAdmin.mutation(api.leads.createLead, { organizationId: s.organizationId, title: "B", boardId: s.boardId });
    await t.run(async (ctx) => {
      const board = (await ctx.db.get(s.boardId))!;
      const stage = (await ctx.db.get(s.openStageId))!;
      for (const title of ["Importado 1", "Importado 2"]) {
        await insertImportedLead(ctx, { organizationId: s.organizationId, title, board, stage, currency: "BRL", now: Date.now() });
      }
    });
    expect(await totals(s)).toEqual({
      [`leads_created|src:${s.sourceId}|2026-12-08`]: 1,
      "leads_created|none|2026-12-08": 1,
      "leads_created|import|2026-12-08": 2,
    });
  });

  test("mudança de etapa: stage_moves, stage_days, ganho com valor e perda; mesma etapa não conta", async () => {
    const s = await seed();
    enable();
    vi.setSystemTime(at("2026-12-10T13:00:00Z")); // 2 dias depois de entrar na etapa
    await s.asAdmin.mutation(api.leads.moveLeadToStage, { leadId: s.leadId, stageId: s.wonStageId, finalValue: 1200.5 });
    await s.asAdmin.mutation(api.leads.moveLeadToStage, { leadId: s.leadId, stageId: s.wonStageId });
    vi.setSystemTime(at("2026-12-10T19:00:00Z"));
    await s.asAdmin.mutation(api.leads.moveLeadToStage, { leadId: s.leadId, stageId: s.lostStageId, closedReason: "desistiu" });

    expect(await totals(s)).toEqual({
      [`stage_moves|${stageMoveDim(s.openStageId, s.wonStageId)}|2026-12-10`]: 1,
      [`stage_days|${stageDaysDim(s.openStageId)}|2026-12-10`]: 2,
      "leads_won||2026-12-10": 1,
      "won_value|BRL|2026-12-10": 1200.5,
      [`stage_moves|${stageMoveDim(s.wonStageId, s.lostStageId)}|2026-12-10`]: 1,
      [`stage_days|${stageDaysDim(s.wonStageId)}|2026-12-10`]: 0.25,
      "leads_lost||2026-12-10": 1,
    });
    expect((await rowOf(s, "won_value", "BRL", "2026-12-10"))!.hours[13]).toBe(1200.5);
  });

  test("repasse por origem; pedido repetido com repasse aberto não conta", async () => {
    const s = await seed();
    enable();
    await s.asAdmin.mutation(api.handoffs.requestHandoff, { leadId: s.leadId, reason: "pediu humano", suggestedActions: [] });
    await expect(
      s.asAdmin.mutation(api.handoffs.requestHandoff, { leadId: s.leadId, reason: "de novo", suggestedActions: [] })
    ).rejects.toThrow();
    expect(await totals(s)).toEqual({ "handoffs|human|2026-12-08": 1 });
  });
});

describe("rollup = contagem direta na origem", () => {
  const DAYS = ["2026-12-07", "2026-12-08", "2026-12-09"];
  const verify = (s: Seed, day: string) => t.query(internal.opsMetrics.internalVerifyMetrics, { organizationId: s.organizationId, day });

  test("org semeada: os três dias batem com a origem, em todas as famílias", async () => {
    const s = await seed();
    enable();
    await runScenario(s);
    for (const day of DAYS) {
      const report = await verify(s, day);
      expect(report.divergences, day).toEqual([]);
      expect(report.ok, day).toBe(true);
      expect(report.families.map((f) => f.family)).toEqual(["leads_created", "leads_closed", "handoffs", "messages"]);
    }
    // O cenário exercitou o que importa (senão "bate" seria vazio = vazio).
    expect(await totals(s)).toMatchObject({
      "messages_in|whatsapp|2026-12-07": 2,
      "media_in|audio|2026-12-07": 1,
      "conv_active||2026-12-07": 1,
      "messages_out|ai|2026-12-08": 1,
      "reply_time|ai:lt24h|2026-12-08": 1, // espera herdada do dia 7 (22h10 → 11h00)
      "reply_time|human:lt5m|2026-12-08": 1,
      "conv_both||2026-12-08": 1,
      "messages_out|campaign|2026-12-08": 1,
      "group_messages_in|whatsapp|2026-12-08": 1,
      "group_messages_out|human|2026-12-08": 1,
      "handoffs|human|2026-12-08": 1,
      "messages_out|auto|2026-12-09": 1,
      "reply_time|human:lt4h|2026-12-09": 1,
      "leads_won||2026-12-09": 1,
      "won_value|BRL|2026-12-09": 750,
      "leads_lost||2026-12-09": 1,
    });
  });

  test("divergência plantada é acusada com métrica, dimensão e os dois valores", async () => {
    const s = await seed();
    enable();
    await runScenario(s);
    const row = (await rowOf(s, "messages_in", "whatsapp", "2026-12-08"))!;
    const hours = [...row.hours];
    hours[11] += 3;
    await t.run((ctx) => ctx.db.patch(row._id, { hours, total: row.total + 3 }));
    const handoff = (await rowOf(s, "handoffs", "human", "2026-12-08"))!;
    await t.run((ctx) => ctx.db.delete(handoff._id));

    const report = await verify(s, "2026-12-08");
    expect(report.ok).toBe(false);
    expect(report.divergences).toEqual([
      { metric: "handoffs", dim: "human", rollup: 0, source: 1, hoursDiffer: false },
      { metric: "messages_in", dim: "whatsapp", rollup: 4, source: 1, hoursDiffer: false },
    ]);
    expect((await verify(s, "2026-12-07")).ok).toBe(true);
    // Só a família pedida.
    const onlyLeads = await t.query(internal.opsMetrics.internalVerifyMetrics, { organizationId: s.organizationId, day: "2026-12-08", metric: "leads_created" });
    expect(onlyLeads.ok).toBe(true);
    expect(onlyLeads.families).toHaveLength(1);
  });

  test("total igual em horas diferentes também é divergência", async () => {
    const s = await seed();
    enable();
    await runScenario(s);
    const row = (await rowOf(s, "messages_in", "whatsapp", "2026-12-09"))!;
    const hours = new Array<number>(24).fill(0);
    hours[3] = row.total;
    await t.run((ctx) => ctx.db.patch(row._id, { hours }));
    const report = await verify(s, "2026-12-09");
    expect(report.divergences).toEqual([{ metric: "messages_in", dim: "whatsapp", rollup: 1, source: 1, hoursDiffer: true }]);
  });
});

describe("backfill", () => {
  const FAMILIES = ["leads_created", "leads_closed", "handoffs", "messages"] as const;
  const backfill = (s: Seed, metric: (typeof FAMILIES)[number], extra: Record<string, unknown> = {}) =>
    t.mutation(internal.opsMetrics.internalBackfillMetrics, {
      organizationId: s.organizationId, metric, fromDay: "2026-12-07", toDay: "2026-12-09", beforeDay: "2026-12-10", ...extra,
    });
  /** Só as métricas com origem recontável (as de etapa ficam com o incremento ao vivo). */
  const recountable = (rows: Doc<"metricsDaily">[]) => rows.filter((r) => r.metric !== "stage_moves" && r.metric !== "stage_days");

  test("reconstrói do zero o que o incremento ao vivo gravou, e rodar de novo não muda nada", async () => {
    const s = await seed();
    enable();
    await runScenario(s);
    const live = await rollupRows(s);
    const liveSnapshot = snapshot(recountable(live));
    const stageSnapshot = snapshot(live.filter((r) => !recountable([r]).length));
    expect(stageSnapshot.length).toBeGreaterThan(0);
    await t.run(async (ctx) => {
      for (const row of recountable(live)) await ctx.db.delete(row._id);
    });

    // dryRun (padrão): planeja e não escreve.
    for (const family of FAMILIES) {
      const plan = await backfill(s, family);
      expect(plan).toMatchObject({ dryRun: true, done: true, nextCursor: null, rollupEnabled: true });
      expect(plan.days.map((d) => d.status)).toEqual(["planned", "planned", "planned"]);
    }
    expect(recountable(await rollupRows(s))).toEqual([]);

    for (const family of FAMILIES) {
      const result = await backfill(s, family, { dryRun: false });
      expect(result.done).toBe(true);
      expect(result.days.map((d) => d.status)).toEqual(["replaced", "replaced", "replaced"]);
    }
    const rebuilt = await rollupRows(s);
    expect(snapshot(recountable(rebuilt))).toEqual(liveSnapshot);
    // As métricas sem origem não são tocadas.
    expect(snapshot(rebuilt.filter((r) => !recountable([r]).length))).toEqual(stageSnapshot);

    for (const family of FAMILIES) {
      const again = await backfill(s, family, { dryRun: false });
      expect(again.days.reduce((n, d) => n + d.deleted, 0)).toBe(again.days.reduce((n, d) => n + d.rows, 0));
    }
    expect(snapshot(recountable(await rollupRows(s)))).toEqual(liveSnapshot);
    expect((await backfill(s, "messages")).totals).toMatchObject({ messages_in: 4, messages_out: 5, conv_active: 3, reply_time: 3 });
  });

  test("orçamento de leitura: continua pelo cursor e pula o dia que não cabe, sem gravar pela metade", async () => {
    const s = await seed();
    enable();
    await runScenario(s);
    const live = snapshot(recountable(await rollupRows(s)).filter((r) => r.metric === "handoffs"));
    // 1 documento por execução: cada chamada trata um dia e devolve o cursor do seguinte.
    const first = await backfill(s, "handoffs", { pageSize: 1 });
    expect(first.done).toBe(false);
    expect(first.nextCursor).not.toBeNull();
    let cursor: string | null = first.nextCursor;
    let guard = 0;
    while (cursor && guard++ < 10) cursor = (await backfill(s, "handoffs", { pageSize: 1, cursor })).nextCursor;
    expect(cursor).toBeNull();

    // Dia 8 tem mais mensagens que o teto de 3: é pulado e as linhas dele ficam como estavam.
    const before = snapshot((await rollupRows(s)).filter((r) => r.day === "2026-12-08"));
    const tight = await backfill(s, "messages", { dryRun: false, pageSize: 3, cursor: "2026-12-08" });
    expect(tight.days).toEqual([{ day: "2026-12-08", status: "skipped_too_big", sourceDocs: 4, rows: 0, deleted: 0 }]);
    expect(tight.nextCursor).toBe("2026-12-09");
    expect(snapshot((await rollupRows(s)).filter((r) => r.day === "2026-12-08"))).toEqual(before);
    expect(snapshot(recountable(await rollupRows(s)).filter((r) => r.metric === "handoffs"))).toEqual(live);
  });

  test("execução real exige a env; dia de hoje em diante é recusado; período inválido também", async () => {
    const s = await seed();
    await runScenario(s); // env desligada: nada no rollup
    const plan = await backfill(s, "messages");
    expect(plan).toMatchObject({ dryRun: true, rollupEnabled: false, done: true });
    expect(plan.totals.messages_in).toBe(4);
    await expect(backfill(s, "messages", { dryRun: false })).rejects.toThrow(/METRICS_ROLLUP/);
    expect(await rollupRows(s)).toEqual([]);

    enable();
    // Dia de corte: nada do corte em diante, e o corte não pode estar no futuro.
    await expect(backfill(s, "messages", { toDay: "2026-12-10" })).rejects.toThrow(/anterior a beforeDay/);
    await expect(backfill(s, "messages", { beforeDay: "2026-12-09" })).rejects.toThrow(/anterior a beforeDay/);
    await expect(backfill(s, "messages", { beforeDay: "2026-12-11" })).rejects.toThrow(/depois de hoje/);
    await expect(backfill(s, "messages", { beforeDay: "dia 10" })).rejects.toThrow(/beforeDay inválido/);
    expect((await backfill(s, "messages", { toDay: "2026-12-08", beforeDay: "2026-12-09" })).days.map((d) => d.day)).toEqual(["2026-12-07", "2026-12-08"]);
    await expect(backfill(s, "messages", { fromDay: "2026-12-09", toDay: "2026-12-07" })).rejects.toThrow(/depois do fim/);
    await expect(backfill(s, "messages", { fromDay: "2026-02-30" })).rejects.toThrow(/inválido/);
    await expect(backfill(s, "messages", { fromDay: "2025-01-01" })).rejects.toThrow(/máximo/);
    await expect(backfill(s, "messages", { pageSize: 0 })).rejects.toThrow(/pageSize/);
  });
});

describe("consultas", () => {
  test("getToday e getSeries devolvem as linhas com exatamente as chaves do validator", async () => {
    const s = await seed();
    enable();
    await runScenario(s);
    const today = await s.asAdmin.query(api.metrics.getToday, { organizationId: s.organizationId, days: ["2026-12-08", "2026-12-09"] });
    expect(today).not.toBeNull();
    const stored = (await rollupRows(s)).filter((r) => r.day !== "2026-12-07");
    expect(today!.rows.length).toBe(stored.length);
    for (const row of today!.rows) expect(Object.keys(row).sort()).toEqual(Object.keys(METRIC_ROW_FIELDS).sort());

    const narrowed = await s.asAdmin.query(api.metrics.getToday, { organizationId: s.organizationId, days: ["2026-12-08"], metrics: ["messages_in"] });
    expect(narrowed!.rows).toEqual([expect.objectContaining({ day: "2026-12-08", metric: "messages_in", dim: "whatsapp", total: 1 })]);

    const series = await s.asAdmin.query(api.metrics.getSeries, {
      organizationId: s.organizationId, metrics: ["messages_in", "messages_out"], fromDay: "2026-12-07", toDay: "2026-12-08",
    });
    expect(series!.truncated).toBe(false);
    expect(series!.rows.map((r) => `${r.metric}|${r.dim}|${r.day}|${r.total}`).sort()).toEqual([
      "messages_in|whatsapp|2026-12-07|2",
      "messages_in|whatsapp|2026-12-08|1",
      "messages_out|ai|2026-12-08|1",
      "messages_out|campaign|2026-12-08|1",
      "messages_out|human|2026-12-08|1",
    ]);
    for (const row of series!.rows) expect(Object.keys(row).sort()).toEqual(Object.keys(METRIC_ROW_FIELDS).sort());
  });

  test("getSeries diz desde quando a conta mede tudo o que foi pedido", async () => {
    const s = await seed();
    enable();
    vi.stubEnv("REPORTS_V2", "on");
    const args = { organizationId: s.organizationId, fromDay: "2026-12-01", toDay: "2026-12-08" };
    const series = (metrics: string[]) => s.asAdmin.query(api.metrics.getSeries, { ...args, metrics });
    const put = (metric: string, day: string) =>
      t.run((ctx) =>
        ctx.db.insert("metricsDaily", {
          organizationId: s.organizationId, metric, dim: "", day, hours: Array.from({ length: 24 }, (_, h) => (h === 12 ? 1 : 0)), total: 1, updatedAt: 0,
        })
      );
    await put("messages_in", "2026-12-03");
    await put("handoffs", "2026-12-05");
    expect((await series(["conv_active", "messages_out"]))!.measuredSince).toBe("2026-12-03");
    // Origens diferentes: vale a que começou por último; uma nunca medida, nada.
    const both = await series(["messages_in", "handoffs"]);
    expect(both!.measuredSince).toBe("2026-12-05");
    expect(returnsMismatch(seriesReturns, both)).toBeNull();
    expect((await series(["messages_in", "leads_won"]))!.measuredSince).toBeNull();
    vi.stubEnv("METRICS_ROLLUP", "");
    const off = await series(["messages_in"]);
    expect([off!.rows.length, off!.measuredSince]).toEqual([1, null]);
    expect(returnsMismatch(seriesReturns, off)).toBeNull();
    // Relatórios desligados para a conta: o retorno de sempre, sem o campo.
    enable();
    for (const flag of ["", `except:${s.organizationId}`]) {
      vi.stubEnv("REPORTS_V2", flag);
      const old = await series(["messages_in"]);
      expect([Object.keys(old!).sort(), old!.rows.length]).toEqual([["rows", "truncated"], 1]);
      expect(returnsMismatch(seriesReturns, old)).toBeNull();
    }
  });

  test("permissão reports:view; membro restrito pela carteira recebe null; outra conta não entra", async () => {
    const s = await seed({ memberScope: true });
    const other = await seed();
    enable();
    await receive(s);
    const args = { organizationId: s.organizationId, days: ["2026-12-08"] };
    const seriesArgs = { organizationId: s.organizationId, metrics: ["messages_in"], fromDay: "2026-12-08", toDay: "2026-12-08" };
    expect((await s.asAdmin.query(api.metrics.getToday, args))!.rows.length).toBeGreaterThan(0);
    // Carteira ligada: a corretora (restrita) não recebe os números da conta inteira.
    expect(await s.asAgent.query(api.metrics.getToday, args)).toBeNull();
    expect(await s.asAgent.query(api.metrics.getSeries, seriesArgs)).toBeNull();
    await expect(s.asNoReports.query(api.metrics.getToday, args)).rejects.toThrow(/Permissão/);
    await expect(s.asNoReports.query(api.metrics.getSeries, seriesArgs)).rejects.toThrow(/Permissão/);
    await expect(other.asAdmin.query(api.metrics.getToday, args)).rejects.toThrow();
    await expect(t.query(api.metrics.getToday, args)).rejects.toThrow();
  });

  test.each([true, false])("gerente e admin recebem hoje e série com a carteira ligada: %s", async (memberScope) => {
    const s = await seed({ memberScope });
    enable();
    await receive(s);
    const asManager = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      await ctx.db.insert("teamMembers", {
        organizationId: s.organizationId, userId, name: "Gerente", role: "manager", type: "human", status: "active", createdAt: 0, updatedAt: 0,
      });
      return userId;
    }).then((userId) => t.withIdentity({ subject: `${userId}|s1` }));
    for (const who of [s.asAdmin, asManager]) {
      const today = await who.query(api.metrics.getToday, { organizationId: s.organizationId, days: ["2026-12-08"] });
      const series = await who.query(api.metrics.getSeries, { organizationId: s.organizationId, metrics: ["messages_in"], fromDay: "2026-12-08", toDay: "2026-12-08" });
      expect([today!.rows.length > 0, series!.rows.length > 0]).toEqual([true, true]);
    }
  });

  test("sem o módulo de carteira, quem tem reports:view vê os números", async () => {
    const s = await seed();
    enable();
    await receive(s);
    const today = await s.asAgent.query(api.metrics.getToday, { organizationId: s.organizationId, days: ["2026-12-08"] });
    expect(today!.rows.length).toBeGreaterThan(0);
  });

  test("tetos: dias, métricas por chamada, métrica desconhecida e período", async () => {
    const s = await seed();
    const org = { organizationId: s.organizationId };
    const today = (days: string[], metrics?: string[]) => s.asAdmin.query(api.metrics.getToday, { ...org, days, ...(metrics ? { metrics } : {}) });
    const series = (metrics: string[], fromDay: string, toDay: string) => s.asAdmin.query(api.metrics.getSeries, { ...org, metrics, fromDay, toDay });
    await expect(today([])).rejects.toThrow(/1 a 3 dias/);
    await expect(today(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"])).rejects.toThrow(/1 a 3 dias/);
    await expect(today(["ontem"])).rejects.toThrow(/inválido/);
    await expect(today(["2026-12-08"], ["senhas"])).rejects.toThrow(/desconhecida/);
    await expect(series([], "2026-12-01", "2026-12-08")).rejects.toThrow(/ao menos uma/);
    await expect(series(["senhas"], "2026-12-01", "2026-12-08")).rejects.toThrow(/desconhecida/);
    await expect(series(["messages_in"], "2025-10-01", "2026-12-08")).rejects.toThrow(/máximo de 400/);
    await expect(series(["messages_in"], "2026-12-09", "2026-12-08")).rejects.toThrow(/depois do fim/);
    const thirteen = ["leads_created", "stage_moves", "leads_won", "leads_lost", "won_value", "stage_days", "messages_in", "messages_out", "media_in", "group_messages_in", "group_messages_out", "reply_time", "conv_active"];
    await expect(series(thirteen, "2026-12-01", "2026-12-08")).rejects.toThrow(/No máximo 12/);
    // 400 dias exatos passam.
    expect(await series(["messages_in"], "2025-11-05", "2026-12-09")).toEqual({ rows: [], truncated: false });
  });
});
