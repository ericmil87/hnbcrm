import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it } from "vitest";
import { ChartTable } from "./ChartTable";

it("troca o gráfico pela tabela com o valor de cada dia, e volta", () => {
  render(
    <ChartTable caption="Vendas por dia" header={["Dia", "Vendas"]} rows={[["01/12/2026", "3"], ["02/12/2026", "0"]]}>
      <p>gráfico</p>
    </ChartTable>
  );
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Ver em tabela" }));
  const table = within(screen.getByRole("table", { name: "Vendas por dia" }));
  expect(table.getAllByRole("columnheader").map((c) => c.textContent)).toEqual(["Dia", "Vendas"]);
  expect(table.getByRole("row", { name: "01/12/2026 3" })).toBeInTheDocument();
  expect(screen.queryByText("gráfico")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Ver gráfico" }));
  expect(screen.getByText("gráfico")).toBeInTheDocument();
});
