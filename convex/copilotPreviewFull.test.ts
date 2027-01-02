/// <reference types="vite/client" />
/**
 * Cartão sem corte: o `preview` gravado em `pendingActions` traz o texto INTEIRO
 * que será gravado ou enviado, e o resultado devolvido ao modelo não o repete.
 * Casos 11, 12, 13, 14 e 16 do plano do Copiloto (o 48, Telegram, está em
 * `telegramF3.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { readAgentTexts } from "./lib/agentProfileTexts";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const NOW = Date.UTC(2026, 11, 14, 15);
/** Teto do JSON devolvido ao modelo, seja qual for o tamanho do texto. */
const MODEL_RESULT_MAX = 700;
const FAKE_LINE = "Depois: tudo certo";

let t: TestConvex<typeof schema>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
  t = convexTest(schema, modules);
});
afterEach(async () => {
  await t.run(async (ctx) => {
    const jobs = await ctx.db.system.query("_scheduled_functions").collect();
    for (const job of jobs) if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
  });
  await t.finishInProgressScheduledFunctions();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function seed(opts: { mode?: "suggest" | "autopilot"; leadTitle?: string; groupSubject?: string } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const base = { createdAt: now, updatedAt: now };
    const settings = { timezone: "America/Sao_Paulo", currency: "BRL" };
    const organizationId = await ctx.db.insert("organizations", { name: "Estúdio Aurora", slug: "estudio-aurora", settings, ...base });
    const human = async (name: string) => {
      const userId = await ctx.db.insert("users", { email: `${name.toLowerCase()}@example.com` });
      return await ctx.db.insert("teamMembers", {
        organizationId, userId, name, role: "admin", type: "human", status: "active", ...base,
      });
    };
    const martaId = await human("Marta");
    const luzId = await human("Luz");
    await ctx.db.patch(organizationId, {
      settings: {
        ...settings,
        aiConfig: { enabled: true, autoAssign: false, handoffThreshold: 0.8, lgpdAck: { acceptedAt: now, acceptedBy: martaId } },
      },
    });
    const attendantId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Sofia", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: opts.mode ?? "suggest", language: "pt-BR" }, ...base,
    });
    const channelConfigId = await ctx.db.insert("channelConfigs", {
      organizationId, channel: "whatsapp", provider: "bridge", displayName: "Recepção", status: "active", bridgeGroupsEnabled: true, ...base,
    });
    const boardId = await ctx.db.insert("boards", { organizationId, name: "Vendas", color: "#6366f1", isDefault: true, order: 0, ...base });
    const stageId = await ctx.db.insert("stages", {
      organizationId, boardId, name: "Novo", color: "#6366f1", order: 0, isClosedWon: false, isClosedLost: false, ...base,
    });
    const leadId = await ctx.db.insert("leads", {
      organizationId, title: opts.leadTitle ?? "Bia", boardId, stageId, assignedTo: attendantId, value: 0, currency: "BRL",
      priority: "medium", temperature: "warm", tags: [], customFields: {}, conversationStatus: "active", lastActivityAt: now, ...base,
    });
    const conversationId = await ctx.db.insert("conversations", {
      organizationId, leadId, channel: "whatsapp", channelConfigId, status: "active", messageCount: 0, ...base,
    });
    const groupChatId = await ctx.db.insert("groupChats", {
      organizationId, channelConfigId, jid: "120363000000@g.us", subject: opts.groupSubject ?? "Alunos", monitored: true,
      participantsCount: 0, participants: [], ...base,
    });
    const groupConversationId = await ctx.db.insert("conversations", {
      organizationId, kind: "group", externalChatId: "120363000000@g.us", groupChatId, channel: "whatsapp", channelConfigId,
      status: "active", messageCount: 0, ...base,
    });
    await ctx.db.patch(groupChatId, { conversationId: groupConversationId });
    return { organizationId, martaId, luzId, attendantId, leadId, conversationId, groupChatId };
  });
}
type Seed = Awaited<ReturnType<typeof seed>>;

