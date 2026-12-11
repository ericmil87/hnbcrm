import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { update, toast } = vi.hoisted(() => ({
  update: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("convex/react", () => ({
  useQuery: () => ({ serviceName: "Corte", rescheduled: "TXT remarcado", cancelled: "TXT cancelado", approved: "TXT aprovado", declined: "TXT recusado" }),
  useMutation: () => update,
}));

import { CustomerNoticeCard } from "./CustomerNoticeCard";

const OFF = { enabled: false, rescheduled: true, cancelled: true, approved: true, declined: true };

describe("CustomerNoticeCard (item 8)", () => {
  beforeEach(() => {
    update.mockReset();
    update.mockResolvedValue(null);
  });

  it("nasce desligado com os quatro casos marcados e a prévia do servidor", () => {
    render(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    expect(screen.getByRole("switch", { name: "Avisar o cliente automaticamente" })).toHaveAttribute("aria-checked", "false");
    for (const name of ["Quando a equipe remarca", "Quando a equipe cancela", "Quando a equipe aprova um pedido", "Quando a equipe recusa um pedido"]) {
      expect(screen.getByLabelText(new RegExp(`^${name}`))).toBeChecked();
    }
    expect(screen.getByText("TXT cancelado")).toBeInTheDocument();
  });

  it("primeiro 'ligar' pede o aceite; só confirma grava (com os casos escolhidos)", async () => {
    render(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    await userEvent.click(screen.getByLabelText(/^Quando a equipe recusa um pedido/));
    expect(update).not.toHaveBeenCalled(); // desligado: só guarda a escolha
    await userEvent.click(screen.getByRole("switch", { name: "Avisar o cliente automaticamente" }));
    expect(update).not.toHaveBeenCalled();
    await userEvent.click(await screen.findByRole("button", { name: "Ligar o aviso" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        organizationId: "org1",
        patch: { customerNotices: { enabled: true, rescheduled: true, cancelled: true, approved: true, declined: false, expired: false } },
      })
    );
  });

  it("nota: integração só avisa quando pede; marcar novo e fechar sala não avisam", () => {
    render(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    expect(screen.getByText(/o cliente só é avisado quando a chamada manda notifyCustomer: true/)).toBeInTheDocument();
    expect(screen.getByText(/Marcar um horário novo e fechar uma sala também não avisam/)).toBeInTheDocument();
  });

  it("diz que a IA sem resposta entregue também avisa (descrição, prévia e aceite)", async () => {
    render(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    expect(screen.queryByText(/Mudanças feitas pela IA ou pelo próprio cliente não geram este aviso/)).toBeNull();
    expect(screen.getByText(/Se a IA remarcar ou cancelar e a resposta dela não chegar ao cliente, este aviso é enviado no lugar/)).toBeInTheDocument();
    expect(screen.getByText(/vai a mesma mensagem de remarcação ou de cancelamento/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: "Avisar o cliente automaticamente" }));
    expect(await screen.findByText(/Se a IA remarcar ou cancelar a pedido do cliente e a resposta dela não chegar a ele/)).toBeInTheDocument();
  });

  it("sem agenda:manage fica só leitura", () => {
    render(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage={false} value={OFF} />);
    expect(screen.getByRole("switch", { name: "Avisar o cliente automaticamente" })).toBeDisabled();
    expect(screen.getByLabelText(/^Quando a equipe cancela/)).toBeDisabled();
  });

  it("sem permissão: diz por que as chaves estão desabilitadas", () => {
    render(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage={false} value={OFF} />);
    expect(screen.getByText("Só quem administra a agenda altera isto.")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Avisar o cliente automaticamente" })).toBeDisabled();
  });

  it("com a chave principal desligada, as caixas avisam que só valem depois de ligar", () => {
    const { rerender } = render(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    expect(screen.getByText("Valem depois de ligar o aviso.")).toBeInTheDocument();
    rerender(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage value={{ ...OFF, enabled: true }} />);
    expect(screen.queryByText("Valem depois de ligar o aviso.")).toBeNull();
  });

  it("'Pedido que venceu sem resposta': desligado por padrão e desabilitado sem prazo do pedido", () => {
    render(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    const box = screen.getByLabelText(/^Pedido que venceu sem resposta/);
    expect(box).not.toBeChecked();
    expect(box).toBeDisabled();
    expect(screen.getByText("Vale quando o prazo do pedido está ligado.")).toBeInTheDocument();
  });

  it("com prazo ligado a caixa vale, explica e grava `expired` sozinha quando o aviso está ligado", async () => {
    render(<CustomerNoticeCard organizationId={"org1" as never} now={0} canManage holdHours={24} value={{ ...OFF, enabled: true, ack: { by: "m", at: 1 }, expired: false }} />);
    expect(screen.getByText("Só quando o pedido vence pelo prazo de resposta.")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText(/^Pedido que venceu sem resposta/));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ organizationId: "org1", patch: { customerNotices: { expired: true } } }));
  });
});
