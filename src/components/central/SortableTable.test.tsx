import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SortableTable } from "./SortableTable";

const props = {
  rows: [{ name: "Recepção", total: 4 }],
  columns: [
    { key: "name", header: "Departamento", render: (r: { name: string }) => r.name },
    { key: "total", header: "Conversas", align: "right" as const, sortValue: (r: { total: number }) => r.total, render: (r: { total: number }) => r.total },
  ],
  rowKey: (r: { name: string }) => r.name,
  caption: "Por departamento",
};
/** Classes que valem na tela (as `print:` só valem no papel). */
const onScreen = (el: Element | null) => (el?.getAttribute("class") ?? "").split(/\s+/).filter((c) => !c.startsWith("print:"));

describe("SortableTable", () => {
  it("na Central (sem `fit`) mantém a largura mínima e o cabeçalho numa linha", () => {
    const { container } = render(<SortableTable {...props} />);
    expect(onScreen(container.querySelector("table"))).toEqual(["w-full", "min-w-[640px]", "text-sm"]);
    for (const th of container.querySelectorAll("th")) expect(onScreen(th)).toContain("whitespace-nowrap");
    expect(onScreen(container.querySelector("th button"))).not.toContain("text-right");
  });

  it("com `fit` cabe no cartão, sem coluna escondida", () => {
    const { container } = render(<SortableTable {...props} fit />);
    expect(onScreen(container.querySelector("table"))).toEqual(["w-full", "text-sm"]);
    expect(onScreen(container.querySelector("th"))).not.toContain("whitespace-nowrap");
  });
});
