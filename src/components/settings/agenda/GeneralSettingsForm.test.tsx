import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { generalFromSettings, type GeneralForm } from "@/lib/agendaConfigForms";
import type { SettingsView } from "../../../../convex/lib/schedViews";
import { GeneralSettingsForm } from "./GeneralSettingsForm";

const settings = (approval?: { holdHours?: number }) =>
  ({
    gridMinutes: 30, minNoticeMin: 120, maxAdvanceDays: 60,
    smart: { mode: "rank", weights: { adjacency: 1, deadGap: 1, openNewResource: 1, earlyFirst: 1, balance: 0, preference: 1 }, minOffer: 3 },
    ...(approval ? { approval } : {}),
  }) as unknown as SettingsView;

const renderForm = (value: GeneralForm, onChange = vi.fn(), errors = {}) =>
  render(
    <MemoryRouter>
      <GeneralSettingsForm value={value} onChange={onChange} errors={errors} services={[]} boards={[]} timezoneLabel="America/Sao_Paulo" />
    </MemoryRouter>,
  );

describe("GeneralSettingsForm: prazo do pedido sem resposta", () => {
  it("sem prazo: mostra 'só quando o horário passar' e nenhum campo de horas", () => {
    renderForm(generalFromSettings(settings()));
    expect(screen.getByText("Pedidos aguardando aprovação")).toBeInTheDocument();
    expect(screen.getByText("Vence só quando o horário passar")).toBeInTheDocument();
    expect(screen.queryByLabelText(/vence depois de \(horas\)/)).not.toBeInTheDocument();
  });

  it("com prazo: o campo traz o rótulo claro e edita as horas", () => {
    const onChange = vi.fn();
    const value = generalFromSettings(settings({ holdHours: 24 }));
    renderForm(value, onChange);
    const input = screen.getByLabelText(/Pedido sem resposta vence depois de \(horas\) e libera o horário/);
    expect(input).toHaveValue(24);
    fireEvent.change(input, { target: { value: "48" } });
    expect(onChange).toHaveBeenCalledWith({ ...value, holdHours: "48" });
  });

  it("apagar o número para digitar outro não desliga o prazo: o campo continua na tela", () => {
    const onChange = vi.fn();
    const value = generalFromSettings(settings({ holdHours: 24 }));
    const { rerender } = renderForm(value, onChange);
    fireEvent.change(screen.getByLabelText(/vence depois de \(horas\)/), { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith({ ...value, holdHours: "" });
    expect(onChange.mock.calls[0][0].holdMode).toBe("on");
    rerender(
      <MemoryRouter>
        <GeneralSettingsForm value={{ ...value, holdHours: "" }} onChange={onChange} services={[]} boards={[]} timezoneLabel="America/Sao_Paulo" />
      </MemoryRouter>,
    );
    expect(screen.getByLabelText(/vence depois de \(horas\)/)).toHaveValue(null);
  });

  it("mostra o erro de faixa", () => {
    renderForm(generalFromSettings(settings({ holdHours: 24 })), vi.fn(), { holdHours: "O prazo precisa ser um número inteiro entre 1 e 168." });
    expect(screen.getByText(/entre 1 e 168/)).toBeInTheDocument();
  });
});

describe("GeneralSettingsForm: link do fuso", () => {
  it("'Configurações › Dados da empresa' tem alvo de toque de 44 px (linha própria, não solto na frase)", () => {
    renderForm(generalFromSettings(settings()));
    const link = screen.getByRole("link", { name: "Configurações › Dados da empresa" });
    expect(link).toHaveAttribute("href", expect.stringContaining("secao=general"));
    expect(link.className).toContain("min-h-11");
    expect(link.className).toContain("flex");
  });
});
