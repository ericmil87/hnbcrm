import { describe, expect, it } from "vitest";
import {
  applyStreamEvent,
  buildTimeline,
  EMPTY_STREAM,
  findLiveUserId,
  groupTurns,
  proposalOutcomes,
  STALE_STREAMING_MS,
  type LiveTurn,
  type ThreadProposal,
  type TurnMessage,
  type TurnView,
} from "./copilotTurns";

const NOW = 1_000_000_000;
let clock = 0;
const msg = (role: TurnMessage["role"], content: string, over: Partial<TurnMessage> = {}): TurnMessage => ({
  _id: `m${++clock}`,
  role,
  content,
  createdAt: NOW + clock,
  ...over,
});
const calls = (...names: string[]) => names.map((name) => ({ name }));
const assistants = (messages: TurnMessage[]) => groupTurns(messages).filter((g) => g.kind === "assistant");

describe("groupTurns", () => {
  it("três rodadas viram um turno só", () => {
    const turns = assistants([
      msg("user", "oi"),
      msg("assistant", "Vou olhar.", { toolCalls: calls("getPipelineOverview") }),
      msg("tool", "{}"),
      msg("assistant", "Agora a tarefa.", { toolCalls: calls("createTask") }),
      msg("assistant", "Pronto."),
    ]);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ text: "Vou olhar.\n\nAgora a tarefa.\n\nPronto.", tools: ["getPipelineOverview", "createTask"] });
  });

  it("uma mensagem da pessoa separa dois turnos", () => {
    expect(assistants([msg("user", "a"), msg("assistant", "1"), msg("user", "b"), msg("assistant", "2")])).toHaveLength(2);
  });

  it("passo vazio não vira balão", () => {
    expect(assistants([msg("user", "a"), msg("assistant", "  ")])).toEqual([]);
  });

  it("ferramentas em ordem e sem repetição", () => {
    const [turn] = assistants([
      msg("assistant", "", { toolCalls: calls("listLeads", "createTask") }),
      msg("assistant", "", { toolCalls: calls("listLeads", "moveLead") }),
    ]);
    expect(turn.tools).toEqual(["listLeads", "createTask", "moveLead"]);
    expect(turn.text).toBe("");
  });

  it("turnId vale mais que a vizinhança", () => {
    const turns = assistants([
      msg("assistant", "a1", { turnId: "a" }),
      msg("assistant", "b1", { turnId: "b" }),
      msg("assistant", "a2", { turnId: "a" }),
    ]);
    expect(turns.map((t) => t.text)).toEqual(["a1\n\na2", "b1"]);
  });

  it("o status de um passo vale para o turno, com erro na frente", () => {
    const [turn] = assistants([msg("assistant", "a", { status: "streaming" }), msg("assistant", "b", { status: "error" })]);
    expect(turn.status).toBe("error");
  });
});

describe("applyStreamEvent", () => {
  const run = (...events: { type: string; text?: string; name?: string }[]) => events.reduce(applyStreamEvent, EMPTY_STREAM);

  it("parágrafo novo no primeiro texto depois de uma ferramenta", () => {
    const state = run(
      { type: "delta", text: "Vou olhar." },
      { type: "tool", name: "listLeads" },
      { type: "delta", text: "\n" },
      { type: "delta", text: "Achei " },
      { type: "delta", text: "dois." },
    );
    expect(state.text).toBe("Vou olhar.\n\nAchei dois.");
  });

  it("a ferramenta termina no evento seguinte, ou no tool_done", () => {
    expect(run({ type: "tool", name: "a" }, { type: "tool", name: "b" }).tools).toEqual([
      { name: "a", done: true },
      { name: "b", done: false },
    ]);
    expect(run({ type: "tool", name: "a" }, { type: "tool_done", name: "a" }).tools).toEqual([{ name: "a", done: true }]);
    expect(run({ type: "tool", name: "a" }, { type: "done" }).tools).toEqual([{ name: "a", done: true }]);
  });

  it("evento desconhecido não muda nada", () => {
    const state = run({ type: "tool", name: "a" });
    expect(applyStreamEvent(state, { type: "novidade" })).toBe(state);
  });
});

const row = (over: Partial<ThreadProposal> = {}): ThreadProposal => ({
  _id: "p1",
  tool: "deleteLead",
  title: "Excluir Luz",
  status: "executed",
  createdAt: NOW,
  expiresAt: NOW + 1000,
  ...over,
});

describe("proposalOutcomes", () => {
  it("a aberta fica de fora; vencida no relógio conta como vencida", () => {
    expect(proposalOutcomes([row({ status: "pending" })], NOW)).toEqual([]);
    expect(proposalOutcomes([row({ status: "pending" })], NOW + 1000)).toMatchObject([{ status: "expired", at: NOW + 1000 }]);
  });

  it("posição por resolvedAt, depois executedAt, depois expiresAt; cancelada sem hora conhecida fica sem hora", () => {
    expect(proposalOutcomes([row({ resolvedAt: 5, executedAt: 7 })], NOW)[0]).toMatchObject({ at: 5, time: 5 });
    expect(proposalOutcomes([row({ executedAt: 7 })], NOW)[0]).toMatchObject({ at: 7, time: 7 });
    expect(proposalOutcomes([row({ status: "canceled" })], NOW)[0]).toMatchObject({ at: NOW + 1000, time: null });
  });
});

