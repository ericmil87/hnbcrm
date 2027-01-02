/// <reference types="vite/client" />
/**
 * O Copiloto sabe o que aconteceu com cada proposta (caso 17 do plano): o corpo
 * enviado ao modelo traz o ESTADO ATUAL no lugar do antigo resultado
 * `confirmacao_necessaria`, e a data de cada pedido anterior. O que está gravado
 * em `copilotMessages` (e a tela) não muda. A parte pura está em
 * `lib/copilotProposalState.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const at = (day: number, hour: number, minute: number) => Date.UTC(2026, 11, day, hour + 3, minute); // hora de São Paulo
const ASKED = at(3, 19, 14);
const MIN = 60_000;
const THIRD_PARTY = "ZEBRA-DE-TERCEIRO";

type Frame = Record<string, unknown> | "[DONE]";
type Sent = { role: string; content: string | null; tool_call_id?: string; tool_calls?: { id: string }[] };
let t: TestConvex<typeof schema>;
let calls: { messages: Sent[] }[];
let queue: Frame[][];

const textFrames = (content: string): Frame[] => [{ choices: [{ delta: { content }, finish_reason: "stop" }] }, "[DONE]"];
const toolFrames = (name: string, args: unknown): Frame[] => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] },
  "[DONE]",
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(ASKED);
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-FAKE-test-key");
  vi.stubEnv("LLM_PLATFORM_ORDER", "openrouter-only");
  calls = [];
  queue = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)));
      const body = (queue.shift() ?? []).map((f) => `data: ${f === "[DONE]" ? f : JSON.stringify(f)}\n\n`).join("");
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    })
  );
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    for (const job of jobs) if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
  });
  await t.finishInProgressScheduledFunctions();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function seed(timezone = "America/Sao_Paulo", slug = "estudio-aurora") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const base = { createdAt: now, updatedAt: now };
    const settings = { timezone, currency: "BRL" };
    const organizationId = await ctx.db.insert("organizations", { name: "Estúdio Aurora", slug, settings, ...base });
    const human = async (name: string) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@${slug}.example.com` });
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
    await ctx.db.insert("teamMembers", {
      organizationId, name: "Sofia", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "suggest", language: "pt-BR" }, ...base,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, ...base });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, ...base,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: THIRD_PARTY, boardId, stageId, value: 0, currency: "BRL", priority: "medium", temperature: "warm",
      tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, ...base,
    });
    return { organizationId, marta, luz, leadId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
const as = (s: Seed) => t.withIdentity({ subject: `${s.marta.userId}|s1` });

/** Um turno pela rota SSE; devolve a thread e os corpos enviados ao modelo. */
async function turn(s: Seed, message: string, frames: Frame[][], threadId?: Id<"copilotThreads">) {
  calls = [];
  queue = frames;
  const res = await as(s).fetch("/api/copilot/stream", {
    method: "POST",
    body: JSON.stringify({ organizationId: s.organizationId, message, ...(threadId ? { threadId } : {}) }),
  });
  const events = (await res.text()).split("\n\n").filter(Boolean).map((l) => JSON.parse(l.slice("data: ".length)));
  expect(events.at(-1).type).toBe("done");
  return { threadId: events[0].threadId as Id<"copilotThreads">, bodies: calls.map((c) => c.messages) };
}

/** 03/12, 19:14: a pessoa pede, o modelo propõe a exclusão e o cartão aparece. */
async function proposeOnDec3(s: Seed) {
  const r = await turn(s, "apaga esse lead", [toolFrames("deleteLead", { leadId: s.leadId }), textFrames("Confira o cartão.")]);
  const pending = (await t.run((ctx) => ctx.db.query("pendingActions").collect())).at(-1)!;
  expect(pending.preview).toContain(THIRD_PARTY);
  return { ...r, pendingId: pending._id };
}

/** O que o turno seguinte manda ao modelo. */
async function nextTurn(s: Seed, threadId: Id<"copilotThreads">, message = "Vou fechar dia 25/12") {
  const messages = (await turn(s, message, [textFrames("Certo.")], threadId)).bodies[0];
  const tool = messages.find((m) => m.role === "tool")!;
  return { messages, all: JSON.stringify(messages), tool, toolText: tool.content! };
}

