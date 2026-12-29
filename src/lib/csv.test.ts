import { describe, expect, it } from "vitest";
import { fileSlug, toCsv } from "./csv";

describe("toCsv", () => {
  it("português: ponto e vírgula e vírgula decimal", () => {
    expect(toCsv([["Valor", 1250.5], ["Vazio", null]], "pt-BR")).toBe("Valor;1250,5\r\nVazio;");
  });
  it("inglês: vírgula e ponto", () => {
    expect(toCsv([["Value", 1250.5]], "en-US")).toBe("Value,1250.5");
  });
  it("aspas, separador e quebra de linha ficam dentro da célula", () => {
    expect(toCsv([['Casa "azul"; centro', "a\nb"]], "pt-BR")).toBe('"Casa ""azul""; centro";"a\nb"');
  });
  it("texto que viraria fórmula ganha apóstrofo; número negativo não", () => {
    expect(toCsv([["=1+1", "+55 11", "@x", "-3", -3]], "pt-BR")).toBe("'=1+1;'+55 11;'@x;'-3;-3");
  });
});

it("fileSlug tira acento e espaço", () => {
  expect(fileSlug("Imobiliária Aurora Lívia")).toBe("imobiliaria-aurora-livia");
});
