import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Toaster } from "sonner";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
import en from "../../i18n/server-messages/en.json";
import es from "../../i18n/server-messages/es.json";
import { setServerDictionary } from "../../i18n/serverText";

const { confirm, cancel, list, server, newThread, stream, saved } = vi.hoisted(() => ({
  /** What `useCopilotStream` returns. */
  stream: {
    threadId: null as string | null,
    live: null as null | { seq: number; userText: string; text: string; tools: { name: string; done: boolean }[]; afterTool: boolean },
    isStreaming: false,
    error: null as string | null,
  },
  /** The thread in the database: messages and proposals. */
  saved: { messages: [] as Record<string, unknown>[], proposals: [] as Record<string, unknown>[] },
  /** Real status of each proposal, as `outcomes` answers. Missing id = no answer. */
  server: { status: {} as Record<string, string>, down: false },
  newThread: vi.fn(),
  confirm: vi.fn(),
  cancel: vi.fn(),
  list: { current: [] as { _id: string; tool: string; preview: string; expiresAt: number; createdAt: number }[] },
}));
vi.mock("convex/react", () => {
  const outcomes = (ids: string[]) => ids.flatMap((_id) => (server.status[_id] ? [{ _id, status: server.status[_id] }] : []));
  return {
    useConvex: () => ({
      query: async (_ref: unknown, args: { ids: string[] }) => {
        if (server.down) throw new Error("offline");
        return outcomes(args.ids);
      },
    }),
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: "skip" | { ids: string[] }) => {
      const name = getFunctionName(ref);
      if (args === "skip") return undefined;
      if (name === "copilot:listPendingActions") return list.current;
      if (name === "copilot:getThreadMessages") return saved.messages;
      if (name === "copilotProposalOutcomes:threadProposals") return saved.proposals;
      if (name === "copilotProposalOutcomes:outcomes") return server.down ? undefined : outcomes(args.ids);
      return undefined;
    },
    useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
      getFunctionName(ref) === "copilot:confirmPendingAction" ? confirm : cancel,
    useAction: () => vi.fn(),
  };
});
vi.mock("@/hooks/useCopilotStream", () => ({
  useCopilotStream: () => ({ ...stream, sendMessage: vi.fn(), startNewThread: newThread, discardThread: vi.fn() }),
}));

import { CopilotPanel } from "./CopilotPanel";

const NOW = new Date(2026, 11, 29, 14, 0).getTime();
const card = (over: Partial<(typeof list.current)[number]> = {}) => ({
  _id: "pa1", tool: "ferramentaNova", preview: "Fazer algo com Bia", expiresAt: NOW + 15 * 60_000, createdAt: NOW, ...over,
});
const ui = (organizationId = "org1", isOpen = true) => (
  <>
    <Toaster />
    <CopilotPanel organizationId={organizationId as Id<"organizations">} open={isOpen} onClose={() => {}} />
  </>
);
const open = () => render(ui());
const resetThread = () => {
  Object.assign(stream, { threadId: null, live: null, isStreaming: false, error: null });
  Object.assign(saved, { messages: [], proposals: [] });
};
const notice = () => screen.findByTestId("proposal-notice");

