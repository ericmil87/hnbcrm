import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AppointmentExtrasView, DepositPaidDialog, type AppointmentExtrasViewProps } from "./AppointmentExtras";

const setup = (over: Partial<AppointmentExtrasViewProps>) => {
  const h = { onEditDeposit: vi.fn(), onLink: vi.fn(), onUnlink: vi.fn() };
  const r = render(<AppointmentExtrasView showDeposit={false} canEdit link={null} busy={false} {...h} {...over} />);
  return { ...h, ...r };
};

describe("AppointmentExtrasView", () => {
  it("nada a mostrar, ou só leitura sem valor = nada na tela", () => {
    expect(setup({}).container).toBeEmptyDOMElement();
    expect(setup({ canEdit: false, showDeposit: true, link: "link" }).container).toBeEmptyDOMElement();
  });
  it("com valor, quem só lê vê e não muda", () => {
    setup({ paidCents: 6000, canEdit: false });
    expect(screen.getByText(/60,00/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("registrar, ligar e desligar", () => {
    const h = setup({ showDeposit: true, link: "link" });
    fireEvent.click(screen.getByRole("button", { name: "Registrar sinal" }));
    fireEvent.click(screen.getByRole("button", { name: "Ligar a um contato" }));
    expect(h.onEditDeposit).toHaveBeenCalled();
    expect(h.onLink).toHaveBeenCalled();
    h.unmount();
    const g = setup({ paidCents: 100, link: "unlink" });
    expect(screen.getByRole("button", { name: "Corrigir sinal" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Desligar do contato" }));
    expect(g.onUnlink).toHaveBeenCalled();
  });
});

describe("DepositPaidDialog", () => {
  it("salva em centavos; vazio tira; inválido avisa e não salva", () => {
    const onSave = vi.fn();
    render(<DepositPaidDialog initialCents={6000} busy={false} onClose={vi.fn()} onSave={onSave} />);
    const input = screen.getByLabelText("Valor (R$)");
    expect(input).toHaveValue("60,00");
    const save = () => fireEvent.click(screen.getByRole("button", { name: "Salvar" }));
    fireEvent.change(input, { target: { value: "abc" } });
    save();
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(/Valor inválido/)).toBeInTheDocument();
    fireEvent.change(input, { target: { value: "75,50" } });
    save();
    fireEvent.change(input, { target: { value: "" } });
    save();
    expect(onSave.mock.calls).toEqual([[7550], [null]]);
  });
});