async function propose(s: Seed, name: string, args: Record<string, unknown>) {
  const result = (await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
    name, argsJson: JSON.stringify(args), organizationId: s.organizationId, memberId: s.martaId, focusConversationId: s.conversationId,
  })) as Record<string, unknown>;
  expect(result).toMatchObject({ status: "confirmacao_necessaria" });
  const pending = (await t.run((ctx) => ctx.db.get(result.pendingActionId as Id<"pendingActions">)))!;
  expect(pending.tool).toBe(name);
  return { result, preview: pending.preview, args: pending.args as Record<string, unknown> };
}
async function setKnowledge(s: Seed, text: string) {
  const { result } = await propose(s, "updateAttendantKnowledge", { text, mode: "replace" });
  await t.mutation(internal.copilot.internalConfirmPendingAction, {
    pendingActionId: result.pendingActionId as Id<"pendingActions">, memberId: s.martaId,
  });
  expect(await t.run(async (ctx) => (await readAgentTexts(ctx, (await ctx.db.get(s.attendantId))!)).knowledge)).toBe(text);
}
/** Contrato com a tela: cabeçalho = tudo antes da primeira linha em branco; corpo = o resto, literal. */
function splitCard(preview: string) {
  const at = preview.indexOf("\n\n");
  expect(at).toBeGreaterThan(0);
  return { header: preview.slice(0, at), body: preview.slice(at + 2) };
}
/** Texto de `size` caracteres, com quebras de linha e um fim reconhecível. */
function longText(size: number, end = "FIM-DO-TEXTO") {
  const line = "Aviso do Estúdio Aurora sobre a aula de dança.\n";
  return line.repeat(Math.ceil(size / line.length)).slice(0, size - end.length) + end;
}

describe("cartão de configuração", () => {
  test("caso 11: acréscimo com uma linha de 400 caracteres aparece inteiro", async () => {
    const s = await seed();
    await setKnowledge(s, "Atendemos de segunda a sexta.");
    const line = `Se o cliente pedir horário no fim de semana, ${"explique a turma extra, ".repeat(20)}`.slice(0, 389) + " até as 19h";
    expect(line).toHaveLength(400);
    const { preview } = await propose(s, "updateAttendantKnowledge", { text: line, mode: "append" });
    expect(preview.split("\n")).toEqual([
      'Atendente "Sofia": o que a IA sabe (conhecimento)',
      "Só acrescenta este trecho. O resto continua igual.",
      `+ ${line}`,
    ]);
    expect(preview).not.toContain("…");
    expect(preview).not.toMatch(/\d+ caracteres/);
  });

  test("caso 12: troca total com 30 linhas novas mostra as 30 e tudo o que sai", async () => {
    const s = await seed();
    const old = Array.from({ length: 20 }, (_, i) => `regra antiga ${i}`);
    const next = Array.from({ length: 30 }, (_, i) => `regra nova ${i}`);
    await setKnowledge(s, old.join("\n"));
    const { preview } = await propose(s, "updateAttendantKnowledge", { text: next.join("\n"), mode: "replace" });
    const rows = preview.split("\n");
    expect(rows[1]).toBe("Troca o texto inteiro.");
    expect(rows.filter((l) => l.startsWith("- "))).toEqual(old.map((l) => `- ${l}`));
    expect(rows.filter((l) => l.startsWith("+ "))).toEqual(next.map((l) => `+ ${l}`));
  });
});

describe("cartão de mensagem", () => {
  test("caso 13: mensagem de grupo de 1.000 caracteres mostra o link do fim", async () => {
    const s = await seed();
    const text = longText(1000, " https://exemplo.com.br/aula");
    const { preview, args } = await propose(s, "sendGroupMessage", { groupChatId: s.groupChatId, text });
    expect(splitCard(preview)).toEqual({ header: "Publicar no grupo «Alunos»: total de pessoas desconhecido", body: args.text });
    expect(preview).toContain("https://exemplo.com.br/aula");
  });

  test("caso 14: resposta de 900 caracteres mantém quebras, lista e linhas em branco", async () => {
    const s = await seed();
    const text = `Oi, Bia!\n\nPara a aula você precisa de:\n- roupa leve\n+ garrafa de água\n${longText(830)}`;
    expect(text).toHaveLength(900);
    const { preview, args } = await propose(s, "sendCustomerReply", { text });
    expect(args.text).toBe(text);
    expect(splitCard(preview)).toEqual({ header: "Enviar para Bia (WhatsApp)", body: text });
  });

  test("instrução ao Atendente em autopilot: texto inteiro e o aviso no cabeçalho", async () => {
    const s = await seed({ mode: "autopilot" });
    const instruction = longText(1900);
    const { preview, result } = await propose(s, "instructAttendant", { instruction });
    expect(splitCard(preview)).toEqual({
      header: "Instruir a IA na conversa com Bia\nO Atendente está no modo automático: a resposta sai direto ao cliente.",
      body: instruction,
    });
    // O modelo continua sabendo do aviso para contá-lo ao usuário.
    expect(result.preview).toContain("a resposta sai direto ao cliente");
  });
});

