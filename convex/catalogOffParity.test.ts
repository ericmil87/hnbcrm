// @vitest-environment node
/// <reference types="vite/client" />
/**
 * GUARD DE BUILD — catálogo DESLIGADO = comportamento da `main`.
 *
 * Roda turnos reais do atendente (reativo, follow-up, simulador, aceite de
 * rascunho) com o LLM roteirizado e compara, byte a byte, com o que a `main`
 * produz para o MESMO cenário (`__fixtures__/catalogOffParity.main.json`):
 *  - o corpo inteiro de cada requisição ao modelo (system prompt, envelope,
 *    ferramentas com schema, parâmetros);
 *  - as mensagens e os repasses gravados;
 *  - a sequência de leituras e escritas no banco e de chamadas de função feitas
 *    pelo turno (nenhuma leitura extra com o módulo desligado).
 *
 * Limites: cobre os cenários listados em `SCENARIOS`, só transporte WhatsApp
 * oficial (`meta`), sem mídia do cliente, voz, grupo, agenda ou Telegram; o
 * registro de leituras vê tabela/índice, não quantos documentos vieram.
 *
 * ── Regenerar a fixture (só quando a `main` mudar prompt/turno DE PROPÓSITO) ──
 * A referência vem SEMPRE da `main`, nunca do branch do catálogo. Na raiz do
 * repositório, com este arquivo no branch atual:
 *
 *   git worktree add --detach /tmp/catalog-parity-main main
 *   ln -s "$PWD/node_modules" /tmp/catalog-parity-main/node_modules
 *   cp convex/catalogOffParity.test.ts /tmp/catalog-parity-main/convex/
 *   (cd /tmp/catalog-parity-main && CATALOG_PARITY_RECORD=1 npx vitest run convex/catalogOffParity.test.ts)
 *   cp /tmp/catalog-parity-main/convex/__fixtures__/catalogOffParity.main.json convex/__fixtures__/
 *   git worktree remove --force /tmp/catalog-parity-main
 *
 * Por isso este arquivo não pode importar nada que só exista no branch.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { api, internal } from "./_generated/api";
import { Id } from "./_generated/dataModel";
import schema from "./schema";

/** Gravador ligado no momento (ver `recordBackendOps`). */
let sink: string[] | null = null;

/**
 * As funções do backend, observadas: o `convex-test` carrega o módulo a cada
 * `runQuery`/`runMutation`/`runAction` e lê o export chamado, então isto registra
 * toda função do Convex invocada (as da action não passam por syscall).
 */
const modules = Object.fromEntries(
  Object.entries(import.meta.glob("./**/!(*.*.*)*.*s")).map(([file, load]) => [
    file,
    async () =>
      new Proxy(Object.assign({}, (await load()) as Record<string, unknown>), {
        get(target, name) {
          if (typeof name === "string" && name !== "then" && name in target) sink?.push(`call ${file.slice(2, -3)}:${name}`);
          return target[name as string];
        },
      }),
  ]),
);

const RECORD = process.env.CATALOG_PARITY_RECORD === "1";
const FIXTURE = path.join(__dirname, "__fixtures__", "catalogOffParity.main.json");

/** Segunda-feira, 21/09/2026, 12:00 em São Paulo. */
const NOW = Date.UTC(2026, 8, 21, 15, 0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  vi.stubEnv("OPENCODE_GO_API", "sk-test-fake-key-000000");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  sink = null;
});

// ── Cenário ─────────────────────────────────────────────────────────────────

type Options = {
  /** `undefined` = a org nunca ouviu falar do módulo (único jeito que a `main` conhece). */
  catalog?: boolean;
  mode?: "suggest" | "autopilot";
};

