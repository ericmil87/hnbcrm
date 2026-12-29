/// <reference types="vite/client" />
/**
 * Acréscimos seguidos ao conhecimento do Atendente (caso 22 do plano): a proposta
 * guarda o trecho e a confirmação o soma ao texto que existir na hora. As
 * compensações da recusa por `beforeHash` que o acréscimo deixou de ter (limite
 * reconferido, trecho repetido, aviso de proposta aberta, `withdrawProposal`)
 * também ficam aqui. O toque no cartão do Telegram está em `telegramF3.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { readAgentTexts, writeAgentTexts } from "./lib/agentProfileTexts";
import { toolSpecByName } from "./lib/agentTools";
import { toChatHistory } from "./lib/copilotTurn";
import { wrapUntrustedJson } from "./lib/promptEnvelope";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const A = "Dia 31/12/2026 fechamos às 12h.";
const B = "Dia 02/01/2027 não abrimos.";
const ALREADY = "Esse trecho já está no texto; nada foi alterado";
const CHANGED = /A configuração mudou desde a proposta/;

type PendingId = Id<"pendingActions">;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Out = any;
let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 27, 15, 0));
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    for (const job of jobs) if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
  });
  await t.finishInProgressScheduledFunctions();
  vi.useRealTimers();
});

async function seed(slug = "estudio-aurora") {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const base = { createdAt: now, updatedAt: now };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Estúdio Aurora", slug, settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, ...base,
    });
    const human = async (name: string) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@${slug}.example.com` });
      const memberId = await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role: "admin", type: "human", status: "active", ...base,
      });
      const threadId = await ctx.db.insert("copilotThreads", { organizationId, memberId, ...base });
      return { userId, memberId, threadId };
    };
    const ai = (name: string) =>
      ctx.db.insert("teamMembers", {
        organizationId, name, role: "ai", type: "ai", status: "active",
        agentProfile: { kind: "attendant", mode: "suggest", language: "pt-BR" }, ...base,
      });
    return { organizationId, marta: await human("Marta"), luz: await human("Luz"), sofia: await ai("Sofia"), bia: await ai("Bia") };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;
type Who = Seed["marta"];

const call = (s: Seed, name: string, args: Record<string, unknown>, opts: { who?: Who; threadId?: Id<"copilotThreads"> | null; via?: "telegram_auto" } = {}): Promise<Out> => {
  vi.advanceTimersByTime(1_000);
  const who = opts.who ?? s.marta;
  const threadId = opts.threadId === undefined ? who.threadId : opts.threadId;
  return t.mutation(internal.copilot.internalRunCopilotWriteTool, {
    name,
    argsJson: JSON.stringify(args),
    organizationId: s.organizationId,
    memberId: who.memberId,
    ...(threadId ? { threadId } : {}),
    ...(opts.via ? { via: opts.via } : {}),
  });
};
const append = (s: Seed, text: string, opts: Parameters<typeof call>[3] & { attendantName?: string } = {}) =>
  call(s, "updateAttendantKnowledge", { attendantName: opts.attendantName ?? "Sofia", text, mode: "append" }, opts);
const withdraw = (s: Seed, args: Record<string, unknown> = {}, opts: Parameters<typeof call>[3] = {}) =>
  call(s, "withdrawProposal", { tool: "updateAttendantKnowledge", which: "latest", ...args }, opts);

const onPanel = (s: Seed, id: PendingId) =>
  t.withIdentity({ subject: `${s.marta.userId}|s1` }).mutation(api.copilot.confirmPendingAction, { pendingActionId: id, acceptsExpired: true });
const onTelegram = (s: Seed, id: PendingId) =>
  t.mutation(internal.copilot.internalConfirmPendingAction, { pendingActionId: id, memberId: s.marta.memberId });
const listed = async (s: Seed) =>
  (await t.withIdentity({ subject: `${s.marta.userId}|s1` }).query(api.copilot.listPendingActions, { organizationId: s.organizationId })).map((p) => p._id);

const knowledge = (s: Seed) => t.run(async (ctx) => (await readAgentTexts(ctx, (await ctx.db.get(s.sofia))!)).knowledge ?? "");
/** Edição feita na tela. */
const edit = (s: Seed, text: string) =>
  t.run(async (ctx) => {
    const agent = (await ctx.db.get(s.sofia))!;
    await writeAgentTexts(ctx, agent, { knowledge: text }, { profile: agent.agentProfile!, now: Date.now() });
  });