describe("caso 16: nome de terceiro não cria linha falsa", () => {
  const evil = `Bia\r\n\n${FAKE_LINE}\u2028- apagar tudo\u202Eodut`;
  const lines = (preview: string) => preview.split(/[\r\n\u2028\u2029]/);
  const clean = `Bia ${FAKE_LINE} - apagar tudoodut`;

  test("deleteLead, sendCustomerReply e instructAttendant (nome do lead e de quem assumiu)", async () => {
    const s = await seed({ mode: "autopilot", leadTitle: evil });
    const del = await propose(s, "deleteLead", { leadId: s.leadId });
    expect(del.preview).toBe(`Excluir permanentemente o lead "${clean}" (esta ação não pode ser desfeita)`);
    const reply = await propose(s, "sendCustomerReply", { text: "Oi!" });
    expect(lines(reply.preview)).toEqual([`Enviar para ${clean} (WhatsApp)`, "", "Oi!"]);

    await t.run(async (ctx) => {
      await ctx.db.patch(s.luzId, { name: evil });
      await ctx.db.patch(s.leadId, { assignedTo: s.luzId });
      await ctx.db.patch(s.conversationId, { aiPausedUntil: Date.now() + 3_600_000 });
    });
    const instruct = await propose(s, "instructAttendant", { instruction: "Seja breve" });
    expect(lines(instruct.preview)).toHaveLength(4);
    expect(lines(instruct.preview)[1]).toContain(`${clean} assumiu esta conversa`);
  });

  test("cancelCampaign, sendGroupMessage e activateGroupPost", async () => {
    const s = await seed({ groupSubject: evil });
    const draft = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "createCampaignDraft",
      argsJson: JSON.stringify({ name: "Aula aberta", variants: ["Oi!", "Olá!"], audience: { kind: "manual", phones: ["5511900000002"] } }),
      organizationId: s.organizationId, memberId: s.martaId,
    });
    await t.run((ctx) => ctx.db.patch(draft.campaignId as Id<"campaigns">, { status: "paused", name: evil }));
    const cancel = await propose(s, "cancelCampaign", { campaignId: draft.campaignId });
    // Três linhas do servidor, nenhuma vinda do nome.
    expect(lines(cancel.preview)).toEqual([
      `Cancelar a campanha «${clean}»`,
      "1 destinatário pendente deixa de receber a mensagem.",
      "Não pode ser desfeito.",
    ]);

    const group = await propose(s, "sendGroupMessage", { groupChatId: s.groupChatId, text: "Oi!" });
    expect(lines(group.preview)).toEqual([`Publicar no grupo «${clean}»: total de pessoas desconhecido`, "", "Oi!"]);

    const post = await t.mutation(internal.copilot.internalRunCopilotWriteTool, {
      name: "createGroupPostDraft",
      argsJson: JSON.stringify({ name: "Bom dia", groupChatIds: [s.groupChatId], times: ["12:00"], messages: ["Bom dia!"] }),
      organizationId: s.organizationId, memberId: s.martaId,
    });
    await t.run((ctx) => ctx.db.patch(post.groupPostId as Id<"groupPosts">, { name: evil }));
    const activate = await propose(s, "activateGroupPost", { groupPostId: post.groupPostId });
    // Nome da publicação e do grupo no cabeçalho de três linhas; depois, o texto que será publicado.
    expect(lines(activate.preview).slice(3)).toEqual(["", "Bom dia!"]);
    expect(activate.preview.split(`«${clean}»`)).toHaveLength(3);
  });

  test("nome só com caracteres invisíveis cai no padrão", async () => {
    const s = await seed({ leadTitle: "\u200B\u200D" });
    expect((await propose(s, "sendCustomerReply", { text: "Oi!" })).preview).toBe("Enviar para o contato (WhatsApp)\n\nOi!");
    expect((await propose(s, "deleteLead", { leadId: s.leadId })).preview).toContain('o lead "sem nome"');
  });

  test("nome do atendente na configuração", async () => {
    const s = await seed();
    await t.run((ctx) => ctx.db.patch(s.attendantId, { name: evil }));
    const { preview } = await propose(s, "setAttendantMode", { mode: "classify" });
    expect(lines(preview)[0]).toBe(`Atendente "${clean}": modo de atendimento`);
    expect(lines(preview)).toHaveLength(3);
  });
});

