import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const track = vi.hoisted(() => vi.fn());
vi.mock("./index", () => ({ track }));

import { useTrackSearchNoResults } from "./after";

beforeEach(() => {
  vi.useFakeTimers();
  track.mockClear();
});
afterEach(() => vi.useRealTimers());

describe("useTrackSearchNoResults", () => {
  it("counts each settled empty term once (empty, loading, empty)", () => {
    const { rerender } = renderHook(({ term, empty }) => useTrackSearchNoResults("contacts", term, empty), {
      initialProps: { term: "ab", empty: true },
    });
    act(() => void vi.advanceTimersByTime(900));
    expect(track).toHaveBeenCalledTimes(1);
    rerender({ term: "abc", empty: false }); // loading
    act(() => void vi.advanceTimersByTime(300));
    rerender({ term: "abc", empty: true }); // empty result arrives before the debounce settles
    expect(track).toHaveBeenCalledTimes(1);
    act(() => void vi.advanceTimersByTime(900));
    expect(track).toHaveBeenCalledTimes(2);
    expect(track).toHaveBeenCalledWith("search_no_results", { area: "contacts" });
    rerender({ term: "abc", empty: false });
    rerender({ term: "abc", empty: true });
    act(() => void vi.advanceTimersByTime(900));
    expect(track).toHaveBeenCalledTimes(2);
  });

  it("ignores one-letter terms", () => {
    renderHook(() => useTrackSearchNoResults("tasks", "a", true));
    act(() => void vi.advanceTimersByTime(900));
    expect(track).not.toHaveBeenCalled();
  });
});
