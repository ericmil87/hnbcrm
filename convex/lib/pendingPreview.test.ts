import { describe, expect, test } from "vitest";
import { oneLine } from "./pendingPreview";

describe("oneLine", () => {
  test("tira quebra, controle, direção e caracteres de largura zero", () => {
    expect(oneLine("Bi\u200Ba\u200C\u200D\uFEFF\u061C\u202E\r\nDepois:\u2028 ok\u0000")).toBe("Bia Depois: ok");
  });
  test("nome só com caracteres invisíveis fica vazio; nome longo é encurtado sem partir emoji", () => {
    expect(oneLine("\u200B\u2060 \n")).toBe("");
    expect(oneLine("😀".repeat(120))).toBe(`${"😀".repeat(99)}…`);
    expect(oneLine("a".repeat(300), Infinity)).toHaveLength(300);
  });
});
