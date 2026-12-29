import { describe, expect, it } from "vitest";
import { PERIOD_BUCKETS as SERVER_BUCKETS, MAX_PERIOD_DAYS, MIN_CASES_FOR_TIME_MEDIAN } from "../../convex/lib/teamPeriod";
import { periodPerson, periodRow, times } from "@/test/teamFixture";
import {
  bucketSource,
  choiceParams,
  choiceRange,
  conversionText,
  groupPeriodRows,
  MIN_CASES_FOR_TIME,
  parseChoice,
  PERIOD_BUCKETS,
  PERIOD_MAX_DAYS,
  rangeProblem,
  shownMedianMs,
  sourceState,
  type PeriodChoice,
} from "./teamPeriodView";

it("limites e baldes são os do servidor", () => {
  expect(PERIOD_MAX_DAYS).toBe(MAX_PERIOD_DAYS);
  expect(MIN_CASES_FOR_TIME).toBe(MIN_CASES_FOR_TIME_MEDIAN);
  expect([...PERIOD_BUCKETS].sort()).toEqual([...SERVER_BUCKETS].sort());
});

describe("datas", () => {
  it("7 e 30 dias terminam hoje e contam hoje; o mês começa no dia 1", () => {
    expect(choiceRange({ preset: "7" }, "2026-12-27")).toEqual({ fromDay: "2026-12-21", toDay: "2026-12-27" });
    expect(choiceRange({ preset: "30" }, "2026-12-27")).toEqual({ fromDay: "2026-11-28", toDay: "2026-12-27" });
    expect(choiceRange({ preset: "month" }, "2026-12-27")).toEqual({ fromDay: "2026-12-01", toDay: "2026-12-27" });
  });

  it("a escolha vai e volta pelo endereço; o que não serve cai em 30 dias", () => {
    const choices: PeriodChoice[] = [{ preset: "7" }, { preset: "month" }, { preset: "custom", fromDay: "2026-10-01", toDay: "2026-10-15" }];
    for (const choice of choices) expect(parseChoice(new URLSearchParams(choiceParams(choice)))).toEqual(choice);
    for (const bad of ["", "periodo=x", "periodo=datas", "periodo=datas&de=2026-10-15&ate=2026-10-01", "periodo=datas&de=2026-02-31&ate=2026-03-01"]) {
      expect(parseChoice(new URLSearchParams(bad))).toEqual({ preset: "30" });
    }
  });

  it("recusa invertido, no futuro e acima de 92 dias", () => {
    const today = "2026-12-27";
    expect(rangeProblem({ fromDay: "", toDay: today }, today)).toBe("incomplete");
    expect(rangeProblem({ fromDay: today, toDay: "2026-12-01" }, today)).toBe("inverted");
    expect(rangeProblem({ fromDay: today, toDay: "2026-12-28" }, today)).toBe("future");
    expect(rangeProblem({ fromDay: "1999-12-31", toDay: "2000-01-02" }, today)).toBe("too_old");
    expect(rangeProblem({ fromDay: "2200-01-01", toDay: "2200-01-02" })).toBe("future");
    expect(rangeProblem({ fromDay: "2026-09-27", toDay: today }, today)).toBeNull();
    expect(rangeProblem({ fromDay: "2026-09-26", toDay: today }, today)).toBe("too_long");
  });
});

describe("conversão", () => {
  it("porcentagem só com base de 20; nunca acima de 100%", () => {
    expect(conversionText({ total: 6, won: 4, lost: 1, open: 1 })).toBe("4 de 6");
    expect(conversionText({ total: 19, won: 2, lost: 0, open: 17 })).toBe("2 de 19");
    expect(conversionText({ total: 20, won: 5, lost: 0, open: 15 })).toBe("25%");
    expect(conversionText({ total: 20, won: 25, lost: 0, open: 0 })).toBe("100%");
    expect(conversionText({ total: 300, won: 299, lost: 0, open: 1 })).toBe("mais de 99%");
    expect(conversionText({ total: 300, won: 1, lost: 0, open: 299 })).toBe("menos de 1%");
    expect(conversionText({ total: 0, won: 0, lost: 0, open: 0 })).toBe("—");
  });
  it("tempo só com 5 casos", () => {
    expect(shownMedianMs(times(4, 60_000))).toBeNull();
    expect(shownMedianMs(times(5, 60_000))).toBe(60_000);
  });
});

