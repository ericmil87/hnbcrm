import { describe, expect, it } from "vitest";
import { lastContactAt } from "./leadContact";
import { lastContactAt as serverLastContactAt } from "../../convex/lib/leadContact";

const CASES: Array<{ name: string; lead: Parameters<typeof lastContactAt>[0]; expected: number | undefined }> = [
  { name: "só cliente", lead: { lastCustomerMessageAt: 100, lastActivityAt: 999 }, expected: 100 },
  { name: "só equipe", lead: { lastTeamContactAt: 200, lastActivityAt: 999 }, expected: 200 },
  { name: "cliente mais recente", lead: { lastCustomerMessageAt: 300, lastTeamContactAt: 200 }, expected: 300 },
  { name: "equipe mais recente", lead: { lastCustomerMessageAt: 100, lastTeamContactAt: 200 }, expected: 200 },
  { name: "sem carimbo: lastActivityAt", lead: { lastActivityAt: 50, updatedAt: 70 }, expected: 50 },
  { name: "sem carimbo nem atividade: updatedAt", lead: { updatedAt: 70 }, expected: 70 },
  { name: "nada", lead: {}, expected: undefined },
  { name: "atividade mais nova não vence carimbo", lead: { lastTeamContactAt: 10, lastActivityAt: 9_999 }, expected: 10 },
];

describe("lastContactAt (front)", () => {
  for (const c of CASES) {
    it(c.name, () => {
      expect(lastContactAt(c.lead)).toBe(c.expected);
    });
  }

  it("paridade com o SERVIDOR (convex/lib/leadContact): mesmas entradas, mesmas saídas", () => {
    for (const c of CASES) expect(lastContactAt(c.lead), c.name).toBe(serverLastContactAt(c.lead));
    // Varredura combinatória pequena (inclui ausentes).
    const vals = [undefined, 0, 1, 5, 1_000];
    for (const a of vals) for (const b of vals) for (const x of vals) for (const u of vals) {
      const lead = { lastCustomerMessageAt: a, lastTeamContactAt: b, lastActivityAt: x, updatedAt: u };
      expect(lastContactAt(lead)).toBe(serverLastContactAt(lead));
    }
  });
});
