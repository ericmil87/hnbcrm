import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const state = vi.hoisted(() => ({ page: { results: [] as unknown[], status: "Exhausted", loadMore: vi.fn() } }));
vi.mock("convex/react", () => ({ usePaginatedQuery: () => state.page }));

import { ItemHistory } from "./ItemHistory";

const entry = (at: number) => ({ at, kind: "confirm", actorType: "human", actorName: "Pessoa Exemplo" });
const open = () => render(<ItemHistory itemId={"p1" as never} timeZone="America/Sao_Paulo" />);
const EMPTY_TEXT = "Nenhuma mudança registrada ainda.";

beforeEach(() => {
  state.page = { results: [], status: "Exhausted", loadMore: vi.fn() };
});

describe("histórico de disponibilidade", () => {
  it("página vazia com mais a ler continua carregando e não diz que está vazio", () => {
    state.page.status = "CanLoadMore";
    open();
    expect(state.page.loadMore).toHaveBeenCalledWith(10);
    expect(screen.queryByText(EMPTY_TEXT)).toBeNull();
  });

  it("página curta completa o que falta", () => {
    state.page = { results: [entry(1), entry(2), entry(3)], status: "CanLoadMore", loadMore: vi.fn() };
    open();
    expect(state.page.loadMore).toHaveBeenCalledWith(7);
    expect(screen.getAllByText("Confirmou que continua igual")).toHaveLength(3);
  });

  it("com a lista cheia, só carrega mais quando a pessoa pede", async () => {
    state.page = { results: Array.from({ length: 10 }, (_, i) => entry(i)), status: "CanLoadMore", loadMore: vi.fn() };
    open();
    expect(state.page.loadMore).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Ver mais antigas" }));
    expect(state.page.loadMore).toHaveBeenCalledWith(20);
  });

  it("lido até o fim: sem botão; sem nada, diz que não há mudanças", () => {
    state.page.results = [entry(1)];
    const view = open();
    expect(screen.queryByRole("button")).toBeNull();
    view.unmount();
    state.page.results = [];
    open();
    expect(screen.getByText(EMPTY_TEXT)).toBeInTheDocument();
  });
});
