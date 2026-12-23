import { describe, expect, test } from "vitest";
import type { Doc } from "../_generated/dataModel";
import { cleanOptions, cleanUnit, resolveFieldKey } from "./catalogFieldOps";

const taken = (...keys: string[]) => keys.map((key) => ({ key }) as Doc<"catalogFieldDefs">);

describe("chave do campo", () => {
  test("sai do rótulo, sem acento e sem colidir", () => {
    expect(resolveFieldKey([], "Área útil (m²)")).toBe("area_util_m");
    expect(resolveFieldKey([], "2ª vaga")).toBe("c_2_vaga");
    expect(resolveFieldKey([], "★★★")).toBe("campo");
    expect(resolveFieldKey(taken("quartos", "quartos_2"), "Quartos")).toBe("quartos_3");
    const long = resolveFieldKey([], "a".repeat(60));
    expect(long).toHaveLength(40);
    expect(resolveFieldKey(taken(long), "a".repeat(60))).toHaveLength(38);
  });

  test("nome de segredo: gerado vira outro, informado é recusado", () => {
    expect(resolveFieldKey([], "Token de acesso")).toBe("campo");
    expect(resolveFieldKey(taken("campo"), "Client Secret")).toBe("campo_2");
    for (const key of ["token_loja", "secret", "api_key", "password"]) {
      expect(() => resolveFieldKey([], "x", key)).toThrow(/reservada/);
    }
  });

  test("chave informada inválida ou repetida", () => {
    for (const key of ["A", "1a", "_a", "a-b", "a".repeat(41)]) {
      expect(() => resolveFieldKey([], "x", key)).toThrow(/Chave inválida/);
    }
    expect(() => resolveFieldKey(taken("a"), "x", "a")).toThrow(/Já existe/);
  });
});

describe("opções e unidade", () => {
  test("regras", () => {
    expect(() => cleanOptions("select", [])).toThrow(/opções/);
    expect(() => cleanOptions("select", undefined)).toThrow(/opções/);
    expect(() => cleanOptions("text", ["a"])).toThrow(/Só campo de lista/);
    expect(() => cleanOptions("select", ["Salão", "salao"])).toThrow(/repetida/);
    expect(() => cleanOptions("select", ["x".repeat(81)])).toThrow(/80/);
    expect(() => cleanOptions("select", Array.from({ length: 101 }, (_, i) => `o${i}`))).toThrow(/100/);
    expect(() => cleanOptions("multiselect", ["a, b"])).toThrow(/vírgula/);
    expect(cleanOptions("select", [" a, b "])).toEqual(["a, b"]);
    expect(() => cleanUnit("text", "m")).toThrow(/Só campo de número/);
    expect(() => cleanUnit("number", "x".repeat(21))).toThrow(/20/);
    expect(cleanUnit("number", "x".repeat(20))).toHaveLength(20);
    expect(cleanUnit("number", "  ")).toBeUndefined();
  });
});
