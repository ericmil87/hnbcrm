// A failed call is not an empty answer: "the AI found nothing" only after a call that worked.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ConvexError } from "convex/values";
import type { Id } from "../../../../convex/_generated/dataModel";
import { ProfileAiReviewModal } from "./ProfileAiReviewModal";

const suggest = vi.hoisted(() => vi.fn());

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("convex/react", () => ({ useAction: () => suggest, useMutation: () => vi.fn() }));
vi.mock("@/components/catalog/useCatalogVocab", () => ({ useCatalogVocab: () => ({ one: "item", many: "itens" }) }));

const EMPTY = /A IA não encontrou características claras/;

const open = () =>
  render(
    <ProfileAiReviewModal
      organizationId={"org1" as Id<"organizations">}
      traits={[]}
      productIds={["p1" as Id<"catalogItems">]}
      onDone={() => {}}
      onClose={() => {}}
    />,
  );

// Braces: a function returned by `beforeEach` runs as teardown, and `mockReset` returns the mock.
beforeEach(() => {
  suggest.mockReset();
});

describe("Gerar perfil com IA", () => {
  it("chamada recusada: mostra o texto do servidor, sem dizer que a IA não achou nada", async () => {
    suggest.mockRejectedValue(new ConvexError("Ative a IA primeiro."));
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("Ative a IA primeiro.");
    expect(screen.queryByText(EMPTY)).toBeNull();
    expect(screen.queryByText(/Leitura:/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Gravar/ })).toBeNull();
  });

  it("erro técnico: texto genérico, nunca o do Convex", async () => {
    suggest.mockRejectedValue(new Error("[CONVEX A(catalogProfileAi:suggestProfiles)] [Request ID: abc] Server Error"));
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível gerar o perfil.");
    expect(document.body).not.toHaveTextContent("Server Error");
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it("chamada que volta com aviso: mostra o aviso no lugar do vazio", async () => {
    suggest.mockResolvedValue({ suggestions: [], failed: 1, warning: "Nenhum provedor de IA disponível." });
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("Nenhum provedor de IA disponível.");
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it("chamada que deu certo e veio vazia: diz que não encontrou", async () => {
    suggest.mockResolvedValue({ suggestions: [], failed: 0 });
    open();
    expect(await screen.findByText(EMPTY)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
