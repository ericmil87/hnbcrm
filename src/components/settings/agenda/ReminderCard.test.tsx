import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { update, toast } = vi.hoisted(() => ({
  update: vi.fn(),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("convex/react", () => ({
  useQuery: () => ({ serviceName: "Corte", dayBefore: "TXT véspera", hoursBefore: "TXT horas" }),
  useMutation: () => update,
}));

import { ReminderCard } from "./ReminderCard";

const OFF = { enabled: false, dayBefore: true, dayBeforeAtMin: 600 };

describe("ReminderCard (item 9)", () => {
  beforeEach(() => {
    update.mockReset();
    update.mockResolvedValue(null);
  });

  it("nasce desligado, com a prévia do servidor e a nota do QR code", () => {
    render(<ReminderCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    expect(screen.getByRole("switch", { name: "Lembrar o cliente automaticamente" })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText("TXT véspera")).toBeInTheDocument();
    expect(screen.getByText(/WhatsApp conectado por QR code/)).toBeInTheDocument();
  });

  it("primeiro 'ligar' pede o aceite e manda remindersAck: true só depois de confirmar", async () => {
    render(<ReminderCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    await userEvent.click(screen.getByRole("switch", { name: "Lembrar o cliente automaticamente" }));
    expect(update).not.toHaveBeenCalled();
    expect(await screen.findByText(/Nada é enviado retroativamente/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Ligar o lembrete" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ organizationId: "org1", patch: { reminders: { enabled: true } }, remindersAck: true }));
  });

  it("com o aceite já dado, religar não pergunta nem manda remindersAck", async () => {
    render(<ReminderCard organizationId={"org1" as never} now={0} canManage value={{ ...OFF, ack: { by: "m1", at: 1 } }} />);
    await userEvent.click(screen.getByRole("switch", { name: "Lembrar o cliente automaticamente" }));
    await waitFor(() => expect(update).toHaveBeenCalledWith({ organizationId: "org1", patch: { reminders: { enabled: true } } }));
  });

  it("a hora da véspera só oferece 08:00 a 20:00 e as horas antes de 2 a 12", () => {
    render(<ReminderCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    const at = screen.getByLabelText("Hora do lembrete da véspera") as HTMLSelectElement;
    const labels = Array.from(at.options).map((o) => o.textContent);
    expect(labels[0]).toBe("08:00");
    expect(labels[labels.length - 1]).toBe("20:00");
    const hb = screen.getByLabelText("Lembrete algumas horas antes") as HTMLSelectElement;
    expect(Array.from(hb.options).map((o) => o.value)).toEqual(["", "2", "3", "4", "6", "8", "12"]);
  });

  it("texto da resposta e da véspera: certo com e sem a confirmação de presença por resposta", () => {
    const { unmount } = render(<ReminderCard organizationId={"org1" as never} now={0} canManage value={OFF} />);
    expect(screen.getByText(/O cliente pode responder e a equipe ou a IA cuidam da resposta/)).toBeInTheDocument();
    expect(screen.queryByText(/Confirmação de presença por resposta/)).not.toBeInTheDocument();
    expect(screen.getByText(/a partir da hora que você escolher \(até cerca de uma hora depois\)/)).toBeInTheDocument();
    unmount();
    render(<ReminderCard organizationId={"org1" as never} now={0} canManage value={{ ...OFF, confirmByReply: true }} />);
    expect(screen.getByText(/responder SIM ao lembrete que pede confirmação, a presença fica confirmada sozinha/)).toBeInTheDocument();
    expect(screen.getByText("Confirmação de presença por resposta: em teste")).toBeInTheDocument();
  });

  it("sem agenda:manage fica só leitura", () => {
    render(<ReminderCard organizationId={"org1" as never} now={0} canManage={false} value={OFF} />);
    expect(screen.getByRole("switch", { name: "Lembrar o cliente automaticamente" })).toBeDisabled();
  });

  it("sem permissão: diz por que as chaves estão desabilitadas", () => {
    render(<ReminderCard organizationId={"org1" as never} now={0} canManage={false} value={OFF} />);
    expect(screen.getByText("Só quem administra a agenda altera isto.")).toBeInTheDocument();
  });
});
