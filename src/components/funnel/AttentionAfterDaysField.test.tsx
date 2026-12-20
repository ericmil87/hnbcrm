import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AttentionAfterDaysField } from "./AttentionAfterDaysField";

function setup(props: Partial<React.ComponentProps<typeof AttentionAfterDaysField>> = {}) {
  const onChange = vi.fn();
  render(<AttentionAfterDaysField value={undefined} closed={false} onChange={onChange} {...props} />);
  return { onChange };
}

describe("AttentionAfterDaysField", () => {
  it("desligado: só a chave; ligar manda 7 dias", async () => {
    const { onChange } = setup();
    expect(screen.queryByRole("textbox")).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: "Avisar quando ficar sem contato nosso" }));
    expect(onChange).toHaveBeenCalledWith(7);
  });

  it("ligado: desligar manda null", async () => {
    const { onChange } = setup({ value: 14 });
    expect(screen.getByRole("textbox")).toHaveValue("14");
    await userEvent.click(screen.getByRole("switch"));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("confirma ao sair do campo e no Enter, sem repetir o mesmo valor", async () => {
    const { onChange } = setup({ value: 7 });
    const input = screen.getByRole("textbox");
    await userEvent.clear(input);
    await userEvent.type(input, "30{Enter}");
    expect(onChange).toHaveBeenLastCalledWith(30);
    await userEvent.clear(input);
    await userEvent.type(input, "45");
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith(45);
    onChange.mockClear();
    await userEvent.clear(input);
    await userEvent.type(input, "7");
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("nunca manda decimal: ponto e vírgula são descartados na digitação", async () => {
    const { onChange } = setup({ value: 7 });
    const input = screen.getByRole("textbox");
    await userEvent.clear(input);
    await userEvent.type(input, "7,5{Enter}");
    expect(input).toHaveValue("75");
    expect(onChange).toHaveBeenLastCalledWith(75);
  });

  it("valor fora de 1..365 não é enviado e mostra o erro", async () => {
    const { onChange } = setup({ value: 7 });
    const input = screen.getByRole("textbox");
    await userEvent.clear(input);
    await userEvent.type(input, "400{Enter}");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent("Use um número inteiro de 1 a 365.");
    await userEvent.clear(input);
    await userEvent.tab();
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("etapa de ganho ou perda: sem controles, só a explicação", () => {
    setup({ closed: true, value: 7 });
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText("Etapas de ganho e de perda não têm aviso de sem contato.")).toBeInTheDocument();
  });
});