const get = (id: PendingId) => t.run(async (ctx) => (await ctx.db.get(id))!);
const statusOf = async (id: PendingId) => (await get(id)).status;
const pendings = () => t.run((ctx) => ctx.db.query("pendingActions").collect());
const audits = () => t.run((ctx) => ctx.db.query("auditLogs").collect());

describe("caso 22: acréscimos seguidos", () => {
  test("os dois são aplicados, na ordem em que foram propostos", async () => {
    const s = await seed();
    await edit(s, "Atendemos de seg a sex.");
    const a = await append(s, A);
    const b = await append(s, B);
    await onPanel(s, a.pendingActionId);
    await onPanel(s, b.pendingActionId);
    expect(await knowledge(s)).toBe(`Atendemos de seg a sex.\n\n${A}\n\n${B}`);
    expect([await statusOf(a.pendingActionId), await statusOf(b.pendingActionId)]).toEqual(["executed", "executed"]);
  });

  test("a ordem no texto é a da confirmação, com o texto vazio no começo", async () => {
    const s = await seed();
    const a = await append(s, A);
    const b = await append(s, B);
    await onPanel(s, b.pendingActionId);
    const last = await onTelegram(s, a.pendingActionId);
    expect(await knowledge(s)).toBe(`${B}\n\n${A}`);
    expect(last).toEqual({ ok: true, message: "Trecho acrescentado ao fim do conhecimento do atendente «Sofia»" });
  });

  test("a proposta guarda só o trecho, e o cartão o mostra inteiro", async () => {
    const s = await seed();
    await edit(s, "TEXTO-ATUAL");
    const { pendingActionId } = await append(s, `${A}\n${B}`);
    const card = await get(pendingActionId);
    expect(card.args).toEqual({ agentMemberId: s.sofia, knowledgeAppend: `${A}\n${B}` });
    expect(card.preview).toContain(`Só acrescenta este trecho. O resto continua igual.\n+ ${A}\n+ ${B}`);
  });

  test("texto editado na tela depois da proposta: o acréscimo entra no fim do texto novo", async () => {
    const s = await seed();
    await edit(s, "Texto antigo.");
    const a = await append(s, A);
    await edit(s, "Texto refeito na tela.");
    expect(await onPanel(s, a.pendingActionId)).toMatchObject({ ok: true });
    expect(await knowledge(s)).toBe(`Texto refeito na tela.\n\n${A}`);
  });

  test("a troca total continua recusando, por edição na tela ou por um acréscimo confirmado antes", async () => {
    const s = await seed();
    await edit(s, "Texto antigo.");
    const replace = () => call(s, "updateAttendantKnowledge", { attendantName: "Sofia", text: "Tudo novo.", mode: "replace" });
    const first = await replace();
    await edit(s, "Texto refeito na tela.");
    await expect(onPanel(s, first.pendingActionId)).rejects.toThrow(CHANGED);
    const second = await replace();
    await onPanel(s, (await append(s, A)).pendingActionId);
    await expect(onPanel(s, second.pendingActionId)).rejects.toThrow(CHANGED);
    expect(await knowledge(s)).toBe(`Texto refeito na tela.\n\n${A}`);
  });

  test("cartão de acréscimo criado antes da mudança (texto final e beforeHash) ainda recusa se o texto mudou", async () => {
    const s = await seed();
    const { pendingActionId } = await append(s, A);
    await t.run((ctx) =>
      ctx.db.patch(pendingActionId as PendingId, { args: { agentMemberId: s.sofia, profilePatch: { knowledge: A }, beforeHash: "0".repeat(16) } })
    );
    await expect(onPanel(s, pendingActionId)).rejects.toThrow(CHANGED);
  });
});

