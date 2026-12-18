import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { OAuthConsentPageView, type OAuthConsentInfo, type OAuthConsentPageViewProps } from "./OAuthConsentPage";

const INFO: OAuthConsentInfo = {
  clientName: "Claude",
  redirectHost: "claude.ai",
  loopback: false,
  levels: ["readOnly", "member"],
  organizations: [{ organizationId: "org1", name: "Org Demo" }],
};

function setup(props: Partial<OAuthConsentPageViewProps>) {
  const handlers = {
    onOrganizationChange: vi.fn(),
    onLevelChange: vi.fn(),
    onApprove: vi.fn(),
    onDeny: vi.fn(),
  };
  render(
    <MemoryRouter>
      <OAuthConsentPageView status="ready" info={INFO} organizationId="org1" level="readOnly" busy={false} error={null} {...handlers} {...props} />
    </MemoryRouter>,
  );
  return handlers;
}

describe("OAuthConsentPageView", () => {
  it("carregando: só o indicador, nada chamado", () => {
    const h = setup({ status: "loading", info: undefined });
    expect(screen.getByRole("status", { name: "Carregando" })).toBeTruthy();
    expect(h.onApprove).not.toHaveBeenCalled();
  });

  it("pedido inválido: explica e não oferece permitir", () => {
    setup({ status: "invalid", info: undefined });
    expect(document.body.textContent).toContain("Este pedido de conexão não vale mais.");
    expect(screen.queryByRole("button", { name: "Permitir" })).toBeNull();
  });

  it("sem login: mostra quem pede e o formulário de entrada", () => {
    setup({ status: "signin", signIn: <div data-testid="entrar" /> });
    expect(document.body.textContent).toContain("Entre na sua conta para conectar Claude ao HNBCRM.");
    expect(screen.getByTestId("entrar")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Permitir" })).toBeNull();
  });

  it("pronto: nome do app, destino, só leitura marcado; permitir e cancelar chamam cada um o seu", () => {
    const h = setup({});
    expect(document.body.textContent).toContain("Claude quer acessar o seu HNBCRM");
    expect(document.body.textContent).toContain("você volta para claude.ai");
    expect((screen.getByRole("radio", { name: /Só leitura/ }) as HTMLInputElement).checked).toBe(true);
    expect(document.body.textContent).toContain("Organização: Org Demo");
    fireEvent.click(screen.getByRole("radio", { name: /Acesso completo/ }));
    expect(h.onLevelChange).toHaveBeenCalledWith("member");
    fireEvent.click(screen.getByRole("button", { name: "Permitir" }));
    expect(h.onApprove).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(h.onDeny).toHaveBeenCalledTimes(1);
  });

  it("cliente que pediu só leitura: não oferece acesso completo", () => {
    setup({ info: { ...INFO, levels: ["readOnly"] } });
    expect(screen.queryByRole("radio", { name: /Acesso completo/ })).toBeNull();
  });

  it("retorno para o computador da pessoa: avisa", () => {
    setup({ info: { ...INFO, loopback: true, redirectHost: "127.0.0.1:51234" } });
    expect(document.body.textContent).toContain("O retorno vai para um programa no seu computador.");
  });

  it("várias organizações: escolha por lista", () => {
    const h = setup({ info: { ...INFO, organizations: [...INFO.organizations, { organizationId: "org2", name: "Outra" }] } });
    fireEvent.change(screen.getByLabelText("Organização"), { target: { value: "org2" } });
    expect(h.onOrganizationChange).toHaveBeenCalledWith("org2");
  });

  it("sem organização onde possa conectar: explica e não oferece permitir", () => {
    setup({ info: { ...INFO, organizations: [] } });
    expect(document.body.textContent).toContain("Peça a um administrador.");
    expect(screen.queryByRole("button", { name: "Permitir" })).toBeNull();
  });

  it("nome do app é texto, nunca HTML", () => {
    setup({ info: { ...INFO, clientName: "<b>x</b>" } });
    expect(document.body.textContent).toContain("<b>x</b> quer acessar");
    expect(document.querySelector("h2 b")).toBeNull();
  });

  it("erro do servidor aparece; ocupado trava os botões", () => {
    setup({ error: "Este aplicativo pediu só leitura", busy: true });
    expect(screen.getByRole("alert").textContent).toBe("Este aplicativo pediu só leitura");
    expect((screen.getByRole("button", { name: "Cancelar" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
