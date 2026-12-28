import { describe, expect, test } from "vitest";
import { measuredSources, notMeasuredFields } from "./teamNotMeasured";

const current = { toDay: "2026-12-15" };

describe("teamNotMeasured", () => {
  test("cada fonte é medida se o período alcança o primeiro dia dela", () => {
    expect(measuredSources({ assignments: "2026-12-15", metrics: "2026-12-16", assignmentsLive: null }, current.toDay)).toEqual({
      assignments: true, replies: false, metrics: false,
    });
    // Resposta sem `assignmentsLive` (servidor antigo): vale a data das atribuições.
    expect(measuredSources({ assignments: "2026-12-01", metrics: null }, current.toDay).replies).toBe(true);
  });

  test("período: os campos de cada fonte não medida", () => {
    const since = { assignments: "2026-12-01", metrics: "2026-12-01", assignmentsLive: "2026-12-01" };
    expect(notMeasuredFields({ current, measuredSince: since })).toEqual([]);
    expect(notMeasuredFields({ current, measuredSince: { ...since, metrics: null } })).toEqual(["messages", "reply", "won", "lost", "wonValue"]);
    expect(notMeasuredFields({ current, measuredSince: { ...since, assignmentsLive: null } })).not.toContain("received");
  });

  test("agora: a espera e a primeira resposta", () => {
    expect(notMeasuredFields({ waitingMeasured: true, noFirstReplyMeasured: true })).toEqual([]);
    expect(notMeasuredFields({ waitingMeasured: true })).toEqual([]);
    expect(notMeasuredFields({ waitingMeasured: false, noFirstReplyMeasured: false })).toEqual(["waiting", "waitingOver2h", "noFirstReply"]);
  });
});
