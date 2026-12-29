import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toast } from "sonner";
import { describe, expect, it, vi } from "vitest";
import { ManualTakeoverControl } from "./ManualTakeoverControl";

const nativeOnly = /Pedir resposta sugerida|Devolver à IA|IA ativa|Instruir/;

describe("ManualTakeoverControl (sem os controles da IA nativa)", () => {
  it("mostra Assumir conversa, sem nenhum controle que só existe com a IA nativa", async () => {
    const onAssume = vi.fn();
    render(<ManualTakeoverControl state={{ kind: "assume" }} onAssume={onAssume} onResume={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: "Assumir conversa" }));
    expect(onAssume).toHaveBeenCalledOnce();
    expect(screen.queryByText(nativeOnly)).not.toBeInTheDocument();
  });

  it("assumida por mim: Você assumiu, com o caminho de volta", async () => {
    const onResume = vi.fn();
    render(
      <ManualTakeoverControl
        state={{ kind: "taken", mine: true, ownerName: "Ana Souza", heldElsewhere: false }}
        onAssume={vi.fn()}
        onResume={onResume}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Você assumiu esta conversa" }));
    expect(screen.queryByText(nativeOnly)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Liberar para a IA" }));
    expect(onResume).toHaveBeenCalledOnce();
  });

  it("assumida por colega: mostra o primeiro nome", () => {
    render(
      <ManualTakeoverControl
        state={{ kind: "taken", mine: false, ownerName: "Ana Souza", heldElsewhere: false }}
        onAssume={vi.fn()}
        onResume={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: "Ana assumiu esta conversa" })).toBeInTheDocument();
  });

  it("cliente com uma pessoa em outra conversa: diz isso e ainda deixa assumir esta", async () => {
    const onAssume = vi.fn();
    render(
      <ManualTakeoverControl
        state={{ kind: "heldElsewhere", mine: false, ownerName: "Ana Souza" }}
        onAssume={onAssume}
        onResume={vi.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: /Em outra conversa/ }));
    expect(screen.getByText("Este cliente já está com Ana em outra conversa.")).toBeInTheDocument();
    expect(screen.queryByText("Liberar para a IA")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Assumir conversa" }));
    expect(onAssume).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("assumida aqui e em outra conversa: avisa antes de liberar", async () => {
    render(
      <ManualTakeoverControl
        state={{ kind: "taken", mine: true, ownerName: "Ana Souza", heldElsewhere: true }}
        onAssume={vi.fn()}
        onResume={vi.fn()}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Você assumiu esta conversa" }));
    expect(screen.getByText(/Liberar esta não libera/)).toBeInTheDocument();
  });

  it("no celular, abrir o painel tira o toast da frente", async () => {
    const dismiss = vi.spyOn(toast, "dismiss");
    const original = window.matchMedia;
    window.matchMedia = (query: string) => ({ ...original(query), matches: true });
    try {
      render(
        <ManualTakeoverControl
          state={{ kind: "taken", mine: true, ownerName: "Ana Souza", heldElsewhere: false }}
          onAssume={vi.fn()}
          onResume={vi.fn()}
        />
      );
      await userEvent.click(screen.getByRole("button", { name: "Você assumiu esta conversa" }));
      expect(dismiss).toHaveBeenCalledOnce();
    } finally {
      window.matchMedia = original;
      dismiss.mockRestore();
    }
  });
});