describe("CopilotPanel: confirmação", () => {
  beforeEach(() => {
    resetThread();
    confirm.mockReset();
    cancel.mockReset();
    server.status = { pa1: "pending" };
    server.down = false;
    list.current = [card()];
  });

  const confirmWith = (outcome: unknown) => {
    confirm.mockResolvedValue(outcome);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  };

  it("confirmada: mostra a mensagem do servidor", async () => {
    confirmWith({ ok: true, message: "Esse trecho já está no texto; nada foi alterado" });
    expect(await notice()).toHaveTextContent("Esse trecho já está no texto; nada foi alterado");
    expect(screen.queryByText("Ação executada")).not.toBeInTheDocument();
  });

  it("confirmada sem mensagem: 'Ação executada'", async () => {
    confirmWith({ ok: true, message: "" });
    expect(await notice()).toHaveTextContent("Ação executada");
  });

  it("confirmada em outro idioma: a mensagem do servidor sai traduzida", async () => {
    setServerDictionary(en);
    try {
      confirmWith({ ok: true, message: "Esse trecho já está no texto; nada foi alterado" });
      expect(await notice()).toHaveTextContent("That passage is already in the text; nothing was changed");
    } finally {
      setServerDictionary({});
    }
  });

  // Frases fixas que `confirmPendingAction` devolve: sem entrada, saem em português para es/en.
  it.each([["en", en], ["es", es]] as const)("as mensagens fixas de sucesso têm tradução (%s)", (_locale, dictionary) => {
    const texts = [
      "Ação executada",
      "Esse trecho já está no texto; nada foi alterado",
      "Campanha cancelada",
      "Mensagem enviada.",
      "Instrução enviada ao Atendente de IA.",
      "Repasse aceito: a conversa é sua.",
      "Pedi uma nova versão ao Atendente.",
      "Recursos de IA atualizados",
      "Esse horário já estava marcado para o contato.",
      "Proposta recusada.",
      "Agendamento cancelado.",
      "Proposta aprovada: o horário está marcado.",
      "Desfeito.",
      "Conflito resolvido.",
      "Essa proposta foi cancelada; nada foi alterado",
    ];
    expect(texts.filter((text) => !(dictionary as Record<string, string>)[text])).toEqual([]);
  });

  it("vencida: mostra o aviso do servidor, não 'Ação executada'", async () => {
    confirm.mockResolvedValue({ ok: false, expired: true, message: "Essa confirmação venceu; peça de novo ao Copiloto" });
    open();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    list.current = [];
    const notice = await screen.findByTestId("proposal-notice");
    expect(notice).toHaveAttribute("data-kind", "refused");
    expect(within(notice).getByText("Essa confirmação venceu; peça de novo ao Copiloto")).toBeInTheDocument();
    expect(screen.queryByText("Ação executada")).not.toBeInTheDocument();
    expect(confirm).toHaveBeenCalledWith({ pendingActionId: "pa1", acceptsExpired: true });
  });

  it("recusa: mostra o texto do ConvexError", async () => {
    confirm.mockRejectedValue(new ConvexError("Grupo não existe mais"));
    open();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
    const group = screen.getByRole("group", { name: "Fazer algo com Bia" });
    expect(await within(group).findByTestId("proposal-refusal")).toHaveTextContent("Grupo não existe mais");
    expect(screen.getByRole("status")).toHaveTextContent("Grupo não existe mais");
    expect(screen.queryByTestId("proposal-notice")).toBeNull();
  });

  it("falha ao cancelar aparece para a pessoa", async () => {
    cancel.mockRejectedValue(new ConvexError("Apenas quem solicitou pode cancelar esta ação"));
    open();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.getByText("Apenas quem solicitou pode cancelar esta ação")).toBeInTheDocument());
  });
});