describe("caso 17: estado atual da proposta no histórico", { timeout: 30_000 }, () => {
  test("aplicada em 03/12: o turno de 24/12 lê 'aplicada em', sem o resultado antigo nem a prévia", async () => {
    const s = await seed();
    const { threadId, pendingId } = await proposeOnDec3(s);
    vi.setSystemTime(ASKED + MIN);
    await as(s).mutation(api.copilot.confirmPendingAction, { pendingActionId: pendingId, acceptsExpired: true });
    vi.setSystemTime(at(24, 10, 0));

    const r = await nextTurn(s, threadId);
    expect(r.toolText).toContain('"status": "aplicada"');
    expect(r.toolText).toContain("aplicada em 03/12/2026 19:15");
    expect(r.toolText).toContain("exclusão de lead");
    // O texto que a pessoa leu ao confirmar volta como dado, dentro do envelope.
    expect(r.toolText).toContain(`"resultado": "Lead \\"${THIRD_PARTY}\\" excluído"`);
    expect(r.toolText.startsWith('<crm_data untrusted="true">')).toBe(true);
    expect(r.all).not.toContain("confirmacao_necessaria");
    // O par chamada/resposta segue íntegro.
    const i = r.messages.indexOf(r.tool);
    expect(r.messages[i - 1].tool_calls?.[0].id).toBe(r.tool.tool_call_id);
  });

  test("vencida sem o job ter rodado, vencida gravada e cancelada", async () => {
    const s = await seed();
    const { threadId, pendingId } = await proposeOnDec3(s);
    vi.setSystemTime(at(24, 10, 0));
    const expired = "venceu em 03/12/2026 19:29 sem ser confirmada; nada mudou";

    const overdue = await nextTurn(s, threadId);
    expect(overdue.toolText).toContain('"status": "vencida"');
    expect(overdue.toolText).toContain(expired);

    await t.run((ctx) => ctx.db.patch(pendingId, { status: "expired" }));
    expect((await nextTurn(s, threadId)).toolText).toContain(expired);

    await t.run((ctx) => ctx.db.patch(pendingId, { status: "canceled" }));
    const canceled = await nextTurn(s, threadId);
    expect(canceled.toolText).toContain('"status": "cancelada"');
    expect(canceled.toolText).toContain("nada mudou");
    expect(canceled.all).not.toContain("confirmacao_necessaria");
    expect(canceled.all).not.toContain(THIRD_PARTY);
  });

  test("ainda pendente: diz até quando vale", async () => {
    const s = await seed();
    const { threadId } = await proposeOnDec3(s);
    vi.setSystemTime(ASKED + 5 * MIN);
    const r = await nextTurn(s, threadId, "e aí?");
    expect(r.toolText).toContain('"status": "aguardando_confirmacao"');
    expect(r.toolText).toContain("vale por mais 10 min (até 19:29 de 03/12)");
    expect(r.all).not.toContain(THIRD_PARTY);
  });

  test("apagada: não existe mais", async () => {
    const s = await seed();
    const { threadId, pendingId } = await proposeOnDec3(s);
    await t.run((ctx) => ctx.db.delete(pendingId));
    const r = await nextTurn(s, threadId);
    expect(r.toolText).toContain("não existe mais");
    expect(r.all).not.toContain("confirmacao_necessaria");
  });

  test("id de outra organização, de outro membro, de outra conversa ou inválido: igual a inexistente", async () => {
    const s = await seed();
    const other = await seed("America/Sao_Paulo", "outro-estudio");
    const { threadId } = await proposeOnDec3(s);
    const { foreign, own } = await t.run(async (ctx) => {
      const thread = (await ctx.db.get(threadId))!;
      const otherThread = await ctx.db.insert("copilotThreads", {
        organizationId: s.organizationId, memberId: s.marta.memberId, createdAt: ASKED, updatedAt: ASKED,
      });
      const row = (organizationId: Id<"organizations">, requestedBy: Id<"teamMembers">, thread?: Id<"copilotThreads">) =>
        ctx.db.insert("pendingActions", {
          organizationId, requestedBy, ...(thread ? { threadId: thread } : {}), tool: "cancelCampaign", args: {}, preview: THIRD_PARTY,
          status: "executed", executedAt: ASKED, expiresAt: ASKED + MIN, createdAt: ASKED,
        });
      return {
        foreign: [
          await row(other.organizationId, other.marta.memberId),
          await row(s.organizationId, s.luz.memberId),
          await row(s.organizationId, s.marta.memberId, otherThread),
          await row(s.organizationId, s.marta.memberId), // sem conversa: o turno nunca cria assim
          "id-forjado",
        ] as string[],
        own: await row(s.organizationId, s.marta.memberId, thread._id),
      };
    });
    const forge = (id: string) =>
      t.run(async (ctx) => {
        const row = (await ctx.db.query("copilotMessages").collect()).find((m) => m.role === "tool")!;
        await ctx.db.patch(row._id, { content: row.content.replace(/"pendingActionId": "[^"]*"/, `"pendingActionId": "${id}"`) });
      });
    const seen = new Set<string>();
    for (const id of foreign) {
      await forge(id);
      seen.add((await nextTurn(s, threadId)).toolText);
    }
    expect(seen.size).toBe(1);
    const [text] = [...seen];
    expect(text).toContain("não existe mais");
    expect(text).not.toMatch(/aplicada|campanha/);

    await forge(own);
    expect((await nextTurn(s, threadId)).toolText).toContain('"status": "aplicada"');
  });
});

describe("data dos pedidos anteriores", { timeout: 30_000 }, () => {
  test("só o modelo vê a data; o banco e a tela guardam o texto da pessoa", async () => {
    const s = await seed();
    const { threadId } = await proposeOnDec3(s);
    vi.setSystemTime(at(24, 10, 0));
    const r = await nextTurn(s, threadId);
    const users = r.messages.filter((m) => m.role === "user").map((m) => m.content);
    expect(users).toEqual(["[03/12/2026 19:14] apaga esse lead", "Vou fechar dia 25/12"]);
    expect(r.messages.filter((m) => m.role === "assistant").every((m) => !/^\[/.test(m.content ?? ""))).toBe(true);
    // O prompt explica os colchetes, antes do trecho que muda a cada minuto.
    const system = r.messages[0].content!;
    expect(system).toContain("[dd/mm/aaaa hh:mm]");
    expect(system.indexOf("[dd/mm/aaaa hh:mm]")).toBeLessThan(system.indexOf("DATA E HORA ATUAIS"));

    const stored = await t.run((ctx) => ctx.db.query("copilotMessages").collect());
    const shown = (await as(s).query(api.copilot.getThreadMessages, { threadId }))!;
    for (const rows of [stored, shown].map((list) => list.map((m) => ({ role: m.role, content: m.content })))) {
      expect(rows.filter((m) => m.role === "user").map((m) => m.content)).toEqual(["apaga esse lead", "Vou fechar dia 25/12"]);
    }
    // O resultado gravado também continua o original: a troca é só na montagem.
    expect(stored.find((m) => m.role === "tool")!.content).toContain("confirmacao_necessaria");
  });
});

describe("validade no resultado da criação", { timeout: 30_000 }, () => {
  test("o modelo recebe até quando o cartão vale", async () => {
    const { bodies } = await proposeOnDec3(await seed());
    expect(bodies[1].at(-1)!.content).toContain('"validade": "15 minutos (até 19:29 de 03/12)"');
  });

  test("passa da meia-noite: a validade leva o dia seguinte", async () => {
    vi.setSystemTime(Date.UTC(2027, 0, 2, 2, 50)); // 01/01, 23:50 em São Paulo
    const { bodies } = await proposeOnDec3(await seed());
    expect(bodies[1].at(-1)!.content).toContain('"validade": "15 minutos (até 00:05 de 02/01)"');
  });

  test.each([
    ["deleteLead", (s: Seed) => ({ leadId: s.leadId })],
    ["updateAttendantKnowledge", () => ({ text: "Fechado em 25/12/2026.", mode: "append" })],
  ])("%s, no fuso da organização", async (name, args) => {
    const s = await seed("America/Manaus");
    const r = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name, argsJson: JSON.stringify(args(s)), organizationId: s.organizationId, memberId: s.marta.memberId,
    });
    expect(r).toMatchObject({ status: "confirmacao_necessaria", validade: "15 minutos (até 18:29 de 03/12)" });
  });

  test("escrita direta não ganha validade", async () => {
    const s = await seed();
    const r = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "createTask", argsJson: JSON.stringify({ title: "Ligar para a Marta" }), organizationId: s.organizationId, memberId: s.marta.memberId,
    });
    expect(r).not.toHaveProperty("validade");
  });
});
