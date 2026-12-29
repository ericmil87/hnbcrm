import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TeamPeriodResult } from "@/lib/teamPeriodView";
import { renderWithRouter } from "@/test/render";
import { MEASURED, NO_PERIOD_CUT, NOW, periodPerson, periodRow, teamPeriodResult, times } from "@/test/teamFixture";
import { resolveLabels } from "../../../convex/lib/orgLabels";
import { TeamPeriodView, type TeamPeriodViewProps } from "./TeamPeriodView";

const labels = resolveLabels({});
const MIN = 60_000;
const ana = periodPerson("Ana Lima", { received: 24, firstReply: times(9, 19 * MIN), messages: { app: 300, device: 40 }, won: 3, lost: 7, wonValue: [{ currency: "BRL", total: 18_400 }], cohort: { total: 24, won: 6, lost: 5, open: 13 } });
const bia = periodPerson("Bia Souza", { received: 6, firstReply: times(2, 4 * MIN), won: 4, wonListed: 3, cohort: { total: 6, won: 4, lost: 0, open: 2 } });
const caio = periodPerson("Caio Reis");
const totals = periodRow("none", { received: 30, won: 7, lost: 7, wonValue: ana.wonValue, cohort: { total: 30, won: 10, lost: 5, open: 15 } });

function show(result: TeamPeriodResult | undefined, over: Partial<TeamPeriodViewProps> = {}) {
  const spies = { onRefresh: vi.fn(), onRetry: vi.fn() };
  return {
    ...renderWithRouter(
      <TeamPeriodView choice={{ preset: "month" }} labels={labels} result={result} status="ready" isRefreshing={false} layout="table" {...spies} {...over} />
    ),
    ...spies,
  };
}
const team = () => teamPeriodResult([bia, caio, ana], { totals });
const row = (name: RegExp) => within(screen.getByRole("row", { name }));
const list = (key: string, bucket: string) => `/app/equipe/${key}/lista?balde=${bucket}&de=2026-12-01&ate=2026-12-30&origem=equipe&em=${NOW}`;
const people = () => screen.getAllByRole("rowheader").map((h) => h.textContent).filter((n) => /Lima|Souza|Reis/.test(n ?? ""));

