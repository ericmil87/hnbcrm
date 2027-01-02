/// <reference types="vite/client" />
/**
 * Conferência de datas (`lib/datedTextCheck.ts`) ligada nas ferramentas do
 * Copiloto que gravam texto lido em outros dias, com teto de UMA devolução por
 * turno (`lib/copilotDateReview.ts`), e a régua "Próximos dias" com ano.
 */
import { expect, test, describe, beforeEach, afterEach, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";
import { reviewDatedText } from "./lib/copilotDateReview";
import { buildSystemPrompt } from "./lib/copilotTurn";
import { buildCurrentDateTimeBlock } from "./lib/promptDateTime";
import { wrapUntrustedJson } from "./lib/promptEnvelope";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");

/** 27/12/2026, domingo, 12:00 em São Paulo. */
const DEC_27 = Date.UTC(2026, 11, 27, 15, 0);
const WRONG_WEEKDAY = "Volto sábado, 02/01/2026";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(DEC_27);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

type T = TestConvex<typeof schema>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Out = any;

async function seed(t: T, opts: { language?: string; knowledge?: string; persona?: string } = {}) {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const userId = await ctx.db.insert("users", { email: "marta@teste.com" });
    const organizationId = await ctx.db.insert("organizations", {
      name: "Estúdio Aurora",
      slug: "estudio-aurora",
      settings: { timezone: "America/Sao_Paulo", currency: "BRL" },
      createdAt: now,
      updatedAt: now,
    });
    const memberId = await ctx.db.insert("teamMembers", {
      organizationId, userId, name: "Marta", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.patch(organizationId, {
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: now, acceptedBy: memberId } },
      },
    });
    const attendantId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Luz", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "suggest", language: opts.language ?? "pt-BR" },
      createdAt: now, updatedAt: now,
    });
    if (opts.knowledge !== undefined || opts.persona !== undefined) {
      const { writeAgentTexts } = await import("./lib/agentProfileTexts");
      const agent = (await ctx.db.get(attendantId))!;
      await writeAgentTexts(
        ctx,
        agent,
        { knowledge: opts.knowledge, systemPrompt: opts.persona },
        { profile: agent.agentProfile!, now }
      );
    }
    return { organizationId, memberId, userId, attendantId };
  });
  const threadId: Id<"copilotThreads"> = await t.mutation(internal.copilot.internalGetOrCreateThread, {
    organizationId: s.organizationId,
    memberId: s.memberId,
  });
  return { ...s, threadId };
}

type Seed = Awaited<ReturnType<typeof seed>>;

/** Um turno como o loop faz: executa a ferramenta e grava o resultado na thread antes da próxima. */
function startTurn(t: T, s: Seed) {
  vi.advanceTimersByTime(1000);
  const turnStartedAt = Date.now();
  return async (name: string, args: Record<string, unknown>): Promise<Out> => {
    const result: Out = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name,
      argsJson: JSON.stringify(args),
      organizationId: s.organizationId,
      memberId: s.memberId,
      threadId: s.threadId,
      turnStartedAt,
    });
    await t.mutation(internal.copilot.internalAppendMessage, {
      threadId: s.threadId,
      organizationId: s.organizationId,
      role: "tool",
      content: wrapUntrustedJson(`resultado de ${name}`, result),
      toolCallId: "call",
    });
    return result;
  };
}

const append = (text: string) => ({ text, mode: "append" });
const pendings = (t: T) => t.run((ctx) => ctx.db.query("pendingActions").collect());
const quickReplies = (t: T) => t.run((ctx) => ctx.db.query("quickReplies").collect());
const tasks = (t: T) => t.run((ctx) => ctx.db.query("tasks").collect());

