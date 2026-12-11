import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CustomerNoticeHistory } from "./CustomerNoticeLine";
import { ReminderHistory } from "./ReminderHistory";

const TZ = "America/Sao_Paulo";

describe("linha do tempo: entrega real", () => {
  it("aviso não entregue: texto de erro, ícone de alerta e 'Abrir conversa' (só com acesso)", async () => {
    const open = vi.fn();
    const rows = [{ event: "cancelled", status: "sent", delivery: "failed", createdAt: 1_700_000_000_000 }] as const;
    const { rerender } = render(<CustomerNoticeHistory tz={TZ} rows={[...rows]} onOpenConversation={open} />);
    const item = screen.getByRole("listitem");
    expect(item).toHaveTextContent("Aviso não entregue ao cliente (cancelamento)");
    expect(item.className).toContain("text-semantic-error");
    expect(item.querySelector("svg.lucide-triangle-alert")).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Abrir conversa" }));
    expect(open).toHaveBeenCalledTimes(1);
    rerender(<CustomerNoticeHistory tz={TZ} rows={[...rows]} />);
    expect(screen.queryByRole("button", { name: "Abrir conversa" })).toBeNull();
  });

  it("aviso enviando e entregue não ganham tom de erro nem botão", () => {
    render(
      <CustomerNoticeHistory
        tz={TZ}
        onOpenConversation={() => undefined}
        rows={[
          { event: "rescheduled", status: "sent", delivery: "pending", createdAt: 1 },
          { event: "approved", status: "sent", delivery: "sent", createdAt: 2 },
        ]}
      />
    );
    expect(screen.getByText("Enviando aviso ao cliente (remarcação)…")).toBeInTheDocument();
    expect(screen.getByText(/Cliente avisado pelo WhatsApp \(aprovação do pedido\)/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("lembrete não entregue: erro no lugar de 'Cliente lembrado'; enviando discreto", async () => {
    const open = vi.fn();
    render(
      <ReminderHistory
        tz={TZ}
        onOpenConversation={open}
        rows={[
          { kind: "day_before", status: "sent", delivery: "failed", createdAt: 1_700_000_000_000 },
          { kind: "hours_before", status: "sent", delivery: "pending", createdAt: 1_700_000_100_000 },
        ]}
      />
    );
    expect(screen.getByText(/Lembrete não entregue ao cliente \(lembrete da véspera\)/)).toBeInTheDocument();
    expect(screen.queryByText(/Cliente lembrado/)).toBeNull();
    expect(screen.getByText("Enviando lembrete ao cliente (lembrete antes do horário)…")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Abrir conversa" }));
    expect(open).toHaveBeenCalled();
  });
});
