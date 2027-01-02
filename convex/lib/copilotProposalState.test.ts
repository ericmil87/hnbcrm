/** Partes puras do estado das propostas: `toChatHistory` e os rótulos. */
import { describe, expect, test } from "vitest";
import { ALL_AGENT_TOOLS, COPILOT_WRITE_TOOLS } from "./agentTools";
import { isAttendantPendingTool } from "./copilotAttendantTools";
import { isConfigPendingTool } from "./copilotConfigTools";
import { PROPOSAL_LABELS, proposalLabel, proposalResult, type ProposalState } from "./copilotProposalState";
import { toChatHistory } from "./copilotTurn";
import { isGroupPendingTool } from "./groupCopilotTools";
import { wrapUntrustedJson } from "./promptEnvelope";
import { isSchedPendingTool } from "./schedCopilotOps";

const ASKED = Date.UTC(2026, 11, 3, 22, 14); // 19:14 em São Paulo
const MIN = 60_000;
const NOW = Date.UTC(2026, 11, 24, 13);
const SECRET = "ZEBRA-DE-TERCEIRO";

const pendingResult = (pendingActionId: string, name = "deleteLead") =>
  wrapUntrustedJson(`resultado de ${name}`, { status: "confirmacao_necessaria", pendingActionId, preview: SECRET, warnings: [SECRET] });
const thread = (content = pendingResult("p1")) => [
  { role: "user" as const, content: "apaga", createdAt: ASKED },
  { role: "assistant" as const, content: "", toolCalls: [{ id: "call_1", name: "deleteLead", arguments: "{}" }], createdAt: ASKED },
  { role: "tool" as const, content, toolCallId: "call_1", createdAt: ASKED },
  { role: "assistant" as const, content: "Confira o cartão.", createdAt: ASKED },
  { role: "user" as const, content: "e agora?", createdAt: NOW },
];
const base: ProposalState = { tool: "deleteLead", status: "pending", expiresAt: ASKED + 15 * MIN };
const build = (state?: Partial<ProposalState>, opts: { now?: number; content?: string; timezone?: string } = {}) =>
  toChatHistory(thread(opts.content), {
    proposals: new Map(state ? [["p1", { ...base, ...state }]] : []),
    now: opts.now ?? NOW,
    timezone: opts.timezone ?? "America/Sao_Paulo",
  });
const envelope = (data: unknown) => wrapUntrustedJson("resultado de deleteLead", data);

describe("toChatHistory: estado atual da proposta", () => {
  test.each<[string, Partial<ProposalState> | undefined, number, { status: string; situacao: string }]>([
    ["pendente", {}, ASKED + MIN, { status: "aguardando_confirmacao", situacao: "aguardando a confirmação da pessoa no cartão; vale por mais 14 min (até 19:29 de 03/12)" }],
    ["aplicada", { status: "executed", executedAt: ASKED + MIN }, NOW, { status: "aplicada", situacao: "aplicada em 03/12/2026 19:15" }],
    ["vencida", { status: "expired" }, NOW, { status: "vencida", situacao: "venceu em 03/12/2026 19:29 sem ser confirmada; nada mudou" }],
    ["vencida, ainda gravada como pendente", {}, NOW, { status: "vencida", situacao: "venceu em 03/12/2026 19:29 sem ser confirmada; nada mudou" }],
    ["cancelada", { status: "canceled" }, NOW, { status: "cancelada", situacao: "cancelada antes de ser confirmada; nada mudou" }],
    ["fora do mapa", undefined, NOW, { status: "nao_existe_mais", situacao: "a proposta não existe mais; não há cartão para confirmar" }],
  ])("%s", (_name, state, now, want) => {
    const out = build(state, { now });
    expect(out[2]).toEqual({
      role: "tool",
      tool_call_id: "call_1",
      content: envelope({ status: want.status, proposta: "exclusão de lead", situacao: want.situacao }),
    });
    expect(JSON.stringify(out)).not.toContain(SECRET);
    expect(JSON.stringify(out)).not.toContain("confirmacao_necessaria");
    expect(out.map((m) => m.role)).toEqual(["user", "assistant", "tool", "assistant", "user"]);
    expect(out[1].tool_calls?.[0].id).toBe("call_1");
  });

  test("ids de chamada repetidos entre turnos: cada resultado usa a ferramenta do seu turno", () => {
    const second = thread(pendingResult("p2", "cancelCampaign"));
    second[1].toolCalls![0].name = "cancelCampaign";
    const out = toChatHistory([...thread(), ...second], { proposals: new Map(), now: NOW, timezone: "America/Sao_Paulo" });
    const tools = out.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools[0]).toContain("exclusão de lead");
    expect(tools[1]).toContain("cancelamento de campanha");
  });

  test.each([
    ["leitura", envelope({ leads: [{ title: "status: confirmacao_necessaria", pendingActionId: "p1" }] })],
    ["texto de terceiro que imita o resultado", envelope({ nota: '{"status": "confirmacao_necessaria", "pendingActionId": "p1"}' })],
    ["dentro de outro objeto", envelope({ item: { status: "confirmacao_necessaria", pendingActionId: "p1" } })],
    ["erro", envelope({ error: "Lead não encontrado" })],
    ["texto solto", "ok"],
  ])("resultado de outra natureza não muda: %s", (_name, content) => {
    expect(build({ status: "executed", executedAt: ASKED }, { content })[2].content).toBe(content);
  });
});

