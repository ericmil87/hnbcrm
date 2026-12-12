/// <reference types="vite/client" />
/**
 * Modo "Só classificar" (`agentProfile.mode:"classify"`, `lib/attendantClassify.ts`). Prova que o turno:
 *  - nunca insere mensagem nem rascunho, mesmo com texto e tools proibidas do modelo;
 *  - atualiza temperatura/etapa/BANT com activity + audit + webhook, e NADA quando o valor é igual;
 *  - não é bloqueado por lead de humano, IA pausada nem repasse pendente, mas é por contato fora do
 *    comercial, IA desligada, opt-out, modo leitura e tetos de gasto (sem repasse `ai_budget`);
 *  - falha do LLM e palavra-chave de repasse não abrem repasse; anti-robô não age;
 *  - sem inbound novo não reclassifica; registra o atendimento uma vez;
 *  - coach vira rascunho; os dois commits recusam; follow-up desligado; `conversationAiMode` devolve `classify`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import schema from "./schema";
import { monthKeyUtc } from "./lib/aiSpend";
import { conversationAiMode } from "./lib/conversationAiMode";
import { resolveFollowUpSettings } from "./lib/followUpSettings";
import { evaluateEligibility } from "./attendant";
import { maybeScheduleClassifyOnTeamMessage } from "./lib/teamMessageClassify";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type SeedOpts = {
  mode?: "classify" | "suggest" | "autopilot";
  humanHolds?: boolean; // lead de humano + IA pausada + repasse pendente (padrão: ligado)
  org?: Partial<Doc<"organizations">["settings"]["aiConfig"]> & { enabled?: boolean };
  billing?: Doc<"organizations">["billing"];
  optOut?: boolean;
  relation?: "personal";
  allowMoveStages?: boolean;
};

async function seed(t: TestConvex<typeof schema>, opts: SeedOpts = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Imobiliária Alfa",
      slug: "alfa",
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        aiConfig: { enabled: opts.org?.enabled ?? true, autoAssign: false, handoffThreshold: 0.8, ...(opts.org ?? {}) },
      },
      ...(opts.billing ? { billing: opts.billing } : {}),
      createdAt: now,
      updatedAt: now,
    });
    const brokerId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Corretor", role: "agent", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    if (opts.org?.enabled !== false) {
      const org = (await ctx.db.get(organizationId))!;
      await ctx.db.patch(organizationId, {
        settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: brokerId } } },
      });
    }
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Canal", phoneNumberId: "555000111",
      status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#111", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const mkStage = (name: string, order: number, won = false, lost = false) =>
      ctx.db.insert("stages", {
        organizationId, boardId, name, color: "#111", order, isClosedWon: won, isClosedLost: lost, createdAt: now, updatedAt: now,
      });
    const stageNew = await mkStage("Novo", 0);
    const stageQualified = await mkStage("Qualificado", 1);
    const stageWon = await mkStage("Ganho", 2, true);
    const stageLost = await mkStage("Perdido", 3, false, true);
    await ctx.db.insert("fieldDefinitions", {
      organizationId, name: "Bairro", key: "bairro", type: "text", entityType: "lead", isRequired: false, order: 0, createdAt: now,
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Ana (IA)", role: "ai", type: "ai", status: "active",
      agentProfile: {
        kind: "attendant",
        mode: opts.mode ?? "classify",
        pipelineConfig: {
          captureFields: ["bairro"],
          qualifiedStageId: stageQualified,
          qualifyThreshold: 3,
          ...(opts.allowMoveStages !== undefined ? { allowMoveStages: opts.allowMoveStages } : {}),
        },
      },
      createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("webhooks", {
      organizationId, name: "Assinante", url: "https://example.test/hook", events: ["*"], secret: "segredo-de-teste", isActive: true, createdAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Cliente", phone: "5511988887777", tags: [], createdAt: now, updatedAt: now,
      ...(opts.optOut ? { aiOptOut: true } : {}),
      ...(opts.relation ? { relation: opts.relation } : {}),
    });
    const holds = opts.humanHolds !== false;
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Cliente WhatsApp", contactId, boardId, stageId: stageNew,
      assignedTo: holds ? brokerId : agentId, value: 0, currency: "BRL", priority: "medium", temperature: "cold", tags: [],
      customFields: {}, conversationStatus: "active", lastActivityAt: now, createdAt: now, updatedAt: now,
      ...(holds
        ? { handoffState: { status: "requested" as const, fromMemberId: agentId, reason: "Cliente pediu humano", requestedAt: now } }
        : {}),
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active",
      lastInboundAt: now, messageCount: 0, createdAt: now, updatedAt: now,
      ...(holds ? { aiPausedUntil: Number.MAX_SAFE_INTEGER } : {}),
      ...(opts.relation ? { contactRelation: opts.relation } : {}),
    });
    return { organizationId, brokerId, agentId, configId, boardId, stageNew, stageQualified, stageWon, stageLost, contactId, leadId, conversationId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

async function insertInbound(t: TestConvex<typeof schema>, s: Seed, content: string) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.patch(s.conversationId, { lastInboundAt: now });
    return await ctx.db.insert("messages", {
      organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId,
      direction: "inbound", senderType: "contact", content, contentType: "text", isInternal: false, createdAt: now,
    });
  });
}

type Scripted = { content?: string | null; tools?: { name: string; args: Record<string, unknown> }[] };

/** O "modelo": responde na ordem do roteiro; depois do fim, só texto. */
function stubLlm(script: Scripted[]) {
  let call = 0;
  const fetchMock = vi.fn(async () => {
    const step = script[call] ?? { content: "ok" };
    call += 1;
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              role: "assistant",
              content: step.content ?? null,
              ...(step.tools
                ? {
                    tool_calls: step.tools.map((tc, i) => ({
                      id: `call_${call}_${i}`,
                      type: "function",
                      function: { name: tc.name, arguments: JSON.stringify(tc.args) },
                    })),
                  }
                : {}),
            },
            finish_reason: step.tools ? "tool_calls" : "stop",
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function requestBody(fetchMock: ReturnType<typeof vi.fn>, call = 0) {
  const init = fetchMock.mock.calls[call]?.[1] as { body?: string } | undefined;
  return JSON.parse(init?.body ?? "{}") as { messages: { role: string; content: string }[]; tools?: { function: { name: string; parameters: { properties: Record<string, unknown> } } }[]; model?: string };
}

async function resetPacing(t: TestConvex<typeof schema>, organizationId: Id<"organizations">) {
  await t.run(async (ctx) => {
    const pacing = await ctx.db.query("aiPacing").withIndex("by_organization", (q) => q.eq("organizationId", organizationId)).first();
    if (pacing) await ctx.db.patch(pacing._id, { nextInferenceAt: 0 });
  });
}

/** Enfileira o inbound e deixa o item pronto (debounce vencido). */
async function enqueueReady(t: TestConvex<typeof schema>, s: Seed, text = "Tenho 500 mil de orçamento, sou eu quem decide") {
  const messageId = await insertInbound(t, s, text);
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const item = await t.run(async (ctx) =>
    (await ctx.db.query("aiReplyQueue").collect()).filter((i) => i.status === "pending").pop()
  );
  expect(item).toBeTruthy();
  await t.run(async (ctx) => {
    await ctx.db.patch(item!._id, { nextAttemptAt: Date.now() - 1_000 });
  });
  return item!;
}

async function runTurn(t: TestConvex<typeof schema>, s: Seed, text?: string) {
  await resetPacing(t, s.organizationId);
  const item = await enqueueReady(t, s, text);
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });
  return item;
}

