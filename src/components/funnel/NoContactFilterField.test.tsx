import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  NoContactChip,
  NoContactEmptyState,
  NoContactFilterField,
  NoContactTruncatedNotice,
} from "./NoContactFilterField";

describe("NoContactFilterField", () => {
  it("escolher um atalho grava os dias; Qualquer prazo limpa", () => {
    const onValueChange = vi.fn();
    render(<NoContactFilterField value="all" onValueChange={onValueChange} label="Sem contato nosso" />);
    fireEvent.change(screen.getByLabelText("Sem contato nosso"), { target: { value: "15" } });
    expect(onValueChange).toHaveBeenCalledWith("15");
    fireEvent.change(screen.getByLabelText("Sem contato nosso"), { target: { value: "all" } });
    expect(onValueChange).toHaveBeenCalledWith("all");
  });

  it("Outro prazo abre o campo e só emite inteiro válido", () => {
    const onValueChange = vi.fn();
    render(<NoContactFilterField value="all" onValueChange={onValueChange} label="Sem contato nosso" />);
    expect(screen.queryByLabelText("Dias sem contato nosso")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Sem contato nosso"), { target: { value: "custom" } });
    expect(onValueChange).not.toHaveBeenCalled();
    const input = screen.getByLabelText("Dias sem contato nosso");
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.change(input, { target: { value: "400" } });
    fireEvent.change(input, { target: { value: "1,5" } });
    expect(onValueChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "45" } });
    expect(onValueChange).toHaveBeenCalledWith("45");
  });

  it("valor fora dos atalhos aparece como prazo livre já preenchido", () => {
    render(<NoContactFilterField value="45" onValueChange={vi.fn()} label="Sem contato nosso" />);
    expect(screen.getByLabelText("Dias sem contato nosso")).toHaveValue("45");
  });
});

describe("NoContactChip", () => {
  it("mostra os dias e remove pelo botão", () => {
    const onClear = vi.fn();
    render(<NoContactChip days={7} onClear={onClear} />);
    expect(screen.getByText("Sem contato nosso há 7 dias")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remover filtro de sem contato" }));
    expect(onClear).toHaveBeenCalled();
  });

  it("singular com 1 dia", () => {
    render(<NoContactChip days={1} onClear={vi.fn()} />);
    expect(screen.getByText("Sem contato nosso há 1 dia")).toBeInTheDocument();
  });
});

describe("avisos do filtro", () => {
  it("lista parcial vira aviso de status", () => {
    render(<NoContactTruncatedNotice />);
    expect(screen.getByRole("status").textContent).toContain("Mostrando só os primeiros leads sem contato nosso");
  });

  it("vazio diz o prazo e o funil", () => {
    render(<NoContactEmptyState days={30} withOtherFilters={false} />);
    expect(screen.getByText("Nenhum lead sem contato nosso há 30 dias neste funil")).toBeInTheDocument();
  });

  it("vazio com outros filtros não afirma nada sobre o funil inteiro", () => {
    render(<NoContactEmptyState days={1} withOtherFilters />);
    expect(screen.getByText("Nenhum lead sem contato nosso há 1 dia com os filtros atuais")).toBeInTheDocument();
  });
});
