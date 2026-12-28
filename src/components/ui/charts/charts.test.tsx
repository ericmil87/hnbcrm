import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  BarList,
  ColumnBars,
  DayProgressChart,
  Sparkline,
  StackedBar,
  StageBar,
  StatNumber,
  TimeBandHistogram,
  TimeSeriesChart,
  WaitRuler,
} from ".";

const count = (n: number) => String(n);
const parts = (root: HTMLElement, part: string) => root.querySelectorAll(`[data-part="${part}"]`);

describe("BarList", () => {
  it("renderiza com rótulo acessível, um item e vazio", () => {
    const { rerender } = render(<BarList items={[{ key: "a", label: "Casa", value: 3 }]} formatValue={count} ariaLabel="Por tipo" />);
    expect(screen.getByRole("list", { name: "Por tipo" })).toHaveTextContent("Casa3");
    rerender(<BarList items={[]} formatValue={count} ariaLabel="Por tipo" />);
    expect(screen.getByText("Sem dados no período.")).toBeInTheDocument();
  });
});

describe("ColumnBars", () => {
  it("renderiza, resume em texto, aceita um ponto e vazio", () => {
    const { container, rerender } = render(
      <ColumnBars items={[{ key: "a", label: "14/dez", value: 7 }]} formatValue={count} ariaLabel="Por semana" />
    );
    expect(screen.getByRole("img", { name: "Por semana" })).toBeInTheDocument();
    expect(screen.getByRole("listitem")).toHaveTextContent("14/dez: 7");
    expect(parts(container, "column")).toHaveLength(1);
    rerender(<ColumnBars items={[]} formatValue={count} ariaLabel="Por semana" />);
    expect(screen.getByText("Sem dados no período.")).toBeInTheDocument();
  });
});

describe("StackedBar", () => {
  it("mostra partes com nome e número; parte zero não vira segmento", () => {
    const { container, rerender } = render(
      <StackedBar
        ariaLabel="5 de 5 viraram venda"
        segments={[
          { key: "won", label: "Viraram venda", value: 5, tone: "primary" },
          { key: "lost", label: "Perdidos", value: 0, tone: "muted" },
        ]}
      />
    );
    expect(screen.getByRole("img", { name: "5 de 5 viraram venda" })).toBeInTheDocument();
    expect(parts(container, "segment")).toHaveLength(1);
    expect(screen.getByText("Perdidos")).toBeInTheDocument();
    rerender(<StackedBar ariaLabel="x" segments={[]} />);
    expect(screen.getByText("Sem dados no período.")).toBeInTheDocument();
  });
});

describe("Sparkline", () => {
  it("renderiza, aceita um ponto e não desenha nada vazio", () => {
    const { container, rerender } = render(<Sparkline values={[1, 3, 2]} ariaLabel="Tendência" />);
    expect(screen.getByRole("img", { name: "Tendência" })).toBeInTheDocument();
    rerender(<Sparkline values={[4]} ariaLabel="Tendência" />);
    expect(container.querySelector("path")?.getAttribute("d")).toMatch(/h\.01$/);
    rerender(<Sparkline values={[]} ariaLabel="Tendência" />);
    expect(container.querySelector("svg")).toBeNull();
  });
});

describe("StageBar", () => {
  it("escreve os valores no rótulo, com um ponto e vazio", () => {
    const { container, rerender } = render(
      <StageBar label="Por etapa" stages={[{ key: "a", label: "Proposta", value: 2, color: "currentColor" }]} />
    );
    expect(screen.getByRole("img", { name: "Por etapa. Proposta: 2" })).toBeInTheDocument();
    expect(parts(container, "stage")).toHaveLength(1);
    rerender(<StageBar label="Por etapa" stages={[]} />);
    expect(screen.getByRole("img", { name: "Por etapa. nenhum" })).toBeInTheDocument();
  });
});

describe("WaitRuler", () => {
  it("lista os tempos no rótulo e escreve a maior espera", () => {
    const { container, rerender } = render(<WaitRuler waitsMs={[5 * 60_000, 190 * 60_000]} showLongest showScale />);
    expect(screen.getByRole("img", { name: "2 esperando: 3 h 10 min, 5 min" })).toBeInTheDocument();
    expect(screen.getByText("há 3 h 10 min")).toBeInTheDocument();
    expect(parts(container, "dot")).toHaveLength(2);
    rerender(<WaitRuler waitsMs={[60_000]} />);
    expect(parts(container, "dot")).toHaveLength(1);
    rerender(<WaitRuler waitsMs={[]} showLongest />);
    expect(screen.getByRole("img", { name: "Ninguém esperando" })).toBeInTheDocument();
    expect(parts(container, "dot")).toHaveLength(0);
  });
});