describe("CopilotPanel: cartões de proposta", () => {
  beforeEach(() => {
    resetThread();
    confirm.mockReset();
    cancel.mockReset();
    server.status = { pa1: "pending" };
    server.down = false;
    list.current = [card()];
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const button = (name: string) => screen.getByRole("button", { name });

  it("dois toques em Confirmar fazem uma chamada; os botões travam", async () => {
    let finish: (v: unknown) => void = () => {};
    confirm.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    open();
    // Same tick, before the re-render that disables the button.
    act(() => {
      button("Confirmar").click();
      button("Confirmar").click();
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(button("Confirmar")).toHaveAttribute("aria-busy", "true");
    expect(button("Cancelar")).toBeDisabled();
    await act(async () => finish({ ok: true, message: "Mensagem enviada." }));
    expect(await notice()).toHaveTextContent("Mensagem enviada.");
  });

  it.each([
    ["falha de rede", new Error("offline")],
    ["falha técnica no servidor", new ConvexError("Não foi possível executar a ação. Tente de novo ou peça outra vez ao Copiloto.")],
  ])("%s: o cartão volta a aceitar o toque", async (_name, error) => {
    confirm.mockRejectedValue(error);
    open();
    fireEvent.click(button("Confirmar"));
    await waitFor(() => expect(button("Confirmar")).toBeEnabled());
    expect(screen.queryByTestId("proposal-notice")).toBeNull();
  });

  it("recusada e ainda aberta: o cartão fica com o motivo e dá para tentar de novo ou cancelar", async () => {
    confirm.mockRejectedValueOnce(new ConvexError("Conecte o canal antes"));
    open();
    fireEvent.click(button("Confirmar"));
    await screen.findByTestId("proposal-refusal");
    expect(button("Confirmar")).toBeEnabled();
    expect(button("Cancelar")).toBeEnabled();

    confirm.mockResolvedValue({ ok: true, message: "Feito." });
    fireEvent.click(button("Confirmar"));
    expect(screen.queryByTestId("proposal-refusal")).toBeNull();
    expect(await notice()).toHaveTextContent("Feito.");
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("recusada sem conseguir ler o estado: o cartão que segue na lista fica", async () => {
    confirm.mockRejectedValue(new ConvexError("Conecte o canal antes"));
    server.down = true;
    open();
    fireEvent.click(button("Confirmar"));
    expect(await screen.findByTestId("proposal-refusal")).toHaveTextContent("Conecte o canal antes");
    expect(button("Cancelar")).toBeEnabled();
  });

  it("recusa que chega com o painel fechado: toast agora, motivo no cartão ao abrir", async () => {
    let fail: (e: unknown) => void = () => {};
    confirm.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
    const view = open();
    fireEvent.click(button("Confirmar"));
    view.rerender(ui("org1", false));
    await act(async () => fail(new ConvexError("Conecte o canal antes")));
    expect(await screen.findByText("Conecte o canal antes")).toBeInTheDocument();
    view.rerender(ui());
    expect(screen.getByTestId("proposal-refusal")).toHaveTextContent("Conecte o canal antes");
  });

  it("confirmar algo já confirmado em outro lugar não manda pedir de novo", async () => {
    confirm.mockRejectedValue(new ConvexError("Proposta já resolvida; peça de novo se ainda precisar"));
    server.status = { pa1: "executed" };
    open();
    fireEvent.click(button("Confirmar"));
    expect(await screen.findByTestId("proposal-notice")).toHaveTextContent("Esta proposta já foi confirmada em outro lugar.");
    expect(document.body).not.toHaveTextContent(/peça de novo/i);
  });

  it("cancelar trava, chama uma vez e dá retorno", async () => {
    cancel.mockImplementation(async () => {
      server.status = { pa1: "canceled" };
      return null;
    });
    open();
    fireEvent.click(button("Cancelar"));
    fireEvent.click(button("Cancelar"));
    expect(button("Confirmar")).toBeDisabled();
    expect(await notice()).toHaveTextContent("Esta proposta foi cancelada.");
    // Announced; no success toast with the panel open.
    expect(screen.getByRole("status")).toHaveTextContent("Proposta cancelada");
    expect(screen.getAllByText("Proposta cancelada")).toHaveLength(1);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("mostra até quando vale", () => {
    open();
    expect(screen.getByText("Vale até 14:15")).toBeInTheDocument();
    expect(screen.getByText(/vale por mais 15 min/)).toBeInTheDocument();
  });

  it("cancelar algo já executado avisa isso, não 'Proposta cancelada'", async () => {
    cancel.mockResolvedValue(null);
    server.status = { pa1: "executed" };
    open();
    fireEvent.click(button("Cancelar"));
    const notice = await screen.findByTestId("proposal-notice");
    expect(notice).toHaveAttribute("data-kind", "executed");
    // Notice and toast.
    await waitFor(() => expect(screen.getAllByText("Esta proposta já foi confirmada em outro lugar.")).toHaveLength(2));
    expect(screen.queryByText("Proposta cancelada")).toBeNull();
  });

  it("cancelar sem conseguir ler o estado: texto neutro", async () => {
    cancel.mockResolvedValue(null);
    server.down = true;
    open();
    fireEvent.click(button("Cancelar"));
    expect(await screen.findByTestId("proposal-notice")).toHaveTextContent("Esta proposta não está mais aberta.");
    expect(screen.queryByText("Proposta cancelada")).toBeNull();
  });

  const leaves = (view: ReturnType<typeof render>, status: string | null, isOpen = true) => {
    server.status = status ? { pa1: status } : {};
    list.current = [];
    view.rerender(ui("org1", isOpen));
  };

  it.each([
    ["expired", "Esta proposta venceu. Peça de novo se ainda precisar."],
    ["executed", "Esta proposta já foi confirmada em outro lugar."],
    ["canceled", "Esta proposta foi cancelada."],
  ])("sai da lista sem toque aqui (%s): vale o estado do servidor, não o relógio", (status, text) => {
    const view = open();
    // Seconds after the deadline: the clock alone would say "expired" for all of them.
    vi.setSystemTime(NOW + 15 * 60_000 + 500);
    leaves(view, status);
    const notice = screen.getByTestId("proposal-notice");
    expect(notice).toHaveAttribute("data-kind", status);
    expect(notice).toHaveTextContent("Fazer algo com Bia");
    expect(notice).toHaveTextContent(text);
    expect(screen.getByRole("status")).toHaveTextContent(text);
    fireEvent.click(button("Dispensar aviso"));
    expect(screen.queryByTestId("proposal-notice")).toBeNull();
  });

  it("enquanto o estado não chega, texto neutro; depois, o real", () => {
    const view = open();
    vi.setSystemTime(NOW + 15 * 60_000 + 500);
    leaves(view, null);
    expect(screen.getByTestId("proposal-notice")).toHaveTextContent("Esta proposta não está mais aberta.");
    expect(document.body).not.toHaveTextContent(/peça de novo/i);
    leaves(view, "executed");
    expect(screen.getByTestId("proposal-notice")).toHaveAttribute("data-kind", "executed");
  });

  it("sai com o painel fechado: o aviso está lá ao abrir, sem repetir anúncio", () => {
    const view = open();
    view.rerender(ui("org1", false));
    leaves(view, "expired", false);
    view.rerender(ui());
    expect(screen.getByTestId("proposal-notice")).toHaveTextContent("Esta proposta venceu");
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("a região de anúncio fica dentro do diálogo, montada vazia antes do primeiro texto", () => {
    const view = open();
    const region = screen.getByRole("status");
    expect(screen.getByRole("dialog")).toContainElement(region);
    expect(region.textContent).toBe("");
    leaves(view, "expired");
    expect(screen.getByRole("status")).toBe(region);
    expect(region).toHaveTextContent("venceu");
  });

  it("anúncio velho some ao fechar e reabrir", () => {
    const view = open();
    leaves(view, "expired");
    expect(screen.getByRole("status")).toHaveTextContent("venceu");
    view.rerender(ui("org1", false));
    view.rerender(ui());
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("resposta que chega com o painel fechado também vira toast", async () => {
    let finish: (v: unknown) => void = () => {};
    confirm.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const view = open();
    fireEvent.click(button("Confirmar"));
    view.rerender(ui("org1", false));
    await act(async () => finish({ ok: true, message: "Feito.\nLuz ficou de fora" }));
    expect(await screen.findByText(/Luz ficou de fora/)).toBeInTheDocument();
    expect(screen.queryByTestId("proposal-notice")).toBeNull();
    view.rerender(ui());
    expect(screen.getByTestId("proposal-notice")).toHaveTextContent("Luz ficou de fora");
  });

  it("guarda só os 5 avisos mais recentes, e 'Nova conversa' limpa", () => {
    list.current = Array.from({ length: 7 }, (_, i) => card({ _id: `p${i}`, preview: `Proposta ${i}`, createdAt: NOW + i }));
    server.status = Object.fromEntries(list.current.map((p) => [p._id, "expired"]));
    const view = open();
    list.current = [];
    view.rerender(ui());
    const notices = screen.getAllByTestId("proposal-notice");
    expect(notices).toHaveLength(5);
    expect(notices[0]).toHaveTextContent("Proposta 2");
    fireEvent.click(button("Nova conversa"));
    expect(screen.queryAllByTestId("proposal-notice")).toHaveLength(0);
    expect(newThread).toHaveBeenCalled();
  });

  describe("foco", () => {
    const two = () => {
      list.current = [card(), card({ _id: "pa2", preview: "Mover Luz", createdAt: NOW + 1 })];
      server.status = { pa1: "pending", pa2: "pending" };
    };
    const press = (el: HTMLElement) => {
      el.focus();
      fireEvent.click(el);
    };
    const first = (name: string) => screen.getAllByRole("button", { name })[0];

    it("vai para o aviso no lugar do cartão; ao dispensar, para o próximo; no fim, para o campo", async () => {
      two();
      confirm.mockResolvedValue({ ok: false, expired: true, message: "Essa confirmação venceu" });
      open();
      press(first("Confirmar"));
      const notice = await screen.findByTestId("proposal-notice");
      expect(notice).toHaveFocus();
      press(button("Dispensar aviso"));
      expect(screen.getByRole("group", { name: "Mover Luz" })).toHaveFocus();

      press(button("Confirmar"));
      await screen.findByTestId("proposal-notice");
      press(button("Dispensar aviso"));
      expect(screen.getByRole("textbox")).toHaveFocus();
    });

    it("recusa que mantém o cartão leva o foco para ele", async () => {
      confirm.mockRejectedValue(new ConvexError("Conecte o canal antes"));
      open();
      const tapped = button("Confirmar");
      // Browsers drop the focus of a button that gets disabled; jsdom does not, so drop it by hand.
      tapped.focus();
      tapped.blur();
      fireEvent.click(tapped);
      await screen.findByTestId("proposal-refusal");
      expect(screen.getByRole("group", { name: "Fazer algo com Bia" })).toHaveFocus();
    });

    it("não rouba o foco de quem está digitando", () => {
      two();
      const view = open();
      first("Confirmar").focus();
      screen.getByRole("textbox").focus();
      list.current = list.current.slice(1);
      server.status = { pa1: "expired" };
      view.rerender(ui());
      expect(screen.getByRole("textbox")).toHaveFocus();
    });
  });

  it("trocar de empresa não vira aviso de vencida", () => {
    const view = open();
    vi.setSystemTime(NOW + 15 * 60_000 + 500);
    list.current = [];
    view.rerender(ui("org2"));
    expect(screen.queryByTestId("proposal-notice")).toBeNull();
  });

  it("resultado de várias linhas fica no lugar do cartão, com as quebras, até dispensar", async () => {
    const message = "18 leads movidos para «Ganho»\n2 pulados:\nMarta (arquivado)\nLuz (arquivado)";
    list.current = [card({ tool: "moveLeadsBatch", preview: "Mover 20 leads para «Ganho»\n\n1. Marta" })];
    confirm.mockResolvedValue({ ok: true, message });
    open();
    fireEvent.click(button("Mover"));
    list.current = [];
    const notice = await screen.findByTestId("proposal-notice");
    const text = within(notice).getByText(/18 leads movidos/);
    expect(text.textContent).toBe(message);
    expect(text).toHaveClass("whitespace-pre-wrap");
    expect(screen.queryByRole("button", { name: "Mover" })).toBeNull();
    fireEvent.click(button("Dispensar aviso"));
    expect(screen.queryByTestId("proposal-notice")).toBeNull();
  });

  it("cada cartão é um grupo com nome, e só o que apaga parece perigoso", () => {
    list.current = [
      card({ tool: "sendCustomerReply", preview: "Enviar para Marta (WhatsApp)\n\nOi!" }),
      card({ _id: "pa2", tool: "deleteLead", preview: "Excluir permanentemente o lead Luz", createdAt: NOW + 1 }),
    ];
    open();
    const send = within(screen.getByRole("group", { name: "Enviar para Marta (WhatsApp)" })).getByRole("button", { name: "Enviar" });
    const remove = within(screen.getByRole("group", { name: "Excluir permanentemente o lead Luz" })).getByRole("button", { name: "Excluir" });
    expect(send).toHaveClass("bg-brand-600");
    expect(remove).toHaveClass("bg-semantic-error");
    // The difference does not depend on the hue: side stripe and filled icon.
    const [plainCard, dangerCard] = [send, remove].map((b) => b.closest("[data-copilot-card]") as HTMLElement);
    expect(dangerCard).toHaveClass("border-l-4", "border-l-semantic-error");
    expect(within(dangerCard).getByTestId("danger-mark")).toHaveClass("bg-semantic-error");
    expect(plainCard).not.toHaveClass("border-l-4");
    // Brand border (the AI reply has the same background), but never a tint: in Claro it reads as danger.
    expect(plainCard).toHaveClass("border-brand-500", "bg-surface-overlay");
    expect(plainCard.className).not.toMatch(/bg-(brand|semantic)|border-semantic/);
    expect(within(plainCard).queryByTestId("danger-mark")).toBeNull();
  });

  it("anuncia o cartão que chega, não os que já estavam lá", () => {
    const view = open();
    expect(screen.getByRole("status").textContent).toBe("");
    list.current = [...list.current, card({ _id: "pa2", preview: "Mover Luz\ndetalhe", createdAt: NOW + 1 })];
    view.rerender(ui());
    expect(screen.getByRole("status")).toHaveTextContent("Nova proposta para confirmar: Mover Luz");
  });
});

describe("CopilotPanel: a conversa", () => {
  beforeEach(() => {
    resetThread();
    confirm.mockReset();
    cancel.mockReset();
    server.status = {};
    server.down = false;
    list.current = [];
    stream.threadId = "t1";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });
  afterEach(() => vi.useRealTimers());

  const userRow = { _id: "u1", role: "user", content: "como está o funil?", createdAt: NOW - 5000 };
  const step = (id: string, content: string, over: Record<string, unknown> = {}) => ({
    _id: id, role: "assistant", content, createdAt: NOW - 4000, turnId: "run1", status: "done", ...over,
  });
  const preamble = step("a1", "Vou olhar o funil.", { toolCalls: [{ name: "getPipelineOverview" }] });
  const streamingNow = () => {
    stream.isStreaming = true;
    stream.live = {
      seq: 1, userText: userRow.content, text: "Vou olhar o funil.", afterTool: true,
      tools: [{ name: "getPipelineOverview", done: false }],
    };
    saved.messages = [userRow, preamble];
  };

  it("durante o stream: um balão só, o preâmbulo uma vez, um indicador", () => {
    streamingNow();
    open();
    expect(screen.getAllByTestId("assistant-turn")).toHaveLength(1);
    expect(screen.getAllByTestId("assistant-bubble")).toHaveLength(1);
    expect(screen.getAllByText("Vou olhar o funil.")).toHaveLength(1);
    expect(screen.getAllByTestId("user-bubble")).toHaveLength(1);
    expect(screen.getAllByTestId("activity-spinner")).toHaveLength(1);
    expect(screen.getByTestId("turn-activity")).toHaveTextContent("Consultando o funil…");
    expect(screen.getByTestId("stream-status")).toHaveTextContent("Consultando o funil…");
    expect(document.body).not.toHaveTextContent("getPipelineOverview");
  });

  it("antes de a mensagem ser salva ela já aparece; ao salvar e ao terminar, os mesmos elementos", () => {
    stream.isStreaming = true;
    stream.live = { seq: 1, userText: userRow.content, text: "", afterTool: false, tools: [] };
    const view = open();
    const bubble = screen.getByTestId("user-bubble");
    const turn = screen.getByTestId("assistant-turn");
    expect(turn).toHaveTextContent("Pensando…");

    streamingNow();
    view.rerender(ui());
    expect(screen.getByTestId("user-bubble")).toBe(bubble);
    expect(screen.getByTestId("assistant-turn")).toBe(turn);

    stream.isStreaming = false;
    stream.live = { ...stream.live!, text: "Vou olhar o funil.\n\nSão 3 leads.", tools: [{ name: "getPipelineOverview", done: true }] };
    saved.messages = [userRow, preamble, step("a2", "São 3 leads.")];
    view.rerender(ui());
    expect(screen.getByTestId("assistant-turn")).toBe(turn);
    expect(screen.getByTestId("turn-activity")).toHaveTextContent("Consultou o funil");
    expect(screen.queryByTestId("activity-spinner")).toBeNull();
    expect(screen.getAllByText("São 3 leads.")).toHaveLength(1);
    expect(screen.getByTestId("stream-status")).toHaveTextContent("Resposta pronta");
  });

  it("rodada sem texto não vira balão", () => {
    saved.messages = [userRow, step("a1", "", { toolCalls: [{ name: "createTask" }] })];
    open();
    expect(screen.getByTestId("turn-activity")).toHaveTextContent("Criou tarefa");
    expect(screen.queryByTestId("assistant-bubble")).toBeNull();
    expect(screen.queryByRole("button", { name: "Copiar resposta" })).toBeNull();
  });

  it("muitas atividades viram uma contagem que abre", () => {
    const names = ["listLeads", "getLeadDetail", "createTask", "moveLead"];
    saved.messages = [userRow, step("a1", "Feito.", { toolCalls: names.map((name) => ({ name })) })];
    open();
    const more = screen.getByRole("button", { name: "4 ações" });
    expect(screen.queryByText("Criou tarefa")).toBeNull();
    fireEvent.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Criou tarefa")).toBeInTheDocument();
  });

  it("copia o turno inteiro", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    saved.messages = [userRow, preamble, step("a2", "São 3 leads.")];
    open();
    fireEvent.click(screen.getByRole("button", { name: "Copiar resposta" }));
    expect(writeText).toHaveBeenCalledWith("Vou olhar o funil.\n\nSão 3 leads.");
  });

  it("linha em andamento sem stream aqui: 'respondendo…'; com erro, aviso no turno", () => {
    saved.messages = [userRow, step("a1", "Parte", { status: "streaming" })];
    const view = open();
    expect(screen.getByText("respondendo…")).toBeInTheDocument();
    saved.messages = [userRow, step("a1", "Parte", { status: "error" })];
    view.rerender(ui());
    expect(screen.queryByText("respondendo…")).toBeNull();
    expect(screen.getByTestId("turn-error")).toHaveTextContent("A resposta foi interrompida.");
  });

  const proposal = (over: Record<string, unknown> = {}) => ({
    _id: "pa1", tool: "deleteLead", title: "Excluir o lead Luz", status: "pending",
    createdAt: NOW - 3000, expiresAt: NOW + 15 * 60_000, ...over,
  });
  const pending = () => {
    saved.messages = [userRow, preamble];
    saved.proposals = [proposal()];
    list.current = [card({ tool: "deleteLead", preview: "Excluir o lead Luz" })];
    server.status = { pa1: "pending" };
  };
  /** The server resolves the proposal: it leaves the open list and changes in the thread. */
  const resolve = (over: Record<string, unknown>) => {
    saved.proposals = [proposal({ resolvedAt: NOW, ...over })];
    server.status = { pa1: String(over.status) };
    list.current = [];
  };
  const expectRowOnly = (word: string) => {
    const row = screen.getByTestId("proposal-outcome");
    expect(row).toHaveTextContent("Excluir o lead Luz");
    expect(row).toHaveTextContent(word);
    expect(screen.queryByRole("button", { name: "Excluir" })).toBeNull();
    expect(screen.queryByTestId("proposal-notice")).toBeNull();
  };
  const remount = (view: ReturnType<typeof render>) => {
    view.unmount();
    return open();
  };

  it("confirmada: o cartão dá lugar ao registro, sem toast, e ele continua ao remontar", async () => {
    pending();
    confirm.mockImplementation(async () => {
      resolve({ status: "executed", resultMessage: "Lead \"Luz\" excluído" });
      return { ok: true, message: "Lead \"Luz\" excluído" };
    });
    const view = open();
    expect(screen.queryByTestId("proposal-outcome")).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Excluir" })));
    expectRowOnly("Confirmada · 14:00");
    expect(screen.getByTestId("proposal-outcome")).toHaveTextContent('Lead "Luz" excluído');
    // The row and the screen reader announcement; no toast.
    expect(screen.getAllByText(/Lead "Luz" excluído/)).toHaveLength(2);
    remount(view);
    expectRowOnly("Confirmada");
  });

  it("cancelada: idem", async () => {
    pending();
    cancel.mockImplementation(async () => {
      resolve({ status: "canceled" });
      return null;
    });
    const view = open();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Cancelar" })));
    expectRowOnly("Cancelada · 14:00");
    remount(view);
    expectRowOnly("Cancelada");
  });

  it("venceu no servidor, e também só no relógio daqui: um registro, sem cartão", () => {
    pending();
    const view = open();
    resolve({ status: "expired" });
    view.rerender(ui());
    expectRowOnly("Venceu");
    const again = remount(view);
    expectRowOnly("Venceu");

    pending();
    saved.proposals = [proposal({ expiresAt: NOW - 1 })];
    remount(again);
    expectRowOnly("Venceu");
  });

  it("recusa de proposta desta conversa continua como aviso", async () => {
    pending();
    confirm.mockImplementation(async () => {
      resolve({ status: "expired" });
      return { ok: false, expired: true, message: "Essa confirmação venceu" };
    });
    open();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Excluir" })));
    expect(screen.getByTestId("proposal-notice")).toHaveTextContent("Essa confirmação venceu");
    expect(screen.getAllByTestId("proposal-outcome")).toHaveLength(1);
  });

  it("só acompanha o fim quando a pessoa está lá; 'Ir para o fim' volta", () => {
    streamingNow();
    const view = open();
    const box = screen.getByTestId("copilot-scroll");
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 1000 });
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 400 });
    expect(screen.queryByRole("button", { name: "Ir para o fim" })).toBeNull();

    box.scrollTop = 100;
    fireEvent.scroll(box);
    stream.live = { ...stream.live!, text: "Vou olhar o funil. Mais" };
    view.rerender(ui());
    expect(box.scrollTop).toBe(100);

    fireEvent.click(screen.getByRole("button", { name: "Ir para o fim" }));
    expect(box.scrollTop).toBe(1000);
    expect(screen.queryByRole("button", { name: "Ir para o fim" })).toBeNull();
  });
});
