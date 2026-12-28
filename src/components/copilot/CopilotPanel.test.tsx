import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Toaster } from "sonner";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";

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
