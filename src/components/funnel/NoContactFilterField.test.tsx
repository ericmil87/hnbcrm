import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  NoContactChip,
  NoContactClockNotice,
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

  it("sem rótulo visível (barra do desktop), cada opção diz que é o filtro de sem contato", () => {
    render(<NoContactFilterField value="all" onValueChange={vi.fn()} ariaLabel="Filtrar por sem contato nosso" />);
    const select = screen.getByLabelText("Filtrar por sem contato nosso");
    const labels = Array.from(select.querySelectorAll("option")).map((o) => o.textContent);
    expect(labels).toEqual([
      "Sem contato nosso: todos",
      "Sem contato nosso há 3+ dias",
      "Sem contato nosso há 7+ dias",
      "Sem contato nosso há 15+ dias",
      "Sem contato nosso há 30+ dias",
      "Sem contato nosso: outro…",
    ]);
  });

  it("com rótulo visível (folha do celular), as opções ficam curtas", () => {
    render(<NoContactFilterField value="all" onValueChange={vi.fn()} label="Sem contato nosso" />);
    const select = screen.getByLabelText("Sem contato nosso");
    expect(select.querySelector("option")?.textContent).toBe("Qualquer prazo");
  });

  it("valor fora dos atalhos aparece como prazo livre já preenchido", () => {
    render(<NoContactFilterField value="45" onValueChange={vi.fn()} label="Sem contato nosso" />);
    expect(screen.getByLabelText("Dias sem contato nosso")).toHaveValue("45");
  });
});

describe("NoContactFilterField limpeza externa", () => {
  it("filtro limpo de fora fecha o prazo livre e zera o texto", () => {
    const { rerender } = render(<NoContactFilterField value="45" onValueChange={vi.fn()} label="Sem contato nosso" />);
    expect(screen.getByLabelText("Dias sem contato nosso")).toHaveValue("45");
    rerender(<NoContactFilterField value="all" onValueChange={vi.fn()} label="Sem contato nosso" />);
    expect(screen.queryByLabelText("Dias sem contato nosso")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Sem contato nosso")).toHaveValue("all");
    // Reabrir começa vazio, sem o 45 antigo.
    fireEvent.change(screen.getByLabelText("Sem contato nosso"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Dias sem contato nosso")).toHaveValue("");
  });

  it("Limpar filtros com o prazo livre aberto e vazio fecha o campo", () => {
    const props = { value: "all", onValueChange: vi.fn(), label: "Sem contato nosso" };
    const { rerender } = render(<NoContactFilterField {...props} resetSignal={0} />);
    fireEvent.change(screen.getByLabelText("Sem contato nosso"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Dias sem contato nosso")).toBeInTheDocument();
    rerender(<NoContactFilterField {...props} resetSignal={1} />);
    expect(screen.queryByLabelText("Dias sem contato nosso")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Sem contato nosso")).toHaveValue("all");
  });

  it("escolher Outro prazo sem digitar não fecha sozinho", () => {
    render(<NoContactFilterField value="all" onValueChange={vi.fn()} label="Sem contato nosso" />);
    fireEvent.change(screen.getByLabelText("Sem contato nosso"), { target: { value: "custom" } });
    expect(screen.getByLabelText("Dias sem contato nosso")).toBeInTheDocument();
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
  it("lista parcial vira aviso de status, sem mandar refinar filtros", () => {
    render(<NoContactTruncatedNotice />);
    const text = screen.getByRole("status").textContent ?? "";
    expect(text).toContain("A lista está incompleta");
    expect(text).not.toContain("refine");
  });

  it("leitura que não cobriu tudo usa texto neutro; só o corte mantém o texto do prazo", () => {
    const { unmount } = render(<NoContactTruncatedNotice readCapped />);
    const neutral = screen.getByRole("status").textContent ?? "";
    expect(neutral).toContain("nem todos os leads foram verificados");
    expect(neutral).not.toContain("prazo maior");
    expect(neutral).not.toContain("etapa");
    unmount();
    render(<NoContactTruncatedNotice />);
    expect(screen.getByRole("status").textContent).toContain("Use um prazo maior");
  });

  it("relógio errado pede para conferir data e hora", () => {
    render(<NoContactClockNotice />);
    expect(screen.getByRole("status").textContent).toContain("Confira a data e a hora do aparelho");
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
