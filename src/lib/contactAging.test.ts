import { describe, expect, it } from "vitest";
import { agingTone, contactAging } from "./contactAging";

const DAY = 86_400_000;
const NOW = 100 * DAY;

describe("contactAging", () => {
  it("cliente falou por último", () => {
    expect(contactAging({ lastCustomerMessageAt: NOW - 2 * DAY, lastTeamContactAt: NOW - 5 * DAY }, NOW)).toEqual({ days: 2, who: "customer" });
  });
  it("equipe falou por último", () => {
    expect(contactAging({ lastCustomerMessageAt: NOW - 9 * DAY, lastTeamContactAt: NOW - 4 * DAY }, NOW)).toEqual({ days: 4, who: "team" });
  });
  it("só cliente ou só equipe", () => {
    expect(contactAging({ lastCustomerMessageAt: NOW - DAY }, NOW).who).toBe("customer");
    expect(contactAging({ lastTeamContactAt: NOW - DAY }, NOW).who).toBe("team");
  });
  it("sem carimbos cai em lastActivityAt e quem é desconhecido", () => {
    expect(contactAging({ lastActivityAt: NOW - 6 * DAY }, NOW)).toEqual({ days: 6, who: "unknown" });
  });
  it("a atividade recente não esconde o contato antigo", () => {
    expect(contactAging({ lastCustomerMessageAt: NOW - 10 * DAY, lastActivityAt: NOW }, NOW).days).toBe(10);
  });
  it("empate conta como cliente; futuro não fica negativo", () => {
    expect(contactAging({ lastCustomerMessageAt: NOW - DAY, lastTeamContactAt: NOW - DAY }, NOW).who).toBe("customer");
    expect(contactAging({ lastCustomerMessageAt: NOW + DAY }, NOW).days).toBe(0);
  });
});

describe("agingTone", () => {
  it("limiares 3 e 7 dias", () => {
    expect(agingTone(2)).toBe("success");
    expect(agingTone(3)).toBe("warning");
    expect(agingTone(7)).toBe("warning");
    expect(agingTone(8)).toBe("error");
  });
});