describe("TimeBandHistogram", () => {
  const bands = [1, 1, 8, 0, 0, 0, 0].map((value, i) => ({ key: `b${i}`, label: `faixa ${i}`, value }));

  it("marca a mediana na faixa certa", () => {
    render(<TimeBandHistogram bands={bands} ariaLabel="Tempo de resposta" />);
    expect(screen.getByRole("list", { name: "Tempo de resposta" })).toBeInTheDocument();
    expect(screen.getAllByRole("listitem")).toHaveLength(7);
    expect(screen.getByText("mediana").closest("li")).toHaveTextContent("faixa 2");
  });

  it("um caso e vazio", () => {
    const { rerender } = render(<TimeBandHistogram bands={[{ key: "a", label: "até 1 min", value: 1 }]} ariaLabel="x" />);
    expect(screen.getByText("mediana")).toBeInTheDocument();
    rerender(<TimeBandHistogram bands={[]} ariaLabel="x" />);
    expect(screen.getByText("Sem dados no período.")).toBeInTheDocument();
  });
});

describe("StatNumber", () => {
  it("pinta a variação conforme o sentido bom e sempre escreve o texto", () => {
    const { rerender } = render(<StatNumber value="11" delta={{ direction: "up", text: "2 a mais" }} goodDirection="down" />);
    expect(screen.getByText("2 a mais")).toHaveClass("text-semantic-error");
    expect(screen.getByText("subiu")).toHaveClass("sr-only");
    rerender(<StatNumber value="—" />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });
});

describe("TimeSeriesChart", () => {
  // jsdom não mede layout: força uma largura para o SVG ser desenhado.
  const withWidth = (run: () => void) => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 340 });
    try {
      run();
    } finally {
      // Volta a valer o `clientWidth` herdado de `Element`.
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
  };
  const series = [{ key: "leads", label: "Leads", color: "currentColor" }];

  it("desenha comparação e área quando pedidas, um ponto e vazio", () => {
    withWidth(() => {
      const data = [
        { date: "2026-12-01", leads: 2, before: 9 },
        { date: "2026-12-02", leads: 4, before: 1 },
      ];
      const first = render(
        <TimeSeriesChart data={data} series={series} formatValue={count} ariaLabel="Leads por dia" area previous={{ key: "before", label: "Anterior" }} />
      );
      expect(screen.getByRole("img", { name: "Leads por dia" })).toBeInTheDocument();
      expect(parts(first.container, "area")).toHaveLength(1);
      expect(parts(first.container, "previous")).toHaveLength(1);
      expect(screen.getByRole("list")).toHaveTextContent("LeadsAnterior");
      first.unmount();

      const plain = render(<TimeSeriesChart data={data.slice(0, 1)} series={series} formatValue={count} ariaLabel="Um dia" />);
      expect(plain.container.querySelectorAll("circle")).toHaveLength(0);
      plain.unmount();

      const one = render(
        <TimeSeriesChart data={data.slice(0, 1)} series={series} formatValue={count} ariaLabel="Um dia" showSinglePoint />
      );
      expect(one.container.querySelectorAll("circle")).toHaveLength(1);
      expect(parts(one.container, "previous")).toHaveLength(0);
      one.unmount();

      render(<TimeSeriesChart data={[]} series={series} formatValue={count} ariaLabel="Vazio" />);
      expect(screen.getByRole("img", { name: "Vazio" })).toBeInTheDocument();
    });
  });

  // A Central usa este gráfico sem as opções da tela nova: na tela, nada pode mudar para ela.
  it("sem as opções novas, coluna e rótulo da data ficam onde sempre ficaram", () => {
    withWidth(() => {
      const data = [
        { date: "2026-12-26", leads: 2 },
        { date: "2026-12-27", leads: 4 },
      ];
      const many = Array.from({ length: 30 }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, leads: 1 }));
      const last = (root: HTMLElement) => Number([...root.querySelectorAll('text[text-anchor="middle"]')].at(-1)?.getAttribute("x"));
      const old = render(<TimeSeriesChart data={data} kind="column" series={series} formatValue={count} ariaLabel="Antes" />);
      const step = (340 - 28 - 8) / 2;
      expect(Number(old.container.querySelector("rect")?.getAttribute("width"))).toBeCloseTo(step * 0.72);
      expect(Number(old.container.querySelector("rect")?.getAttribute("x"))).toBeCloseTo(28 + step * 0.14);
      old.unmount();

      const wide = render(<TimeSeriesChart data={many} kind="column" series={series} formatValue={count} ariaLabel="Antes" />);
      expect(last(wide.container)).toBeCloseTo(34 + (298 / 30) * 29.5);
      wide.unmount();

      const fresh = render(
        <TimeSeriesChart data={many} kind="column" series={series} formatValue={count} ariaLabel="Nova" keepLabelsInside maxBarWidth={4} />
      );
      expect(last(fresh.container)).toBe(340 - 17);
      expect(fresh.container.querySelector("rect")).toHaveAttribute("width", "4");
    });
  });
});

describe("DayProgressChart", () => {
  it("nomeia a faixa do dia normal em texto; sem ela, nenhuma legenda", () => {
    const today = Array.from({ length: 24 }, (_, h) => h);
    const props = { today, from: 7, to: 18, nowHour: 11, nowMinute: 30, ariaLabel: "34 conversas até 11h." };
    const { rerender } = render(<DayProgressChart {...props} band={{ low: today, high: today, label: "Dia normal" }} />);
    expect(screen.getByRole("list")).toHaveTextContent("Dia normal");
    rerender(<DayProgressChart {...props} />);
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});
