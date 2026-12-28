import { describe, expect, it } from "vitest";
import { LEAD_DIM_IMPORT } from "../../convex/lib/metricsCatalog";
import { addLocalDays } from "../../convex/lib/schedTime";
import { LAYOUT_TEMPLATES, WIDGET_CATALOG } from "../../convex/lib/widgetCatalog";
import {
  chartHours,
  cumulative,
  dayPart,
  fourBands,
  layerOf,
  layerRuns,
  measurementOf,
  normalDay,
  percentOf,
  PERIOD_PARAM,
  periodChoices,
  periodDays,
  periodChoiceOf,
  periodRange,
  shownItems,
  todayNumbers,
  type MetricRow,
} from "./dashboardV2";

const ids = (list: { widgetId: string }[]) => list.map((i) => i.widgetId);
const items = (...list: string[]) => list.map((widgetId) => ({ widgetId }));
const TZ = "America/Sao_Paulo"; // UTC-3

describe("camadas", () => {
  it("todo cartão dos modelos do Painel tem camada, e as três existem para a gestão", () => {
    for (const roles of Object.values(LAYOUT_TEMPLATES)) {
      expect(new Set(roles.gestor.painel.map((i) => layerOf(i.widgetId)))).toEqual(new Set(["needs", "today", "trends"]));
    }
    expect(layerOf("team_received_closed")).toBe("trends");
  });

  it("os trechos juntam vizinhos sem mudar a ordem", () => {
    const list = items("team_response_time", "needs_you", "today_so_far", "my_month");
    const runs = layerRuns(list);
    expect(runs.map((r) => r.period)).toEqual([true, false, true]);
    expect(runs.flatMap((r) => ids(r.items))).toEqual(ids(list));
  });

  it("tira oculto, desconhecido, de equipe para quem não vê a equipe, e de equipe na conta de uma pessoa", () => {
    const team = Object.keys(WIDGET_CATALOG).filter((id) => WIDGET_CATALOG[id as keyof typeof WIDGET_CATALOG].audience === "team");
    expect(team).toContain("needs_you");
    const list = [...items("needs_you", "team_response_time", "nao_existe"), { widgetId: "today_so_far", hidden: true }];
    expect(ids(shownItems(list, { canSeeTeam: true, people: 5 }))).toEqual(["needs_you", "team_response_time"]);
    expect(ids(shownItems(list, { canSeeTeam: true, people: 1 }))).toEqual(["needs_you"]);
    expect(ids(shownItems(list, { canSeeTeam: true, people: null }))).toEqual(["needs_you"]);
    expect(shownItems(list, { canSeeTeam: false, people: 5 })).toEqual([]);
  });
});

