import { describe, expect, it } from "vitest";
import { activeFreeze, onlineSince, ONLINE_WINDOW_MS, recentBefore, visibleRecentRows, type RecentFreeze } from "./adminOnline";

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

describe("Estiveram online: freeze while pages are loaded", () => {
  const freeze: RecentFreeze<"24h" | "7d"> = { window: "24h", before: 1_000, at: 5 };
  it("asks with the held `before` only for the period it was frozen for", () => {
    expect(recentBefore(freeze, "24h", 9_000)).toBe(1_000);
    expect(recentBefore(freeze, "7d", 9_000)).toBe(9_000); // changing the period unfreezes
    expect(recentBefore(null, "24h", 9_000)).toBe(9_000);
    expect(activeFreeze(freeze, "24h")).toBe(freeze);
    expect(activeFreeze(freeze, "7d")).toBeNull();
  });
  it("while frozen, rows seen at or after the live cutoff leave the list (nobody is in both lists)", () => {
    const rows = [{ lastSeenAt: 900 }, { lastSeenAt: 2_000 }, { lastSeenAt: 3_000 }, { lastSeenAt: 3_001 }];
    expect(visibleRecentRows(rows, 3_000, true).map((r) => r.lastSeenAt)).toEqual([900, 2_000]);
    expect(visibleRecentRows(rows, 3_000, false)).toHaveLength(4); // live: the query already cuts at the cutoff
  });
});
