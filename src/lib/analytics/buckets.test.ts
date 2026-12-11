import { describe, expect, it } from "vitest";
import { sizeBucket } from "./buckets";

describe("sizeBucket", () => {
  it("maps counts to closed buckets", () => {
    expect([1, 2, 5, 6, 20, 21, 5000].map(sizeBucket)).toEqual(["1", "2-5", "2-5", "6-20", "6-20", "21+", "21+"]);
  });
  it("returns null for empty or invalid counts", () => {
    expect([0, -3, Number.NaN, Number.POSITIVE_INFINITY].map(sizeBucket)).toEqual([null, null, null, null]);
  });
});
