import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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
        state={{ kind: "taken", mine: true, ownerName: "Ana Souza" }}
        onAssume={vi.fn()}
        onResume={onResume}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Você assumiu" }));
    expect(screen.queryByText(nativeOnly)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Liberar para a IA" }));
    expect(onResume).toHaveBeenCalledOnce();
  });

  it("assumida por colega: mostra o primeiro nome", () => {
    render(
      <ManualTakeoverControl
        state={{ kind: "taken", mine: false, ownerName: "Ana Souza" }}
        onAssume={vi.fn()}
        onResume={vi.fn()}
      />
    );
    expect(screen.getByRole("button", { name: "Ana assumiu" })).toBeInTheDocument();
  });
});