async function seedOrg(t: TestConvex<typeof schema>, opts: Options) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const adminUserId = await ctx.db.insert("users", {});
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja Aurora",
      slug: "loja-aurora",
      settings: {
        timezone: "America/Sao_Paulo",
        currency: "BRL",
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8 },
        ...(opts.catalog === undefined ? {} : { modules: { catalog: opts.catalog } as never }),
      },
      createdAt: now,
      updatedAt: now,
    });
    const adminId = await ctx.db.insert("teamMembers", {
      organizationId, userId: adminUserId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    const org = (await ctx.db.get(organizationId))!;
    await ctx.db.patch(organizationId, {
      settings: { ...org.settings, aiConfig: { ...org.settings.aiConfig!, lgpdAck: { acceptedAt: now, acceptedBy: adminId } } },
    });
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Ana (IA)", role: "ai", type: "ai", status: "active",
      agentProfile: {
        kind: "attendant",
        mode: opts.mode ?? "autopilot",
        disclosureMode: "on_demand",
        followUps: { mode: "send" },
      },
      createdAt: now, updatedAt: now,
    });
    const configId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "meta", displayName: "Número", phoneNumberId: "555000111",
      status: "active", createdAt: now, updatedAt: now,
    });
    const boardId = await ctx.db.insert("boards", {
      organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, createdAt: now, updatedAt: now,
    });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, createdAt: now, updatedAt: now,
    });
    const contactId = await ctx.db.insert("contacts", {
      organizationId, firstName: "Cliente", phone: "5511988887777", tags: [], createdAt: now, updatedAt: now,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: "Cliente", contactId, boardId, stageId, assignedTo: agentId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active",
      lastActivityAt: now, createdAt: now, updatedAt: now,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId: configId, status: "active",
      lastInboundAt: now, messageCount: 0, createdAt: now, updatedAt: now,
    });
    return { organizationId, adminUserId, adminId, agentId, leadId, conversationId };
  });
}

type Seed = Awaited<ReturnType<typeof seedOrg>>;

/**
 * Registra o que o turno pede ao backend: tabela/índice de cada leitura, cada
 * escrita e (pelo `modules` acima) cada função chamada. `convexTest` recria
 * `global.Convex` a cada instância: ligar depois dele.
 */
function recordBackendOps() {
  const ops: string[] = [];
  const convex = (globalThis as unknown as { Convex: Record<"syscall" | "asyncSyscall", (op: string, args: string) => unknown> }).Convex;
  const tableOf = (a: { table?: string; id?: string }) => a.table ?? String(a.id ?? "").split(";")[1] ?? "?";
  for (const key of ["syscall", "asyncSyscall"] as const) {
    const original = convex[key];
    convex[key] = (op, json) => {
      if (sink === ops) {
        const a = JSON.parse(json);
        if (op === "1.0/get") ops.push(`get ${tableOf(a)}`);
        else if (op === "1.0/queryStream" || op === "1.0/queryPage") ops.push(`query ${a.query.source.indexName ?? a.query.source.tableName}`);
        else if (op === "1.0/insert") ops.push(`insert ${a.table}`);
        else if (op === "1.0/shallowMerge" || op === "1.0/replace" || op === "1.0/remove") ops.push(`write ${tableOf(a)}`);
      }
      return original(op, json);
    };
  }
  return { ops, start: () => void (sink = ops), stop: () => void (sink = null) };
}

type ToolCall = { name: string; args: Record<string, unknown> };

