// Modal de fechamento (view): sem lista é o de sempre; com ela, um motivo tocado ou um texto.
import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";
import type { CloseReasonFormat } from "@/lib/closeReasonFormat";
import { LOST_REASONS_BY_SEGMENT } from "../../convex/lib/lostReasons";
import { CloseReasonModalView } from "./CloseReasonModalView";

const OFF: CloseReasonFormat = { kind: "ready", reasonOptions: null };
const ON: CloseReasonFormat = { kind: "ready", reasonOptions: LOST_REASONS_BY_SEGMENT.imobiliaria };

function open(format: CloseReasonFormat, isWon = false) {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  renderWithRouter(
    <CloseReasonModalView
      open
      isWon={isWon}
      currentValue={100}
      format={format}
      onCancel={() => {}}
      onSubmit={onSubmit}
    />
  );
  return onSubmit;
}
const confirmButton = () => screen.getByRole("button", { name: "Confirmar" });

describe("CloseReasonModalView", () => {
  it("sem lista: o formulário de sempre, texto obrigatório e nenhuma chave", async () => {
    const onSubmit = open(OFF);
    expect(screen.queryByText("Por que não fechou")).toBeNull();
    expect(screen.queryByText("Escolha um motivo ou escreva o que aconteceu")).toBeNull();
    const input = screen.getByPlaceholderText("Motivo da perda (obrigatório)");
    expect(input).toBeRequired();
    expect(screen.getByText("*")).toBeInTheDocument();
    expect(confirmButton()).toBeEnabled();
    await userEvent.type(input, "achou caro");
    await userEvent.click(confirmButton());
    expect(onSubmit).toHaveBeenCalledWith({ closedReason: "achou caro", finalValue: 100 });
    expect(onSubmit.mock.calls[0][0]).not.toHaveProperty("lossReasonKey");
  });

  it("com lista: só a chave, sem rótulo no texto, e sem asterisco", async () => {
    const onSubmit = open(ON);
    expect(screen.getByText("Escolha um motivo ou escreva o que aconteceu")).toBeInTheDocument();
    expect(screen.queryByText("*")).toBeNull();
    expect(screen.queryByRole("button", { name: "Convênio não atendido" })).toBeNull();
    expect(confirmButton()).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Preço" }));
    expect(screen.getByRole("button", { name: "Preço" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(confirmButton());
    expect(onSubmit).toHaveBeenCalledWith({ closedReason: undefined, finalValue: 100, lossReasonKey: "price" });
  });

  it("com lista: chave e detalhe; só o texto também vale", async () => {
    const onSubmit = open(ON);
    const input = screen.getByRole("textbox", { name: "Detalhes (opcional)" });
    await userEvent.type(input, "mudou de cidade");
    expect(confirmButton()).toBeEnabled();
    await userEvent.click(confirmButton());
    expect(onSubmit).toHaveBeenLastCalledWith({ closedReason: "mudou de cidade", finalValue: 100 });
    await userEvent.click(screen.getByRole("button", { name: "Outro" }));
    await userEvent.click(confirmButton());
    expect(onSubmit).toHaveBeenLastCalledWith({ closedReason: "mudou de cidade", finalValue: 100, lossReasonKey: "other" });
  });

  it("carregando: nenhum dos dois formatos", () => {
    open({ kind: "loading" });
    expect(screen.getByRole("status", { name: "Carregando…" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Confirmar" })).toBeNull();
  });
});