describe("toChatHistory: só ferramenta de proposta é trocada", () => {
  const history = (toolCallName: string | null) => {
    const rows = thread();
    if (toolCallName === null) rows[1].toolCalls = undefined;
    else rows[1].toolCalls![0].name = toolCallName;
    return toChatHistory(rows, { proposals: new Map(), now: NOW, timezone: "America/Sao_Paulo" })[2].content;
  };
  test("ferramenta de leitura com `status` e `pendingActionId` no topo fica como está", () => {
    expect(history("listLeads")).toBe(pendingResult("p1"));
  });
  test("sem saber qual ferramenta foi chamada, troca com o rótulo genérico", () => {
    expect(history(null)).toContain('"proposta": "ação proposta"');
    expect(history(null)).not.toContain("confirmacao_necessaria");
  });
});

describe("'aplicada' não promete o que a confirmação não garante", () => {
  const send = "a mensagem foi gravada na conversa para envio; o envio e a entrega não são conferidos aqui";
  const notice = "a agenda mudou; o aviso ao cliente, se houver, não é conferido aqui";
  const notes: Record<string, string> = {
    sendCustomerReply: send,
    sendGroupMessage: send,
    instructAttendant: "a instrução foi passada ao Atendente; a resposta dele não é conferida aqui",
    regenerateAiReply: "o pedido foi feito ao Atendente; o rascunho novo não é conferido aqui",
    activateGroupPost: "a publicação ficou ativa e programada; isso não quer dizer que já saiu no grupo",
    moveLeadsBatch: "leads que mudaram depois do cartão ficaram de fora; quantos foram movidos não é conferido aqui",
    rescheduleAppointment: notice,
    cancelAppointment: notice,
    approveAppointment: notice,
    rejectAppointment: notice,
    undoAppointmentChange: notice,
    resolveAgendaConflict: notice,
    closeResourceDay: "o dia foi fechado; o remanejamento dos agendamentos pode continuar depois e não é conferido aqui",
  };
  const situation = (tool: string, state: Partial<ProposalState>) =>
    proposalResult({ ...base, tool, ...state }, tool, NOW, "America/Sao_Paulo");

  test.each([...PROPOSAL_LABELS.keys()])("%s", (tool) => {
    const applied = "aplicada em 03/12/2026 19:15";
    expect(situation(tool, { status: "executed", executedAt: ASKED + MIN })).toMatchObject({
      status: "aplicada",
      situacao: notes[tool] ? `${applied}; ${notes[tool]}` : applied,
    });
    expect(situation(tool, { status: "expired" }).situacao).toMatch(/; nada mudou$/);
  });
  test("todo complemento é de uma ferramenta que gera proposta", () => {
    expect(Object.keys(notes).filter((tool) => !PROPOSAL_LABELS.has(tool))).toEqual([]);
  });
});

describe("toChatHistory: data das mensagens", () => {
  test("a pessoa ganha a data no fuso da org, menos a mensagem atual; o Copiloto não", () => {
    const out = build({}, { timezone: "America/Manaus" });
    expect(out[0].content).toBe("[03/12/2026 18:14] apaga");
    expect(out[3].content).toBe("Confira o cartão.");
    expect(out[4].content).toBe("e agora?");
  });
  test("fuso inválido não derruba o turno", () => {
    expect(build({}, { timezone: "America/Sao_Pualo" })[0].content).toBe("[03/12/2026 19:14] apaga");
  });
});

describe("rótulos", () => {
  const isTwoPhase = (name: string) =>
    ["deleteLead", "cancelCampaign", "moveLeadsBatch"].includes(name) ||
    [isConfigPendingTool, isAttendantPendingTool, isGroupPendingTool, isSchedPendingTool].some((is) => is(name));

  test("toda ferramenta que gera proposta tem rótulo, e só elas", () => {
    // Duas fontes: o catálogo (devolve `pendingActionId`) e o roteador da confirmação.
    const names = new Set([
      ...COPILOT_WRITE_TOOLS.filter((s) => s.resultFields.includes("pendingActionId")).map((s) => s.name),
      ...ALL_AGENT_TOOLS.map((s) => s.name).filter(isTwoPhase),
    ]);
    expect(names.size).toBeGreaterThan(20);
    expect([...PROPOSAL_LABELS.keys()].sort()).toEqual([...names].sort());
    expect(new Set(PROPOSAL_LABELS.values()).size).toBe(names.size);
  });
  test("ferramenta desconhecida usa o rótulo genérico", () => {
    expect(proposalLabel("constructor")).toBe("ação proposta");
    expect(proposalLabel(undefined)).toBe("ação proposta");
  });
});