describe("Equipe no período", () => {
  it("uma linha por pessoa; o nome abre a ficha no mesmo período e os números, a lista com origem na equipe", () => {
    show(team());
    const cells = row(/Ana Lima/);
    expect(cells.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      `/app/equipe/${ana.key}?periodo=mes&em=${NOW}`,
      list(ana.key, "received"),
      list(ana.key, "won"),
      list(ana.key, "lost"),
      list(ana.key, "cohort_won"),
    ]);
    expect(cells.getByText("19 min")).toBeInTheDocument();
    expect(screen.queryByText(/Mensagens/)).not.toBeInTheDocument();
    expect(cells.queryByText("340")).not.toBeInTheDocument();
    expect(cells.getByText("25%")).toBeInTheDocument();
    expect(cells.getByText("6 de 24")).toBeInTheDocument();
  });

  it("base pequena vira fração, tempo com poucos casos não aparece, número diferente da lista não é link", () => {
    show(team());
    const cells = row(/Bia Souza/);
    expect(cells.getByText("4 de 6")).toBeInTheDocument();
    expect(cells.getByText("poucos casos")).toBeInTheDocument();
    expect(cells.queryByRole("link", { name: /Vendas/ })).not.toBeInTheDocument();
  });

  it("começa em ordem alfabética, sem ranking; ordena pela coluna tocada e inverte no segundo toque", () => {
    show(team());
    expect(screen.getByRole("columnheader", { name: "Responsável" })).toHaveAttribute("aria-sort", "ascending");
    expect(people()).toEqual(["Ana Lima", "Bia Souza", "Caio Reis"].map((n) => expect.stringContaining(n)));
    const won = screen.getByRole("button", { name: "Vendas" });
    fireEvent.click(won);
    expect(people()[0]).toContain("Bia Souza");
    expect(screen.getByRole("columnheader", { name: "Vendas" })).toHaveAttribute("aria-sort", "descending");
    fireEvent.click(won);
    expect(people()[0]).toContain("Caio Reis");
  });

  it("sem dono claro à parte: removidos com ficha, chaves sem pessoa sem link no nome", () => {
    const wagner = periodPerson("Wagner Pires", { kind: "removed", received: 2 });
    show(teamPeriodResult([ana, periodRow("device", { kind: "device", messages: { app: 0, device: 8 } }), wagner, periodRow("shared", { kind: "shared" }), periodRow("none", { kind: "none" })]));
    const group = within(screen.getByText("Sem dono claro").closest("tbody")!);
    expect(group.getAllByRole("rowheader").map((h) => h.textContent)).toEqual([
      expect.stringContaining("Ninguém assumiu"),
      expect.stringContaining("Wagner Pires"),
      expect.stringContaining("Número compartilhado"),
      expect.stringContaining("Pelo aparelho"),
    ]);
    expect(group.getByRole("link", { name: /Wagner Pires.*Saiu/ })).toBeInTheDocument();
    expect(group.queryByRole("link", { name: /Pelo aparelho/ })).not.toBeInTheDocument();
  });

  it("total abre a lista da conta toda; mediana só quando há", () => {
    const { unmount } = show(team());
    expect(row(/Total da conta/).getByRole("link", { name: /Recebidos: 30/ })).toHaveAttribute("href", list("all", "received"));
    expect(screen.queryByText("Mediana da equipe")).not.toBeInTheDocument();
    unmount();
    show(teamPeriodResult([ana, bia, caio], { median: { received: 6, messages: 0, won: 3, firstReplyMs: null, replyBucket: null } }));
    expect(row(/Mediana da equipe/).getByText("poucos casos")).toBeInTheDocument();
  });

  it("coorte cortada: a coluna de conversão sai e o aviso entra", () => {
    show(teamPeriodResult([ana], { truncated: { ...NO_PERIOD_CUT, cohort: true } }));
    expect(screen.queryByText("Conversão")).not.toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent("não mostramos quantos fecharam");
  });

  it("moedas ficam separadas e, com mais de uma, o valor não se ordena", () => {
    const mixed = [{ currency: "BRL", total: 5000 }, { currency: "USD", total: 9000 }];
    show(teamPeriodResult([{ ...ana, wonValue: mixed }], { totals: { ...totals, wonValue: mixed } }));
    expect(row(/Ana Lima/).getByText(/R\$\s5 mil/)).toBeInTheDocument();
    expect(row(/Ana Lima/).getByText(/US\$\s9 mil/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Valor fechado" })).not.toBeInTheDocument();
  });

  it("fonte sem coleta diz não medido; medição recente diz desde quando; refeito diz aproximado", () => {
    show(teamPeriodResult([ana], { approx: { assignments: false, metrics: true } }, { measuredSince: { ...MEASURED, assignments: null, metrics: "2026-12-10" } }));
    expect(row(/Ana Lima/).getAllByText("Não medido")).toHaveLength(2);
    expect(screen.getByText("Medido desde 10/12/2026")).toBeInTheDocument();
    expect(screen.getByText("aproximado")).toBeInTheDocument();
  });

  it("período só com histórico refeito: recebidos aparecem, o tempo de resposta diz não medido", () => {
    const measuredSince = { ...MEASURED, assignmentsLive: "2027-01-02" };
    show(teamPeriodResult([{ ...ana, firstReply: times(0, 0) }], {}, { measuredSince }));
    expect(row(/Ana Lima/).getByText("24")).toBeInTheDocument();
    expect(row(/Ana Lima/).getAllByText("Não medido")).toHaveLength(1);
    expect(screen.getByText("Respostas medidas desde 02/01/2027")).toBeInTheDocument();
  });

  it("no celular cada pessoa é um cartão com 3 números, e a linha inteira abre a ficha", () => {
    show(team(), { layout: "list" });
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const card = screen.getByRole("link", { name: /Ana Lima/ });
    expect(card).toHaveAttribute("href", `/app/equipe/${ana.key}?periodo=mes&em=${NOW}`);
    for (const text of ["Recebidos", "1ª mensagem em", "Vendas", "24", "19 min", "3"]) expect(within(card).getByText(text)).toBeInTheDocument();
    expect(within(card).queryByText("Conversão")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Total da conta" })).toBeInTheDocument();
  });

  it("no celular o número que ordena entra no cartão e um botão inverte a direção", () => {
    show(team(), { layout: "list" });
    const names = () => screen.getAllByRole("link", { name: /Lima|Souza|Reis/ }).map((a) => a.textContent ?? "");
    expect(names()[0]).toContain("Ana Lima");
    fireEvent.click(screen.getByRole("button", { name: "Ordem crescente. Inverter a ordem" }));
    expect(names()[0]).toContain("Caio Reis");
    fireEvent.change(screen.getByRole("combobox", { name: "Ordenar por" }), { target: { value: "lost" } });
    expect(names()[0]).toContain("Ana Lima");
    expect(within(screen.getByRole("link", { name: /Ana Lima/ })).getByText("Perdidos")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ordem decrescente. Inverter a ordem" }));
    expect(names()[2]).toContain("Ana Lima");
  });
});