describe("sourceState", () => {
  const now = { fromDay: "2026-12-01", toDay: "2026-12-30" };
  const before = { fromDay: "2026-11-01", toDay: "2026-11-30" };
  const state = (since: string | null, previous: typeof before | null = before) =>
    sourceState({ assignments: since, metrics: null }, "assignments", now, previous);

  it("compara só quando o período anterior inteiro foi medido", () => {
    expect(state("2026-11-01")).toEqual({ measured: true, comparable: true, since: null });
    expect(state("2026-11-02")).toEqual({ measured: true, comparable: false, since: "2026-11-02" });
    expect(state("2026-11-02", null)).toEqual({ measured: true, comparable: false, since: null });
    expect(state("2026-12-05", null).since).toBe("2026-12-05");
    expect(state(null)).toEqual({ measured: false, comparable: false, since: null });
  });
  it("período inteiro antes da medição não foi medido; no primeiro dia dela, foi", () => {
    expect(state("2026-12-31")).toEqual({ measured: false, comparable: false, since: "2026-12-31" });
    expect(state("2026-12-30").measured).toBe(true);
  });
});

describe("respostas medidas depois dos recebimentos", () => {
  const range = { fromDay: "2026-12-01", toDay: "2026-12-30" };
  const day = (assignmentsLive?: string | null) =>
    sourceState({ assignments: "2026-01-01", metrics: null, ...(assignmentsLive !== undefined && { assignmentsLive }) }, "replies", range, null);
  it("sem o campo, vale a data dos recebimentos; com ele, a dele", () => {
    expect(day()).toEqual({ measured: true, comparable: false, since: null });
    expect(day(null).measured).toBe(false);
    expect(day("2027-01-02")).toMatchObject({ measured: false, since: "2027-01-02" });
    expect(day("2026-12-10")).toMatchObject({ measured: true, since: "2026-12-10" });
  });
  it("cada balde sabe a sua fonte; vendas e perdidos não dependem de medição", () => {
    expect(PERIOD_BUCKETS.filter((b) => bucketSource(b) === "replies")).toEqual(["no_reply_left", "closed_no_reply", "still_waiting"]);
    expect(PERIOD_BUCKETS.filter((b) => bucketSource(b) === null)).toEqual(["won", "lost"]);
  });
});

describe("groupPeriodRows", () => {
  const rows = [
    periodRow("device", { kind: "device" }),
    periodRow("none", { kind: "none" }),
    periodPerson("Caio", { received: 3, firstReply: times(9, 60_000) }),
    periodPerson("Ana", { received: 9, firstReply: times(2, 10_000) }),
    periodPerson("Wagner", { kind: "removed", received: 50 }),
    periodPerson("Bia", { received: 5, firstReply: times(9, 30_000) }),
    periodRow("shared", { kind: "shared" }),
  ];
  const names = (...args: Parameters<typeof groupPeriodRows>) => groupPeriodRows(...args).people.map((r) => r.name);

  it("ordena as pessoas; sem dono claro fica à parte, em ordem fixa", () => {
    expect(names(rows, { key: "received", dir: "desc" })).toEqual(["Ana", "Bia", "Caio"]);
    expect(names(rows, { key: "name", dir: "desc" })).toEqual(["Caio", "Bia", "Ana"]);
    expect(groupPeriodRows(rows, { key: "received", dir: "desc" }).unowned.map((r) => r.kind)).toEqual(["none", "removed", "shared", "device"]);
  });
  it("quem tem poucos casos vai para o fim nas duas direções", () => {
    expect(names(rows, { key: "firstReply", dir: "asc" })).toEqual(["Bia", "Caio", "Ana"]);
    expect(names(rows, { key: "firstReply", dir: "desc" })).toEqual(["Caio", "Bia", "Ana"]);
  });
});
