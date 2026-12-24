import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { Composer } from "./Composer";
import { ConversationInteractionProvider, useInteractionState } from "./conversationInteraction";
import type { Id } from "../../../convex/_generated/dataModel";

vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "orgModules:getOrgModules" ? { catalog: true } : undefined,
  usePaginatedQuery: () => ({ results: [], status: "LoadingFirstPage", loadMore: () => {} }),
  useMutation: () => async () => null,
  useAction: () => async () => null,
  useConvex: () => ({}),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
}));

/** Primeira carga do seletor falha (chunk indisponível); a segunda funciona. */
const chunk = vi.hoisted(() => ({ loads: 0 }));
vi.mock("@/components/inbox/ProductSendPicker", () => ({
  get ProductSendPicker() {
    if (++chunk.loads === 1) throw new Error("Failed to fetch dynamically imported module");
    return ({ open }: { open: boolean }) => (open ? <div>seletor de produtos</div> : null);
  },
}));

function ComposerInConversation() {
  return (
    <ConversationInteractionProvider value={useInteractionState()}>
      <Composer organizationId={"org1" as Id<"organizations">} conversationId={"conv1" as Id<"conversations">} canReply />
    </ConversationInteractionProvider>
  );
}

describe("Composer: chunk do seletor de produtos falhou", () => {
  test("o botão Enviar itens tenta carregar de novo", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <MemoryRouter>
        <ComposerInConversation />
      </MemoryRouter>,
    );
    await vi.waitFor(() => expect(errors).toHaveBeenCalledWith("ErrorBoundary caught:", expect.anything(), expect.anything()));
    await userEvent.click(screen.getByRole("button", { name: "Enviar itens" }));
    expect(await screen.findByText("seletor de produtos")).toBeTruthy();
    errors.mockRestore();
  });
});
