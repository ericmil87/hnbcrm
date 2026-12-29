import { describe, expect, it } from "vitest";
import { notMeasuredText } from "./notMeasured";

describe("notMeasuredText", () => {
  it("separa o que nunca foi medido do que só não cobre as datas", () => {
    expect(notMeasuredText(null)).toBe("Não medido");
    expect(notMeasuredText("2026-12-10")).toBe("Não medido nestas datas");
  });
});
