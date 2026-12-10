import { describe, expect, it } from "vitest";
import {
  buildPeriodView,
  firstMeasuredDay,
  kpiQueryNow,
  dayKeysEnding,
  deltaPct,
  emptyDay,
  fillDays,
  metricComparison,
  overviewQueryDays,
  shortDay,
  sumDays,
  todayKey,
  type AdminDayRow,
} from "./adminDays";

const row = (day: string, over: Partial<AdminDayRow> = {}): AdminDayRow => ({ ...emptyDay(day), ...over });

describe("dayKeysEnding", () => {
  it("lists consecutive days oldest first, across a month boundary", () => {
    expect(dayKeysEnding("2026-03-02", 4)).toEqual(["2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
  });
  it("returns nothing for an invalid end day or count", () => {
    expect(dayKeysEnding("nope", 3)).toEqual([]);
    expect(dayKeysEnding("2026-03-02", 0)).toEqual([]);
  });
});

describe("todayKey", () => {
  it("uses the São Paulo calendar day (UTC-3)", () => {
    expect(todayKey(Date.UTC(2026, 11, 10, 2, 59))).toBe("2026-12-09");
    expect(todayKey(Date.UTC(2026, 11, 10, 3, 0))).toBe("2026-12-10");
  });
});

describe("fillDays", () => {
  it("fills missing days with zeros and keeps the real ones", () => {
    const out = fillDays([row("2026-03-01", { signups: 3 }), row("2026-03-03", { paymentsCents: 9900 })], "2026-03-04", 4);
    expect(out.map((r) => r.day)).toEqual(["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04"]);
    expect(out.map((r) => r.signups)).toEqual([3, 0, 0, 0]);
    expect(out[2].paymentsCents).toBe(9900);
  });
  it("drops rows outside the window", () => {
    const out = fillDays([row("2026-02-01", { signups: 9 })], "2026-03-04", 2);
    expect(out.every((r) => r.signups === 0)).toBe(true);
  });
});

describe("sumDays / deltaPct", () => {
  it("sums every metric", () => {
    const t = sumDays([row("a", { signups: 2, refundsCents: 100 }), row("b", { signups: 1, paymentsCount: 4 })]);
    expect(t.signups).toBe(3);
    expect(t.paymentsCount).toBe(4);
    expect(t.refundsCents).toBe(100);
  });
  it("rounds the percent change and refuses a zero base", () => {
    expect(deltaPct(15, 10)).toBe(50);
    expect(deltaPct(5, 10)).toBe(-50);
    expect(deltaPct(5, 0)).toBeNull();
  });
});

describe("overviewQueryDays", () => {
  it("asks for two periods, capped at the backend limit", () => {
    expect(overviewQueryDays(7)).toBe(14);
    expect(overviewQueryDays(30)).toBe(60);
    expect(overviewQueryDays(90)).toBe(120);
  });
});

describe("buildPeriodView", () => {
  const end = "2026-03-10";
  it("compares with the previous equal period when history reaches back to its first day", () => {
    const rows = [row("2026-02-25", { signups: 1 }), row("2026-03-05", { signups: 4 }), row("2026-03-10", { signups: 2 })];
    const view = buildPeriodView(rows, 7, end);
    expect(view.current).toHaveLength(7);
    expect(view.totals.signups).toBe(6);
    // previous period = 2026-02-25 .. 2026-03-03
    expect(view.previous?.signups).toBe(1);
  });
  it("has no comparison when the oldest row is newer than the previous period start", () => {
    const view = buildPeriodView([row("2026-03-08", { signups: 1 })], 7, end);
    expect(view.previous).toBeNull();
    expect(view.totals.signups).toBe(1);
  });
  it("has no comparison without rows", () => {
    expect(buildPeriodView([], 7, end).previous).toBeNull();
  });
});

describe("shortDay", () => {
  it("formats dd/mm", () => {
    expect(shortDay("2026-03-09")).toBe("09/03");
  });
});

describe("metricComparison", () => {
  const prev = sumDays([row("a", { signups: 10, subscriptionsCanceled: 2 })]);
  it("is null without a covered previous period", () => {
    expect(metricComparison({ key: "signups", good: "up" }, prev, null)).toBeNull();
  });
  it("marks growth of a good metric as good and of a bad one as bad", () => {
    const cur = sumDays([row("b", { signups: 15, subscriptionsCanceled: 4 })]);
    expect(metricComparison({ key: "signups", good: "up" }, cur, prev)).toEqual({ text: "+50% vs. período anterior", tone: "good" });
    expect(metricComparison({ key: "subscriptionsCanceled", good: "down" }, cur, prev)).toEqual({ text: "+100% vs. período anterior", tone: "bad" });
  });
  it("keeps a neutral metric neutral", () => {
    const cur = sumDays([row("b", { ticketsOpened: 6 })]);
    const before = sumDays([row("a", { ticketsOpened: 3 })]);
    expect(metricComparison({ key: "ticketsOpened", good: "neutral" }, cur, before)).toEqual({ text: "+100% vs. período anterior", tone: "neutral" });
  });
  it("handles drops, equality and a zero base", () => {
    const cur = sumDays([row("b", { signups: 5 })]);
    expect(metricComparison({ key: "signups", good: "up" }, cur, prev)?.text).toBe("-50% vs. período anterior");
    expect(metricComparison({ key: "signups", good: "up" }, prev, prev)?.text).toBe("igual ao período anterior");
    expect(metricComparison({ key: "orgsCreated", good: "up" }, sumDays([row("c", { orgsCreated: 3 })]), prev)?.text).toBe("sem registros no período anterior");
  });
});

describe("measured usage", () => {
  it("emptyDay has no measurement (null, not 0)", () => {
    expect(emptyDay("2026-12-10")).toMatchObject({ activeUsers: null, activeOrgs: null, firstPayments: 0 });
  });
  it("firstMeasuredDay finds the first day with a real value (0 counts as measured)", () => {
    expect(firstMeasuredDay([row("2026-12-08"), row("2026-12-09", { activeUsers: 0 }), row("2026-12-10", { activeOrgs: 2 })])).toBe("2026-12-09");
    expect(firstMeasuredDay([row("2026-12-08")])).toBeNull();
  });
  it("active columns are not summed", () => {
    expect(sumDays([row("2026-12-09", { activeUsers: 5, firstPayments: 1 }), row("2026-12-10", { firstPayments: 2 })])).toMatchObject({ firstPayments: 3 });
  });
});

describe("kpiQueryNow", () => {
  it("is the start of the São Paulo day: stable all day, moves at midnight SP", () => {
    const a = kpiQueryNow(Date.UTC(2026, 11, 10, 3, 30)); // 00:30 SP
    const b = kpiQueryNow(Date.UTC(2026, 11, 11, 2, 59)); // 23:59 SP, same day
    const c = kpiQueryNow(Date.UTC(2026, 11, 11, 3, 0)); // 00:00 SP next day
    expect(a).toBe(b);
    expect(c).toBe(a + 86_400_000);
    expect(a).toBe(Date.UTC(2026, 11, 10, 3, 0));
  });
});