describe("período e medição", () => {
  it("7 e 30 dias, hoje incluído, no fuso da conta", () => {
    const now = Date.parse("2026-02-03T01:00:00Z"); // ainda dia 2 em São Paulo
    expect(periodRange("7", now, TZ)).toEqual({ from: "2026-01-27", to: "2026-02-02" });
    expect(periodRange("30", now, TZ)).toEqual({ from: "2026-01-04", to: "2026-02-02" });
    expect(periodChoiceOf(periodRange("30", now, TZ))).toEqual({ preset: "30" });
    expect(periodChoiceOf({ from: "2026-01-01", to: "2026-02-02" })).toEqual({ preset: "custom", fromDay: "2026-01-01", toDay: "2026-02-02" });
    const month = periodRange("month", now, TZ);
    expect(month).toEqual({ from: "2026-02-01", to: "2026-02-02" });
    expect([periodChoiceOf(month), periodDays(month)]).toEqual([{ preset: "month" }, 2]);
  });

  it("a URL usa os valores da ficha", () => {
    expect([null, "7", "mes", "datas", "xx"].map(PERIOD_PARAM.parse)).toEqual(["30", "7", "month", "30", "30"]);
    expect((["7", "30", "month"] as const).map(PERIOD_PARAM.serialize)).toEqual(["7", null, "mes"]);
  });

  it("Mês pede a visão da equipe ou o módulo Relatórios", () => {
    expect(periodChoices({ canSeeTeam: true, reportsOn: false })).toContain("month");
    expect(periodChoices({ canSeeTeam: false, reportsOn: true })).toContain("month");
    expect(periodChoices({ canSeeTeam: false, reportsOn: false })).toEqual(["7", "30"]);
  });

  it("nunca medido, medido no meio e medido desde antes", () => {
    expect(measurementOf(null, "2026-01-01")).toEqual({ kind: "never" });
    expect(measurementOf("2026-01-02", "2026-01-01")).toEqual({ kind: "since", day: "2026-01-02" });
    expect(measurementOf("2026-01-01", "2026-01-01")).toEqual({ kind: "full" });
  });

  it("porcentagem só com base de 20", () => {
    expect(percentOf(4, 19)).toBeNull();
    expect(percentOf(4, 20)).toBe(20);
  });

  it("as 7 faixas viram 4 sem perder ninguém", () => {
    expect(fourBands([1, 2, 3, 4, 5, 6, 7])).toEqual([3, 3, 4, 18]);
    expect(fourBands([])).toEqual([0, 0, 0, 0]);
  });
});

describe("hoje e o dia normal", () => {
  const TODAY = "2026-02-03";
  /** `n` conversas às 9h locais (12h UTC). */
  const at9 = (day: string, n: number, metric = "conv_active", dim = ""): MetricRow => ({
    day,
    metric,
    dim,
    hours: Array.from({ length: 24 }, (_, h) => (h === 12 ? n : 0)),
  });
  const week = (i: number) => addLocalDays(TODAY, -7 * i);
  const at = { today: TODAY, hour: 10, minute: 0, timeZone: TZ };

  it("soma o dia local e deixa importados de fora", () => {
    const numbers = todayNumbers([at9(TODAY, 5), at9(TODAY, 3, "leads_created"), at9(TODAY, 90, "leads_created", LEAD_DIM_IMPORT), at9(TODAY, 1, "leads_won")], TODAY, TZ);
    expect(numbers).toMatchObject({ conversations: 5, leads: 3, closed: 1, aiConversations: 0 });
    expect(numbers.hours[9]).toBe(5);
  });

  it("mediana, menor e maior dos mesmos dias da semana", () => {
    const normal = normalDay([at9(week(4), 2), at9(week(3), 4), at9(week(2), 6), at9(week(1), 20)], at);
    expect(normal).toMatchObject({ days: 4, expected: 5 });
    expect(normal?.low[23]).toBe(2);
    expect(normal?.high[23]).toBe(20);
  });

  it("a hora em curso entra só na proporção dos minutos", () => {
    expect(normalDay([at9(week(4), 8), at9(week(3), 8)], { ...at, hour: 9, minute: 30 })?.expected).toBe(
      normalDay([at9(week(4), 4), at9(week(3), 4)], at)?.expected,
    );
  });

  it("sem dois dias medidos não compara", () => {
    expect(normalDay([], at)).toBeNull();
    // O primeiro dia medido pode ter começado no meio: sobra só um.
    expect(normalDay([at9(week(2), 6), at9(week(1), 6)], at)).toBeNull();
  });

  it("gráfico: do começo do movimento até agora", () => {
    const hours = todayNumbers([at9(TODAY, 5)], TODAY, TZ).hours;
    expect(chartHours(hours, null, 15)).toEqual({ from: 9, to: 15 });
    expect(chartHours(new Array<number>(24).fill(0), null, 0)).toEqual({ from: 0, to: 1 });
    expect(cumulative([1, 2, 3])).toEqual([1, 3, 6]);
  });

  it("saudação", () => {
    expect([4, 5, 12, 18].map(dayPart)).toEqual(["night", "morning", "afternoon", "night"]);
  });
});
