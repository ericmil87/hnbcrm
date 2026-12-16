import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelHealthPanelView, type ChannelHealthStats } from "./ChannelHealthPanelView";

const NOW = 1_800_000_000_000;

const base: ChannelHealthStats = {
  sent: 20,
  delivered: 19,
  read: 10,
  failed: 1,
  inbound: 5,
  lastOutboundAt: NOW - 5 * 60_000,
  lastInboundAt: null,
  sampled: false,
};

function view(props: Partial<React.ComponentProps<typeof ChannelHealthPanelView>> = {}) {
  const onRefresh = vi.fn();
  render(
    <ChannelHealthPanelView
      stats={base}
      status="ready"
      updatedAt={NOW - 3 * 60_000}
      now={NOW}
      canRefresh
      onRefresh={onRefresh}
      {...props}
    />
  );
  return { onRefresh };
}

describe("ChannelHealthPanelView", () => {
  it("mostra o alerta com falha alta", () => {
    view({ stats: { ...base, failed: 5, delivered: 15 } });
    expect(screen.getByText(/Taxa de falha alta \(25%\)/)).toBeInTheDocument();
  });

  it("não mostra o alerta com menos de 10 envios", () => {
    view({ stats: { ...base, sent: 9, failed: 9, delivered: 0 } });
    expect(screen.queryByText(/Taxa de falha alta/)).not.toBeInTheDocument();
  });

  it("mostra o rótulo de atualização", () => {
    view();
    expect(screen.getByText("Atualizado há 3 min")).toBeInTheDocument();
  });

  it("mostra 'Atualizado agora' logo após a busca", () => {
    view({ updatedAt: NOW });
    expect(screen.getByText("Atualizado agora")).toBeInTheDocument();
  });

  it("botão desabilitado dentro do piso e ativo fora dele", async () => {
    const off = view({ canRefresh: false });
    expect(screen.getByRole("button", { name: "Atualizar saúde do canal" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Atualizar saúde do canal" }));
    expect(off.onRefresh).not.toHaveBeenCalled();
  });

  it("chama onRefresh ao clicar quando liberado", async () => {
    const { onRefresh } = view();
    await userEvent.click(screen.getByRole("button", { name: "Atualizar saúde do canal" }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("carregando: botão com aria-busy e sem métricas", () => {
    view({ stats: null, status: "loading", updatedAt: null });
    expect(screen.getByRole("button", { name: "Atualizar saúde do canal" })).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByText("Enviadas (7d)")).not.toBeInTheDocument();
  });

  it("erro: mensagem curta e botão para tentar de novo", async () => {
    const { onRefresh } = view({ stats: null, status: "error", updatedAt: null });
    expect(screen.getByText("Não foi possível carregar a saúde do canal.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Atualizar saúde do canal" }));
    expect(onRefresh).toHaveBeenCalled();
  });

  it("texto de amostra é genérico", () => {
    view({ stats: { ...base, sampled: true } });
    expect(screen.getByText(/Amostra das mensagens mais recentes\./)).toBeInTheDocument();
    expect(screen.queryByText(/1000/)).not.toBeInTheDocument();
  });
});
