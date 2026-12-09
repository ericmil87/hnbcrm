import { describe, expect, test } from "vitest";
import { dayToMs, earliestByDueDate } from "./billingInvoices";
import { brazilDay } from "./checkoutPricing";

describe("earliestByDueDate", () => {
  test("duas cobranças PENDING na mesma assinatura (ciclo seguinte gerado antes, E2E 08/12): escolhe pela dueDate, não pela posição", () => {
    const next = { id: "pay_fake_next", dueDate: "2027-02-06" };
    const first = { id: "pay_fake_first", dueDate: "2027-01-06" };
    expect(earliestByDueDate([next, first])?.id).toBe("pay_fake_first");
    expect(earliestByDueDate([first, next])?.id).toBe("pay_fake_first");
  });
  test("sem dueDate cai na 1ª da lista; lista vazia (assinatura apagada, R1) = undefined", () => {
    const noDue: Array<{ id: string; dueDate?: string }> = [{ id: "a" }, { id: "b" }];
    expect(earliestByDueDate(noDue)?.id).toBe("a");
    const mixed: Array<{ id: string; dueDate?: string }> = [{ id: "a" }, { id: "b", dueDate: "2027-01-01" }];
    expect(earliestByDueDate(mixed)?.id).toBe("b");
    expect(earliestByDueDate([])).toBeUndefined();
  });
});

describe("dueDate: dia do calendário (teste de fatura local 09/12)", () => {
  test("o vencimento do Asaas (dia BR) é gravado como meia-noite UTC do MESMO dia, e volta ao mesmo dia lido em UTC", () => {
    const ms = dayToMs("2026-12-09")!;
    expect(ms).toBe(Date.UTC(2026, 11, 9));
    expect(new Date(ms).toISOString().slice(0, 10)).toBe("2026-12-09");
    // Exibido no fuso de Brasília sem `timeZone: "UTC"` vira 08/12 21:00: é o sintoma visto no painel.
    expect(new Date(ms).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })).toBe("08/12/2026");
    expect(new Date(ms).toLocaleDateString("pt-BR", { timeZone: "UTC" })).toBe("09/12/2026");
  });
  test("o vencimento de hoje enviado ao Asaas é o dia de Brasília, mesmo à noite (já 10/12 em UTC)", () => {
    expect(brazilDay(Date.UTC(2026, 11, 10, 2, 30))).toBe("2026-12-09");
  });
});
