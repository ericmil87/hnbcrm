import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Toaster } from "sonner";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
import en from "../../i18n/server-messages/en.json";
import es from "../../i18n/server-messages/es.json";
import { setServerDictionary } from "../../i18n/serverText";

const { confirm, cancel, list } = vi.hoisted(() => ({
  confirm: vi.fn(),
  cancel: vi.fn(),
  list: { current: [] as { _id: string; tool: string; preview: string; expiresAt: number; createdAt: number }[] },
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "copilot:listPendingActions"
      ? list.current
      : undefined,
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "copilot:confirmPendingAction" ? confirm : cancel,
}));
vi.mock("@/hooks/useCopilotStream", () => ({
  toolLabel: (name: string) => name,
  useCopilotStream: () => ({
    streamingText: "", activeTools: [], isStreaming: false, error: null, threadId: null,
    sendMessage: vi.fn(), startNewThread: vi.fn(), discardThread: vi.fn(),
  }),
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

describe("CopilotPanel: confirmação", () => {
  beforeEach(() => {
    confirm.mockReset();
    cancel.mockReset();
    list.current = [card()];
  });

  const confirmWith = (outcome: unknown) => {
    confirm.mockResolvedValue(outcome);
    open();
    fireEvent.click(screen.getByRole("button", { name: "Confirmar" }));
  };

  it("confirmada: mostra a mensagem do servidor", async () => {
    confirmWith({ ok: true, message: "Esse trecho já está no texto; nada foi alterado" });
    expect(await screen.findByText("Esse trecho já está no texto; nada foi alterado")).toBeInTheDocument();
    expect(screen.queryByText("Ação executada")).not.toBeInTheDocument();
  });

  it("confirmada sem mensagem: 'Ação executada'", async () => {
    confirmWith({ ok: true, message: "" });
    expect(await screen.findByText("Ação executada")).toBeInTheDocument();
  });

  it("confirmada em outro idioma: a mensagem do servidor sai traduzida", async () => {
    setServerDictionary(en);
    try {
      confirmWith({ ok: true, message: "Esse trecho já está no texto; nada foi alterado" });
      expect(await screen.findByText("That passage is already in the text; nothing was changed")).toBeInTheDocument();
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
    expect(await screen.findByText("Grupo não existe mais")).toBeInTheDocument();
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
    confirm.mockReset();
    cancel.mockReset();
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
    expect(await screen.findByText("Mensagem enviada.")).toBeInTheDocument();
  });

  it("recusa libera os botões de novo", async () => {
    confirm.mockRejectedValue(new ConvexError("Grupo não existe mais"));
    open();
    fireEvent.click(button("Confirmar"));
    await waitFor(() => expect(button("Confirmar")).toBeEnabled());
  });

  it("cancelar trava, chama uma vez e dá retorno", async () => {
    cancel.mockResolvedValue(null);
    open();
    fireEvent.click(button("Cancelar"));
    fireEvent.click(button("Cancelar"));
    expect(button("Confirmar")).toBeDisabled();
    expect(await screen.findByText("Proposta cancelada")).toBeInTheDocument();
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("mostra até quando vale", () => {
    open();
    expect(screen.getByText("Vale até 14:15")).toBeInTheDocument();
  });

  it("cartão que vence deixa um aviso dispensável no lugar", () => {
    const view = open();
    vi.setSystemTime(NOW + 15 * 60_000 + 500);
    list.current = [];
    view.rerender(ui());
    const notice = screen.getByTestId("proposal-notice");
    expect(notice).toHaveTextContent("Fazer algo com Bia");
    expect(notice).toHaveTextContent("Esta proposta venceu. Peça de novo se ainda precisar.");
    expect(screen.getByRole("status")).toHaveTextContent("Esta proposta venceu");
    fireEvent.click(button("Dispensar aviso"));
    expect(screen.queryByTestId("proposal-notice")).toBeNull();
  });

  it("vence com o painel fechado: o aviso está lá ao abrir", () => {
    const view = open();
    view.rerender(ui("org1", false));
    vi.setSystemTime(NOW + 15 * 60_000 + 500);
    list.current = [];
    view.rerender(ui("org1", false));
    view.rerender(ui());
    expect(screen.getByTestId("proposal-notice")).toHaveTextContent("Esta proposta venceu");
  });

  it("some antes da validade (confirmada em outro lugar ou retirada): nada a dizer", () => {
    const view = open();
    vi.setSystemTime(NOW + 60_000);
    list.current = [];
    view.rerender(ui());
    expect(screen.queryByTestId("proposal-notice")).toBeNull();
  });

  it("some percebido muito depois da validade: não afirma que venceu", () => {
    const view = open();
    vi.setSystemTime(NOW + 60 * 60_000);
    list.current = [];
    view.rerender(ui());
    expect(screen.getByTestId("proposal-notice")).toHaveAttribute("data-kind", "closed");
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
  });

  it("anuncia o cartão que chega, não os que já estavam lá", () => {
    const view = open();
    expect(screen.getByRole("status").textContent).toBe("");
    list.current = [...list.current, card({ _id: "pa2", preview: "Mover Luz\ndetalhe", createdAt: NOW + 1 })];
    view.rerender(ui());
    expect(screen.getByRole("status")).toHaveTextContent("Nova proposta para confirmar: Mover Luz");
  });
});