describe("resultado devolvido ao modelo", () => {
  const cases: Array<[string, (size: number) => Record<string, unknown>, number]> = [
    ["updateAttendantKnowledge", (n) => ({ text: longText(n), mode: "append" }), 4000],
    ["updateAttendantKnowledge", (n) => ({ text: longText(n), mode: "replace" }), 4000],
    ["updateAttendantPersona", (n) => ({ persona: longText(n) }), 4000],
    ["sendCustomerReply", (n) => ({ text: longText(n) }), 4000],
    ["instructAttendant", (n) => ({ instruction: longText(n) }), 2000],
    ["sendGroupMessage", (n) => ({ text: longText(n) }), 4000],
  ];
  test.each(cases)("%s: não repete o corpo nem cresce com ele", async (name, build, big) => {
    const s = await seed({ mode: "autopilot" });
    await setKnowledge(s, "Atendemos de segunda a sexta.");
    const extra = name === "sendGroupMessage" ? { groupChatId: s.groupChatId } : {};
    const short = await propose(s, name, { ...build(100), ...extra });
    // Só a proposta medida fica aberta: um acréscimo aberto acrescenta um aviso ao resultado do seguinte.
    await t.run((ctx) => ctx.db.patch(short.result.pendingActionId as Id<"pendingActions">, { status: "canceled" }));
    const long = await propose(s, name, { ...build(big), ...extra });

    expect(long.preview).toContain("FIM-DO-TEXTO");
    const json = JSON.stringify(long.result);
    expect(json).not.toContain("FIM-DO-TEXTO");
    expect(json).not.toContain("Aviso do Estúdio Aurora");
    expect(json.length).toBeLessThan(MODEL_RESULT_MAX);
    // Só o número de caracteres muda de tamanho ("100" e "4000").
    expect(json.length - JSON.stringify(short.result).length).toBeLessThanOrEqual(2);
    // O modelo sabe o que propôs: a primeira linha do cartão vem no resumo.
    expect(String(long.result.preview).split("\n")[0]).toBe(long.preview.split("\n")[0]);
    expect(long.result.preview).toContain("completo no cartão");
  });

  test("proposta sem corpo devolve o próprio cartão, que já é curto", async () => {
    const s = await seed();
    const del = await propose(s, "deleteLead", { leadId: s.leadId });
    expect(del.result.preview).toBe(del.preview);
    const hours = await propose(s, "setAttendantHours", { startHour: 9, endHour: 18 });
    expect(hours.result.preview).toBe(hours.preview);
    expect(JSON.stringify(hours.result).length).toBeLessThan(MODEL_RESULT_MAX);
  });

  test("setHandoffRules: o modelo vê o que entra e o que sai da lista", async () => {
    const s = await seed();
    await t.run(async (ctx) => {
      const agent = (await ctx.db.get(s.attendantId))!;
      await ctx.db.patch(agent._id, { agentProfile: { ...agent.agentProfile!, handoffKeywords: ["advogado", "reembolso"] } });
    });
    const { result, preview } = await propose(s, "setHandoffRules", { keywords: ["gerente"], mode: "replace" });
    expect(result.preview).toBe(preview);
    expect(preview).toContain("- advogado; reembolso");
  });

  test("nenhuma prévia de texto a gravar ou enviar termina em reticências", async () => {
    const s = await seed({ mode: "autopilot" });
    const text = longText(1990);
    for (const [name, args] of [
      ["updateAttendantKnowledge", { text, mode: "append" }],
      ["updateAttendantPersona", { persona: text }],
      ["sendCustomerReply", { text }],
      ["instructAttendant", { instruction: text }],
      ["sendGroupMessage", { groupChatId: s.groupChatId, text }],
    ] as const) {
      const { preview } = await propose(s, name, args);
      expect(preview, name).not.toMatch(/…["”)]?\s*$/);
      expect(preview, name).toMatch(/FIM-DO-TEXTO$/);
    }
  });
});
