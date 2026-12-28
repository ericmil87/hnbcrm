import { describe, expect, test } from "vitest";
import { approveWarning, depositBadge, depositNotice, depositState, type DepositInfo } from "./agendaDeposit";

const base: DepositInfo = { newPeople: 1, dueAt: 100 };
describe("sinal do pedido na tela", () => {
  test("estado: recebido, não recebido, vaga solta, chegou depois; nada depois de decidido", () => {
    expect(depositState("pending_approval", undefined)).toBeNull();
    expect(depositState("scheduled", base)).toBeNull();
    expect(depositState("pending_approval", base)).toBe("missing");
    expect(depositState("pending_approval", { ...base, receiptAt: 5 })).toBe("received");
    expect(depositState("pending_approval", { ...base, expiredAt: 5 })).toBe("expired");
    expect(depositState("pending_approval", { ...base, expiredAt: 5, lateReceiptAt: 6 })).toBe("late");
  });
  test("só aprovar SEM comprovante pede confirmação", () => {
    expect(approveWarning("pending_approval", base)).toMatch(/Aprovar mesmo assim/);
    expect(approveWarning("pending_approval", { ...base, receiptAt: 5 })).toBeUndefined();
    expect(approveWarning("pending_approval", undefined)).toBeUndefined();
  });
  test("textos: valor só quando lido; o atrasado manda responder o cliente", () => {
    expect(depositNotice("received", { ...base, amount: "R$ 50,00" })).toContain("R$ 50,00");
    expect(depositNotice("received", base)).not.toContain("valor");
    expect(depositNotice("late", base)).toMatch(/Responda ao cliente.*marque de novo/);
    expect(depositNotice("missing", base)).toMatch(/liberada no fim do prazo/);
    expect(depositNotice("missing", { ...base, noDeadline: true })).toMatch(/não é mais liberada pelo prazo/);
    expect(depositBadge("missing")).toBe("Comprovante não recebido");
  });
});
