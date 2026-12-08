import { describe, expect, test } from "vitest";
import { earliestByDueDate } from "./billingInvoices";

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