async function snapshot(t: TestConvex<typeof schema>, s: Seed) {
  return await t.run(async (ctx) => {
    const messages = await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", s.conversationId)).collect();
    return {
      lead: (await ctx.db.get(s.leadId))!,
      messages,
      outboundOrDrafts: messages.filter((m) => m.direction !== "inbound"),
      activities: await ctx.db.query("activities").withIndex("by_lead", (q) => q.eq("leadId", s.leadId)).collect(),
      audits: (await ctx.db.query("auditLogs").collect()).filter((a) => a.entityId === s.leadId),
      handoffs: await ctx.db.query("handoffs").collect(),
      items: await ctx.db.query("aiReplyQueue").collect(),
      runs: await ctx.db.query("agentRuns").collect(),
      attendances: await ctx.db.query("aiAttendances").collect(),
      runtime: await ctx.db.query("conversationRuntime").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).first(),
    };
  });
}

async function webhookEvents(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => {
    const scheduled = await ctx.db.system.query("_scheduled_functions").collect();
    return scheduled.filter((j) => j.name.includes("internalEnqueueEvent")).map((j) => j.args[0] as { event: string; payload: Record<string, unknown> });
  });
}

describe("turno de classificação", () => {
  test("nunca responde nem deixa rascunho, mesmo com texto e tools proibidas; só as 3 tools são oferecidas", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t); // com lead de humano + IA pausada + repasse pendente
    const llm = stubLlm([
      {
        content: "Olá! Posso ajudar com o apartamento?",
        tools: [
          { name: "replyToCustomer", args: { text: "Olá, tudo bem?" } },
          { name: "requestHandoff", args: { reason: "x", summary: "y" } },
          { name: "scheduleFollowUp", args: { title: "Voltar", dueInHours: 2 } },
          { name: "updateThisLeadInfo", args: { title: "NOVO TÍTULO", temperature: "hot", fields: { bairro: "Centro" } } },
        ],
      },
      { content: "Pronto, nada mais." },
    ]);

    const item = await runTurn(t, s);
    const snap = await snapshot(t, s);

    // Nenhuma mensagem nova, nenhum rascunho, nenhum repasse novo, nenhuma tarefa/follow-up.
    expect(snap.outboundOrDrafts).toHaveLength(0);
    expect(snap.handoffs).toHaveLength(0);
    expect(await t.run(async (ctx) => (await ctx.db.query("aiFollowUps").collect()).length)).toBe(0);
    // Lead: temperatura e campo gravados; o título (do corretor) NÃO mudou.
    expect(snap.lead.temperature).toBe("hot");
    expect(snap.lead.customFields.bairro).toBe("Centro");
    expect(snap.lead.title).toBe("Cliente WhatsApp");
    expect(snap.activities.some((a) => (a.content ?? "").includes("atualizou dados do lead"))).toBe(true);
    const audit = snap.audits.find((a) => (a.metadata as { via?: string } | undefined)?.via === "attendant_classify");
    expect(audit).toBeTruthy();
    expect(audit!.actorType).toBe("ai");
    // Webhook `lead.updated` agendado (assinante semeado).
    expect((await webhookEvents(t)).some((e) => e.event === "lead.updated" && e.payload.leadId === s.leadId)).toBe(true);
    // Só as três tools foram oferecidas, e `updateThisLeadInfo` sem `title`.
    const body = requestBody(llm, 0);
    expect((body.tools ?? []).map((x) => x.function.name).sort()).toEqual(["moveThisLead", "qualifyThisLead", "updateThisLeadInfo"]);
    const info = body.tools!.find((x) => x.function.name === "updateThisLeadInfo")!;
    expect(info.function.parameters.properties.title).toBeUndefined();
    // Segunda rodada: o modelo recebeu o erro das tools proibidas (que não executaram).
    expect(llm.mock.calls.length).toBe(2);
    expect(JSON.stringify(requestBody(llm, 1).messages)).toContain("Ferramenta indisponível");
    // Item concluído, run marcada como classificação, modelo de classificação, lock solto, atendimento registrado.
    const done = snap.items.find((i) => i._id === item._id)!;
    expect(done.status).toBe("done");
    const run = snap.runs.find((r) => r.kind === "attendant")!;
    expect(run).toMatchObject({ status: "done", classify: true });
    expect(run.toolCallNames).toEqual(["updateThisLeadInfo"]);
    expect(run.resultMessageId).toBeUndefined();
    expect(snap.runtime?.aiTurnLock).toBeUndefined();
    expect(snap.runtime?.lastClassifiedAt).toBe(run.startedAt);
    expect(snap.attendances).toHaveLength(1);
    // Não bloqueou: lead de humano + pausa + repasse pendente (já cobertos pela semente).
    expect(snap.lead.assignedTo).toBe(s.brokerId);
  });

  test("move de etapa com activity + audit + webhook; ganho/perdido recusado; texto do modelo descartado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    stubLlm([
      { content: "Vou mover!", tools: [{ name: "moveThisLead", args: { stageName: "Ganho" } }] },
      { tools: [{ name: "moveThisLead", args: { stageName: "Perdido", reason: "achou caro" } }] },
      { tools: [{ name: "moveThisLead", args: { stageName: "Qualificado" } }] },
    ]);
    await runTurn(t, s);
    const snap = await snapshot(t, s);
    expect(snap.lead.stageId).toBe(s.stageQualified);
    const move = snap.audits.find((a) => a.action === "move");
    expect(move).toBeTruthy();
    expect(snap.activities.some((a) => (a.content ?? "").includes("Qualificado"))).toBe(true);
    expect(snap.outboundOrDrafts).toHaveLength(0);
    expect((await webhookEvents(t)).some((e) => e.event === "lead.stage_changed" || e.event === "lead.moved" || e.event.startsWith("lead."))).toBe(true);
    expect(snap.lead.stageId).not.toBe(s.stageWon);
    expect(snap.lead.stageId).not.toBe(s.stageLost);
  });

  test("a etapa de ganho/perdido nem aparece na lista do prompt e o executor recusa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const llm = stubLlm([{ tools: [{ name: "moveThisLead", args: { stageName: "Ganho" } }] }, { content: "ok" }]);
    await runTurn(t, s);
    const system = requestBody(llm, 0).messages[0].content;
    expect(system).toContain("Etapas disponíveis para moveThisLead: Novo, Qualificado.");
    const snap = await snapshot(t, s);
    expect(snap.lead.stageId).toBe(s.stageNew);
    expect(JSON.stringify(requestBody(llm, 1).messages)).toContain("só o corretor decide");
  });

  test("regra determinística qualifiedStageId: BANT 3/4 move o lead; grava audit e emite lead.qualification_updated", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    stubLlm([{ tools: [{ name: "qualifyThisLead", args: { budget: true, authority: true, need: true } }] }]);
    await runTurn(t, s);
    const snap = await snapshot(t, s);
    expect(snap.lead.qualification).toMatchObject({ budget: true, authority: true, need: true, score: 3 });
    expect(snap.lead.stageId).toBe(s.stageQualified);
    expect(snap.audits.some((a) => (a.metadata as { via?: string } | undefined)?.via === "attendant_classify" && (a.description ?? "").includes("BANT"))).toBe(true);
    const events = await webhookEvents(t);
    expect(events.some((e) => e.event === "lead.qualification_updated" && e.payload.leadId === s.leadId)).toBe(true);
    expect(snap.outboundOrDrafts).toHaveLength(0);
  });

  test("nada muda quando o valor é igual: sem activity, sem audit, sem webhook", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(s.leadId, { temperature: "hot", customFields: { bairro: "Centro" }, qualification: { budget: true, score: 1 } });
    });
    const before = await snapshot(t, s);
    stubLlm([
      {
        tools: [
          { name: "updateThisLeadInfo", args: { temperature: "hot", fields: { bairro: "Centro" } } },
          { name: "qualifyThisLead", args: { budget: true } },
        ],
      },
    ]);
    await runTurn(t, s);
    const after = await snapshot(t, s);
    expect(after.activities).toHaveLength(before.activities.length);
    expect(after.audits).toHaveLength(before.audits.length);
    expect((await webhookEvents(t)).filter((e) => e.event.startsWith("lead."))).toHaveLength(0);
    expect(after.items.some((i) => i.status === "done")).toBe(true);
  });

  test("allowMoveStages:false: moveThisLead não é oferecida e o executor também recusa", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { allowMoveStages: false });
    const llm = stubLlm([{ tools: [{ name: "moveThisLead", args: { stageName: "Qualificado" } }] }, { content: "ok" }]);
    await runTurn(t, s);
    expect((requestBody(llm, 0).tools ?? []).map((x) => x.function.name)).not.toContain("moveThisLead");
    expect((await snapshot(t, s)).lead.stageId).toBe(s.stageNew);
  });
});

