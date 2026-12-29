import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReplyHoldCardView } from "./ReplyHoldCard";

const select = () => screen.getByLabelText("Quando alguém da equipe responder o cliente, a IA espera");

describe("ReplyHoldCardView", () => {
  it("sem valor gravado mostra 'Não esperar' e só um seletor", () => {
    render(<ReplyHoldCardView value={undefined} canManage saving={false} onChange={vi.fn()} />);
    expect(select()).toHaveValue("off");
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(screen.queryByText(/assumir/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/plano|preço|upgrade/i)).not.toBeInTheDocument();
  });

  it("mostra o valor atual e grava a escolha", async () => {
    const onChange = vi.fn();
    render(<ReplyHoldCardView value={60} canManage saving={false} onChange={onChange} />);
    expect(select()).toHaveValue("60");
    await userEvent.selectOptions(select(), "30 min (recomendado)");
    await userEvent.selectOptions(select(), "Até alguém devolver");
    await userEvent.selectOptions(select(), "Não esperar (como hoje)");
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([30, "until_returned", null]);
  });

  it("sem settings:manage ou salvando fica desabilitado", () => {
    const { rerender } = render(<ReplyHoldCardView value={15} canManage={false} saving={false} onChange={vi.fn()} />);
    expect(select()).toBeDisabled();
    rerender(<ReplyHoldCardView value={15} canManage saving onChange={vi.fn()} />);
    expect(select()).toBeDisabled();
    expect(screen.getByText("Salvando…")).toBeInTheDocument();
  });
});