describe("conhecimento do Atendente", () => {
  test("caso 5: devolve na primeira; na segunda do mesmo turno o cartão sai com o aviso", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const run = startTurn(t, s);

    const first = await run("updateAttendantKnowledge", append(WRONG_WEEKDAY));
    expect(first.status).toBe("revisar_datas");
    expect(first.instruction).toContain("02/01/2026 foi sexta-feira, não sábado");
    expect(first.instruction).toContain("02/01/2027");
    expect(first.error).toBeUndefined();
    expect(await pendings(t)).toHaveLength(0);

    const second = await run("updateAttendantKnowledge", append(WRONG_WEEKDAY));
    expect(second.status).toBe("confirmacao_necessaria");
    const [card] = await pendings(t);
    expect(card.preview).toContain(
      "\n\nDatas no texto:\n02/01/2026 · sexta-feira · há 359 dias\nAtenção:\n"
    );
    expect(card.preview).toContain("02/01/2026 foi sexta-feira, não sábado");
    expect(second.preview).toContain("Atenção:");
  });

  test("texto corrigido: linha neutra, sem aviso", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const run = startTurn(t, s);
    await run("updateAttendantKnowledge", append(WRONG_WEEKDAY));
    const second = await run("updateAttendantKnowledge", append("Volto sábado, 02/01/2027"));
    expect(second.status).toBe("confirmacao_necessaria");
    const [card] = await pendings(t);
    expect(card.preview.endsWith("\n\nDatas no texto:\n02/01/2027 · sábado · daqui a 6 dias")).toBe(true);
    expect(card.preview).not.toContain("Atenção:");
  });

  test("teto por turno: outro erro no mesmo turno não devolve; turno novo devolve", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const run = startTurn(t, s);
    expect((await run("updateAttendantKnowledge", append(WRONG_WEEKDAY))).status).toBe("revisar_datas");
    const other = await run("updateAttendantKnowledge", append("Fechado dia 31/12"));
    expect(other.status).toBe("confirmacao_necessaria");
    expect((await pendings(t))[0].preview).toContain('Atenção:\n"31/12" está sem ano.');

    const next = startTurn(t, s);
    expect((await next("updateAttendantKnowledge", append(WRONG_WEEKDAY))).status).toBe("revisar_datas");
  });

  test("o teto soma todas as ferramentas do turno", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const run = startTurn(t, s);
    expect((await run("createTask", { title: "Ligar dia 31/12" })).status).toBe("revisar_datas");
    expect((await run("createQuickReply", { shortcut: "volta", content: WRONG_WEEKDAY })).status).toBe("criada");
    expect((await run("updateAttendantKnowledge", append(WRONG_WEEKDAY))).status).toBe("confirmacao_necessaria");
  });

  test("sem turno identificado não há como contar: nunca devolve", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const result: Out = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "updateAttendantKnowledge",
      argsJson: JSON.stringify(append(WRONG_WEEKDAY)),
      organizationId: s.organizationId,
      memberId: s.memberId,
    });
    expect(result.status).toBe("confirmacao_necessaria");
    expect((await pendings(t))[0].preview).toContain("Atenção:");
  });

  test("caso 9b: data sem ano devolve com a próxima ocorrência", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const first = await startTurn(t, s)("updateAttendantKnowledge", append("Atendo até dia 31/12"));
    expect(first.status).toBe("revisar_datas");
    expect(first.instruction).toContain("31/12/2026");
  });

  test.each([
    "Atendemos desde 2005",
    "Fechamos todo 25/12",
    "Atendimento 24/7",
    "Avulsa R$ 140/160",
    "Pacote em 12/12 parcelas",
  ])("casos 6, 44 e 45: %s vira cartão direto, sem seção de datas", async (text) => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const result = await startTurn(t, s)("updateAttendantKnowledge", append(text));
    expect(result.status).toBe("confirmacao_necessaria");
    const [card] = await pendings(t);
    expect(card.preview).not.toContain("Datas no texto:");
    expect(card.preview).not.toContain("Atenção:");
  });

  test("casos 7 e 8: cartão na primeira chamada, no máximo com aviso", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const tomorrow = await startTurn(t, s)("updateAttendantKnowledge", append("Para marcar para amanhã, peça até as 18h"));
    expect(tomorrow.status).toBe("confirmacao_necessaria");

    vi.setSystemTime(Date.UTC(2027, 0, 10, 15, 0));
    const price = await startTurn(t, s)(
      "updateAttendantKnowledge",
      append("A partir de 04/01/2027 a sessão custa R$ 160")
    );
    expect(price.status).toBe("confirmacao_necessaria");
    expect((await pendings(t))[1].preview).toContain("já passou (há 6 dias)");
  });

  test.each([
    ["es", "Volvemos mañana"],
    ["en-US", "We are open Saturday 01/02"],
  ])("caso 46: Atendente em %s não devolve", async (language, text) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { language });
    const result = await startTurn(t, s)("updateAttendantKnowledge", append(text));
    expect(result.status).toBe("confirmacao_necessaria");
    expect((await pendings(t))[0].preview).not.toContain("Atenção:");
  });

  test("append confere só o trecho novo", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { knowledge: "Voltamos dia 10/03/2026." });
    const result = await startTurn(t, s)("updateAttendantKnowledge", append("Temos estacionamento."));
    expect(result.status).toBe("confirmacao_necessaria");
    expect((await pendings(t))[0].preview).not.toContain("10/03/2026 ·");
  });

  test("troca total não cobra de novo o que já estava gravado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { knowledge: "Voltamos dia 10/03/2026.\nSessão: R$ 150" });
    const result = await startTurn(t, s)("updateAttendantKnowledge", {
      text: "Voltamos dia 10/03/2026.\nSessão: R$ 160",
      mode: "replace",
    });
    expect(result.status).toBe("confirmacao_necessaria");
    expect((await pendings(t))[0].preview).not.toContain("Atenção:");
  });

  test.each([
    [
      "palavra relativa que antes só avisava",
      "Se pedirem horário para hoje, chame a equipe.",
      "Hoje, 27/12/2026, estamos fechados.",
      '"Hoje" muda de sentido',
    ],
    [
      "data que antes era início de vigência",
      "A partir de 10/12/2026 a sessão custa R$ 160.",
      "Voltamos dia 10/12/2026.",
      '"10/12/2026" já passou',
    ],
    [
      "segunda ocorrência de um problema que já existia",
      "Voltamos dia 10/12/2026.",
      "Reabrimos dia 10/12/2026.",
      '"10/12/2026" já passou',
    ],
  ])("troca total cobra o problema novo: %s", async (_name, old, added, expected) => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { knowledge: old });
    const result = await startTurn(t, s)("updateAttendantKnowledge", { text: `${old}\n${added}`, mode: "replace" });
    expect(result.status).toBe("revisar_datas");
    expect(result.instruction).toContain(expected);
  });

  test("troca total: o problema novo na mesma linha do antigo também é cobrado", async () => {
    const t = convexTest(schema, modules);
    const old = "Se pedirem horário para hoje, chame a equipe.";
    const s = await seed(t, { knowledge: old });
    const result = await startTurn(t, s)("updateAttendantKnowledge", {
      text: `${old} Hoje, 27/12/2026, estamos fechados.`,
      mode: "replace",
    });
    expect(result.status).toBe("revisar_datas");
  });

  test("texto idêntico ao gravado: nada é cobrado", async () => {
    const t = convexTest(schema, modules);
    const text = "Voltamos dia 10/03/2026.\nSe pedirem para hoje, chame a equipe.\nFechado dia 31/12.";
    const review = await t.run((ctx) =>
      reviewDatedText(ctx, {
        tool: "updateAttendantKnowledge",
        text,
        replaced: text,
        timezone: "America/Sao_Paulo",
        locale: "pt-BR",
        now: DEC_27,
      })
    );
    expect(review).toMatchObject({ bounce: null, warnings: [] });
  });

  test("intervalo invertido é devolvido", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const result = await startTurn(t, s)("updateAttendantKnowledge", append("Recesso de 10/01/2027 a 05/01/2027"));
    expect(result.status).toBe("revisar_datas");
    expect(result.instruction).toContain("intervalo");
    expect(await pendings(t)).toHaveLength(0);
  });

  test("resultado ao modelo continua curto", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const long = `${"Linha sobre o estúdio.\n".repeat(200)}Volto sábado, 02/01/2027`;
    const result = await startTurn(t, s)("updateAttendantKnowledge", append(long));
    expect(result.preview.length).toBeLessThan(600);
    expect(result.preview).not.toContain("Linha sobre o estúdio.");
    expect(result.preview).toContain("02/01/2027 · sábado · daqui a 6 dias");
  });
});

