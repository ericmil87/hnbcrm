import { describe, expect, it } from "vitest";
import { clampNoContactDays, parseNoContactDays } from "./noContactDays";

describe("parseNoContactDays", () => {
  it("aceita só inteiro na faixa", () => {
    expect(parseNoContactDays("45")).toBe(45);
    expect(parseNoContactDays("1")).toBe(1);
    expect(parseNoContactDays("365")).toBe(365);
  });
  it("rejeita vazio, decimal, fora da faixa e lixo", () => {
    for (const s of ["", " ", "2.5", "2,5", "0", "366", "-3", "abc", "1e2"]) expect(parseNoContactDays(s)).toBeNull();
  });
});

describe("clampNoContactDays", () => {
  it("trunca decimal e prende na faixa", () => {
    expect(clampNoContactDays("2.5", 30)).toBe(2);
    expect(clampNoContactDays("2,9", 30)).toBe(2);
    expect(clampNoContactDays("0", 30)).toBe(1);
    expect(clampNoContactDays("999", 30)).toBe(365);
  });
  it("vazio ou inválido volta ao valor anterior", () => {
    expect(clampNoContactDays("", 45)).toBe(45);
    expect(clampNoContactDays("abc", 45)).toBe(45);
  });
});