describe("execução da tool (defesa no servidor)", () => {
  async function claimed(t: TestConvex<typeof schema>, s: Seed) {
    await resetPacing(t, s.organizationId);
    const item = await enqueueReady(t, s);
    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "run-1" });
    return { item, claim };
  }
  const exec = (s: Seed, name: string, args: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    name, argsJson: JSON.stringify(args), organizationId: s.organizationId, agentMemberId: s.agentId,
    conversationId: s.conversationId, leadId: s.leadId, classifyOnly: true, runId: "run-1", ...extra,
  });

  test("nome fora da allowlist nunca executa (replyToCustomer, requestHandoff, scheduleFollowUp, updateThisContact)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { claim } = await claimed(t, s);
    expect(claim.kind).toBe("run");
    for (const name of ["replyToCustomer", "requestHandoff", "scheduleFollowUp", "resolveFollowUp", "updateThisContact", "flagAutomatedSender"]) {
      const out = await t.mutation(internal.attendant.internalExecuteAttendantTool, exec(s, name, { text: "oi", reason: "x", summary: "y", title: "t", firstName: "Z" }));
      expect(out).toMatchObject({ error: expect.stringContaining("indisponível") });
    }
    const snap = await snapshot(t, s);
    expect(snap.outboundOrDrafts).toHaveLength(0);
    expect(snap.handoffs).toHaveLength(0);
  });

  test("sem o lock da run ou com runId errado: aborta sem escrever", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await claimed(t, s);
    const wrong = await t.mutation(internal.attendant.internalExecuteAttendantTool, exec(s, "updateThisLeadInfo", { temperature: "hot" }, { runId: "outra" }));
    expect(wrong).toMatchObject({ abort: "lock_perdido" });
    const noRun = await t.mutation(internal.attendant.internalExecuteAttendantTool, exec(s, "updateThisLeadInfo", { temperature: "hot" }, { runId: undefined }));
    expect(noRun).toMatchObject({ abort: "lock_perdido" });
    expect((await snapshot(t, s)).lead.temperature).toBe("cold");
  });

  test("fechamento com o lock tomado por outra run: o item sai de processing (skipped lock_perdido) e o lock alheio fica intacto", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { item, claim } = await claimed(t, s);
    expect(claim.kind).toBe("run");
    if (claim.kind !== "run") return;
    // O lease venceu e outra run (de outro item) tomou o lock da conversa.
    await t.run(async (ctx) => {
      const rt = await ctx.db
        .query("conversationRuntime")
        .withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId))
        .first();
      await ctx.db.patch(rt!._id, { aiTurnLock: { runId: "outra-run", leaseUntil: Date.now() + 60_000 } });
    });
    const out = await t.mutation(internal.attendant.internalFinishClassifyTurn, {
      queueItemId: item._id,
      conversationId: s.conversationId,
      agentMemberId: s.agentId,
      runId: "run-1",
      agentRunId: claim.context.agentRunId,
      runStartedAt: claim.context.runStartedAt,
    });
    expect(out).toEqual({ finished: false, reason: "lock_perdido" });
    const after = await t.run(async (ctx) => ({
      item: await ctx.db.get(item._id),
      rt: await ctx.db
        .query("conversationRuntime")
        .withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId))
        .first(),
    }));
    expect(after.item).toMatchObject({ status: "skipped", error: "lock_perdido" });
    expect(after.rt?.aiTurnLock?.runId).toBe("outra-run");
    expect(after.rt?.lastClassifiedAt).toBeUndefined();
  });

  test("IA desligada, contato fora do comercial, opt-out, modo leitura e modo trocado no meio da run abortam", async () => {
    const cases: [string, (t: TestConvex<typeof schema>, s: Seed) => Promise<void>, string][] = [
      ["IA desligada", async (t, s) => { await t.run(async (ctx) => { const o = (await ctx.db.get(s.organizationId))!; await ctx.db.patch(o._id, { settings: { ...o.settings, aiConfig: { ...o.settings.aiConfig!, enabled: false } } }); }); }, "ia_desativada"],
      ["fora do comercial", async (t, s) => { await t.run(async (ctx) => { await ctx.db.patch(s.contactId, { relation: "personal" }); await ctx.db.patch(s.conversationId, { contactRelation: "personal" }); }); }, "contato_nao_cliente"],
      ["opt-out", async (t, s) => { await t.run(async (ctx) => { await ctx.db.patch(s.contactId, { aiOptOut: true }); }); }, "opt_out"],
      ["modo leitura", async (t, s) => { await t.run(async (ctx) => { await ctx.db.patch(s.organizationId, { billing: { plan: "profissional", status: "read_only", updatedAt: 1 } }); }); }, "plano_inativo"],
      ["modo trocado", async (t, s) => { await t.run(async (ctx) => { const a = (await ctx.db.get(s.agentId))!; await ctx.db.patch(a._id, { agentProfile: { ...a.agentProfile!, mode: "suggest" } }); }); }, "modo_alterado"],
    ];
    for (const [label, mutate, abort] of cases) {
      const t = convexTest(schema, modules);
      const s = await seed(t);
      await claimed(t, s);
      await mutate(t, s);
      const out = await t.mutation(internal.attendant.internalExecuteAttendantTool, exec(s, "updateThisLeadInfo", { temperature: "hot" }));
      expect(out, label).toMatchObject({ abort });
      expect((await snapshot(t, s)).lead.temperature, label).toBe("cold");
    }
  });
});

