import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithRouter } from "@/test/render";
import { BookingGateNotice } from "./BookingGateNotice";

describe("BookingGateNotice", () => {
  it("carregando: só o indicador, sem texto de vazio", () => {
    renderWithRouter(<BookingGateNotice gate="loading" canManage />);
    expect(screen.queryByText(/Nenhum serviço/)).toBeNull();
    expect(screen.queryByText(/permissão/)).toBeNull();
  });
  it("sem permissão: diz que não pode marcar horário e a quem pedir; sem atalho de configurar", () => {
    renderWithRouter(<BookingGateNotice gate="no_permission" canManage />);
    expect(screen.getByText("Você não tem permissão para marcar horário")).toBeInTheDocument();
    expect(screen.getByText(/Peça a quem administra a conta/)).toBeInTheDocument();
    expect(screen.queryByText(/Nenhum serviço/)).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("sem serviços: atalho para Configurações só com agenda:manage", () => {
    renderWithRouter(<BookingGateNotice gate="no_services" canManage />);
    expect(screen.getByText("Nenhum serviço cadastrado")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Configurar serviços" })).toHaveAttribute("href", "/app/configuracoes?secao=agenda-services");
  });
  it("agenda desligada: não diz 'sem serviços'; atalho para ligar só com settings:manage (agenda:manage não basta)", () => {
    const { unmount } = renderWithRouter(<BookingGateNotice gate="disabled" canManage={false} canEnable />);
    expect(screen.getByText("A agenda está desligada")).toBeInTheDocument();
    expect(screen.queryByText(/Nenhum serviço/)).toBeNull();
    expect(screen.getByRole("link", { name: "Ligar a agenda" })).toHaveAttribute("href", "/app/configuracoes?secao=agenda");
    unmount();
    renderWithRouter(<BookingGateNotice gate="disabled" canManage />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/Peça a quem administra a conta/)).toBeInTheDocument();
  });
  it("sem serviços e sem agenda:manage: pede a quem administra, sem atalho", () => {
    renderWithRouter(<BookingGateNotice gate="no_services" canManage={false} />);
    expect(screen.getByText(/Nenhum serviço cadastrado/)).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });
});
