import { describe, expect, it } from "vitest";
import { makeFunctionReference } from "convex/server";
import { queryKey, stableStringify } from "./queryKey";

describe("queryKey", () => {
  it("ignora a ordem das chaves e o undefined", () => {
    expect(stableStringify({ b: 1, a: [{ d: 2, c: undefined }] })).toBe('{"a":[{"d":2}],"b":1}');
    const ref = makeFunctionReference<"query">("team:getTeamSnapshot");
    expect(queryKey(ref, { a: 1, b: 2 })).toBe(queryKey(ref, { b: 2, a: 1 }));
    expect(queryKey(ref, { a: 1 })).not.toBe(queryKey(makeFunctionReference<"query">("team:outra"), { a: 1 }));
  });
});