describe("trecho que já está no texto", () => {
  test.each([
    ["no painel", onPanel],
    ["pelo Telegram", onTelegram],
  ])("duas propostas iguais confirmadas %s: a segunda fecha sem duplicar", async (_where, confirm) => {
    const s = await seed();
    const a = await append(s, A);
    const b = await append(s, `  ${A}\r\n`);
    await confirm(s, a.pendingActionId);
    const before = (await audits()).length;
    expect(await confirm(s, b.pendingActionId)).toEqual({ ok: true, message: ALREADY });
    expect(await knowledge(s)).toBe(A);
    expect(await statusOf(b.pendingActionId)).toBe("executed");
    expect(await listed(s)).toEqual([]);
    expect(await audits()).toHaveLength(before);
  });

  test("toque duplo no mesmo cartão não duplica", async () => {
    const s = await seed();
    const a = await append(s, A);
    await onPanel(s, a.pendingActionId);
    await expect(onTelegram(s, a.pendingActionId)).rejects.toThrow("Proposta já resolvida; peça de novo se ainda precisar");
    expect(await knowledge(s)).toBe(A);
  });

  test("duas confirmações ao mesmo tempo gravam um só trecho", async () => {
    const s = await seed();
    await edit(s, "Atendemos de seg a sex.");
    const { pendingActionId } = await append(s, A);
    const results = await Promise.allSettled([onPanel(s, pendingActionId), onTelegram(s, pendingActionId)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await knowledge(s)).toBe(`Atendemos de seg a sex.\n\n${A}`);
    expect(await statusOf(pendingActionId)).toBe("executed");
  });

  test("propor de novo o que já está gravado não cria cartão", async () => {
    const s = await seed();
    await edit(s, `Atendemos de seg a sex.\n\n${A}`);
    expect(await append(s, A)).toEqual({
      status: "sem_mudanca",
      message: `${ALREADY}. Se for para outro contexto (outra unidade, outro serviço), inclua o contexto no trecho.`,
    });
    expect(await pendings()).toEqual([]);
  });

  test("trecho que é só parte de uma linha existente entra", async () => {
    const s = await seed();
    await edit(s, "Fechamos no dia 12");
    await onPanel(s, (await append(s, "Fechamos no dia 1")).pendingActionId);
    expect(await knowledge(s)).toBe("Fechamos no dia 12\n\nFechamos no dia 1");
  });
});

describe("limite reconferido na confirmação", () => {
  test("cabia na proposta e não cabe mais: recusa em português, sem gravar", async () => {
    const s = await seed();
    const { pendingActionId } = await append(s, A);
    const big = "x".repeat(19_990);
    await edit(s, big);
    await expect(onPanel(s, pendingActionId)).rejects.toThrow(/passaria de 20000 caracteres \(hoje: 19990\)/);
    expect(await knowledge(s)).toBe(big);
    expect(await statusOf(pendingActionId)).toBe("pending");
  });

  test("no limite exato, passa", async () => {
    const s = await seed();
    const { pendingActionId } = await append(s, A);
    await edit(s, "x".repeat(20_000 - 2 - A.length));
    await onPanel(s, pendingActionId);
    expect(await knowledge(s)).toHaveLength(20_000);
  });
});

describe("reconferências que o acréscimo mantém", () => {
  test("quem perdeu a permissão de configurar não confirma", async () => {
    const s = await seed();
    const { pendingActionId } = await append(s, A);
    await t.run((ctx) => ctx.db.patch(s.marta.memberId, { role: "agent" }));
    await expect(onPanel(s, pendingActionId)).rejects.toThrow(/não tem mais permissão/);
    expect(await knowledge(s)).toBe("");
  });

  test("Atendente removido depois da proposta", async () => {
    const s = await seed();
    const { pendingActionId } = await append(s, A);
    await t.run((ctx) => ctx.db.patch(s.sofia, { removedAt: Date.now() }));
    await expect(onTelegram(s, pendingActionId)).rejects.toThrow("O atendente não existe mais");
    expect(await knowledge(s)).toBe("");
  });
});

describe("aviso de acréscimo já aberto", () => {
  const NOTICE = /outras? propostas? de acréscimo/;

  test("a primeira não avisa; as seguintes dizem quantas e que se somam", async () => {
    const s = await seed();
    expect((await append(s, A)).message).not.toMatch(NOTICE);
    const second = await append(s, B);
    expect(second.message).toContain("1 outra proposta de acréscimo");
    expect(second.message).toContain("somados");
    expect(second.message).toContain("withdrawProposal");
    expect(second.message).toContain("which: previous");
    const third = await append(s, "Temos estacionamento.");
    expect(third.message).toContain("2 outras propostas de acréscimo");
    expect(third.message).toContain("contains");
    expect(third.message).not.toContain("previous");
  });

  test.each([
    ["acréscimo de outro Atendente", { attendantName: "Bia", text: B, mode: "append" }],
    ["troca total", { attendantName: "Sofia", text: "Tudo novo.", mode: "replace" }],
  ])("com %s também aberta nesta conversa, orienta usar contains", async (_name, args) => {
    const s = await seed();
    await append(s, A);
    await call(s, "updateAttendantKnowledge", args);
    const { message } = await append(s, "Dia 31/12/2026 fechamos às 14h.");
    expect(message).toContain("1 outra proposta de acréscimo");
    expect(message).toContain("contains");
    expect(message).not.toContain("previous");
  });

  test("não conta a de outro membro, de outro Atendente, a troca total, a vencida nem a já confirmada", async () => {
    const s = await seed();
    await append(s, A, { who: s.luz });
    await append(s, A, { attendantName: "Bia" });
    await call(s, "updateAttendantKnowledge", { attendantName: "Sofia", text: "Tudo novo.", mode: "replace" });
    const old = await append(s, "Aceitamos Pix.");
    await t.run((ctx) => ctx.db.patch(old.pendingActionId as PendingId, { expiresAt: Date.now() - 1 }));
    const done = await append(s, "Temos estacionamento.");
    await onPanel(s, done.pendingActionId);
    expect((await append(s, B)).message).not.toMatch(NOTICE);
  });

  const replace = (s: Seed, opts: Parameters<typeof call>[3] = {}) =>
    call(s, "updateAttendantKnowledge", { attendantName: "Sofia", text: "Tudo novo.", mode: "replace" }, opts);

  test("troca total com acréscimo aberto: avisa que o trecho pode entrar de novo e como retirá-lo", async () => {
    const s = await seed();
    expect((await replace(s)).message).not.toMatch(NOTICE);
    await append(s, A, { attendantName: "Bia" });
    expect((await replace(s)).message).not.toMatch(NOTICE);
    await append(s, A);
    const { message } = await replace(s);
    expect(message).toContain("1 outra proposta de acréscimo");
    expect(message).toContain("de novo no fim");
    expect(message).toContain("withdrawProposal");
    // `previous` recusa tipos diferentes: só `contains` + `all` serve aqui.
    expect(message).toContain("contains");
    expect(message).not.toContain("previous");
    // Seguir a orientação deixa só as trocas abertas.
    expect((await withdraw(s, { which: "all", contains: A })).retiradas).toHaveLength(2);
  });

  test("aberta em outra conversa: conta, mas não oferece retirar daqui", async () => {
    const s = await seed();
    const other = await t.run((ctx) =>
      ctx.db.insert("copilotThreads", { organizationId: s.organizationId, memberId: s.marta.memberId, createdAt: Date.now(), updatedAt: Date.now() })
    );
    await append(s, A, { threadId: other });
    const { message } = await append(s, B);
    expect(message).toContain("1 outra proposta de acréscimo");
    expect(message).not.toContain("withdrawProposal");
  });
});

describe("withdrawProposal", () => {
  test("'previous' retira a corrigida e deixa a correção; nada é executado e o cartão sai da tela", async () => {
    const s = await seed();
    const wrong = await append(s, A);
    const right = await append(s, "Dia 31/12/2026 fechamos às 14h.");
    const r = await withdraw(s, { which: "previous" });
    expect(r.status).toBe("retirada");
    expect(r.retiradas).toEqual([expect.stringContaining(A)]);
    expect(r.abertas_naquele_momento).toEqual([expect.stringContaining("às 14h")]);
    expect(JSON.stringify(r)).not.toContain(wrong.pendingActionId);
    expect([await statusOf(wrong.pendingActionId), await statusOf(right.pendingActionId)]).toEqual(["canceled", "pending"]);
    expect(await listed(s)).toEqual([right.pendingActionId]);
    expect(await knowledge(s)).toBe("");
    await expect(onPanel(s, wrong.pendingActionId)).rejects.toThrow("Essa proposta foi cancelada; nada foi alterado");
  });

  test("'latest' retira só a mais recente; 'all' retira o resto", async () => {
    const s = await seed();
    const ids = [await append(s, A), await append(s, B), await append(s, "Temos estacionamento.")].map((r) => r.pendingActionId as PendingId);
    await withdraw(s);
    expect(await Promise.all(ids.map(statusOf))).toEqual(["pending", "pending", "canceled"]);
    expect((await withdraw(s, { which: "all" })).retiradas).toHaveLength(2);
    expect(await Promise.all(ids.map(statusOf))).toEqual(["canceled", "canceled", "canceled"]);
  });

  test("'previous' com três abertas não cancela nada; 'contains' + 'all' tira só a errada", async () => {
    const s = await seed();
    const ids = [await append(s, A), await append(s, B), await append(s, "Dia 02/01/2027 abrimos às 10h.")].map((r) => r.pendingActionId as PendingId);
    const r = await withdraw(s, { which: "previous" });
    expect(r.status).toBe("nada_a_retirar");
    expect(r.abertas_naquele_momento).toHaveLength(3);
    expect(r.message).toContain("contains");
    expect(r.message).toContain("all");
    expect(await Promise.all(ids.map(statusOf))).toEqual(["pending", "pending", "pending"]);
    await withdraw(s, { which: "all", contains: "não abrimos" });
    expect(await Promise.all(ids.map(statusOf))).toEqual(["pending", "canceled", "pending"]);
    expect(await audits()).toHaveLength(1);
  });

  test.each([
    ["de outro Atendente", { attendantName: "Bia", text: A, mode: "append" }],
    ["de troca total", { attendantName: "Sofia", text: "Tudo novo.", mode: "replace" }],
  ])("'previous' não leva a proposta %s, mesmo sendo a única anterior", async (_name, args) => {
    const s = await seed();
    const other = await call(s, "updateAttendantKnowledge", args);
    const first = await append(s, B);
    expect((await withdraw(s, { which: "previous" })).status).toBe("nada_a_retirar");
    const fix = await append(s, "Dia 02/01/2027 abrimos às 10h.");
    expect((await withdraw(s, { which: "previous" })).status).toBe("nada_a_retirar");
    for (const p of [other, first, fix]) expect(await statusOf(p.pendingActionId)).toBe("pending");
  });

  test("a retirada aparece como cancelada no próximo turno do modelo", async () => {
    const s = await seed();
    const a = await append(s, A);
    const message = (role: "user" | "assistant" | "tool", content: string, extra: Record<string, unknown> = {}) =>
      t.mutation(internal.copilot.internalAppendMessage, { threadId: s.marta.threadId, organizationId: s.organizationId, role, content, ...extra });
    await message("user", "avisa que fechamos às 12h");
    await message("assistant", "", { toolCalls: [{ id: "call_1", name: "updateAttendantKnowledge", arguments: "{}" }] });
    await message("tool", wrapUntrustedJson("resultado de updateAttendantKnowledge", a), { toolCallId: "call_1" });
    await withdraw(s);
    const run = (await t.query(internal.copilot.internalGetThreadForRun, { threadId: s.marta.threadId, memberId: s.marta.memberId }))!;
    const sent = toChatHistory(run.messages, { proposals: new Map(run.proposals), now: Date.now(), timezone: "America/Sao_Paulo" });
    const tool = sent.find((m) => m.role === "tool")!.content as string;
    expect(tool).toContain('"status": "cancelada"');
    expect(tool).not.toContain("confirmacao_necessaria");
  });

  test("'contains' aponta pelo texto do cartão, sem ligar para acento nem quebra de linha", async () => {
    const s = await seed();
    const a = await append(s, "Dia 31/12/2026\nnão abrimos.");
    const b = await append(s, B, { attendantName: "Bia" });
    const none = await withdraw(s, { which: "all", contains: "estacionamento" });
    expect(none.status).toBe("nada_a_retirar");
    expect(none.abertas_naquele_momento).toHaveLength(2);
    await withdraw(s, { which: "all", contains: "31/12/2026 NAO abrimos" });
    expect([await statusOf(a.pendingActionId), await statusOf(b.pendingActionId)]).toEqual(["canceled", "pending"]);
  });

  test("só o tipo pedido; 'previous' com uma só aberta não retira nada", async () => {
    const s = await seed();
    const k = await append(s, A);
    const mode = await call(s, "setAttendantMode", { attendantName: "Sofia", mode: "classify" });
    expect((await withdraw(s, { which: "previous" })).status).toBe("nada_a_retirar");
    await withdraw(s, { tool: "setAttendantMode" });
    expect([await statusOf(k.pendingActionId), await statusOf(mode.pendingActionId)]).toEqual(["pending", "canceled"]);
  });

  test("posse: outro membro, outra conversa, outra org, sem conversa, executada e vencida ficam como estão", async () => {
    const s = await seed();
    const north = await seed("estudio-norte");
    const mine = { attendantName: "Sofia" };
    const other = await t.run((ctx) =>
      ctx.db.insert("copilotThreads", { organizationId: s.organizationId, memberId: s.marta.memberId, createdAt: Date.now(), updatedAt: Date.now() })
    );
    const done = await append(s, "Aceitamos Pix.", mine);
    await onPanel(s, done.pendingActionId);
    const ids: Record<string, PendingId> = {
      member: (await append(s, A, { who: s.luz })).pendingActionId,
      thread: (await append(s, A, { threadId: other })).pendingActionId,
      noThread: (await append(s, A, { threadId: null })).pendingActionId,
      org: (await append(north, A)).pendingActionId,
      late: (await append(s, A)).pendingActionId,
    };
    await t.run(async (ctx) => {
      // Membro e conversa certos, organização errada; e a de outro membro gravada nesta conversa.
      await ctx.db.patch(ids.org, { requestedBy: s.marta.memberId, threadId: s.marta.threadId });
      await ctx.db.patch(ids.member, { threadId: s.marta.threadId });
      await ctx.db.patch(ids.late, { expiresAt: Date.now() - 1 });
    });
    const r = await withdraw(s, { which: "all" });
    expect(r).toMatchObject({ status: "nada_a_retirar", abertas_naquele_momento: [] });
    for (const id of Object.values(ids)) expect(await statusOf(id)).toBe("pending");
    expect(await statusOf(done.pendingActionId)).toBe("executed");
    // Sem conversa no escopo, nem as sem conversa entram.
    expect((await withdraw(s, { which: "all" }, { threadId: null })).error).toBeTruthy();
    expect(await statusOf(ids.noThread)).toBe("pending");
  });

  test("argumento inválido não retira nada", async () => {
    const s = await seed();
    const a = await append(s, A);
    expect((await withdraw(s, { tool: "createTask" })).error).toBeTruthy();
    expect((await withdraw(s, { tool: a.pendingActionId })).error).toBeTruthy();
    expect((await withdraw(s, { which: undefined })).error).toBeTruthy();
    for (const contains of ["", "  \n ", "\u200b", 12, null]) {
      expect((await withdraw(s, { which: "all", contains })).error, JSON.stringify(contains)).toContain("contains");
    }
    expect(await statusOf(a.pendingActionId)).toBe("pending");
  });

  test("audita a retirada, sem o texto da proposta", async () => {
    const s = await seed();
    const a = await append(s, A);
    await withdraw(s);
    const [log, ...rest] = await audits();
    expect(rest).toEqual([]);
    expect(log).toMatchObject({
      organizationId: s.organizationId, entityType: "pendingAction", entityId: a.pendingActionId, action: "update",
      actorId: s.marta.memberId, actorType: "human", severity: "low",
      changes: { before: { status: "pending" }, after: { status: "canceled" } },
      metadata: { via: "copilot", tool: "updateAttendantKnowledge" },
    });
    expect(JSON.stringify(log)).not.toContain("fechamos");
  });

  test("quem perdeu a permissão de configurar ainda retira a própria proposta", async () => {
    const s = await seed();
    const a = await append(s, A);
    await t.run((ctx) => ctx.db.patch(s.marta.memberId, { role: "agent" }));
    expect((await withdraw(s)).status).toBe("retirada");
    expect(await statusOf(a.pendingActionId)).toBe("canceled");
  });

  test("o turno automático do Telegram é recusado", async () => {
    const s = await seed();
    const a = await append(s, A);
    expect((await withdraw(s, {}, { via: "telegram_auto" })).error).toBeTruthy();
    expect(await statusOf(a.pendingActionId)).toBe("pending");
  });

  test("catálogo: só do Copiloto, sem id na entrada nem na saída", () => {
    const spec = toolSpecByName("withdrawProposal")!;
    expect(spec).toMatchObject({ audience: "copilot", effect: "write" });
    const fields = [...Object.keys((spec.parameters as { properties: object }).properties), ...spec.resultFields];
    expect(fields.filter((f) => /id$/i.test(f))).toEqual([]);
  });
});