describe("portões", () => {
  test("enqueue: IA desligada e contato fora do comercial não deixam fila; opt-out deixa item skipped", async () => {
    for (const [label, opts, expected] of [
      ["ia off", { org: { enabled: false } }, null],
      ["fora do comercial", { relation: "personal" as const }, null],
      ["opt-out", { optOut: true }, "opt_out"],
    ] as const) {
      const t = convexTest(schema, modules);
      const s = await seed(t, opts);
      const messageId = await insertInbound(t, s, "Oi");
      await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
      const items = (await snapshot(t, s)).items;
      if (expected === null) expect(items, label).toHaveLength(0);
      else expect(items[0], label).toMatchObject({ status: "skipped", error: expected });
    }
  });

  test("palavra-chave de repasse não abre repasse e a heurística anti-robô não age", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { humanHolds: false });
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(s.agentId))!;
      await ctx.db.patch(a._id, { agentProfile: { ...a.agentProfile!, handoffKeywords: ["quero falar com um humano"] } });
    });
    const m1 = await insertInbound(t, s, "quero falar com um humano");
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: m1 });
    // rajada de mensagens idênticas/automáticas: nenhuma suspeita de robô
    for (const text of ["Atendimento encerrado. Protocolo 12345", "Atendimento encerrado. Protocolo 12345", "Atendimento encerrado. Protocolo 12345"]) {
      const id = await insertInbound(t, s, text);
      await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: id });
    }
    const snap = await snapshot(t, s);
    expect(snap.handoffs).toHaveLength(0);
    const conversation = await t.run(async (ctx) => ctx.db.get(s.conversationId));
    expect(conversation!.botSuspicion).toBeUndefined();
    // um único item pendente (coalescing), com o debounce mínimo de 60 s
    const pending = snap.items.filter((i) => i.status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].nextAttemptAt - pending[0].createdAt).toBeGreaterThanOrEqual(60_000 - 5);
  });

  test("o coalescing nunca empurra além de createdAt + 10 min", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { humanHolds: false });
    const m1 = await insertInbound(t, s, "Oi");
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: m1 });
    const item = (await snapshot(t, s)).items[0];
    vi.setSystemTime(item.createdAt + 9 * 60_000 + 30_000);
    const m2 = await insertInbound(t, s, "Mais uma");
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: m2 });
    const after = (await t.run(async (ctx) => ctx.db.get(item._id)))!;
    expect(after.nextAttemptAt).toBe(item.createdAt + 10 * 60_000);
  });

  test("modo leitura, orçamento mensal e teto em block: item skipped, sem run e SEM repasse ai_budget", async () => {
    const month = monthKeyUtc(Date.now());
    const cases: [string, SeedOpts, string][] = [
      ["modo leitura", { billing: { plan: "profissional", status: "read_only", updatedAt: 1 } }, "plano_inativo"],
      ["teto em block", { org: { spendCap: { mode: "block", monthlyBrl: 55, usdBrlRate: 5.5 } } }, "teto_de_gastos"],
      ["orçamento mensal", { org: { monthlyConversationBudget: 1 } }, "budget_mensal"],
    ];
    for (const [label, opts, reason] of cases) {
      const t = convexTest(schema, modules);
      const s = await seed(t, opts);
      await t.run(async (ctx) => {
        await ctx.db.insert("aiUsageMonthly", {
          organizationId: s.organizationId, month, costUsdMicros: 10_000_000, runs: 0, conversations: 5, byKind: {}, updatedAt: 1,
        });
      });
      await resetPacing(t, s.organizationId);
      const item = await enqueueReady(t, s);
      const claim = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "r1" });
      expect(claim, label).toEqual({ kind: "skip", reason });
      const snap = await snapshot(t, s);
      expect(snap.handoffs, label).toHaveLength(0);
      expect(snap.runs, label).toHaveLength(0);
      expect(snap.items.find((i) => i._id === item._id)).toMatchObject({ status: "skipped", error: reason });
    }
  });

  test("controle: o MESMO orçamento mensal estourado em autopilot abre o repasse ai_budget (comportamento de hoje)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { mode: "autopilot", humanHolds: false, org: { monthlyConversationBudget: 1 } });
    await t.run(async (ctx) => {
      await ctx.db.insert("aiUsageMonthly", { organizationId: s.organizationId, month: monthKeyUtc(Date.now()), costUsdMicros: 0, runs: 0, conversations: 5, byKind: {}, updatedAt: 1 });
    });
    await resetPacing(t, s.organizationId);
    const item = await enqueueReady(t, s);
    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "r1" });
    expect(claim).toEqual({ kind: "skip", reason: "budget_mensal" });
    expect((await snapshot(t, s)).handoffs.some((h) => h.origin === "ai_budget")).toBe(true);
  });
});

describe("falha e re-run", () => {
  test("falha final do LLM não abre repasse ai_failure; sem suppress (controle) abre", async () => {
    for (const suppress of [true, false]) {
      const t = convexTest(schema, modules);
      const s = await seed(t, { humanHolds: false });
      const item = await enqueueReady(t, s);
      await t.run(async (ctx) => {
        await ctx.db.patch(item._id, { attempts: 3, status: "processing" });
      });
      await t.mutation(internal.attendant.internalRecordQueueFailure, {
        queueItemId: item._id, conversationId: s.conversationId, runId: "r1", error: "boom",
        ...(suppress ? { suppressHandoff: true } : {}),
      });
      const snap = await snapshot(t, s);
      expect(snap.items.find((i) => i._id === item._id)!.status).toBe("failed");
      expect(snap.handoffs.some((h) => h.origin === "ai_failure")).toBe(!suppress);
    }
  });

  test("sem inbound novo não reclassifica (sem_novidade, sem run); um inbound novo sim", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const llm = stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "warm" } }] }, { content: "ok" }]);
    await runTurn(t, s);
    const callsAfterFirst = llm.mock.calls.length;
    expect((await snapshot(t, s)).runs).toHaveLength(1);

    // Mesmo inbound re-enfileirado (re-run / duplicata): nada a classificar.
    await resetPacing(t, s.organizationId);
    const again = await t.run(async (ctx) => {
      const now = Date.now();
      const trig = (await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", s.conversationId)).collect())[0]._id;
      const id = await ctx.db.insert("aiReplyQueue", {
        organizationId: s.organizationId, conversationId: s.conversationId, agentMemberId: s.agentId, triggerMessageId: trig,
        status: "pending", attempts: 0, nextAttemptAt: now - 1, createdAt: now, updatedAt: now,
      });
      return id;
    });
    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: again, runId: "r2" });
    expect(claim).toEqual({ kind: "skip", reason: "sem_novidade" });
    expect(llm.mock.calls.length).toBe(callsAfterFirst);
    expect((await snapshot(t, s)).runs).toHaveLength(1);

    // Inbound novo depois do snapshot: classifica de novo.
    vi.setSystemTime(Date.now() + 120_000);
    await runTurn(t, s, "Prefiro o bairro Centro");
    expect((await snapshot(t, s)).runs).toHaveLength(2);
  });

  test("o atendimento entra no livro uma vez por contato no mês", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "warm" } }] }, { content: "ok" }]);
    await runTurn(t, s);
    vi.setSystemTime(Date.now() + 120_000);
    stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "hot" } }] }, { content: "ok" }]);
    await runTurn(t, s, "Fechado, quero visitar");
    const snap = await snapshot(t, s);
    expect(snap.runs.filter((r) => r.classify)).toHaveLength(2);
    expect(snap.attendances).toHaveLength(1);
    expect(snap.attendances[0].contactKey).toBe(String(s.contactId));
  });
});

describe("itens de origem humana e commits", () => {
  test("coach em perfil classify vira RASCUNHO (forceSuggest), nunca envio nem classificação", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { humanHolds: false });
    await resetPacing(t, s.organizationId);
    const trigger = await insertInbound(t, s, "Oi");
    const itemId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("aiReplyQueue", {
        organizationId: s.organizationId, conversationId: s.conversationId, agentMemberId: s.agentId, triggerMessageId: trigger, status: "pending",
        origin: "coach", instruction: "Seja breve", instructedBy: s.brokerId, attempts: 0, nextAttemptAt: now - 1, createdAt: now, updatedAt: now,
      });
    });
    const claim = (await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: itemId, runId: "r1" })) as {
      kind: string; context: { forceSuggest: boolean; classifyOnly?: boolean; mode: string };
    };
    expect(claim.kind).toBe("run");
    expect(claim.context.forceSuggest).toBe(true);
    expect(claim.context.classifyOnly).toBeUndefined();
    // O commit de sugestão aceita o item de origem humana.
    const commit = await t.mutation(internal.attendant.internalCommitAiSuggestion, {
      queueItemId: itemId, conversationId: s.conversationId, agentMemberId: s.agentId, runId: "r1",
      agentRunId: (claim.context as unknown as { agentRunId: Id<"agentRuns"> }).agentRunId,
      text: "Rascunho pedido pelo corretor", proposedActions: [], needsDisclosure: false, disclosure: "", humanInstructed: true,
    });
    expect(commit.committed).toBe(true);
  });

  test("os dois commits recusam em perfil classify (a de rascunho só para item de inbound)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { humanHolds: false });
    await resetPacing(t, s.organizationId);
    const item = await enqueueReady(t, s);
    const claim = (await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "r1" })) as {
      kind: string; context: { agentRunId: Id<"agentRuns">; classifyOnly: boolean; model: string };
    };
    expect(claim.context.classifyOnly).toBe(true);
    const base = {
      queueItemId: item._id, conversationId: s.conversationId, agentMemberId: s.agentId, runId: "r1",
      agentRunId: claim.context.agentRunId, text: "Olá!", needsDisclosure: false, disclosure: "",
    };
    const reply = await t.mutation(internal.attendant.internalCommitAiReply, {
      ...base, runStartedAt: Date.now(), allowPendingHandoff: false,
    });
    expect(reply).toEqual({ committed: false, reason: "modo_so_classificar" });
    const suggestion = await t.mutation(internal.attendant.internalCommitAiSuggestion, { ...base, proposedActions: [] });
    expect(suggestion).toEqual({ committed: false, reason: "modo_so_classificar" });
    expect((await snapshot(t, s)).outboundOrDrafts).toHaveLength(0);
  });

  test("o claim usa o modelo de classificação, não o modelo de conversa do perfil", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { humanHolds: false });
    await t.run(async (ctx) => {
      const a = (await ctx.db.get(s.agentId))!;
      await ctx.db.patch(a._id, { agentProfile: { ...a.agentProfile!, model: "kimi-k2.7-code" } });
    });
    await resetPacing(t, s.organizationId);
    const item = await enqueueReady(t, s);
    const claim = (await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "r1" })) as {
      context: { model: string };
    };
    expect(claim.context.model).not.toBe("kimi-k2.7-code");
    const run = (await snapshot(t, s)).runs[0];
    expect(run.model).toBe(claim.context.model);
  });
});

