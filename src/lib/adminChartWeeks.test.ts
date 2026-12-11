import { describe, expect, it } from "vitest";
import { dayKeysEnding } from "./adminDays";
import { sumByBucket, weekBuckets, weekRangeLabel, weekStartKey } from "./adminChartWeeks";

describe("weekStartKey", () => {
  it("returns the Monday of the week", () => {
    expect(weekStartKey("2026-12-10")).toBe("2026-12-07"); // Thursday
    expect(weekStartKey("2026-12-07")).toBe("2026-12-07"); // Monday
    expect(weekStartKey("2026-12-13")).toBe("2026-12-07"); // Sunday belongs to the previous Monday
  });
  it("crosses month and year boundaries", () => {
    expect(weekStartKey("2027-01-01")).toBe("2026-12-28");
    expect(weekStartKey("2026-03-01")).toBe("2026-02-23");
  });
  it("leaves a malformed key alone", () => {
    expect(weekStartKey("oops")).toBe("oops");
  });
});

describe("weekBuckets / sumByBucket", () => {
  const days = dayKeysEnding("2026-12-10", 12); // 2026-11-29 (Sun) .. 2026-12-10 (Thu)
  const buckets = weekBuckets(days);
  it("starts weeks on Monday and flags partial edges", () => {
    expect(buckets.map((b) => [b.weekStart, b.days])).toEqual([
      ["2026-11-23", 1],
      ["2026-11-30", 7],
      ["2026-12-07", 4],
    ]);
  });
  it("sums per bucket without losing a day", () => {
    const values = days.map(() => 1);
    expect(sumByBucket(values, buckets)).toEqual([1, 7, 4]);
    expect(sumByBucket(values, buckets).reduce((a, b) => a + b, 0)).toBe(12);
  });
  it("treats non-finite values as zero", () => {
    expect(sumByBucket([NaN, 2], weekBuckets(["2026-12-07", "2026-12-08"]))).toEqual([2]);
  });
  it("is empty for no days", () => {
    expect(weekBuckets([])).toEqual([]);
  });
  it("labels a range", () => {
    expect(weekRangeLabel(buckets[2])).toBe("07/12 a 10/12");
    expect(weekRangeLabel(buckets[0])).toBe("29/11");
  });
});
