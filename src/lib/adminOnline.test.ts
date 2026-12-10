import { describe, expect, it } from "vitest";
import { onlineSince, ONLINE_WINDOW_MS } from "./adminOnline";

describe("onlineSince", () => {
  it("is now minus three minutes, floored to the minute", () => {
    const now = Date.UTC(2026, 11, 10, 12, 7, 41, 500);
    expect(onlineSince(now)).toBe(Date.UTC(2026, 11, 10, 12, 4, 0, 0));
  });
  it("is stable inside the same minute", () => {
    const a = Date.UTC(2026, 11, 10, 12, 7, 0, 0);
    expect(onlineSince(a)).toBe(onlineSince(a + 59_999));
    expect(onlineSince(a + 60_000)).toBe(onlineSince(a) + 60_000);
    expect(onlineSince(a) % 60_000).toBe(0);
    expect(a - onlineSince(a)).toBe(ONLINE_WINDOW_MS);
  });
});
