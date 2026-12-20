import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import userEvent from "@testing-library/user-event";
import { render, screen } from "@testing-library/react";
import { NoContactDaysField } from "./NoContactDaysField";

function Harness({ onChange }: { onChange: (n: number | undefined) => void }) {
  const [v, setV] = useState<number | undefined>(30);
  return <NoContactDaysField value={v} onChange={(n) => { onChange(n); setV(n); }} />;
}

describe("NoContactDaysField", () => {
  it("apagar e digitar 45 não vira 145 e nunca emite decimal", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByLabelText("Dias sem contato");
    await userEvent.clear(input);
    await userEvent.type(input, "45");
    expect(input).toHaveValue("45");
    expect(onChange).toHaveBeenLastCalledWith(45);
    await userEvent.clear(input);
    await userEvent.type(input, "2.5");
    for (const [n] of onChange.mock.calls) expect(Number.isInteger(n)).toBe(true);
    await userEvent.tab();
    expect(onChange).toHaveBeenLastCalledWith(2);
    expect(input).toHaveValue("2");
  });

  it("o número e a palavra dias ficam juntos (não quebram linha separados no celular)", () => {
    render(<NoContactDaysField value={30} onChange={vi.fn()} />);
    const group = screen.getByLabelText("Dias sem contato").parentElement!;
    expect(group).toHaveClass("whitespace-nowrap");
    expect(group).toHaveTextContent("dias");
  });

  it("vazio ao sair volta ao valor anterior; acima do teto prende em 365", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const input = screen.getByLabelText("Dias sem contato");
    await userEvent.clear(input);
    await userEvent.tab();
    expect(input).toHaveValue("30");
    await userEvent.clear(input);
    await userEvent.type(input, "999{Enter}");
    expect(onChange).toHaveBeenLastCalledWith(365);
  });

  it("liga a ajuda ao campo", () => {
    render(<Harness onChange={() => {}} />);
    const input = screen.getByLabelText("Dias sem contato");
    expect(document.getElementById(input.getAttribute("aria-describedby")!)).toHaveTextContent("Conferido no lançamento");
  });
});
