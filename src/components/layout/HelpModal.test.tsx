import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HelpModal } from "./HelpModal";

const track = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics", () => ({ track }));

afterEach(() => {
  track.mockClear();
  cleanup();
  vi.unstubAllEnvs();
});

describe("HelpModal", () => {
  it("registra o tópico aberto (enum fixo, sem texto)", async () => {
    vi.stubEnv("VITE_COMMUNITY_URL", "");
    render(<HelpModal open onClose={vi.fn()} />);
    expect(track).toHaveBeenCalledWith("help_opened");
    await userEvent.setup().click(screen.getByRole("button", { name: "Tutorial do atendente" }));
    expect(track).toHaveBeenCalledWith("help_topic_opened", { topic: "tutorial" });
  });

  it("sem VITE_COMMUNITY_URL só mostra o tutorial", () => {
    vi.stubEnv("VITE_COMMUNITY_URL", "");
    render(<HelpModal open onClose={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Tutorial do atendente" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Comunidade HNBCRM/ })).toBeNull();
  });

  it("URL que não é https não aparece", () => {
    vi.stubEnv("VITE_COMMUNITY_URL", "http://chat.example.com/x");
    render(<HelpModal open onClose={vi.fn()} />);
    expect(screen.queryByRole("link", { name: /Comunidade HNBCRM/ })).toBeNull();
  });

  it("com a env mostra a comunidade em nova aba, com rel seguro", () => {
    vi.stubEnv("VITE_COMMUNITY_URL", "https://chat.example.com/grupo");
    render(<HelpModal open onClose={vi.fn()} />);
    const link = screen.getByRole("link", { name: /Comunidade HNBCRM/ });
    expect(link).toHaveAttribute("href", "https://chat.example.com/grupo");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("Tutorial do atendente fecha o menu e abre o tutorial", async () => {
    vi.stubEnv("VITE_COMMUNITY_URL", "");
    const onClose = vi.fn();
    render(<HelpModal open onClose={onClose} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Tutorial do atendente" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.getByRole("dialog", { name: "Tutorial do atendente" })).toBeInTheDocument();
  });

  describe("suporte", () => {
    it("sem handlers não mostra as entradas de chamado", () => {
      vi.stubEnv("VITE_COMMUNITY_URL", "");
      render(<HelpModal open onClose={vi.fn()} />);
      expect(screen.queryByRole("button", { name: "Abrir chamado" })).toBeNull();
      expect(screen.queryByRole("button", { name: /Meus chamados/ })).toBeNull();
    });

    it("Abrir chamado e Meus chamados vêm antes do tutorial e fecham o menu", async () => {
      vi.stubEnv("VITE_COMMUNITY_URL", "");
      const onClose = vi.fn();
      const onNewTicket = vi.fn();
      const onMyTickets = vi.fn();
      render(<HelpModal open onClose={onClose} onNewTicket={onNewTicket} onMyTickets={onMyTickets} />);
      const names = screen.getAllByRole("button").map((b) => b.textContent);
      expect(names.indexOf("Abrir chamado")).toBeGreaterThanOrEqual(0);
      expect(names.indexOf("Meus chamados")).toBe(names.indexOf("Abrir chamado") + 1);
      expect(names.indexOf("Tutorial do atendente")).toBe(names.indexOf("Meus chamados") + 1);
      const user = userEvent.setup();
      await user.click(screen.getByRole("button", { name: "Abrir chamado" }));
      expect(onNewTicket).toHaveBeenCalledOnce();
      await user.click(screen.getByRole("button", { name: /Meus chamados/ }));
      expect(onMyTickets).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalledTimes(2);
    });

    it("mostra o selo de não lidos em Meus chamados", () => {
      vi.stubEnv("VITE_COMMUNITY_URL", "");
      render(<HelpModal open onClose={vi.fn()} onNewTicket={vi.fn()} onMyTickets={vi.fn()} unreadTickets={2} />);
      expect(screen.getByRole("button", { name: /Meus chamados/ })).toHaveTextContent("2");
      expect(screen.getByRole("img", { name: "2 chamados com resposta" })).toBeInTheDocument();
    });

    it("sem não lidas não há selo", () => {
      vi.stubEnv("VITE_COMMUNITY_URL", "");
      render(<HelpModal open onClose={vi.fn()} onNewTicket={vi.fn()} onMyTickets={vi.fn()} unreadTickets={0} />);
      expect(screen.queryByRole("img")).toBeNull();
    });

    it("a linha de e-mail de reserva só aparece com VITE_SUPPORT_EMAIL válido", () => {
      vi.stubEnv("VITE_COMMUNITY_URL", "");
      vi.stubEnv("VITE_SUPPORT_EMAIL", "");
      const { unmount } = render(<HelpModal open onClose={vi.fn()} />);
      expect(screen.queryByText(/fora do ar/)).toBeNull();
      unmount();
      vi.stubEnv("VITE_SUPPORT_EMAIL", "não é e-mail");
      const second = render(<HelpModal open onClose={vi.fn()} />);
      expect(screen.queryByText(/fora do ar/)).toBeNull();
      second.unmount();
      vi.stubEnv("VITE_SUPPORT_EMAIL", "suporte@hnbcrm.com.br");
      render(<HelpModal open onClose={vi.fn()} />);
      expect(screen.getByText(/Se o app estiver fora do ar, escreva para/)).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "suporte@hnbcrm.com.br" })).toHaveAttribute("href", "mailto:suporte@hnbcrm.com.br");
    });
  });
});
