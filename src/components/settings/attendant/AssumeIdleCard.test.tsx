import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AssumeIdleCardView } from "./AssumeIdleCard";

const select = () => screen.getByLabelText("Se quem assumiu não responder o cliente");

describe("AssumeIdleCardView", () => {
  it("sem valor gravado mostra 'Nunca' e explica quando conta", () => {
    render(<AssumeIdleCardView value={undefined} canManage saving={false} onChange={vi.fn()} />);
    expect(select()).toHaveValue("never");
    expect(select()).toHaveAccessibleDescription(/com o Atendente em "Responder sozinha"/);
    expect(select()).toHaveAccessibleDescription(/Na dúvida, a conversa continua com quem assumiu/);
  });

  it("mostra o valor atual e grava a escolha", async () => {
    const onChange = vi.fn();
    render(<AssumeIdleCardView value={240} canManage saving={false} onChange={onChange} />);
    expect(select()).toHaveValue("240");
    await userEvent.selectOptions(select(), "24 horas");
    await userEvent.selectOptions(select(), "Nunca");
    expect(onChange.mock.calls.map((c) => c[0])).toEqual([1440, null]);
  });

  it("sem settings:manage ou salvando fica desabilitado", () => {
    const { rerender } = render(<AssumeIdleCardView value={60} canManage={false} saving={false} onChange={vi.fn()} />);
    expect(select()).toBeDisabled();
    rerender(<AssumeIdleCardView value={60} canManage saving onChange={vi.fn()} />);
    expect(select()).toBeDisabled();
    expect(screen.getByText("Salvando…")).toBeInTheDocument();
  });
});
