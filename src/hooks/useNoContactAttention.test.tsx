import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Id } from "../../convex/_generated/dataModel";

const useQuery = vi.fn(() => undefined);
vi.mock("convex/react", () => ({ useQuery: (...a: unknown[]) => (useQuery as (...x: unknown[]) => unknown)(...a) }));

import { useNoContactAttention } from "./useNoContactAttention";

const org = "org1" as Id<"organizations">;

afterEach(() => {
  vi.useRealTimers();
  useQuery.mockClear();
});

describe("useNoContactAttention", () => {
  it("manda a hora cheia atual", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T12:34:56Z"));
    const { result } = renderHook(() => useNoContactAttention(org, true));
    expect(useQuery).toHaveBeenCalledWith(expect.anything(), { organizationId: org, now: Date.UTC(2026, 11, 20, 12) });
    expect(result.current.clockInvalid).toBe(false);
  });

  it("relógio antes de 2025: a consulta nem sai", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2024-06-01T10:00:00Z"));
    const { result } = renderHook(() => useNoContactAttention(org, true));
    expect(useQuery).toHaveBeenCalledWith(expect.anything(), "skip");
    expect(result.current.clockInvalid).toBe(true);
  });

  it("sem permissão: skip", () => {
    renderHook(() => useNoContactAttention(org, false));
    expect(useQuery).toHaveBeenCalledWith(expect.anything(), "skip");
  });
});
