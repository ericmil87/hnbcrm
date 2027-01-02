/// <reference types="vite/client" />
/**
 * Mudança em muitos leads pelo Copiloto (`lib/copilotLeadBatch.ts`): até 5 escritas diretas por pedido e um cartão único
 * para mover muitos. Caso 54 do plano do Copiloto, na rota real do turno com o modelo simulado.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { COPILOT_WRITE_TOOLS } from "./lib/agentTools";
import { DEFAULT_PERMISSIONS } from "./lib/permissions";
import { wrapUntrustedJson } from "./lib/promptEnvelope";
import { AUTO_WRITE_TOOLS, autoTurnAllowsTool } from "./lib/telegramAssistant";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 28, 15);
const MAX_BATCH = 50;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Out = any;
type Call = { name: string; args: Record<string, unknown> };
type Round = Call[] | string;

let t: TestConvex<typeof schema>;
let rounds: Round[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("OPENROUTER_API_KEY", "sk-or-FAKE-test-key");
  vi.stubEnv("LLM_PLATFORM_ORDER", "openrouter-only");
  rounds = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input).includes("openrouter")) return new Response("{}", { status: 200 });
      return new Response(sse(rounds.shift() ?? "Ok."), { status: 200, headers: { "Content-Type": "text/event-stream" } });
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

/** Uma resposta do modelo: texto, ou várias ferramentas no MESMO passo. */
function sse(round: Round): string {
  const delta =
    typeof round === "string"
      ? { content: round }
      : { tool_calls: round.map((c, index) => ({ index, id: `call_${index}`, function: { name: c.name, arguments: JSON.stringify(c.args) } })) };
  const frames = [
    { choices: [{ delta, finish_reason: null }] },
    { choices: [{ delta: {}, finish_reason: typeof round === "string" ? "stop" : "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
  ];
  return [...frames.map((f) => JSON.stringify(f)), "[DONE]"].map((f) => `data: ${f}\n\n`).join("");
}

async function seed(opts: { memberScope?: boolean } = {}) {
  const s = await t.run(async (ctx) => {
    const now = Date.now();
    const base = { createdAt: now, updatedAt: now };
    const settings = { timezone: "America/Sao_Paulo", currency: "BRL" };
    const organizationId = await ctx.db.insert("organizations", { name: "Estúdio Aurora", slug: "estudio-aurora", settings, ...base });
    const member = async (name: string, role: "admin" | "manager" | "agent", permissions?: typeof DEFAULT_PERMISSIONS.manager) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.com` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role, type: "human", status: "active", ...(permissions ? { permissions } : {}), ...base,
      });
      return { userId, memberId };
    };
    const marta = await member("Marta", "admin");
    // Gerente rebaixado de propósito para "só os próprios": é quem a regra de `recordAccess.ts` restringe.
    const rui = await member("Rui", "manager", { ...DEFAULT_PERMISSIONS.manager, leads: "edit_own" });
    const luz = await member("Luz", "agent");
    await ctx.db.patch(organizationId, {
      settings: {
        ...settings,
        ...(opts.memberScope ? { modules: { memberScope: true } } : {}),
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: now, acceptedBy: marta.memberId } },
      },
    });
    const board = async (name: string, order: number, stages: string[]) => {
      const boardId = await ctx.db.insert("boards", { organizationId, name, color: "#6366f1", isDefault: order === 0, order, ...base });
      const ids: Record<string, Id<"stages">> = {};
      for (const [i, stage] of stages.entries()) {
        ids[stage] = await ctx.db.insert("stages", {
          organizationId, boardId, name: stage, color: "#6366f1", order: i, isClosedWon: stage === "Ganho", isClosedLost: stage === "Perdido", ...base,
        });
      }
      // Explícita: `t.run` devolve os objetos com as chaves em ordem alfabética.
      return { boardId, ids, first: ids[stages[0]] };
    };
    const sales = await board("Vendas", 0, ["Novo", "Proposta", "Ganho", "Perdido"]);
    const after = await board("Pós-venda", 1, ["Entrada", "Perdido"]);
    const support = await board("Suporte", 2, ["Aberto"]);
    // `scheduleWebhookEvent` só agenda com um webhook ativo.
    await ctx.db.insert("webhooks", {
      organizationId, name: "Integração", url: "https://example.com/hook", events: ["*"], secret: "fake-hmac-secret-1", isActive: true, ...base,
    });
    return { organizationId, marta, rui, luz, sales, after, support };
  });
  return s;
}
type Seed = Awaited<ReturnType<typeof seed>>;
type Who = "marta" | "rui" | "luz";
type LeadOpts = { board?: "sales" | "after" | "support"; stage?: string; assignedTo?: Id<"teamMembers">; title?: string; closed?: boolean };

async function addLeads(s: Seed, total: number, opts: LeadOpts = {}): Promise<Id<"leads">[]> {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const board = s[opts.board ?? "sales"];
    const stageId = opts.stage ? board.ids[opts.stage] : board.first;
    const out: Id<"leads">[] = [];
    for (let n = 1; n <= total; n++) {
      out.push(
        await ctx.db.insert("leads", {
          organizationId: s.organizationId, title: opts.title ?? `Cliente ${n}`, boardId: board.boardId, stageId, value: 100, currency: "BRL",
          priority: "medium", temperature: "cold", tags: [], customFields: {}, conversationStatus: "new", lastActivityAt: now, createdAt: now, updatedAt: now,
          ...(opts.assignedTo ? { assignedTo: opts.assignedTo } : {}),
          ...(opts.closed ? { closedAt: now, closedType: "lost" as const, closedReason: "sumiu" } : {}),
        })
      );
    }
    return out;
  });
}

const threads = new Map<string, Id<"copilotThreads">>();
beforeEach(() => threads.clear());
async function threadOf(s: Seed, who: Who) {
  const known = threads.get(who);
  if (known) return known;
  const id: Id<"copilotThreads"> = await t.mutation(internal.copilot.internalGetOrCreateThread, { organizationId: s.organizationId, memberId: s[who].memberId });
  threads.set(who, id);
  return id;
}

/** Um pedido da pessoa pela rota do painel: o resultado de cada ferramenta, na ordem. */
async function ask(s: Seed, who: Who, ...script: Round[]): Promise<Out[]> {
  const threadId = await threadOf(s, who);
  vi.setSystemTime(Date.now() + 60_000);
  const startedAt = Date.now();
  rounds.push(...script, "Pronto.");
  const res = await t.withIdentity({ subject: `${s[who].userId}|s1` }).fetch("/api/copilot/stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ organizationId: s.organizationId, threadId, message: "mova todos os leads parados para Perdido" }),
  });
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('"type":"done"');
  const messages = await t.run((ctx) =>
    ctx.db
      .query("copilotMessages")
      .withIndex("by_thread_and_created", (q) => q.eq("threadId", threadId).gte("createdAt", startedAt))
      .collect()
  );
  return messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content.slice(m.content.indexOf("{"), m.content.lastIndexOf("}") + 1)));
}

const move = (leadId: string, stageName = "Proposta", reason?: string): Call => ({ name: "moveLead", args: { leadId, stageName, ...(reason ? { reason } : {}) } });
const batch = (leadIds: string[], stageName = "Proposta", reason?: string): Call => ({ name: "moveLeadsBatch", args: { leadIds, stageName, ...(reason ? { reason } : {}) } });
const statuses = (results: Out[]) => results.map((r) => r.status ?? r.error);
const pendings = () => t.run((ctx) => ctx.db.query("pendingActions").collect());
const leadsIn = (stageId: Id<"stages">) => t.run(async (ctx) => (await ctx.db.query("leads").collect()).filter((l) => l.stageId === stageId));
const confirm = (s: Seed, id: Id<"pendingActions">, who: Who = "marta") =>
  t.withIdentity({ subject: `${s[who].userId}|s1` }).mutation(api.copilot.confirmPendingAction, { pendingActionId: id, acceptsExpired: true });
async function events(name: string) {
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  return jobs.filter((j) => (j.args[0] as { event?: string } | undefined)?.event === name);
}
const CARD = "confirmacao_necessaria";
const LIMIT = "limite_por_pedido";
const MOVED = "movido";

describe("caso 54: mover muitos leads vira um cartão único", () => {
  test("23 leads parados: um cartão com a lista inteira; confirmar move os 23", async () => {
    const s = await seed();
    const leads = await addLeads(s, 23);
    const results = await ask(s, "marta", [{ name: "listLeads", args: { stageName: "Novo", limit: 50 } }], [batch(leads, "Perdido", "sem resposta")]);
    expect(results[0].count).toBe(23);
    expect(results[1].status).toBe(CARD);
    expect(results[1].validade).toMatch(/^15 minutos \(até \d\d:\d\d de \d\d\/\d\d\)$/);
    // A lista vai no cartão; o modelo já tem os ids nos argumentos dele.
    expect(results[1].preview).toContain("lista dos 23 leads");
    expect(results[1].preview).not.toContain("Cliente 7");

    const [card, ...others] = await pendings();
    expect(others).toEqual([]);
    const [header, ...bodies] = card.preview.split("\n\n");
    expect(bodies).toHaveLength(1);
    expect(header.split("\n")).toEqual([
      "Mover 23 leads para «Perdido»",
      "Fecha 23 leads como perdidos.",
      "Motivo: sem resposta",
      "As integrações ligadas à empresa serão avisadas de cada mudança.",
      "Mover não envia mensagem aos clientes; retornos já agendados do Atendente IA continuam valendo.",
    ]);
    expect(bodies[0].split("\n")).toEqual(leads.map((_, i) => `${i + 1}. Cliente ${i + 1} (em «Novo»)`));
    expect(await leadsIn(s.sales.ids.Novo)).toHaveLength(23);
    expect(await events("lead.lost")).toHaveLength(0);

    const outcome = await confirm(s, card._id);
    expect(outcome).toEqual({ ok: true, message: "23 leads movidos para «Perdido»" });
    const moved = await leadsIn(s.sales.ids.Perdido);
    expect(moved).toHaveLength(23);
    expect(new Set(moved.map((l) => `${l.closedType}|${l.closedReason}`))).toEqual(new Set(["lost|sem resposta"]));
    expect(await events("lead.stage_changed")).toHaveLength(23);
    expect(await events("lead.lost")).toHaveLength(23);
    const { audits, activities, messages } = await t.run(async (ctx) => ({
      audits: (await ctx.db.query("auditLogs").collect()).filter((a) => a.action === "move"),
      activities: (await ctx.db.query("activities").collect()).filter((a) => a.type === "stage_change"),
      messages: await ctx.db.query("messages").collect(),
    }));
    expect(audits.filter((a) => a.entityType === "lead")).toHaveLength(23);
    expect(activities).toHaveLength(23);
    expect(messages).toEqual([]);
    const summary = audits.filter((a) => a.entityType === "pendingAction");
    expect(summary).toHaveLength(1);
    expect(summary[0]).toMatchObject({ entityId: card._id, actorId: s.marta.memberId, actorType: "human", metadata: { via: "copilot", moved: 23, skipped: 0 } });
    await expect(confirm(s, card._id)).rejects.toThrow(/já resolvida/);
  });

  test("leads de dois funis: cada um vai para a etapa do funil dele, e o cartão diz o funil", async () => {
    const s = await seed();
    const [a] = await addLeads(s, 1, { title: "Bia" });
    const [b] = await addLeads(s, 1, { title: "Caio", board: "after" });
    const [c] = await addLeads(s, 1, { title: "Davi", board: "support" });
    await ask(s, "marta", [batch([a, b, c], "perdido", "sumiu")]);
    const [card] = await pendings();
    expect(card.preview).toContain("Mover 2 leads para «Perdido»\n");
    expect(card.preview).toContain("Ficaram de fora: 1 em funil sem a etapa «Perdido».");
    expect(card.preview.split("\n\n")[1]).toBe("1. Bia (em «Novo», funil «Vendas»)\n2. Caio (em «Entrada», funil «Pós-venda»)");
    await confirm(s, card._id);
    expect(await leadsIn(s.sales.ids.Perdido)).toHaveLength(1);
    expect(await leadsIn(s.after.ids.Perdido)).toHaveLength(1);
    expect(await leadsIn(s.support.ids.Aberto)).toHaveLength(1);
  });

  test("o motivo de fechamento vai só para o movimento que fecha", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.after.ids.Perdido, { isClosedLost: false }));
    const [a] = await addLeads(s, 1, { title: "Bia" });
    const [b] = await addLeads(s, 1, { title: "Caio", board: "after" });
    await ask(s, "marta", [batch([a, b], "Perdido", "sumiu")]);
    const [card] = await pendings();
    await confirm(s, card._id);
    const { activities, leads } = await t.run(async (ctx) => ({
      activities: (await ctx.db.query("activities").collect()).filter((x) => x.type === "stage_change"),
      leads: [await ctx.db.get(a), await ctx.db.get(b)],
    }));
    expect(leads.map((l) => l!.closedReason)).toEqual(["sumiu", undefined]);
    const reasonOf = (id: Id<"leads">) => activities.find((x) => x.leadId === id)!.metadata?.closedReason;
    expect([reasonOf(a), reasonOf(b)]).toEqual(["sumiu", undefined]);
  });

  test("motivo padronizado (lossReasonKey) no lote: aparece no cartão e é gravado só em quem fecha como perdido", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.after.ids.Perdido, { isClosedLost: false }));
    const [a] = await addLeads(s, 1, { title: "Bia" });
    const [b] = await addLeads(s, 1, { title: "Caio", board: "after" });
    // Só a chave, sem texto: basta para a etapa de perda.
    const results = await ask(s, "marta", [{ name: "moveLeadsBatch", args: { leadIds: [a, b], stageName: "Perdido", lossReasonKey: "price" } }]);
    expect(results[0].error).toBeUndefined();
    const [card] = await pendings();
    expect(card.preview).toContain("Motivo: Preço");
    await confirm(s, card._id);
    const leads = await t.run(async (ctx) => [await ctx.db.get(a), await ctx.db.get(b)]);
    expect(leads.map((l) => l!.lossReasonKey)).toEqual(["price", undefined]);
  });

  test("leads de várias etapas: a primeira linha diz o que faz; o resumo por origem vem antes da lista", async () => {
    const s = await seed();
    const novos = await addLeads(s, 2);
    const propostas = await addLeads(s, 3, { stage: "Proposta" });
    await ask(s, "marta", [batch([...novos, ...propostas], "Perdido", "sumiu")]);
    const [card] = await pendings();
    const header = card.preview.split("\n\n")[0].split("\n");
    expect(header[0]).toBe("Mover 5 leads para «Perdido»");
    expect(header.at(-1)).toBe("Saem de: 2 de «Novo», 3 de «Proposta».");
  });

  test("etapa aberta: reabrir aparece no cartão, sem falar em perda", async () => {
    const s = await seed();
    const closed = await addLeads(s, 2, { stage: "Perdido", closed: true });
    const open = await addLeads(s, 1);
    await ask(s, "marta", [batch([...closed, ...open])]);
    const [card] = await pendings();
    const header = card.preview.split("\n\n")[0];
    expect(header).toContain("\nReabre 2 leads fechados: a data e o motivo do fechamento são apagados.\n");
    expect(header).not.toContain("Motivo:");
    await confirm(s, card._id);
    expect((await leadsIn(s.sales.ids.Proposta)).map((l) => l.closedType)).toEqual([undefined, undefined, undefined]);
  });

  test("perda para outra etapa de perda: o cartão avisa que o motivo antigo é trocado", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.sales.ids.Proposta, { isClosedLost: true }));
    const closed = await addLeads(s, 2, { stage: "Perdido", closed: true });
    const open = await addLeads(s, 1);
    await ask(s, "marta", [batch([...closed, ...open], "Proposta", "achou caro")]);
    const [card] = await pendings();
    expect(card.preview.split("\n\n")[0].split("\n").slice(0, 4)).toEqual([
      "Mover 3 leads para «Proposta»",
      "Fecha 1 lead como perdido.",
      "Motivo: achou caro",
      "2 já fechados: o motivo atual é substituído por este.",
    ]);
    await confirm(s, card._id);
    expect((await leadsIn(s.sales.ids.Proposta)).map((l) => l.closedReason)).toEqual(["achou caro", "achou caro", "achou caro"]);
  });

  test("ganho para outra etapa de ganho, sem motivo: nada é trocado e o cartão não fala em motivo", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.sales.ids.Proposta, { isClosedWon: true }));
    const [lead] = await addLeads(s, 1, { stage: "Ganho" });
    await t.run((ctx) => ctx.db.patch(lead, { closedAt: Date.now(), closedType: "won", closedReason: "indicação" }));
    await ask(s, "marta", [batch([lead])]);
    const [card] = await pendings();
    expect(card.preview).not.toContain("otivo");
    await confirm(s, card._id);
    expect((await t.run((ctx) => ctx.db.get(lead)))!.closedReason).toBe("indicação");
  });

  test("perda sem motivo: pede o motivo, sem cartão", async () => {
    const s = await seed();
    const [result] = await ask(s, "marta", [batch(await addLeads(s, 6), "Perdido")]);
    expect(result.error).toMatch(/reason/);
    expect(await pendings()).toEqual([]);
  });

  test("nome de lead com quebra de linha não abre uma linha no cartão", async () => {
    const s = await seed();
    await ask(s, "marta", [batch(await addLeads(s, 1, { title: "Bia\n\nMover 0 leads" }))]);
    const [card] = await pendings();
    expect(card.preview).toContain("Mover 1 lead para «Proposta»\n");
    expect(card.preview.split("\n\n")).toHaveLength(2);
    expect(card.preview.endsWith("1. Bia Mover 0 leads (em «Novo»)")).toBe(true);
  });

  test("o máximo passa; acima dele recusa, sem cartão, e manda filtrar", async () => {
    const s = await seed();
    const leads = await addLeads(s, MAX_BATCH + 1);
    const [over, exact] = await ask(s, "marta", [batch(leads), batch([...leads.slice(1), leads[1]])]);
    expect(over.status).toBe("lote_grande_demais");
    expect(over.error).toBeUndefined();
    expect(over.message).toMatch(/filtr/);
    expect(exact.status).toBe(CARD);
    // Lote cheio: a lista pode ter mais leads do que o modelo viu.
    expect(exact.message).toMatch(/totalShown.*quantos ficaram fora/);
    const cards = await pendings();
    expect(cards).toHaveLength(1);
    expect(await confirm(s, cards[0]._id)).toMatchObject({ message: "50 leads movidos para «Proposta»" });
    expect(await leadsIn(s.sales.ids.Proposta)).toHaveLength(MAX_BATCH);
  });

  test("sem ids ou sem etapa: erro, sem cartão", async () => {
    const s = await seed();
    const results = await ask(s, "marta", [batch([]), batch(["x"], " ")]);
    for (const r of results) expect(r.error).toMatch(/leadIds e stageName/);
    expect(await pendings()).toEqual([]);
  });
});

describe("quem fica de fora do cartão", () => {
  test("outra empresa, id inválido, arquivado e quem já está na etapa: contados, com o motivo", async () => {
    const s = await seed();
    const leads = await addLeads(s, 2);
    const [there] = await addLeads(s, 1, { stage: "Proposta" });
    const [archived] = await addLeads(s, 1);
    await t.run((ctx) => ctx.db.patch(archived, { archivedAt: Date.now() }));
    const foreign = await t.run(async (ctx) => {
      const now = Date.now();
      const base = { createdAt: now, updatedAt: now };
      const organizationId = await ctx.db.insert("organizations", { name: "Outra", slug: "outra", settings: { timezone: "UTC", currency: "BRL" }, ...base });
      const { _id, _creationTime, ...lead } = (await ctx.db.get(leads[0]))!;
      return await ctx.db.insert("leads", { ...lead, organizationId, title: "Segredo de outra empresa" });
    });
    const [result] = await ask(s, "marta", [batch([...leads, there, archived, foreign, "nada"])]);
    const [card] = await pendings();
    const line = "Ficaram de fora: 1 já em «Proposta», 1 arquivado, 2 não encontrados.";
    expect(card.preview).toContain("Mover 2 leads para «Proposta»\n");
    expect(card.preview).toContain(line);
    expect(result.preview).toContain(line);
    expect(JSON.stringify([card, result])).not.toContain("Segredo");
    await confirm(s, card._id);
    expect((await t.run((ctx) => ctx.db.get(foreign)))!.stageId).toBe(s.sales.ids.Novo);
  });

  test("todos de fora: nenhum cartão, com o motivo", async () => {
    const s = await seed();
    const [result] = await ask(s, "marta", [batch(await addLeads(s, 6, { stage: "Proposta" }))]);
    expect(result).toMatchObject({ status: "nada_a_mover" });
    expect(result.message).toContain("6 já em «Proposta»");
    expect(await pendings()).toEqual([]);
  });

  test("gerente com 'só os próprios': o lead do colega fica de fora", async () => {
    const s = await seed();
    const own = await addLeads(s, 2, { assignedTo: s.rui.memberId });
    const others = await addLeads(s, 3, { assignedTo: s.marta.memberId });
    await ask(s, "rui", [batch([...own, ...others])]);
    const [card] = await pendings();
    expect(card.preview).toContain("Mover 2 leads");
    expect(card.preview).toContain("3 sem permissão para alterar");
  });

  test("carteira por responsável: lead de outra carteira responde como inexistente", async () => {
    const s = await seed({ memberScope: true });
    const own = await addLeads(s, 2, { assignedTo: s.luz.memberId });
    const others = await addLeads(s, 2, { assignedTo: s.marta.memberId, title: "Carteira da Marta" });
    const [result] = await ask(s, "luz", [batch([...own, ...others])]);
    const [card] = await pendings();
    expect(card.preview).toContain("2 não encontrados");
    expect(JSON.stringify([card, result])).not.toContain("Carteira da Marta");
  });
});

describe("a confirmação confere tudo de novo", () => {
  async function propose(s: Seed, who: Who, leads: Id<"leads">[], stageName = "Proposta", reason?: string) {
    const [result] = await ask(s, who, [batch(leads, stageName, reason)]);
    expect(result.status).toBe(CARD);
    return result.pendingActionId as Id<"pendingActions">;
  }

  test("lead apagado, movido, arquivado ou já na etapa: pulado, com a contagem", async () => {
    const s = await seed();
    const [deleted, moved, archived, there, ok] = await addLeads(s, 5);
    const id = await propose(s, "marta", [deleted, moved, archived, there, ok]);
    await t.run(async (ctx) => {
      await ctx.db.delete(deleted);
      await ctx.db.patch(moved, { stageId: s.sales.ids.Ganho });
      await ctx.db.patch(archived, { archivedAt: Date.now() });
      await ctx.db.patch(there, { stageId: s.sales.ids.Proposta });
    });
    expect(await confirm(s, id)).toEqual({
      ok: true,
      message: [
        "1 lead movido para «Proposta», 4 pulados.",
        "Ficaram de fora:",
        "1 não encontrado: Cliente 1",
        "1 mudou de etapa depois do cartão: Cliente 2",
        "1 arquivado: Cliente 3",
        "1 já em «Proposta»: Cliente 4",
      ].join("\n"),
    });
    expect((await t.run((ctx) => ctx.db.get(moved)))!.stageId).toBe(s.sales.ids.Ganho);
    const audit = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).find((a) => a.entityType === "pendingAction"));
    expect(audit?.metadata).toMatchObject({ moved: 1, skipped: 4 });
    expect(audit?.description).not.toContain("Cliente");
  });

  test("muitos pulados: até 10 nomes, o resto em contagem, sem telefone nem e-mail", async () => {
    const s = await seed();
    const leads = await addLeads(s, 15);
    await t.run(async (ctx) => {
      await ctx.db.patch(leads[0], { title: "Bia +55 11 98765-4321" });
      await ctx.db.patch(leads[1], { title: "Caio caio@example.com" });
    });
    const id = await propose(s, "marta", leads);
    await t.run(async (ctx) => {
      for (const lead of leads.slice(0, 12)) await ctx.db.patch(lead, { archivedAt: Date.now() });
      await ctx.db.patch(leads[12], { stageId: s.sales.ids.Ganho });
    });
    const { message } = (await confirm(s, id)) as { message: string };
    expect(message.split("\n")).toEqual([
      "2 leads movidos para «Proposta», 13 pulados.",
      "Ficaram de fora:",
      "12 arquivados: Bia •••4321, Caio (e-mail), Cliente 3, Cliente 4, Cliente 5, Cliente 6, Cliente 7, Cliente 8, Cliente 9, Cliente 10 e mais 2",
      "1 mudou de etapa depois do cartão",
    ]);
  });

  test("título longo com e-mail ou telefone no ponto do corte: mascarado antes de cortar", async () => {
    const s = await seed();
    const leads = await addLeads(s, 7);
    await t.run(async (ctx) => {
      await ctx.db.patch(leads[0], { title: "Pedido de cem canecas personalizadas, maria.oliveira@empresa.example.com" });
      await ctx.db.patch(leads[1], { title: "Pedido de cem canecas personalizadas para festa, 11 98765-4321" });
      await ctx.db.patch(leads[2], { title: "Pedido de cem canecas personalizadas para a festa de fim de ano da turma" });
    });
    const id = await propose(s, "marta", leads);
    await t.run(async (ctx) => {
      for (const lead of leads.slice(0, 3)) await ctx.db.patch(lead, { archivedAt: Date.now() });
    });
    const { message } = (await confirm(s, id)) as { message: string };
    expect(message.split("\n").at(-1)).toBe(
      "3 arquivados: Pedido de cem canecas personalizadas, (e-mail), Pedido de cem canecas personalizadas para festa, •••4321, " +
        "Pedido de cem canecas personalizadas para a festa de fim de…"
    );
  });

  test("etapa removida ou que passou a fechar: nada muda e o cartão continua aberto", async () => {
    const s = await seed();
    const leads = await addLeads(s, 6);
    const id = await propose(s, "marta", leads);
    await t.run((ctx) => ctx.db.patch(s.sales.ids.Proposta, { isClosedLost: true }));
    await expect(confirm(s, id)).rejects.toThrow(/Nenhum lead foi movido.*etapa de destino/);
    await t.run((ctx) => ctx.db.delete(s.sales.ids.Proposta));
    await expect(confirm(s, id)).rejects.toThrow(/Nenhum lead foi movido.*etapa de destino/);
    expect(await leadsIn(s.sales.ids.Novo)).toHaveLength(6);
    expect((await pendings())[0].status).toBe("pending");
  });

  test("etapa renomeada depois do cartão: não move para um nome que a pessoa não viu", async () => {
    const s = await seed();
    const id = await propose(s, "marta", await addLeads(s, 6));
    await t.run((ctx) => ctx.db.patch(s.sales.ids.Proposta, { name: "Contrato assinado" }));
    await expect(confirm(s, id)).rejects.toThrow(/Nenhum lead foi movido.*etapa de destino/);
    expect(await leadsIn(s.sales.ids.Novo)).toHaveLength(6);
    // Só a caixa mudou: é o mesmo nome.
    await t.run((ctx) => ctx.db.patch(s.sales.ids.Proposta, { name: "PROPOSTA" }));
    expect(await confirm(s, id)).toMatchObject({ ok: true });
  });

  test("perdeu a permissão de editar: recusa", async () => {
    const s = await seed();
    const id = await propose(s, "rui", await addLeads(s, 6));
    await t.run((ctx) => ctx.db.patch(s.rui.memberId, { permissions: { ...DEFAULT_PERMISSIONS.manager, leads: "view_all" } }));
    await expect(confirm(s, id, "rui")).rejects.toThrow(/não tem mais permissão/);
    expect(await leadsIn(s.sales.ids.Novo)).toHaveLength(6);
  });

  test("lead que passou para um colega: pulado para quem só edita os próprios e para quem só vê a carteira", async () => {
    const s = await seed({ memberScope: true });
    const [a, b] = await addLeads(s, 2, { assignedTo: s.rui.memberId });
    const byRui = await propose(s, "rui", [a, b]);
    await t.run((ctx) => ctx.db.patch(a, { assignedTo: s.marta.memberId }));
    expect(await confirm(s, byRui, "rui")).toMatchObject({ message: "1 lead movido para «Proposta», 1 pulado.\nFicaram de fora:\n1 sem permissão para alterar: Cliente 1" });

    const [c, d] = await addLeads(s, 2, { assignedTo: s.luz.memberId });
    const byLuz = await propose(s, "luz", [c, d]);
    await t.run((ctx) => ctx.db.patch(c, { assignedTo: s.marta.memberId }));
    expect(await confirm(s, byLuz, "luz")).toMatchObject({ message: "1 lead movido para «Proposta», 1 pulado.\nFicaram de fora:\n1 não encontrado: Cliente 1" });
  });

  test("pelo botão do Telegram, a auditoria diz de onde veio", async () => {
    const s = await seed();
    const id = await propose(s, "marta", await addLeads(s, 6));
    await t.mutation(internal.copilot.internalConfirmPendingAction, { pendingActionId: id, memberId: s.marta.memberId });
    const audits = await t.run(async (ctx) => (await ctx.db.query("auditLogs").collect()).filter((a) => a.action === "move"));
    expect(audits).toHaveLength(7);
    expect(new Set(audits.map((a) => a.metadata?.via))).toEqual(new Set(["telegram"]));
  });
});

describe("até 5 escritas diretas em leads por pedido", () => {
  test("a 6ª não escreve e manda usar o cartão; o cartão com o que falta sai no mesmo pedido", async () => {
    const s = await seed();
    const leads = await addLeads(s, 8);
    const results = await ask(s, "marta", ...leads.slice(0, 6).map((id) => [move(id)]), [batch(leads.slice(5))]);
    expect(statuses(results)).toEqual([MOVED, MOVED, MOVED, MOVED, MOVED, LIMIT, CARD]);
    expect(results[5].error).toBeUndefined();
    expect(results[5].message).toContain("moveLeadsBatch");
    expect(results[5].message).toContain("As 5 já feitas");
    expect(await leadsIn(s.sales.ids.Proposta)).toHaveLength(5);
    expect((await pendings())[0].preview).toContain("Mover 3 leads");
  });

  test("8 chamadas no mesmo passo do modelo: 5 escrevem", async () => {
    const s = await seed();
    const results = await ask(s, "marta", (await addLeads(s, 8)).map((id) => move(id)));
    expect(statuses(results)).toEqual([MOVED, MOVED, MOVED, MOVED, MOVED, LIMIT, LIMIT, LIMIT]);
    expect(await leadsIn(s.sales.ids.Proposta)).toHaveLength(5);
  });

  test("mover, editar e atribuir somam; o que não mudou nada e o que deu erro não contam", async () => {
    const s = await seed();
    const [a, b, c] = await addLeads(s, 3);
    const edit = (leadId: string, value: number): Call => ({ name: "updateLead", args: { leadId, value } });
    const assign = (leadId: string): Call => ({ name: "assignLead", args: { leadId, memberName: "Luz" } });
    const results = await ask(s, "marta", [
      move(a), move(a), move("nada"), edit(a, 100), edit(a, 7), assign(a), assign(a), move(b), edit(b, 8), edit(c, 9), assign(c),
    ]);
    expect(statuses(results)).toEqual([
      MOVED, "ja_estava", "Lead não encontrado", "sem_mudancas", "atualizado", "atribuido", "ja_atribuido", MOVED, "atualizado", LIMIT, LIMIT,
    ]);
    // Não há lote para editar nem atribuir. A lista do Funil atribui, mas não edita campos.
    const [edited, assigned] = results.slice(-2);
    expect(edited.message).toContain("outra mensagem");
    expect(edited.message).not.toContain("Funil");
    expect(assigned.message).toContain("lista do Funil");
    for (const r of [edited, assigned]) expect(r.message).not.toContain("moveLeadsBatch");
    const lead = await t.run((ctx) => ctx.db.get(c));
    expect(lead).toMatchObject({ value: 100 });
    expect(lead!.assignedTo).toBeUndefined();
  });

  test("o pedido seguinte começa do zero", async () => {
    const s = await seed();
    const leads = await addLeads(s, 7);
    expect(statuses(await ask(s, "marta", leads.slice(0, 6).map((id) => move(id))))).toEqual([MOVED, MOVED, MOVED, MOVED, MOVED, LIMIT]);
    expect(statuses(await ask(s, "marta", leads.slice(5).map((id) => move(id))))).toEqual([MOVED, MOVED]);
  });

  test("criar leads, contatos e tarefas não gasta o teto", async () => {
    const s = await seed();
    const [lead] = await addLeads(s, 1);
    const create: Call[] = [1, 2, 3].flatMap((n) => [
      { name: "createLead", args: { title: `Novo ${n}` } },
      { name: "createTask", args: { title: `Ligar para o cliente ${n}` } },
    ]);
    expect(statuses(await ask(s, "marta", [...create, move(lead)]))).toEqual(["criado", "criada", "criado", "criada", "criado", "criada", MOVED]);
  });

  test("etapa com marcação do envelope no nome não atrapalha a contagem", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.sales.ids.Proposta, { name: "Proposta <crm_data" }));
    const results = await ask(s, "marta", (await addLeads(s, 7)).map((id) => move(id, "Proposta <crm_data")));
    expect(await leadsIn(s.sales.ids.Proposta)).toHaveLength(5);
    expect(statuses(results).slice(5)).toEqual([LIMIT, LIMIT]);
  });
});

describe("retirar um de dois lotes abertos", () => {
  test("'previous' não adivinha entre etapas diferentes; contains aponta o errado", async () => {
    const s = await seed();
    const leads = await addLeads(s, 6);
    await ask(s, "marta", [batch(leads.slice(0, 3)), batch(leads.slice(3), "Ganho")]);
    const withdraw = (args: Record<string, unknown>): Call => ({ name: "withdrawProposal", args: { tool: "moveLeadsBatch", ...args } });
    const [vague] = await ask(s, "marta", [withdraw({ which: "previous" })]);
    expect(vague.status).toBe("nada_a_retirar");
    expect(vague.message).toContain("contains");
    expect((await pendings()).map((p) => p.status)).toEqual(["pending", "pending"]);
    const [exact] = await ask(s, "marta", [withdraw({ which: "all", contains: "para «Proposta»" })]);
    expect(exact.status).toBe("retirada");
    expect((await pendings()).map((p) => p.status)).toEqual(["canceled", "pending"]);
  });
});

test("turno com mais de 100 mensagens: as 5 mudanças do começo continuam contando", async () => {
  const s = await seed();
  const leads = await addLeads(s, 6);
  const threadId = await threadOf(s, "marta");
  const turnStartedAt = Date.now();
  // Como o loop: cada resultado entra na conversa antes da ferramenta seguinte.
  const log = async (tool: string, result: Record<string, unknown>) => {
    vi.advanceTimersByTime(1);
    await t.mutation(internal.copilot.internalAppendMessage, {
      threadId, organizationId: s.organizationId, role: "tool", content: wrapUntrustedJson(`resultado de ${tool}`, result), toolCallId: "c",
    });
  };
  const run = async (id: Id<"leads">): Promise<Out> => {
    const result = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "moveLead", argsJson: JSON.stringify(move(id).args), organizationId: s.organizationId, memberId: s.marta.memberId, threadId, turnStartedAt,
    });
    await log("moveLead", result);
    return result;
  };
  for (const id of leads.slice(0, 5)) expect((await run(id)).status).toBe(MOVED);
  for (let i = 0; i < 120; i++) await log("listLeads", { leads: [] });
  expect((await run(leads[5])).status).toBe(LIMIT);
  expect(await leadsIn(s.sales.ids.Proposta)).toHaveLength(5);
});

describe("modo automático do Telegram", () => {
  test("a ferramenta de lote não existe: nem no catálogo do turno, nem no executor", async () => {
    const s = await seed();
    const spec = COPILOT_WRITE_TOOLS.find((x) => x.name === "moveLeadsBatch");
    expect(spec).toBeDefined();
    expect(AUTO_WRITE_TOOLS.has("moveLeadsBatch")).toBe(false);
    expect(autoTurnAllowsTool(spec!, AUTO_WRITE_TOOLS)).toBe(false);
    const result = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "moveLeadsBatch", argsJson: JSON.stringify(batch(await addLeads(s, 6)).args), organizationId: s.organizationId, memberId: s.marta.memberId,
      threadId: await threadOf(s, "marta"), turnStartedAt: Date.now(), via: "telegram_auto", assistantMode: "auto",
    });
    expect(result.error).toMatch(/modo automático/);
    expect(await pendings()).toEqual([]);
  });

  test("o teto de 5 vale, e a orientação não cita o cartão de lote", async () => {
    const s = await seed();
    // No modo automático só o lead do evento é alcançado: as 6 mudanças são nele, indo e voltando de etapa.
    const [lead] = await addLeads(s, 1);
    const focusConversationId = await t.run((ctx) =>
      ctx.db.insert("conversations", {
        organizationId: s.organizationId, leadId: lead, channel: "whatsapp", status: "active", messageCount: 0, createdAt: Date.now(), updatedAt: Date.now(),
      })
    );
    const threadId = await threadOf(s, "marta");
    const turnStartedAt = Date.now();
    const agentRunId = await t.mutation(internal.agentRuns.internalStartRun, {
      organizationId: s.organizationId, memberId: s.marta.memberId, kind: "telegram_copilot", threadId, model: "fake",
    });
    const results: Out[] = [];
    for (const stageName of ["Proposta", "Novo", "Proposta", "Novo", "Proposta", "Novo"]) {
      const r = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
        name: "moveLead", argsJson: JSON.stringify(move(lead, stageName).args), organizationId: s.organizationId, memberId: s.marta.memberId,
        threadId, turnStartedAt, agentRunId, via: "telegram_auto", assistantMode: "auto", focusConversationId,
      });
      // O laço do turno grava cada resultado antes da ferramenta seguinte.
      await t.mutation(internal.copilot.internalAppendMessage, {
        threadId, organizationId: s.organizationId, role: "tool", content: wrapUntrustedJson("resultado de moveLead", r), toolCallId: "c",
      });
      results.push(r);
    }
    expect(statuses(results)).toEqual([MOVED, MOVED, MOVED, MOVED, MOVED, LIMIT]);
    expect(results[5].message).not.toContain("moveLeadsBatch");
    expect(await leadsIn(s.sales.ids.Proposta)).toHaveLength(1);
  });
});
