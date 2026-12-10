import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { HEARTBEAT_INTERVAL_MS, usePresenceTimer } from "./usePresenceHeartbeat";

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility("visible");
});
afterEach(() => {
  vi.useRealTimers();
});

describe("usePresenceTimer", () => {
  it("beats on mount and every 60 s while visible", () => {
    const send = vi.fn(async () => ({ written: true }));
    renderHook(() => usePresenceTimer(send, "painel"));
    expect(send).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(send).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("pauses while hidden and fires again when visible", () => {
    const send = vi.fn(async () => ({ written: true }));
    renderHook(() => usePresenceTimer(send, "painel"));
    setVisibility("hidden");
    send.mockClear();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 3);
    expect(send).not.toHaveBeenCalled();
    setVisibility("visible");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not beat on mount when the tab starts hidden", () => {
    setVisibility("hidden");
    const send = vi.fn();
    renderHook(() => usePresenceTimer(send, "painel"));
    expect(send).not.toHaveBeenCalled();
  });

  it("beats again when the area changes, sending the organization only when given", () => {
    const send = vi.fn(async () => ({ written: true }));
    const { rerender } = renderHook(({ area, org }: { area: string; org?: never }) => usePresenceTimer(send, area, org), {
      initialProps: { area: "painel" } as { area: string; org?: never },
    });
    expect(send).toHaveBeenLastCalledWith({ area: "painel" });
    rerender({ area: "pipeline" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenLastCalledWith({ area: "pipeline" });
  });

  it("includes the organization id", () => {
    const send = vi.fn();
    renderHook(() => usePresenceTimer(send, "painel", "org1" as never));
    expect(send).toHaveBeenCalledWith({ organizationId: "org1", area: "painel" });
  });

  it("swallows rejected and thrown sends", async () => {
    const rejecting = vi.fn(() => Promise.reject(new Error("x")));
    renderHook(() => usePresenceTimer(rejecting, "painel"));
    const throwing = vi.fn(() => {
      throw new Error("y");
    });
    expect(() => renderHook(() => usePresenceTimer(throwing, "painel"))).not.toThrow();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_INTERVAL_MS);
    expect(rejecting).toHaveBeenCalledTimes(2);
  });

  it("stops everything on unmount", () => {
    const send = vi.fn();
    const { unmount } = renderHook(() => usePresenceTimer(send, "painel"));
    unmount();
    send.mockClear();
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 2);
    setVisibility("visible");
    expect(send).not.toHaveBeenCalled();
  });
});
