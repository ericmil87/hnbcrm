import { describe, expect, it } from "vitest";
import { isValidAttentionNow as serverIsValidNow } from "../../convex/attentionNoContact";
import {
  ATTENTION_AFTER_DAYS_DEFAULT,
  attentionAfterLabel,
  daysSince,
  isValidAttentionNow,
  noContactCountLabel,
  noContactSinceLabel,
  parseAttentionDays,
  resolveAttentionTab,
  sanitizeAttentionDaysInput,
} from "./noContactAttention";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 12);

describe("parseAttentionDays", () => {
  it("aceita inteiros de 1 a 365", () => {
    expect(parseAttentionDays("1")).toBe(1);
    expect(parseAttentionDays(" 7 ")).toBe(7);
    expect(parseAttentionDays("365")).toBe(365);
    expect(parseAttentionDays(String(ATTENTION_AFTER_DAYS_DEFAULT))).toBe(7);
  });
  it("recusa vazio, zero, acima de 365 e decimais (nunca arredonda)", () => {
    for (const raw of ["", "  ", "0", "366", "7.5", "7,5", "-3", "abc", "1e2", "٣"]) {
      expect(parseAttentionDays(raw)).toBeNull();
    }
  });
});

describe("sanitizeAttentionDaysInput", () => {
  it("deixa só dígitos, no máximo 3", () => {
    expect(sanitizeAttentionDaysInput("7,5")).toBe("75");
    expect(sanitizeAttentionDaysInput("a1b2c3d4")).toBe("123");
    expect(sanitizeAttentionDaysInput("")).toBe("");
  });
});

describe("resolveAttentionTab", () => {
  it("com as duas permissões, vale o param", () => {
    expect(resolveAttentionTab({ canHandoffs: true, canNoContact: true, param: "sem-contato" })).toBe("sem-contato");
    expect(resolveAttentionTab({ canHandoffs: true, canNoContact: true, param: "pedidos" })).toBe("pedidos");
  });
  it("quem só vê leads cai em Sem contato, mesmo com ?aba=pedidos", () => {
    expect(resolveAttentionTab({ canHandoffs: false, canNoContact: true, param: "pedidos" })).toBe("sem-contato");
  });
  it("quem só vê a caixa de entrada nunca chega em Sem contato, mesmo com ?aba=sem-contato", () => {
    expect(resolveAttentionTab({ canHandoffs: true, canNoContact: false, param: "sem-contato" })).toBe("pedidos");
  });
});

describe("daysSince", () => {
  it("conta dias inteiros e nunca fica negativo", () => {
    expect(daysSince(NOW - 3 * DAY - 5 * 3_600_000, NOW)).toBe(3);
    expect(daysSince(NOW - 23 * 3_600_000, NOW)).toBe(0);
    expect(daysSince(NOW + DAY, NOW)).toBe(0);
  });
});

describe("noContactSinceLabel", () => {
  it("cliente aguardando", () => {
    expect(noContactSinceLabel("customer_waiting", NOW - 9 * DAY, NOW)).toBe("Cliente aguardando há 9 d");
    expect(noContactSinceLabel("customer_waiting", NOW - 1000, NOW)).toBe("Cliente aguardando há menos de 1 dia");
  });
  it("sem contato nosso", () => {
    expect(noContactSinceLabel("no_team_contact", NOW - 12 * DAY, NOW)).toBe("Sem contato nosso há 12 d");
    expect(noContactSinceLabel("no_team_contact", NOW, NOW)).toBe("Sem contato nosso há menos de 1 dia");
  });
});

describe("rótulos de contagem", () => {
  it("mostra N+ só quando cortado e nunca 0+", () => {
    expect(noContactCountLabel(50, true)).toBe("50+");
    expect(noContactCountLabel(12, false)).toBe("12");
    expect(noContactCountLabel(0, true)).toBe("0+");
    expect(noContactCountLabel(0, false)).toBe("0");
  });
  it("aviso após N dia(s)", () => {
    expect(attentionAfterLabel(1)).toBe("aviso após 1 dia");
    expect(attentionAfterLabel(7)).toBe("aviso após 7 dias");
  });
});

describe("isValidAttentionNow (espelho do servidor)", () => {
  it("bate com o servidor nos casos de borda", () => {
    const H = 3_600_000;
    const cases = [
      0,
      Date.UTC(2024, 11, 31, 23),
      Date.UTC(2025, 0, 1),
      Date.UTC(2025, 0, 1, 1),
      Math.floor(Date.now() / H) * H,
      Math.floor(Date.now() / H) * H + 1,
      Date.UTC(2099, 11, 31, 23),
      Date.UTC(2100, 0, 1),
      Number.NaN,
      1.5 * H,
    ];
    for (const n of cases) expect(isValidAttentionNow(n)).toBe(serverIsValidNow(n));
    expect(isValidAttentionNow(Date.UTC(2024, 5, 1))).toBe(false);
  });
});
