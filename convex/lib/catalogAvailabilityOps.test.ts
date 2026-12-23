import { describe, expect, test } from "vitest";
import type { Id } from "../_generated/dataModel";
import {
  AVAILABLE_WITHOUT_STOCK,
  NOTE_TOO_LONG,
  QUANTITY_INVALID,
  planAvailabilityChange,
  stampAvailabilityChange,
} from "./catalogAvailabilityOps";

const available = { availability: "available" as const };
const soldOut = { availability: "unavailable" as const, quantity: 0 };

describe("planAvailabilityChange", () => {
  test("quantidade 0 vira indisponível", () => {
    expect(planAvailabilityChange({ ...available, quantity: 2 }, { quantity: 0 }).next).toEqual(soldOut);
    expect(planAvailabilityChange(available, { quantity: 0 }).next).toEqual(soldOut);
    // Estado incoerente antigo (à venda com 0) se conserta ao repetir o 0.
    expect(planAvailabilityChange({ ...available, quantity: 0 }, { quantity: 0 }).next).toEqual(soldOut);
  });

  test("reservado ou sob encomenda com 0 explícito vale; à venda com 0 é recusado", () => {
    for (const availability of ["reserved", "on_request"] as const) {
      expect(planAvailabilityChange(available, { quantity: 0, availability }).next).toEqual({ availability, quantity: 0 });
    }
    expect(() => planAvailabilityChange(available, { quantity: 0, availability: "available" })).toThrow(AVAILABLE_WITHOUT_STOCK);
    expect(() => planAvailabilityChange(soldOut, { availability: "available" })).toThrow(AVAILABLE_WITHOUT_STOCK);
    // Retirando o controle na mesma chamada, pode.
    expect(planAvailabilityChange(soldOut, { availability: "available", quantity: null }).next).toEqual(available);
  });

  test("voltar a ter quantidade não reabre sozinho", () => {
    const back = planAvailabilityChange(soldOut, { quantity: 3 });
    expect(back.next).toEqual({ availability: "unavailable", quantity: 3 });
    expect(back.needsReopenConfirm).toBe(true);
    // A resposta "sim" pode vir na chamada seguinte ou já na primeira.
    expect(planAvailabilityChange(back.next, { reopen: true }).next).toEqual({ availability: "available", quantity: 3 });
    const direct = planAvailabilityChange(soldOut, { quantity: 3, reopen: true });
    expect(direct.next).toEqual({ availability: "available", quantity: 3 });
    expect(direct.needsReopenConfirm).toBe(false);
    expect(planAvailabilityChange(soldOut, { quantity: 3, availability: "reserved" }).needsReopenConfirm).toBe(false);
    expect(() => planAvailabilityChange(soldOut, { reopen: true })).toThrow(AVAILABLE_WITHOUT_STOCK);
  });

  test("tirar o controle não muda o estado; reopen não toca item reservado", () => {
    expect(planAvailabilityChange(soldOut, { quantity: null }).next).toEqual({ availability: "unavailable" });
    expect(planAvailabilityChange({ availability: "reserved" }, { reopen: true }).changed).toBe(false);
  });

  test("quantidade inválida", () => {
    for (const quantity of [NaN, Infinity, -1, 1.5, 1_000_000]) {
      expect(() => planAvailabilityChange(available, { quantity })).toThrow(QUANTITY_INVALID);
    }
    expect(planAvailabilityChange(available, { quantity: 999_999 }).next.quantity).toBe(999_999);
  });

  test("nota: uma linha, trim, até 200, vazia remove", () => {
    expect(planAvailabilityChange(available, { note: "  até\n15/01  " }).next.availabilityNote).toBe("até 15/01");
    expect(planAvailabilityChange({ ...available, availabilityNote: "x" }, { note: "  " }).next).toEqual(available);
    expect(() => planAvailabilityChange(available, { note: "a".repeat(201) })).toThrow(NOTE_TOO_LONG);
    expect(planAvailabilityChange(available, { note: "a".repeat(200) }).changed).toBe(true);
  });

  test("sem mudança real", () => {
    expect(planAvailabilityChange(available, { availability: "available" }).changed).toBe(false);
    expect(planAvailabilityChange(available, {}).changed).toBe(false);
  });
});

describe("stampAvailabilityChange", () => {
  const base = {
    organizationId: "org" as Id<"organizations">,
    itemId: "item" as Id<"catalogItems">,
    itemName: "Sala",
    memberId: "ana" as Id<"teamMembers">,
    actorType: "human" as const,
    now: 100,
  };

  test("criação carimba quem e quando, sem auditoria de mudança", () => {
    const result = stampAvailabilityChange({ ...base, before: null, after: available });
    expect(result.stamps).toEqual({ availabilityUpdatedAt: 100, availabilityUpdatedBy: "ana" });
    expect(result.auditLog).toBeNull();
  });

  test("sem mudança não carimba", () => {
    const result = stampAvailabilityChange({ ...base, before: available, after: available });
    expect(result).toEqual({ availability: "available", stamps: {}, auditLog: null });
  });

  test("mudança carimba e monta o registro só com os três campos", () => {
    const result = stampAvailabilityChange({ ...base, before: available, after: { availability: "reserved" } });
    expect(result.stamps).toEqual({ availabilityUpdatedAt: 100, availabilityCheckedAt: 100, availabilityUpdatedBy: "ana" });
    expect(result.auditLog?.changes).toEqual({ before: available, after: { availability: "reserved" } });
  });

  test("quantidade 0 nunca fica à venda", () => {
    const result = stampAvailabilityChange({
      ...base,
      before: soldOut,
      after: { availability: "available", quantity: 0 },
    });
    expect(result.availability).toBe("unavailable");
    expect(result.stamps).toEqual({});
  });
});
