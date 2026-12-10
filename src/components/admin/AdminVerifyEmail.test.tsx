import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AdminVerifyEmailView } from "./AdminVerifyEmail";

function setup(over: Partial<React.ComponentProps<typeof AdminVerifyEmailView>> = {}) {
  const onRequest = vi.fn(async () => ({ sent: true, canResendAt: Date.now() + 60_000 }));
  const onConfirm = vi.fn(async (_code: string) => ({ verified: false, reason: "wrong" as const, attemptsLeft: 4 }));
  render(<AdminVerifyEmailView maskedEmail="er…il@dominio.com" onRequest={onRequest} onConfirm={onConfirm} {...over} />);
  return { onRequest, onConfirm };
}

describe("AdminVerifyEmailView", () => {
  it("shows the masked address and an accessible one-time-code field", () => {
    setup();
    expect(screen.getByRole("heading", { name: "Confirme o seu e-mail para acessar a administração" })).toBeInTheDocument();
    expect(screen.getByText(/er…il@dominio\.com/)).toBeInTheDocument();
    const input = screen.getByLabelText("Código de 6 dígitos");
    expect(input).toHaveAttribute("autocomplete", "one-time-code");
    expect(input).toHaveAttribute("inputmode", "numeric");
  });

  it("requests the code only on click, then shows the cooldown", async () => {
    const { onRequest } = setup();
    expect(onRequest).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Enviar código" }));
    expect(onRequest).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("button", { name: /Reenviar código em/ })).toBeDisabled();
    expect(screen.getByText(/Enviamos um código de 6 dígitos para er…il@dominio\.com/)).toBeInTheDocument();
  });

  it("honors an existing cooldown from the status query", () => {
    setup({ canResendAt: Date.now() + 30_000 });
    expect(screen.getByRole("button", { name: /Reenviar código em/ })).toBeDisabled();
  });

  it("confirms by itself on the 6th digit and keeps only digits", async () => {
    const { onConfirm } = setup();
    await userEvent.setup().type(screen.getByLabelText("Código de 6 dígitos"), "12a3 456");
    expect(onConfirm).toHaveBeenCalledWith("123456");
  });

  it("shows server reasons: wrong with attempts left, locked, rate limit and thrown errors", async () => {
    const user = userEvent.setup();
    const { onConfirm } = setup();
    await user.type(screen.getByLabelText("Código de 6 dígitos"), "111111");
    expect(await screen.findByText("Código incorreto. Restam 4 tentativas.")).toBeInTheDocument();
    expect(screen.getByLabelText("Código de 6 dígitos")).toHaveValue("");
    onConfirm.mockResolvedValueOnce({ verified: false, reason: "locked" as never, attemptsLeft: 0 });
    await user.type(screen.getByLabelText("Código de 6 dígitos"), "222222");
    expect(await screen.findByText("Muitas tentativas erradas. Peça um novo código.")).toBeInTheDocument();
  });

  it("request errors: rate limited result and thrown message", async () => {
    const user = userEvent.setup();
    const onRequest = vi.fn().mockResolvedValueOnce({ sent: false, reason: "rate_limited" }).mockRejectedValueOnce(new Error("Uncaught Error: Indisponível agora."));
    setup({ onRequest });
    await user.click(screen.getByRole("button", { name: "Enviar código" }));
    expect(await screen.findByText("Muitos pedidos de código. Tente de novo mais tarde.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Enviar código" }));
    expect(await screen.findByText("Indisponível agora.")).toBeInTheDocument();
  });
});
