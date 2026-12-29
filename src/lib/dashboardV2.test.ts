import { describe, expect, it } from "vitest";
import { LEAD_DIM_IMPORT } from "../../convex/lib/metricsCatalog";
import { addLocalDays } from "../../convex/lib/schedTime";
import { LAYOUT_TEMPLATES } from "../../convex/lib/widgetCatalog";
import {
  chartHours,
  cumulative,
  dayPart,
  fourBands,
  layerOf,
  layerRuns,
  needsReportsModule,
  normalDay,
  PERIOD_PARAM,
  periodChoices,
  periodChoiceOf,
  periodRange,
  todayNumbers,
  type MetricRow,
} from "./dashboardV2";
import { presetRange, resolveChoice } from "./reportPeriod";
import { choiceRange } from "./teamPeriodView";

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

  it("os cartões do dia ficam na aba Hoje e o funil aparece sem o módulo Relatórios", () => {
    for (const id of ["agenda_today", "agenda_upcoming", "catalog_sales", "recent_activity", "funnel_now"]) {
      expect(layerOf(id), id).toBe("today");
      expect(needsReportsModule(id), id).toBe(false);
    }
    expect(needsReportsModule("new_leads")).toBe(true);
  });

  it("tarefas: as minhas pedem ação, a equipe é a foto de agora e o período é tendência, livre do módulo Relatórios", () => {
    expect(layerOf("tasks_mine")).toBe("needs");
    expect(layerOf("tasks_team")).toBe("today");
    expect(layerOf("tasks_period")).toBe("trends");
    expect(needsReportsModule("tasks_period")).toBe(false);
    expect(needsReportsModule("daily_movement")).toBe(true);
  });

  it("os trechos juntam vizinhos sem mudar a ordem", () => {
    const list = items("team_response_time", "needs_you", "today_so_far", "my_month");
    const runs = layerRuns(list);
    expect(runs.map((r) => r.period)).toEqual([true, false, true]);
    expect(runs.flatMap((r) => ids(r.items))).toEqual(ids(list));
  });
});

describe("período", () => {
  it("7 e 30 dias, hoje incluído, no fuso da conta", () => {
    const now = Date.parse("2026-02-03T01:00:00Z"); // ainda dia 2 em São Paulo
    expect(periodRange("7", now, TZ)).toEqual({ from: "2026-01-27", to: "2026-02-02" });
    expect(periodRange("30", now, TZ)).toEqual({ from: "2026-01-04", to: "2026-02-02" });
    expect(periodRange("month", now, TZ)).toEqual({ from: "2026-02-01", to: "2026-02-02" });
  });

  it("atalho na ficha só para período que termina hoje; no passado, as datas", () => {
    const today = "2026-12-27";
    for (const preset of ["7", "30", "month"] as const) expect(periodChoiceOf(presetRange(preset, today), today)).toEqual({ preset });
    const past = [
      { from: "2026-11-01", to: "2026-11-30" }, // 30 dias, e o mês inteiro
      { from: "2026-12-14", to: "2026-12-20" }, // 7 dias
      { from: "2026-10-01", to: "2026-10-18" }, // dia 1 ao dia N de outro mês
      { from: "2026-10-01", to: today },
    ];
    for (const range of past) expect(periodChoiceOf(range, today)).toEqual({ preset: "custom", fromDay: range.from, toDay: range.to });
  });

  it("Painel, ficha e Relatórios dão os mesmos dias ao mesmo atalho", () => {
    const now = Date.parse("2026-03-01T15:00:00Z");
    for (const preset of ["7", "30", "month"] as const) {
      const range = periodRange(preset, now, TZ);
      expect(resolveChoice({ preset }, "2026-03-01")).toEqual(range);
      expect(choiceRange({ preset }, "2026-03-01")).toEqual({ fromDay: range.from, toDay: range.to });
    }
  });

  it("a URL usa os valores da ficha", () => {
    expect([null, "7", "mes", "datas", "xx"].map(PERIOD_PARAM.parse)).toEqual(["30", "7", "month", "30", "30"]);
    expect((["7", "30", "month"] as const).map(PERIOD_PARAM.serialize)).toEqual(["7", null, "mes"]);
  });

  it("Hoje: um dia, na URL como em Relatórios; a ficha abre com a data", () => {
    const now = Date.parse("2026-02-03T01:00:00Z");
    const range = periodRange("today", now, TZ);
    expect(range).toEqual({ from: "2026-02-02", to: "2026-02-02" });
    expect(PERIOD_PARAM.parse("hoje")).toBe("today");
    expect(PERIOD_PARAM.serialize("today")).toBe("hoje");
    expect(periodChoiceOf(range, "2026-02-02")).toEqual({ preset: "custom", fromDay: "2026-02-02", toDay: "2026-02-02" });
  });

  it("Hoje e Mês só com o módulo Relatórios, inclusive para a gestão", () => {
    expect(periodChoices(true)).toEqual(["today", "7", "30", "month"]);
    expect(periodChoices(false)).toEqual(["7", "30"]);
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
