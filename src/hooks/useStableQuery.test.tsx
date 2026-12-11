import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { useStableValue } from "./useStableQuery";

describe("useStableValue", () => {
  it("holds the last defined value while the query reloads", () => {
    const { result, rerender } = renderHook(({ v }: { v: number | undefined }) => useStableValue(v, "a"), { initialProps: { v: undefined as number | undefined } });
    expect(result.current).toBeUndefined();
    rerender({ v: 1 });
    expect(result.current).toBe(1);
    rerender({ v: undefined });
    expect(result.current).toBe(1);
    rerender({ v: 2 });
    expect(result.current).toBe(2);
  });

  it("drops the held value when the identity changes", () => {
    const { result, rerender } = renderHook(({ v, id }: { v: number | undefined; id: string }) => useStableValue(v, id), { initialProps: { v: 1 as number | undefined, id: "a" } });
    expect(result.current).toBe(1);
    rerender({ v: undefined, id: "b" });
    expect(result.current).toBeUndefined();
    rerender({ v: 5, id: "b" });
    expect(result.current).toBe(5);
  });

  it("null is a real value (not found) and replaces the held one", () => {
    const { result, rerender } = renderHook(({ v }: { v: number | null | undefined }) => useStableValue(v, "a"), { initialProps: { v: 3 as number | null | undefined } });
    rerender({ v: null });
    expect(result.current).toBeNull();
  });
});