describe("persona do Atendente", () => {
  test("devolve na primeira; na segunda o cartão sai com o aviso", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { persona: "Você é a Luz." });
    const run = startTurn(t, s);
    const args = { persona: "Você é a Luz. Avise que voltamos sábado, 02/01/2026." };
    expect((await run("updateAttendantPersona", args)).status).toBe("revisar_datas");
    expect(await pendings(t)).toHaveLength(0);
    expect((await run("updateAttendantPersona", args)).status).toBe("confirmacao_necessaria");
    expect((await pendings(t))[0].preview).toContain("Atenção:");
  });
});

describe("escritas diretas", () => {
  test("createQuickReply: devolve na primeira, grava na segunda com o aviso", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const run = startTurn(t, s);
    const args = { shortcut: "ferias", content: WRONG_WEEKDAY };
    const first = await run("createQuickReply", args);
    expect(first.status).toBe("revisar_datas");
    expect(first.instruction).toContain("02/01/2027");
    expect(await quickReplies(t)).toHaveLength(0);
    const second = await run("createQuickReply", args);
    expect(second.status).toBe("criada");
    expect(second.avisosDeData.join(" ")).toContain("foi sexta-feira, não sábado");
    expect(second.message).toContain("avisosDeData");
    expect(await quickReplies(t)).toHaveLength(1);
  });

  test("createTask: devolve na primeira, grava na segunda com o aviso; o prazo não muda", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const run = startTurn(t, s);
    const args = { title: "Ligar dia 31/12", dueInHours: 24 };
    expect((await run("createTask", args)).status).toBe("revisar_datas");
    expect(await tasks(t)).toHaveLength(0);
    const second = await run("createTask", args);
    expect(second.status).toBe("criada");
    expect(second.avisosDeData).toEqual(['"31/12" está sem ano.']);
    expect(second.message).toBe("Gravado. Diga à pessoa, em uma frase, o aviso de data que veio em avisosDeData.");
    const [task] = await tasks(t);
    expect(task.dueDate).toBe(Date.now() + 24 * 60 * 60 * 1000);
  });

  test("texto sem data grava direto, sem campo de aviso", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const run = startTurn(t, s);
    const reply = await run("createQuickReply", { shortcut: "oi", content: "Olá! Como posso ajudar?" });
    const task = await run("createTask", { title: "Ligar para a Luz" });
    expect(reply).toEqual({ status: "criada", quickReplyId: expect.any(String) });
    expect(task).toEqual({ status: "criada", taskId: expect.any(String), type: "task" });
  });

  test("o idioma do Atendente vale para a resposta rápida", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t, { language: "es" });
    const result = await startTurn(t, s)("createQuickReply", { shortcut: "hoy", content: "Volvemos hoje, 31/12" });
    expect(result.status).toBe("criada");
    expect(result.avisosDeData).toBeUndefined();
  });
});