describe("elegibilidade classifyOnly, follow-up e estado no inbox", () => {
  test("classifyOnly ignora pausa, repasse, lead de humano, horário, tetos, janela 24h; mantém opt-out e suspeita de robô", () => {
    const now = Date.UTC(2026, 11, 7, 12, 0, 0);
    const base = {
      org: { settings: { aiConfig: { enabled: true, lgpdAck: { acceptedAt: 1 } } } } as never,
      agent: { _id: "ai1", type: "ai", status: "active", agentProfile: { kind: "attendant", mode: "classify", schedule: { startHour: 1, endHour: 2, timezone: "UTC" } } } as never,
      conversation: { kind: "direct", channel: "whatsapp", aiPausedUntil: now + 1e9, lastInboundAt: now - 3 * 86_400_000 } as never,
      lead: { assignedTo: "human1", handoffState: { status: "requested" } } as never,
      contact: null,
      channelProvider: "meta" as const,
      aiReplyCountConversation: 999,
      aiReplyCountLastHour: 999,
      now,
    };
    // Sem a flag, o primeiro bloqueio de hoje (pausa) continua valendo, byte a byte.
    expect(evaluateEligibility(base)).toEqual({ ok: false, reason: "ia_pausada" });
    expect(evaluateEligibility({ ...base, classifyOnly: true })).toEqual({ ok: true });
    expect(evaluateEligibility({ ...base, classifyOnly: true, contact: { aiOptOut: true } as never })).toEqual({ ok: false, reason: "opt_out" });
    expect(
      evaluateEligibility({ ...base, classifyOnly: true, conversation: { ...(base.conversation as object), botSuspicion: { detectedAt: 1 } } as never })
    ).toEqual({ ok: false, reason: "suspeita_de_bot" });
    expect(evaluateEligibility({ ...base, classifyOnly: true, conversation: { kind: "group" } as never })).toEqual({ ok: false, reason: "conversa_de_grupo" });
  });

  test("resolveFollowUpSettings em perfil classify resolve off; demais modos inalterados", () => {
    expect(resolveFollowUpSettings({ mode: "classify", followUps: { mode: "send" } }, "meta").mode).toBe("off");
    expect(resolveFollowUpSettings({ mode: "autopilot", followUps: { mode: "send" } }, "meta").mode).toBe("send");
    expect(resolveFollowUpSettings({ mode: "suggest" }, "meta").mode).toBe("draft");
  });

  test("adoptTask recusa em perfil classify (a IA não executa follow-up)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { humanHolds: false });
    const taskId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("tasks", {
        organizationId: s.organizationId, title: "Ligar", type: "task", status: "pending", priority: "medium",
        dueDate: now + 86_400_000, leadId: s.leadId, assignedTo: s.agentId, assigneeIds: [s.agentId], createdBy: s.brokerId,
        searchText: "ligar", createdAt: now, updatedAt: now,
      });
    });
    const res = await t.mutation(internal.attendantFollowUp.internalAdoptTask, { taskId });
    expect(res).toMatchObject({ ok: false, reason: expect.stringContaining("Só classificar") });
  });

  test("conversationAiMode: classify ignora pausa/lead de humano/repasse; opt-out e suspeita derrubam; suggest e autopilot inalterados", () => {
    const agent = (mode: "classify" | "suggest" | "autopilot") =>
      ({ _id: "ai1", status: "active", agentProfile: { kind: "attendant", mode } }) as never;
    const org = { settings: { aiConfig: { enabled: true, lgpdAck: { acceptedAt: 1 } } } };
    const conv = { kind: "direct", channel: "whatsapp", aiPausedUntil: Number.MAX_SAFE_INTEGER } as never;
    const lead = { boardId: "b1", assignedTo: "human1", handoffState: { status: "requested" } } as never;
    const mk = (mode: "classify" | "suggest" | "autopilot", over: Record<string, unknown> = {}) =>
      conversationAiMode({ org, aiMembers: [agent(mode)], conversation: conv, lead, contact: null, ...over } as never);
    expect(mk("classify")).toBe("classify");
    expect(mk("suggest")).toBe("off");
    expect(mk("autopilot")).toBe("off");
    const free = { conversation: { kind: "direct", channel: "whatsapp" }, lead: { boardId: "b1" } };
    expect(mk("suggest", free)).toBe("suggest");
    expect(mk("autopilot", free)).toBe("auto");
    expect(mk("classify", { ...free, contact: { aiOptOut: true } })).toBe("off");
    expect(mk("classify", { ...free, conversation: { kind: "direct", channel: "whatsapp", botSuspicion: { detectedAt: 1 } } })).toBe("off");
    expect(mk("classify", { ...free, org: { settings: { aiConfig: { enabled: false } } } })).toBe("off");
  });

  test("getConversationAiState devolve mode:'classify' para o cabeçalho", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const userId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("users", { email: "admin@test.hnbcrm.com" });
      await ctx.db.insert("teamMembers", { organizationId: s.organizationId, userId: id, name: "Admin", role: "admin", type: "human", status: "active", createdAt: 1, updatedAt: 1 });
      return id;
    });
    stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "warm" } }] }, { content: "ok" }]);
    await runTurn(t, s);
    const state = await t.withIdentity({ subject: `${userId}|s1` }).query(api.attendant.getConversationAiState, { conversationId: s.conversationId });
    expect(state).toMatchObject({ status: "done", mode: "classify" });
  });
});

// ── Fala da equipe também arma o turno (porta `lib/teamMessageClassify.ts`) ────────────────────────

/** Vincula o corretor semeado a um usuário e devolve o cliente autenticado como ele. */
async function brokerClient(t: TestConvex<typeof schema>, s: Seed) {
  const userId = await t.run(async (ctx) => {
    const existing = (await ctx.db.get(s.brokerId))!.userId;
    if (existing) return existing;
    const id = await ctx.db.insert("users", { email: "corretor@test.hnbcrm.com" });
    await ctx.db.patch(s.brokerId, { userId: id });
    return id;
  });
  return t.withIdentity({ subject: `${userId}|s1` });
}

