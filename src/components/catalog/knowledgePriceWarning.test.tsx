import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Id } from "../../../convex/_generated/dataModel";
import { KnowledgePriceWarning } from "./KnowledgePriceWarning";

const state = vi.hoisted(() => ({ result: undefined as unknown }));
vi.mock("convex/react", () => ({ useQuery: () => state.result }));

const mount = () => render(<KnowledgePriceWarning agentMemberId={"m1" as Id<"teamMembers">} />);

describe("aviso de preço no conhecimento", () => {
  beforeEach(() => {
    state.result = undefined;
  });

  it("sem conflito (ou carregando) não mostra nada", () => {
    expect(mount().container.innerHTML).toBe("");
    state.result = { currency: "BRL", conflicts: [], unchecked: [], partial: false };
    expect(mount().container.innerHTML).toBe("");
  });

  it("trecho não conferido: diz que o atendente não vai repetir o valor e mostra qual é", () => {
    state.result = {
      currency: "BRL", conflicts: [], partial: true,
      unchecked: [{ source: "persona", excerpt: "Sala Beta: R$ 40,00" }],
    };
    mount();
    const box = screen.getByRole("status");
    expect(box).toHaveTextContent("O atendente não vai repetir estes valores.");
    expect(box).toHaveTextContent("Sala Beta: R$ 40,00");
    expect(box).toHaveTextContent("Nas instruções do atendente");
    expect(box).not.toHaveTextContent("Há preços aqui que também estão no catálogo");
  });

  it("lista o trecho, o valor do texto e o do catálogo, sem nenhum botão que apague", () => {
    state.result = {
      currency: "BRL",
      partial: true,
      unchecked: [],
      conflicts: [{ source: "knowledge", excerpt: "Sala Alfa: R$ 25,00", textCents: 2500, itemId: "i1", itemName: "Sala Alfa", priceCents: 3000 }],
    };
    mount();
    const box = screen.getByRole("status");
    expect(box).toHaveTextContent("Sala Alfa: R$ 25,00");
    expect(box.textContent?.replace(/\s/g, " ")).toContain("Sala Alfa: no texto R$ 25,00, no catálogo R$ 30,00");
    expect(box).toHaveTextContent("Pode haver outros trechos além destes.");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