describe("turno inteiro (SSE, o mesmo loop do Telegram)", { timeout: 30_000 }, () => {
  const sse = (frames: unknown[]) =>
    new Response(frames.map((f) => `data: ${typeof f === "string" ? f : JSON.stringify(f)}\n\n`).join(""), {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  const toolCall = (id: string, args: unknown) =>
    sse([
      {
        choices: [
          {
            delta: { tool_calls: [{ index: 0, id, function: { name: "updateAttendantKnowledge", arguments: JSON.stringify(args) } }] },
            finish_reason: "tool_calls",
          },
        ],
      },
      "[DONE]",
    ]);
  const reply = (content: string) => sse([{ choices: [{ delta: { content }, finish_reason: "stop" }] }, "[DONE]"]);

  /** Roda um turno pelo SSE com o LLM stubado; devolve os corpos enviados ao modelo. */
  async function chat(t: T, s: Seed, responses: Response[]) {
    const bodies: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        bodies.push(String(init?.body ?? ""));
        return responses.shift() ?? new Response("fim", { status: 500 });
      })
    );
    const res = await t.withIdentity({ subject: `${s.userId}|s1` }).fetch("/api/copilot/stream", {
      method: "POST",
      body: JSON.stringify({ organizationId: s.organizationId, message: "pode fazer" }),
    });
    await res.text();
    return bodies;
  }
  function llmEnv() {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(DEC_27);
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-FAKE-test-key");
    vi.stubEnv("LLM_PLATFORM_ORDER", "openrouter-only");
  }

  test("três createTask no mesmo passo: uma devolvida, duas gravadas com aviso", async () => {
    llmEnv();
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const calls = [0, 1, 2].map((index) => ({
      index,
      id: `call_${index}`,
      function: { name: "createTask", arguments: JSON.stringify({ title: `Ligar dia 31/12 (${index})` }) },
    }));
    await chat(t, s, [
      sse([{ choices: [{ delta: { tool_calls: calls }, finish_reason: "tool_calls" }] }, "[DONE]"]),
      reply("Feito."),
    ]);
    expect(await tasks(t)).toHaveLength(2);
    const results = await t.run(async (ctx) =>
      (await ctx.db.query("copilotMessages").collect()).filter((m) => m.role === "tool").map((m) => m.content)
    );
    expect(results).toHaveLength(3);
    expect(results[0]).toContain("revisar_datas");
    for (const later of results.slice(1)) expect(later).toContain("avisosDeData");
  });

  test("a devolução fica na thread e a segunda chamada do turno cria o cartão", async () => {
    llmEnv();
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const bodies = await chat(t, s, [
      toolCall("call_1", append(WRONG_WEEKDAY)),
      toolCall("call_2", append(WRONG_WEEKDAY)),
      reply("Confira o cartão."),
    ]);
    expect(bodies[1]).toContain("revisar_datas");
    expect(await pendings(t)).toHaveLength(1);
    expect((await pendings(t))[0].preview).toContain("\nAtenção:\n");
    const listed = await t
      .withIdentity({ subject: `${s.userId}|s1` })
      .query(api.copilot.listPendingActions, { organizationId: s.organizationId });
    expect(listed).toHaveLength(1);
  });
});