/** LLM roteirizado: a N-ésima requisição recebe a N-ésima resposta (a última se repete). */
function stubLlm(script: (ToolCall | string)[]) {
  const requests: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: unknown) => {
      if (!String(input).includes("/chat/completions")) throw new Error(`fetch inesperado: ${String(input)}`);
      requests.push(JSON.parse((init as { body: string }).body));
      const turn = script[Math.min(requests.length - 1, script.length - 1)];
      const message =
        typeof turn === "string"
          ? { role: "assistant", content: turn }
          : {
              role: "assistant",
              content: null,
              tool_calls: [{ id: `c${requests.length}`, type: "function", function: { name: turn.name, arguments: JSON.stringify(turn.args) } }],
            };
      return new Response(
        JSON.stringify({
          choices: [{ message, finish_reason: typeof turn === "string" ? "stop" : "tool_calls" }],
          usage: { prompt_tokens: 50, completion_tokens: 10 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
  return requests;
}

async function stored(t: TestConvex<typeof schema>) {
  return await t.run(async (ctx) => ({
    messages: (await ctx.db.query("messages").collect()).map((m) => ({
      direction: m.direction,
      senderType: m.senderType,
      internal: m.isInternal,
      contentType: m.contentType,
      content: m.content,
    })),
    handoffs: (await ctx.db.query("handoffs").collect()).map((h) => ({ reason: h.reason, summary: h.summary ?? null })),
  }));
}

const say = (t: TestConvex<typeof schema>, seed: Seed, content: string) =>
  t.run((ctx) =>
    ctx.db.insert("messages", {
      organizationId: seed.organizationId, conversationId: seed.conversationId, leadId: seed.leadId,
      direction: "inbound", senderType: "contact", content, contentType: "text", isInternal: false, createdAt: Date.now(),
    }),
  );

const reply = (text: string): ToolCall => ({ name: "replyToCustomer", args: { text } });

type Hook = (t: TestConvex<typeof schema>, seed: Seed) => Promise<void>;
type Run = Options & { extraSeed?: Hook };

async function setup(run: Run) {
  const t = convexTest(schema, modules);
  const recorder = recordBackendOps();
  const seed = await seedOrg(t, run);
  await run.extraSeed?.(t, seed);
  return { t, seed, recorder };
}

async function reactiveTurn(run: Run, question: string, script: (ToolCall | string)[]) {
  const { t, seed, recorder } = await setup(run);
  const messageId = await say(t, seed, question);
  await t.mutation(internal.attendant.internalEnqueueFromInbound, { messageId });
  const itemId = await t.run(async (ctx) => {
    const item = (await ctx.db.query("aiReplyQueue").collect()).find((i) => i.status === "pending")!;
    await ctx.db.patch(item._id, { nextAttemptAt: Date.now() - 1000 });
    return item._id;
  });
  const requests = stubLlm(script);
  recorder.start();
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: itemId });
  recorder.stop();
  return { t, seed, result: { requests, ...(await stored(t)), ops: recorder.ops } };
}

async function followUpTurn(run: Run) {
  const { t, seed, recorder } = await setup(run);
  await say(t, seed, "já já faço o pix da base matte");
  await t.mutation(internal.attendant.internalExecuteAttendantTool, {
    name: "scheduleFollowUp",
    argsJson: JSON.stringify({ title: "Cobrar comprovante", dueAtLocal: "2026-09-22T09:00", note: "ver se o comprovante chegou" }),
    organizationId: seed.organizationId,
    agentMemberId: seed.agentId,
    conversationId: seed.conversationId,
    leadId: seed.leadId,
  });
  const followUp = await t.run(async (ctx) => (await ctx.db.query("aiFollowUps").collect())[0]);
  vi.setSystemTime(followUp.nextFireAt ?? followUp.dueAt);
  await t.mutation(internal.attendantFollowUp.fire, { followUpId: followUp._id });
  const item = await t.run(async (ctx) =>
    (await ctx.db.query("aiReplyQueue").collect()).find((i) => i.origin === "follow_up" && i.status === "pending"),
  );
  expect(item, "o fire precisa enfileirar o turno de follow-up").toBeTruthy();
  const requests = stubLlm([reply("Oi! Conseguiu fazer o pix?")]);
  recorder.start();
  await t.action(internal.attendant.internalProcessQueueItem, { queueItemId: item!._id });
  recorder.stop();
  return { requests, ...(await stored(t)), ops: recorder.ops };
}

async function simulatorTurn(run: Run, followUp: boolean) {
  const { t, seed, recorder } = await setup(run);
  const requests = stubLlm([{ name: "consultarCatalogo", args: { busca: "base matte" } }, reply("Sai por R$ 25,00")]);
  recorder.start();
  const result = await t.withIdentity({ subject: `${seed.adminUserId}|s1` }).action(api.attendant.simulateAttendant, {
    organizationId: seed.organizationId,
    agentMemberId: seed.agentId,
    transcript: [{ role: "customer" as const, content: "quanto custa a base matte?" }],
    simulatedNow: NOW,
    ...(followUp ? { followUp: { title: "Cobrar comprovante", note: "ver se chegou" } } : {}),
  });
  recorder.stop();
  return { requests, result, ...(await stored(t)), ops: recorder.ops };
}

async function acceptedDraft(run: Run) {
  const { t, seed } = await reactiveTurn({ ...run, mode: "suggest" }, "vocês entregam?", [
    reply("Entregamos sim.\n\nO prazo é de 2 dias.\n\n[foto 1: Base]"),
  ]);
  const draft = await t.run(async (ctx) => (await ctx.db.query("messages").collect()).find((m) => m.isInternal && m.direction !== "inbound"));
  expect(draft, "o turno em modo sugestão precisa deixar um rascunho").toBeTruthy();
  const recorder = recordBackendOps();
  recorder.start();
  await t.withIdentity({ subject: `${seed.adminUserId}|s1` }).mutation(api.attendant.acceptAiDraft, {
    draftMessageId: draft!._id as Id<"messages">,
  });
  recorder.stop();
  return { ...(await stored(t)), ops: recorder.ops };
}

/** Cada ferramenta do catálogo pedida por um modelo "teimoso" com o módulo desligado. */
const SCENARIOS: Record<string, (run: Run) => Promise<unknown>> = {
  "reativo: preço digitado passa": async (run) =>
    (await reactiveTurn(run, "quanto custa a base matte?", [reply("Sai por R$ 25,00")])).result,
  "reativo: modelo chama as ferramentas do catálogo": async (run) =>
    (
      await reactiveTurn(run, "quero 2 bases matte", [
        { name: "consultarCatalogo", args: { busca: "base matte" } },
        { name: "montarPedido", args: { acao: "substituir", itens: [{ produto: "base matte", quantidade: 2 }] } },
        { name: "recomendarProdutos", args: { caracteristicas: ["seca"] } },
        reply("Vou confirmar com a equipe."),
      ])
    ).result,
  "reativo: repasse com resumo vazio": async (run) =>
    (
      await reactiveTurn(run, "tive um problema com a minha compra", [
        { name: "requestHandoff", args: { reason: "Pediu uma pessoa", summary: "" } },
        reply("Já chamei a equipe."),
      ])
    ).result,
  "turno de follow-up": followUpTurn,
  "simulador": (run) => simulatorTurn(run, false),
  "simulador de follow-up": (run) => simulatorTurn(run, true),
  "aceite de rascunho em parágrafos": acceptedDraft,
};

/** Ids do convex-test são contadores: só a tabela importa. */
const serialize = (value: unknown) => JSON.stringify(value, null, 2).replace(/\d+;(\w+)/g, "<id:$1>") + "\n";

// ── Testes ──────────────────────────────────────────────────────────────────

describe.runIf(RECORD)("gravação da referência (rodar NA `main`)", () => {
  test("grava a fixture", async () => {
    const captured: Record<string, unknown> = {};
    for (const [name, scenario] of Object.entries(SCENARIOS)) {
      vi.setSystemTime(NOW);
      captured[name] = await scenario({});
    }
    writeFileSync(FIXTURE, serialize(captured));
  }, 120_000);
});

describe.runIf(!RECORD)("catalogOffParity: módulo desligado = main", () => {
  const fixture = (): Record<string, unknown> => {
    expect(existsSync(FIXTURE), "fixture ausente: regenere a partir da main (cabeçalho deste arquivo)").toBe(true);
    return JSON.parse(readFileSync(FIXTURE, "utf8"));
  };

  test("a fixture cobre todos os cenários", () => {
    expect(Object.keys(fixture())).toEqual(Object.keys(SCENARIOS));
  });

  describe.each([
    ["sem a chave do módulo", undefined],
    ["com o módulo em false", false],
  ] as const)("%s", (_label, catalog) => {
    test.each(Object.keys(SCENARIOS))("%s", async (name) => {
      const captured = JSON.parse(serialize(await SCENARIOS[name]({ catalog })));
      const expected = fixture()[name] as typeof captured;
      // Campo a campo primeiro: o diff aponta o que mudou.
      for (const key of Object.keys(expected)) expect(captured[key], `${name} → ${key}`).toEqual(expected[key]);
      expect(serialize(captured)).toBe(serialize(expected));
    });
  });

  test("a referência não lê tabela nem chama função do catálogo", () => {
    const ops = Object.values(fixture()).flatMap((s) => (s as { ops: string[] }).ops);
    expect(ops.length).toBeGreaterThan(50);
    expect(ops.filter((op) => /catalog/i.test(op))).toEqual([]);
  });

  test("o registrador enxerga o catálogo quando ele está ligado (o guard não é cego)", async () => {
    const { result } = await reactiveTurn({ catalog: true }, "quanto custa a base matte?", [reply("Vou ver.")]);
    expect(result.ops.filter((op) => /catalog/i.test(op))).not.toEqual([]);
  });
});
