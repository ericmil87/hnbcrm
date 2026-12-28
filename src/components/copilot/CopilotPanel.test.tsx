import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Toaster } from "sonner";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
import en from "../../i18n/server-messages/en.json";
import es from "../../i18n/server-messages/es.json";
import { setServerDictionary } from "../../i18n/serverText";

const { confirm, cancel } = vi.hoisted(() => ({ confirm: vi.fn(), cancel: vi.fn() }));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "copilot:listPendingActions"
      ? [{ _id: "pa1", tool: "deleteLead", preview: "Excluir o lead Bia", expiresAt: 0, createdAt: 0 }]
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

const open = () =>
  render(
    <>
      <Toaster />
      <CopilotPanel organizationId={"org1" as Id<"organizations">} open onClose={() => {}} />
    </>
  );

describe("CopilotPanel: confirmação", () => {
  beforeEach(() => {
    confirm.mockReset();
    cancel.mockReset();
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
    expect(await screen.findByText("Essa confirmação venceu; peça de novo ao Copiloto")).toBeInTheDocument();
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