/** Corretor responde pelo app. Devolve o id da mensagem; NÃO drena o agendador. */
async function teamSend(t: TestConvex<typeof schema>, s: Seed, content = "Fechado, visita sábado às 10h") {
  const client = await brokerClient(t, s);
  return await client.mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content });
}

/** Corretor responde pelo aparelho (`fromMe` do bridge). */
async function deviceSend(t: TestConvex<typeof schema>, s: Seed, content = "Fechado, visita sábado", metadata?: Record<string, unknown>) {
  return await t.mutation(internal.conversations.internalReceiveDeviceMessage, {
    organizationId: s.organizationId, leadId: s.leadId, content, externalId: `ext-${Math.random()}`, ...(metadata ? { metadata } : {}),
  });
}

async function scheduledJobs(t: TestConvex<typeof schema>, needle: string) {
  return await t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((j) => j.state.kind === "pending" && j.name.includes(needle))
  );
}

async function cancelPendingJobs(t: TestConvex<typeof schema>) {
  await t.run(async (ctx) => {
    for (const j of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (j.state.kind === "pending") await ctx.scheduler.cancel(j._id);
    }
  });
  await t.finishInProgressScheduledFunctions();
}

/** Roda o que a porta agendou (o enqueue da equipe) sem drenar debounce nem despacho. */
async function runTeamEnqueue(t: TestConvex<typeof schema>, messageId: Id<"messages">) {
  await t.mutation(internal.attendant.internalEnqueueFromTeamMessage, { messageId });
}

async function makeReady(t: TestConvex<typeof schema>) {
  const item = await t.run(async (ctx) => (await ctx.db.query("aiReplyQueue").collect()).filter((i) => i.status === "pending").pop());
  expect(item).toBeTruthy();
  await t.run(async (ctx) => {
    await ctx.db.patch(item!._id, { nextAttemptAt: Date.now() - 1_000 });
  });
  return item!;
}

