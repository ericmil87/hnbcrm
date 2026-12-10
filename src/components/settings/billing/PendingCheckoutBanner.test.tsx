import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PendingCheckoutBannerView } from "./PendingCheckoutBannerView";

describe("PendingCheckoutBannerView", () => {
  it("sem estado não renderiza", () => {
    const { container } = render(<PendingCheckoutBannerView view={null} onAction={() => {}} onDismiss={() => {}} />);
    expect(container.firstChild).toBeNull();
  });
  it("confirmando: aviso vivo, sem botões", () => {
    render(
      <PendingCheckoutBannerView
        view={{ kind: "confirming", text: "Estamos confirmando o seu cartão com o Asaas… Pode levar alguns segundos.", action: null }}
        onAction={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(screen.getByRole("status").getAttribute("aria-live")).toBe("polite");
    expect(screen.getByText(/confirmando o seu cartão com o Asaas/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("lento: Verificar de novo", () => {
    const onAction = vi.fn();
    render(
      <PendingCheckoutBannerView view={{ kind: "slow", text: "Ainda estamos confirmando.", action: "Verificar de novo" }} onAction={onAction} onDismiss={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Verificar de novo" }));
    expect(onAction).toHaveBeenCalled();
  });
  it("cancelado: Tentar de novo e Fechar", () => {
    const onDismiss = vi.fn();
    render(
      <PendingCheckoutBannerView view={{ kind: "canceled", text: "Você não concluiu o cadastro do cartão.", action: "Tentar de novo" }} onAction={() => {}} onDismiss={onDismiss} />,
    );
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    expect(onDismiss).toHaveBeenCalled();
  });
  it("aguardando o 1º pagamento: sem botões", () => {
    render(
      <PendingCheckoutBannerView view={{ kind: "waiting", text: "Aguardando o 1º pagamento do novo cartão.", action: null }} onAction={() => {}} onDismiss={() => {}} />,
    );
    expect(screen.getByText(/Aguardando o 1º pagamento/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
