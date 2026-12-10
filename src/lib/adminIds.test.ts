import { describe, expect, it } from "vitest";
import { plausibleConvexId } from "./adminIds";
import { roleLabel } from "./roleLabel";

describe("plausibleConvexId", () => {
  it("accepts id-shaped strings only", () => {
    expect(plausibleConvexId("k17abcdefghijklmnopqrstuvwxyz12")).toBe(true);
    for (const bad of ["", "abc", "not-an-id", "../../x", "K17ABCDEFGHIJKLMNOPQRSTUVWXYZ12", undefined, null, "a".repeat(41)]) {
      expect(plausibleConvexId(bad as string | null | undefined)).toBe(false);
    }
  });
});

describe("roleLabel", () => {
  it("labels roles and keeps unknown ones", () => {
    expect(roleLabel("manager")).toBe("Gerente");
    expect(roleLabel("zzz")).toBe("zzz");
  });
});
