import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { ChannelLimitCtaView } from "../channels/ChannelLimitCta";

const view = (active: number, limit: number | null) =>
  render(
    <MemoryRouter>
      <ChannelLimitCtaView active={active} limit={limit} />
    </MemoryRouter>,
  );

describe("ChannelLimitCtaView", () => {
  it("limite estourado: CTA para Adicionar canal em Uso e fatura", () => {
    view(1, 1);
    expect(screen.getByText(/Seu plano inclui 1 canal e todos estão em uso/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /Adicionar canal/ }).getAttribute("href")).toBe("/app/configuracoes?secao=billing&acao=adicionar-canal");
  });
  it("com folga ou sem limite: nada", () => {
    expect(view(1, 3).container.firstChild).toBeNull();
    expect(view(9, null).container.firstChild).toBeNull();
  });
});