describe("régua Próximos dias com ano", () => {
  test("com a opção cada dia traz o ano, atravessando a virada", () => {
    const block = buildCurrentDateTimeBlock(DEC_27, "America/Sao_Paulo", { withYear: true });
    expect(block).toContain(
      "Próximos dias: seg 28/12/2026, ter 29/12/2026, qua 30/12/2026, qui 31/12/2026, sex 01/01/2027, sáb 02/01/2027, dom 03/01/2027."
    );
  });

  test("sem a opção a saída não muda", () => {
    const block = buildCurrentDateTimeBlock(DEC_27, "America/Sao_Paulo");
    expect(block).toContain("Próximos dias: seg 28/12, ter 29/12, qua 30/12, qui 31/12, sex 01/01, sáb 02/01, dom 03/01.");
    expect(buildCurrentDateTimeBlock(DEC_27, "America/Sao_Paulo", { withYear: false })).toBe(block);
  });

  test("o prompt do Copiloto usa o ano", () => {
    const prompt = buildSystemPrompt(
      { member: { name: "Marta" }, org: { name: "Estúdio Aurora", currency: "BRL", timezone: "America/Sao_Paulo", industry: null } },
      DEC_27
    );
    expect(prompt).toContain("sáb 02/01/2027");
  });
});