describe("fala da equipe arma o turno (modo classify)", () => {
  test("saída humana pelo app: a porta agenda, o enqueue cria item com debounce >= 60 s e o turno classifica", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const messageId = await teamSend(t, s);
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(1);
    await runTeamEnqueue(t, messageId);

    const snap = await snapshot(t, s);
    const pending = snap.items.filter((i) => i.status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].triggerMessageId).toBe(messageId);
    expect(pending[0].nextAttemptAt - pending[0].createdAt).toBeGreaterThanOrEqual(60_000 - 5);
    expect(snap.runtime?.lastTeamMessageAt).toBeDefined();
    expect(snap.runtime?.lastTeamMessageId).toBe(messageId);

    stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "hot" } }] }, { content: "ok" }]);
    await resetPacing(t, s.organizationId);
    const item = await makeReady(t);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });
    const after = await snapshot(t, s);
    expect(after.lead.temperature).toBe("hot");
    expect(after.runs.filter((r) => r.classify)).toHaveLength(1);
    // Só a mensagem humana existe: a IA não escreveu nada.
    expect(after.messages.filter((m) => m.direction === "outbound")).toHaveLength(1);
    await cancelPendingJobs(t);
  });

  test("saída fromMe do aparelho (internalReceiveDeviceMessage) arma o turno e classifica", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const messageId = (await deviceSend(t, s))!;
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(1);
    await runTeamEnqueue(t, messageId);
    const pending = (await snapshot(t, s)).items.filter((i) => i.status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0].nextAttemptAt - pending[0].createdAt).toBeGreaterThanOrEqual(60_000 - 5);

    stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "warm" } }] }, { content: "ok" }]);
    await resetPacing(t, s.organizationId);
    const item = await makeReady(t);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });
    expect((await snapshot(t, s)).lead.temperature).toBe("warm");
    await cancelPendingJobs(t);
  });

  test("saída pela REST/MCP (internalSendMessage com membro humano) também arma o turno", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const rest = await t.mutation(internal.conversations.internalSendMessage, {
      conversationId: s.conversationId, content: "Oi, é o corretor", teamMemberId: s.brokerId,
    });
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(1);
    await runTeamEnqueue(t, rest);
    expect((await snapshot(t, s)).items.filter((i) => i.status === "pending")).toHaveLength(1);
    await cancelPendingJobs(t);
  });

  test("mensagem agendada por humano: agendar NÃO arma; a entrega (deliver) arma", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const client = await brokerClient(t, s);
    const scheduledMessageId = await client.mutation(api.scheduledMessages.schedule, {
      conversationId: s.conversationId, content: "Lembrete da visita", scheduledAt: Date.now() + 3_600_000,
    });
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(0);
    vi.setSystemTime(Date.now() + 3_700_000);
    await t.mutation(internal.scheduledMessages.deliver, { scheduledMessageId });
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(1);
    await cancelPendingJobs(t);
  });

  test("NÃO armam: nota interna, saída de IA, campanha/boas-vindas, histórico importado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const client = await brokerClient(t, s);
    await client.mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "lembrar de ligar", isInternal: true });
    const aiMsg = await t.mutation(internal.conversations.internalSendMessage, {
      conversationId: s.conversationId, content: "Resposta da IA", teamMemberId: s.agentId,
    });
    const imported = (await deviceSend(t, s, "mensagem antiga", { importedFromHistory: true }))!;
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(0);

    // Defesa em profundidade: mesmo agendado por engano, o enqueue recusa (IA, histórico, campanha, boas-vindas, auto-envio).
    const seeded = await t.run(async (ctx) => {
      const mk = (metadata: Record<string, unknown>) =>
        ctx.db.insert("messages", {
          organizationId: s.organizationId, conversationId: s.conversationId, leadId: s.leadId, direction: "outbound",
          senderType: "human", content: "x", contentType: "text", isInternal: false, metadata, createdAt: Date.now(),
        });
      return [await mk({ campaign: { id: "c" } }), await mk({ inboundWelcome: { id: "l" } }), await mk({ via: "telegram_auto" })];
    });
    for (const id of [aiMsg, imported, ...seeded]) await runTeamEnqueue(t, id);
    const snap = await snapshot(t, s);
    expect(snap.items).toHaveLength(0);
    expect(snap.runtime?.lastTeamMessageAt).toBeUndefined();
    await cancelPendingJobs(t);
  });

  test("conversa de grupo não arma (porta e enqueue)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { scheduled, messageId } = await t.run(async (ctx) => {
      const now = Date.now();
      const groupId = await ctx.db.insert("conversations", {
        organizationId: s.organizationId, channel: "whatsapp", channelConfigId: s.configId, status: "active", kind: "group",
        lastInboundAt: now, messageCount: 0, createdAt: now, updatedAt: now,
      });
      const messageId = await ctx.db.insert("messages", {
        organizationId: s.organizationId, conversationId: groupId, direction: "outbound", senderType: "human",
        content: "oi grupo", contentType: "text", isInternal: false, createdAt: now,
      });
      const scheduled = await maybeScheduleClassifyOnTeamMessage(ctx, { conversation: (await ctx.db.get(groupId))!, messageId });
      return { scheduled, messageId };
    });
    expect(scheduled).toBe(false);
    await runTeamEnqueue(t, messageId);
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(0);
    expect((await snapshot(t, s)).items).toHaveLength(0);
  });

  test("conversa SEM mensagem do cliente não arma: nem job, nem item, nem run, nem linha no livro", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { lastInboundAt: undefined });
    });
    const messageId = await teamSend(t, s, "Olá, aqui é o corretor");
    const device = (await deviceSend(t, s))!;
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(0);
    // Mesmo chamado direto, o enqueue recusa.
    await runTeamEnqueue(t, messageId);
    await runTeamEnqueue(t, device);
    // E o claim também (item forjado): sem_novidade, sem run, sem atendimento.
    const itemId = await t.run(async (ctx) => {
      const now = Date.now();
      return await ctx.db.insert("aiReplyQueue", {
        organizationId: s.organizationId, conversationId: s.conversationId, agentMemberId: s.agentId, triggerMessageId: messageId,
        status: "pending", attempts: 0, nextAttemptAt: now - 1, createdAt: now, updatedAt: now,
      });
    });
    await resetPacing(t, s.organizationId);
    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: itemId, runId: "r1" });
    expect(claim).toEqual({ kind: "skip", reason: "sem_novidade" });
    const snap = await snapshot(t, s);
    expect(snap.items.filter((i) => i._id !== itemId)).toHaveLength(0);
    expect(snap.runs).toHaveLength(0);
    expect(snap.attendances).toHaveLength(0);
    await cancelPendingJobs(t);
  });

  test("rajada cliente/equipe/cliente/equipe dentro do debounce = UM item e UM turno", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const m1 = await insertInbound(t, s, "Oi, vi o apartamento");
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: m1 });
    vi.setSystemTime(Date.now() + 5_000);
    await runTeamEnqueue(t, await teamSend(t, s, "Olá! Posso te mostrar hoje"));
    vi.setSystemTime(Date.now() + 5_000);
    const m3 = await insertInbound(t, s, "Pode ser às 15h");
    await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId: m3 });
    vi.setSystemTime(Date.now() + 5_000);
    await runTeamEnqueue(t, await teamSend(t, s, "Combinado, 15h"));

    const snap = await snapshot(t, s);
    expect(snap.items).toHaveLength(1);
    expect(snap.items[0].status).toBe("pending");

    const llm = stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "hot" } }] }, { content: "ok" }]);
    await resetPacing(t, s.organizationId);
    const item = await makeReady(t);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });
    const after = await snapshot(t, s);
    expect(after.runs.filter((r) => r.classify)).toHaveLength(1);
    expect(after.items.filter((i) => i.status === "done")).toHaveLength(1);
    expect(llm.mock.calls.length).toBeGreaterThanOrEqual(1);
    await cancelPendingJobs(t);
  });

  test("sem novidade: nota interna e saída de IA não reclassificam; fala NOVA só da equipe reclassifica; uma linha no livro", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "warm" } }] }, { content: "ok" }]);
    await runTurn(t, s);
    expect((await snapshot(t, s)).runs).toHaveLength(1);

    // Passado o snapshot: só nota interna e saída de IA (movem `lastMessageAt`, não a novidade).
    vi.setSystemTime(Date.now() + 120_000);
    const client = await brokerClient(t, s);
    await client.mutation(api.conversations.sendMessage, { conversationId: s.conversationId, content: "nota", isInternal: true });
    await t.mutation(internal.conversations.internalSendMessage, { conversationId: s.conversationId, content: "IA", teamMemberId: s.agentId });
    const stale = await t.run(async (ctx) => {
      const now = Date.now();
      const trig = (await ctx.db.query("messages").withIndex("by_conversation_and_created", (q) => q.eq("conversationId", s.conversationId)).collect())[0]._id;
      return await ctx.db.insert("aiReplyQueue", {
        organizationId: s.organizationId, conversationId: s.conversationId, agentMemberId: s.agentId, triggerMessageId: trig,
        status: "pending", attempts: 0, nextAttemptAt: now - 1, createdAt: now, updatedAt: now,
      });
    });
    await resetPacing(t, s.organizationId);
    expect(await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: stale, runId: "r2" })).toEqual({ kind: "skip", reason: "sem_novidade" });

    // Fala nova SÓ da equipe: reclassifica.
    vi.setSystemTime(Date.now() + 120_000);
    const llm = stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "hot" } }] }, { content: "ok" }]);
    await runTeamEnqueue(t, await teamSend(t, s, "Fechado, visita sábado"));
    const item = await makeReady(t);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });
    const after = await snapshot(t, s);
    expect(after.runs).toHaveLength(2);
    expect(after.lead.temperature).toBe("hot");
    expect(llm.mock.calls.length).toBeGreaterThanOrEqual(1);
    // Medição: cliente e equipe, vários turnos no mês = uma linha no livro.
    expect(after.attendances).toHaveLength(1);
    await cancelPendingJobs(t);
  });

  test("fala da equipe DURANTE a run não se perde: carimbo + pós-turno re-enfileira", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await resetPacing(t, s.organizationId);
    const item = await enqueueReady(t, s);
    const claim = (await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "run-1" })) as {
      kind: string; context: { agentRunId: Id<"agentRuns">; runStartedAt: number };
    };
    expect(claim.kind).toBe("run");
    // Durante a run (item processing): a equipe fala. Nada de item novo; o carimbo fica.
    vi.setSystemTime(Date.now() + 5_000);
    const messageId = await teamSend(t, s, "Passei o endereço por telefone");
    await runTeamEnqueue(t, messageId);
    let snap = await snapshot(t, s);
    expect(snap.items.filter((i) => i.status === "pending")).toHaveLength(0);
    expect(snap.runtime?.lastTeamMessageId).toBe(messageId);
    // A run fecha (snapshot = início da run) e o pós-turno relê o carimbo.
    const fin = await t.mutation(internal.attendant.internalFinishClassifyTurn, {
      queueItemId: item._id, conversationId: s.conversationId, agentMemberId: s.agentId, runId: "run-1",
      agentRunId: claim.context.agentRunId, runStartedAt: claim.context.runStartedAt,
    });
    expect(fin).toEqual({ finished: true });
    await cancelPendingJobs(t);
    await t.mutation(internal.attendant.internalCheckMissedInbound, {
      conversationId: s.conversationId, sinceTs: claim.context.runStartedAt, classify: true,
    });
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(1);
    await cancelPendingJobs(t);
    await runTeamEnqueue(t, messageId);
    snap = await snapshot(t, s);
    expect(snap.items.filter((i) => i.status === "pending")).toHaveLength(1);
    // Sem `classify`, o pós-turno não relê o carimbo (comportamento de suggest/autopilot intacto).
    await t.mutation(internal.attendant.internalCheckMissedInbound, { conversationId: s.conversationId, sinceTs: claim.context.runStartedAt });
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(0);
    await cancelPendingJobs(t);
  });

  test.each(["suggest", "autopilot"] as const)("perfil %s: fala da equipe (app e aparelho) não enfileira, não agenda função e não escreve no runtime", async (mode) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { mode, humanHolds: false });
    await deviceSend(t, s);
    // O aparelho não escreve NADA no runtime (o envio pelo app grava só o cursor de pacing do dispatch, de sempre).
    expect((await snapshot(t, s)).runtime).toBeNull();
    await teamSend(t, s);
    const jobs = await t.run(async (ctx) => (await ctx.db.system.query("_scheduled_functions").collect()).map((j) => j.name));
    expect(jobs.filter((n) => n.includes("attendant:"))).toHaveLength(0);
    const snap = await snapshot(t, s);
    expect(snap.items).toHaveLength(0);
    expect(snap.runtime?.lastTeamMessageAt).toBeUndefined();
    expect(snap.runtime?.lastTeamMessageId).toBeUndefined();
    await cancelPendingJobs(t);
  });

  test("org sem IA: fala da equipe não agenda nada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { org: { enabled: false } });
    await deviceSend(t, s);
    expect((await snapshot(t, s)).runtime).toBeNull();
    await teamSend(t, s);
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(0);
    const snap = await snapshot(t, s);
    expect(snap.items).toHaveLength(0);
    expect(snap.runtime?.lastTeamMessageAt).toBeUndefined();
    await cancelPendingJobs(t);
  });

  test("portões: contato fora do comercial e opt-out não geram item; modo leitura enfileira e o claim pula (mesma função do inbound)", async () => {
    const readOnly = convexTest(schema, modules);
    const ro = await seed(readOnly, { billing: { plan: "profissional", status: "read_only", updatedAt: 1 } });
    await runTeamEnqueue(readOnly, (await deviceSend(readOnly, ro))!);
    await resetPacing(readOnly, ro.organizationId);
    const roItem = await makeReady(readOnly);
    expect(await readOnly.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: roItem._id, runId: "r1" })).toEqual({ kind: "skip", reason: "plano_inativo" });
    expect((await snapshot(readOnly, ro)).runs).toHaveLength(0);
    await cancelPendingJobs(readOnly);

    const cases: [string, SeedOpts][] = [
      ["fora do comercial", { relation: "personal" }],
      ["opt-out", { optOut: true }],
    ];
    for (const [label, opts] of cases) {
      const t = convexTest(schema, modules);
      const s = await seed(t, opts);
      const messageId = (await deviceSend(t, s))!; // aparelho: não esbarra no bloqueio de envio do modo leitura
      await runTeamEnqueue(t, messageId);
      const snap = await snapshot(t, s);
      expect(snap.items, label).toHaveLength(0);
      expect(snap.runs, label).toHaveLength(0);
      expect(snap.runtime?.lastTeamMessageAt, label).toBeUndefined();
      await cancelPendingJobs(t);
    }
  });

  test("franquia de atendimentos esgotada (plano sem excedente): item skipped franquia_esgotada, sem run e sem repasse ai_budget", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { billing: { plan: "profissional", status: "active", updatedAt: 1, overrides: { aiAttendances: 0 } } });
    await resetPacing(t, s.organizationId);
    const item = await enqueueReady(t, s);
    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: item._id, runId: "r1" });
    expect(claim).toEqual({ kind: "skip", reason: "franquia_esgotada" });
    const snap = await snapshot(t, s);
    expect(snap.items.find((i) => i._id === item._id)).toMatchObject({ status: "skipped", error: "franquia_esgotada" });
    expect(snap.runs).toHaveLength(0);
    expect(snap.handoffs.filter((h) => h.origin === "ai_budget")).toHaveLength(0);
    expect(snap.attendances).toHaveLength(0);
    await cancelPendingJobs(t);
  });
  const DAY_MS = 24 * 60 * 60 * 1000;

  test("cliente antigo (> 30 dias) + fala da equipe: nenhum item, nenhuma run, nenhuma linha no livro (porta, enqueue e claim)", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { lastInboundAt: Date.now() - 31 * DAY_MS });
    });
    const messageId = await teamSend(t, s, "Oi, ainda procura imóvel?");
    const device = (await deviceSend(t, s))!;
    // Porta: nada agendado.
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(0);
    // Enqueue chamado direto: recusa sem carimbar.
    await runTeamEnqueue(t, messageId);
    await runTeamEnqueue(t, device);
    let snap = await snapshot(t, s);
    expect(snap.items).toHaveLength(0);
    expect(snap.runtime?.lastTeamMessageAt).toBeUndefined();
    // Claim com item e carimbo forjados (fala da equipe pendente): sem_novidade, sem run, sem atendimento.
    const itemId = await t.run(async (ctx) => {
      const now = Date.now();
      const rt = await ctx.db.query("conversationRuntime").withIndex("by_conversation", (q) => q.eq("conversationId", s.conversationId)).first();
      if (rt) await ctx.db.patch(rt._id, { lastTeamMessageAt: now, lastTeamMessageId: messageId });
      else
        await ctx.db.insert("conversationRuntime", {
          organizationId: s.organizationId, conversationId: s.conversationId, lastTeamMessageAt: now, lastTeamMessageId: messageId, updatedAt: now,
        });
      return await ctx.db.insert("aiReplyQueue", {
        organizationId: s.organizationId, conversationId: s.conversationId, agentMemberId: s.agentId, triggerMessageId: messageId,
        status: "pending", attempts: 0, nextAttemptAt: now - 1, createdAt: now, updatedAt: now,
      });
    });
    await resetPacing(t, s.organizationId);
    const claim = await t.mutation(internal.attendant.internalClaimForProcessing, { queueItemId: itemId, runId: "r1" });
    expect(claim).toEqual({ kind: "skip", reason: "sem_novidade" });
    snap = await snapshot(t, s);
    expect(snap.runs).toHaveLength(0);
    expect(snap.attendances).toHaveLength(0);
    await cancelPendingJobs(t);
  });

  test("cliente de 29 dias + fala da equipe: arma, roda e registra um atendimento", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      await ctx.db.patch(s.conversationId, { lastInboundAt: Date.now() - 29 * DAY_MS });
    });
    stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "hot" } }] }, { content: "ok" }]);
    const messageId = await teamSend(t, s, "Fechado, visita sábado");
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(1);
    await cancelPendingJobs(t);
    await runTeamEnqueue(t, messageId);
    await resetPacing(t, s.organizationId);
    const item = await makeReady(t);
    await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item._id });
    const snap = await snapshot(t, s);
    expect(snap.runs).toHaveLength(1);
    expect(snap.lead.temperature).toBe("hot");
    expect(snap.attendances).toHaveLength(1);
    await cancelPendingJobs(t);
  });

  test("eco de Instagram/Messenger vindo de outro app não arma; app nativo (unknown) e bridge fromMe armam", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    for (const viaApp of ["other", "page_inbox"]) {
      const id = (await deviceSend(t, s, "Resposta automática", { viaApp }))!;
      expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(0);
      // Mesmo chamado direto, o enqueue recusa (predicado puro).
      await runTeamEnqueue(t, id);
    }
    let snap = await snapshot(t, s);
    expect(snap.items).toHaveLength(0);
    expect(snap.runtime?.lastTeamMessageAt).toBeUndefined();
    await cancelPendingJobs(t);

    await deviceSend(t, s, "Digitado no app do Instagram", { viaApp: "unknown" });
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(1);
    await cancelPendingJobs(t);
    const bridge = (await deviceSend(t, s, "Do celular do corretor"))!;
    expect(await scheduledJobs(t, "internalEnqueueFromTeamMessage")).toHaveLength(1);
    await cancelPendingJobs(t);
    await runTeamEnqueue(t, bridge);
    snap = await snapshot(t, s);
    expect(snap.items.filter((i) => i.status === "pending")).toHaveLength(1);
    await cancelPendingJobs(t);
  });
  test("ponta a ponta com o scheduler drenado: fala da equipe DURANTE a run termina com exatamente 2 runs", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const inner = stubLlm([{ tools: [{ name: "updateThisLeadInfo", args: { temperature: "warm" } }] }, { content: "ok" }]);
    let spoke = false;
    vi.stubGlobal("fetch", async (...a: unknown[]) => {
      // Na primeira chamada do modelo (run em voo, item processing) o corretor fala pelo aparelho.
      if (!spoke) {
        spoke = true;
        vi.setSystemTime(Date.now() + 5_000);
        const id = (await deviceSend(t, s, "Passei o endereço por telefone"))!;
        await runTeamEnqueue(t, id);
      }
      return await (inner as unknown as (...x: unknown[]) => Promise<Response>)(...a);
    });
    await runTurn(t, s);
    let snap = await snapshot(t, s);
    expect(spoke).toBe(true);
    expect(snap.runs).toHaveLength(1);
    // Drena tudo: pós-turno relê o carimbo, re-enfileira, o debounce vence e a segunda run roda. E para.
    for (let i = 0; i < 6; i++) {
      await t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(11 * 60_000));
      await resetPacing(t, s.organizationId);
    }
    snap = await snapshot(t, s);
    expect(snap.runs).toHaveLength(2);
    expect(snap.items.filter((i) => i.status === "pending" || i.status === "processing")).toHaveLength(0);
    expect(snap.attendances).toHaveLength(1);
    expect(snap.outboundOrDrafts.filter((m) => m.senderType === "ai")).toHaveLength(0);
  });
});