describe("buildTimeline", () => {
  const live = (over: Partial<LiveTurn> = {}): LiveTurn => ({ ...EMPTY_STREAM, seq: 1, userText: "oi", ...over });
  const build = (over: Partial<Parameters<typeof buildTimeline>[0]> = {}) =>
    buildTimeline({ messages: [], live: null, streaming: false, error: null, aliases: new Map(), outcomes: [], now: NOW, ...over });
  const turns = (items: ReturnType<typeof build>) => items.filter((i): i is TurnView => i.kind === "turn");

  it("antes de salvar: a mensagem aparece e o turno está pensando", () => {
    const items = build({ live: live(), streaming: true });
    expect(items.map((i) => i.key)).toEqual(["user-live:1", "turn-live:1"]);
    expect(turns(items)[0]).toMatchObject({ thinking: true, text: "" });
  });

  it("as chaves não mudam quando a mensagem é salva nem quando o stream acaba", () => {
    const user = msg("user", "oi");
    const saved = msg("assistant", "Olá!", { status: "done" });
    const aliases = new Map([[user._id, 1]]);
    for (const streaming of [true, false]) {
      const items = build({ messages: [user, saved], live: live({ text: "Olá!" }), streaming, aliases });
      expect(items.map((i) => i.key)).toEqual(["user-live:1", "turn-live:1"]);
    }
  });

  it("o texto do stream fica até o salvo alcançar", () => {
    const user = msg("user", "oi");
    const aliases = new Map([[user._id, 1]]);
    const behind = build({ messages: [user, msg("assistant", "Olá")], live: live({ text: "Olá, tudo bem?" }), aliases });
    expect(turns(behind)[0].text).toBe("Olá, tudo bem?");
    const caught = build({ messages: [user, msg("assistant", "Olá, tudo bem?")], live: live({ text: "Olá, tudo  bem?" }), aliases });
    expect(turns(caught)[0].text).toBe("Olá, tudo bem?");
  });

  it("'respondendo' só no último turno e recente; velho vira erro", () => {
    const messages = [msg("user", "a"), msg("assistant", "parte", { status: "streaming", createdAt: NOW })];
    expect(turns(build({ messages }))[0]).toMatchObject({ responding: true, error: null });
    expect(turns(build({ messages, now: NOW + STALE_STREAMING_MS + 1 }))[0]).toMatchObject({ responding: false, error: {} });
  });

  it("o registro da proposta fica onde aconteceu", () => {
    const messages = [
      msg("user", "a", { createdAt: 10 }),
      msg("assistant", "b", { createdAt: 20 }),
      msg("user", "c", { createdAt: 40 }),
    ];
    const outcomes = proposalOutcomes([row({ resolvedAt: 30 })], NOW);
    expect(build({ messages, outcomes }).map((i) => i.kind)).toEqual(["user", "turn", "outcome", "user"]);
  });

  it("acha a linha salva da mensagem enviada, não uma igual de antes", () => {
    const old = msg("user", "oi");
    const fresh = msg("user", "oi");
    expect(findLiveUserId([old], "oi", new Set([old._id]))).toBeUndefined();
    expect(findLiveUserId([old, fresh], "oi", new Set([old._id]))).toBe(fresh._id);
  });
});

describe("anexo de imagem", () => {
  it("o evento attachment liga a leitura; qualquer passo do turno desliga, também depois do merge", () => {
    const reading = applyStreamEvent(EMPTY_STREAM, { type: "attachment", stage: "reading_image" });
    expect(reading.readingImage).toBe(true);
    expect(applyStreamEvent(reading, { type: "thread" }).readingImage).toBe(true);
    for (const type of ["delta", "tool", "done", "error"]) {
      expect({ ...reading, ...applyStreamEvent(reading, { type, text: "a" }) }.readingImage).toBe(false);
    }
    expect(applyStreamEvent(EMPTY_STREAM, { type: "attachment", stage: "outro" })).toBe(EMPTY_STREAM);
  });

  it("acha a linha salva da mensagem com imagem mesmo com outro texto", () => {
    const rows = [
      { _id: "velha", role: "user" as const, content: "", createdAt: 1, attachment: { kind: "image" as const } },
      { _id: "nova", role: "user" as const, content: "[imagem]", createdAt: 2, attachment: { kind: "image" as const } },
    ];
    expect(findLiveUserId(rows, "", new Set(["velha"]), true)).toBe("nova");
    expect(findLiveUserId(rows, "", new Set(["velha"]))).toBeUndefined();
  });
});
