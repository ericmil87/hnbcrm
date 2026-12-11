import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { AdminFunnel } from "./AdminFunnel";
import { AdminKpiTile } from "./AdminKpiTile";
import { AdminMultiSeriesChart } from "./AdminMultiSeriesChart";
import { AdminSeriesChart } from "./AdminSeriesChart";

const DAYS = ["2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10"];
const fmt = (n: number) => `${n} un`;
const slot = (container: HTMLElement, day: string) => container.querySelector(`[data-day="${day}"]`) as SVGElement;

describe("AdminSeriesChart", () => {
  const points = DAYS.map((day, i) => ({ day, value: i * 2 }));
  const renderChart = (over: Partial<Parameters<typeof AdminSeriesChart>[0]> = {}) =>
    render(<AdminSeriesChart title="Cadastros" points={points} format={fmt} total="42 un" today="2026-12-10" {...over} />);

  it("shows weekday, date and value of the hovered day", async () => {
    const { container } = renderChart();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await userEvent.hover(slot(container, "2026-12-07"));
    const tip = screen.getByRole("tooltip");
    expect(within(tip).getByText("seg, 07/12")).toBeInTheDocument();
    expect(within(tip).getByText("6 un")).toBeInTheDocument();
    await userEvent.unhover(slot(container, "2026-12-07"));
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("marks today as partial in the tooltip and in the live text", async () => {
    const { container } = renderChart();
    await userEvent.hover(slot(container, "2026-12-10"));
    expect(within(screen.getByRole("tooltip")).getByText(/hoje, parcial/)).toBeInTheDocument();
    expect(screen.getByText(/\(hoje, parcial\)/, { selector: "p span" })).toBeInTheDocument();
  });

  it("shows the value on keyboard focus and moves with the arrows", async () => {
    renderChart();
    const group = screen.getByRole("img");
    await userEvent.tab();
    expect(group).toHaveFocus();
    expect(within(screen.getByRole("tooltip")).getByText("12 un")).toBeInTheDocument(); // last day
    await userEvent.keyboard("{ArrowLeft}");
    expect(within(screen.getByRole("tooltip")).getByText("10 un")).toBeInTheDocument();
    await userEvent.keyboard("{Home}");
    expect(within(screen.getByRole("tooltip")).getByText("0 un")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("tap selects a day and the step buttons keep working (44px targets)", async () => {
    const { container } = renderChart();
    fireEvent.click(slot(container, "2026-12-06"));
    const live = container.querySelector("[aria-live]") as HTMLElement;
    expect(live).toHaveTextContent("dom, 06/12: 4 un");
    await userEvent.click(screen.getByRole("button", { name: "Dia seguinte" }));
    expect(live).toHaveTextContent("seg, 07/12: 6 un");
    expect(screen.getByRole("button", { name: "Dia anterior" }).className).toContain("h-11");
  });

  it("keeps the table with every day", () => {
    renderChart();
    expect(screen.getByRole("table", { hidden: true })).toBeInTheDocument();
  });

  it("shows an empty state when every value is zero", () => {
    renderChart({ points: DAYS.map((day) => ({ day, value: 0 })) });
    expect(screen.getByText("Sem dados no período")).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /Use as setas/ })).not.toBeInTheDocument();
  });

  it("draws a line chart too", () => {
    const { container } = renderChart({ kind: "line" });
    expect(container.querySelector("polyline")).not.toBeNull();
  });
});

describe("AdminMultiSeriesChart", () => {
  const series = [
    { key: "users", label: "Novos usuários", values: [5, 6, 7, 8, 9, 10, 40] },
    { key: "orgs", label: "Empresas ativas", values: [1, 1, 2, 2, 3, 3, 4] },
    { key: "paying", label: "Novos pagantes", values: [0, 0, 0, 1, 0, 0, 1] },
  ];
  const renderChart = (over: Partial<Parameters<typeof AdminMultiSeriesChart>[0]> = {}) =>
    render(<AdminMultiSeriesChart title="Crescimento" days={DAYS} series={series} format={fmt} today="2026-12-10" {...over} />);

  it("lists every visible series in one shared tooltip", async () => {
    const { container } = renderChart();
    await userEvent.hover(slot(container, "2026-12-10"));
    const tip = screen.getByRole("tooltip");
    expect(within(tip).getByText("40 un")).toBeInTheDocument();
    expect(within(tip).getByText("4 un")).toBeInTheDocument();
    expect(within(tip).getByText("Novos pagantes")).toBeInTheDocument();
  });

  it("toggles a series without repainting the others", async () => {
    const { container } = renderChart({ mode: "lines" });
    const colorsBefore = () => Array.from(container.querySelectorAll("svg g[class*='stroke-chart']")).map((g) => g.getAttribute("class"));
    expect(colorsBefore()).toEqual(["stroke-chart-1", "stroke-chart-2", "stroke-chart-3"]);
    const btn = screen.getByRole("button", { name: /Novos usuários/ });
    expect(btn).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(btn);
    expect(btn).toHaveAttribute("aria-pressed", "false");
    expect(colorsBefore()).toEqual(["stroke-chart-2", "stroke-chart-3"]);
    await userEvent.hover(slot(container, "2026-12-10"));
    expect(within(screen.getByRole("tooltip")).queryByText("Novos usuários")).not.toBeInTheDocument();
  });

  it("does not let the last visible series be hidden", async () => {
    renderChart();
    await userEvent.click(screen.getByRole("button", { name: /Novos usuários/ }));
    await userEvent.click(screen.getByRole("button", { name: /Empresas ativas/ }));
    const last = screen.getByRole("button", { name: /Novos pagantes/ });
    await userEvent.click(last);
    expect(last).toHaveAttribute("aria-pressed", "true");
  });

  it("renders one panel per series by default and an overlay in lines mode", () => {
    const a = renderChart();
    expect(a.container.querySelectorAll("svg.touch-manipulation").length).toBe(3);
    a.unmount();
    const b = renderChart({ mode: "lines" });
    expect(b.container.querySelectorAll("svg.touch-manipulation").length).toBe(1);
  });

  it("groups by week on demand (Monday weeks, summed)", async () => {
    const { container } = renderChart();
    await userEvent.click(screen.getByRole("radio", { name: "Semana" }));
    // Fri 04/12 .. Sun 06/12 | Mon 07/12 .. Thu 10/12
    await userEvent.hover(container.querySelector('[data-day="2026-11-30"]') as SVGElement);
    const tip = screen.getByRole("tooltip");
    expect(within(tip).getByText("Semana de 04/12 a 06/12")).toBeInTheDocument();
    expect(within(tip).getByText("18 un")).toBeInTheDocument();
    expect(within(tip).getByText(/3 dias/)).toBeInTheDocument();
  });

  it("keeps the table with every series", () => {
    renderChart();
    const table = screen.getByRole("table", { hidden: true });
    expect(within(table).getAllByRole("columnheader", { hidden: true })).toHaveLength(4);
  });

  it("shows an empty state without data", () => {
    renderChart({ series: series.map((s) => ({ ...s, values: DAYS.map(() => 0) })) });
    expect(screen.getByText("Sem dados no período")).toBeInTheDocument();
  });
});

describe("AdminFunnel", () => {
  it("shows count and both conversions", () => {
    render(<AdminFunnel steps={[{ key: "a", label: "Cadastros", value: 100 }, { key: "b", label: "Empresas criadas", value: 60 }, { key: "c", label: "Pagantes", value: 15 }]} />);
    expect(screen.getByText("Cadastros")).toBeInTheDocument();
    expect(screen.getAllByText("60%").length).toBeGreaterThan(0);
    expect(screen.getByText("25%")).toBeInTheDocument(); // 15 of 60
    expect(screen.getAllByText("15%").length).toBeGreaterThan(0); // 15 of 100
  });

  it("reads fine with zeros: no Infinity, no NaN", () => {
    const { container } = render(<AdminFunnel steps={[{ key: "a", label: "A", value: 0 }, { key: "b", label: "B", value: 0 }, { key: "c", label: "C", value: 3 }]} />);
    expect(container.textContent).not.toMatch(/Infinity|NaN|undefined/);
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("keeps the number of a step larger than the previous and caps the bar", () => {
    const { container } = render(<AdminFunnel steps={[{ key: "a", label: "A", value: 10 }, { key: "b", label: "B", value: 25 }]} />);
    expect(screen.getByText("25")).toBeInTheDocument();
    expect(screen.getAllByText("250%").length).toBeGreaterThan(0);
    const widths = Array.from(container.querySelectorAll<HTMLElement>("[style*='width']")).map((e) => parseFloat(e.style.width));
    expect(Math.max(...widths)).toBeLessThanOrEqual(100);
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(0);
  });

  it("is an empty message without steps", () => {
    render(<AdminFunnel steps={[]} />);
    expect(screen.getByText("Sem dados no período")).toBeInTheDocument();
  });
});

describe("AdminKpiTile", () => {
  it("shows value, delta as icon + text, and hint", () => {
    render(<AdminKpiTile label="Novos usuários" value="120" delta={{ text: "+12% vs. período anterior", tone: "good", direction: "up" }} hint="últimos 30 dias" sparkline={[1, 3, 2, 5]} />);
    expect(screen.getByText("120")).toBeInTheDocument();
    expect(screen.getByText("+12% vs. período anterior")).toBeInTheDocument();
    expect(screen.getByText("Melhora:")).toBeInTheDocument();
    expect(screen.getByText("últimos 30 dias")).toBeInTheDocument();
  });

  it("renders a skeleton while loading", () => {
    render(<AdminKpiTile label="MRR" loading />);
    expect(screen.getByRole("status", { name: /carregando/ })).toBeInTheDocument();
  });

  it("drills down with a link or a button", async () => {
    const onClick = vi.fn();
    render(
      <MemoryRouter>
        <AdminKpiTile label="A" value="1" to="/admin/empresas" />
        <AdminKpiTile label="B" value="2" onClick={onClick} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link")).toHaveAttribute("href", "/admin/empresas");
    await userEvent.click(screen.getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("width measuring", () => {
  afterEach(() => vi.restoreAllMocks());

  it("a chart that mounts empty measures its width once the data arrives (no 320px fallback)", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 360, height: 100, x: 0, y: 0, top: 0, left: 0, right: 360, bottom: 100, toJSON: () => ({}) });
    const zeros = DAYS.map((day) => ({ day, value: 0 }));
    const withData = DAYS.map((day, i) => ({ day, value: i + 1 }));
    const { container, rerender } = render(<AdminSeriesChart title="Cadastros" points={zeros} format={fmt} total="0" today="2026-12-10" />);
    expect(container.querySelector("svg.touch-manipulation")).toBeNull();
    rerender(<AdminSeriesChart title="Cadastros" points={withData} format={fmt} total="28" today="2026-12-10" />);
    expect(container.querySelector("svg.touch-manipulation")?.getAttribute("width")).toBe("360");
  });

  it("same for the multi-series chart", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 411, height: 100, x: 0, y: 0, top: 0, left: 0, right: 411, bottom: 100, toJSON: () => ({}) });
    const zero = [{ key: "a", label: "A", values: DAYS.map(() => 0) }, { key: "b", label: "B", values: DAYS.map(() => 0) }];
    const data = [{ key: "a", label: "A", values: DAYS.map((_, i) => i) }, { key: "b", label: "B", values: DAYS.map(() => 1) }];
    const { container, rerender } = render(<AdminMultiSeriesChart title="T" days={DAYS} series={zero} format={fmt} today="2026-12-10" />);
    rerender(<AdminMultiSeriesChart title="T" days={DAYS} series={data} format={fmt} today="2026-12-10" />);
    expect(container.querySelector("svg.touch-manipulation")?.getAttribute("width")).toBe("411");
  });

  it("figures can shrink inside a grid (min-w-0)", () => {
    const { container } = render(<AdminSeriesChart title="X" points={DAYS.map((day, i) => ({ day, value: i }))} format={fmt} total="1" today="2026-12-10" />);
    expect(container.querySelector("figure")?.className).toContain("min-w-0");
  });
});

describe("AdminMultiSeriesChart: partial weeks and unmeasured days", () => {
  it("draws the incomplete first week of the window as partial and says how many days it has", async () => {
    const days = ["2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15"];
    const s = [{ key: "a", label: "A", values: days.map(() => 3) }, { key: "b", label: "B", values: days.map(() => 1) }];
    const { container } = render(<AdminMultiSeriesChart title="T" days={days} series={s} format={fmt} today="2026-12-15" defaultGranularity="week" />);
    // weeks: 04-06 (3 days, edge), 07-13 (full), 14-15 (today, partial)
    const dashed = container.querySelectorAll("svg.touch-manipulation path[stroke-dasharray]");
    expect(dashed.length).toBe(2 * 2); // 2 panels x (first edge week + today's week)
    await userEvent.hover(container.querySelector('[data-day="2026-11-30"]') as SVGElement);
    expect(within(screen.getByRole("tooltip")).getByText(/3 dias/)).toBeInTheDocument();
  });

  it("an unmeasured day (null) breaks the line instead of drawing zero", () => {
    const s = [{ key: "u", label: "Usuários", values: [3, 4, null, 5, 6, 7, 8] }, { key: "o", label: "Empresas", values: [1, 1, 1, 1, 1, 1, 1] }];
    const { container } = render(<AdminMultiSeriesChart title="Uso" days={DAYS} series={s} format={fmt} today="2026-12-10" mode="lines" weeklyToggle={false} />);
    const first = container.querySelector("svg.touch-manipulation g.stroke-chart-1") as SVGElement;
    expect(first.querySelectorAll("polyline").length).toBeGreaterThanOrEqual(2); // run 1 (0..1) and run 2 (3..6, dashed tail)
  });

  it("the tooltip and the readout say a dash for an unmeasured day", async () => {
    const s = [{ key: "u", label: "Usuários", values: [3, 4, null, 5, 6, 7, 8] }, { key: "o", label: "Empresas", values: [1, 1, 1, 1, 1, 1, 1] }];
    const { container } = render(<AdminMultiSeriesChart title="Uso" days={DAYS} series={s} format={fmt} today="2026-12-10" mode="lines" weeklyToggle={false} />);
    await userEvent.hover(slot(container, "2026-12-06"));
    expect(within(screen.getByRole("tooltip")).getByText("—")).toBeInTheDocument();
  });
});
