import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { EMPTY_TASK_FILTERS, TaskFiltersBar, type TaskFilters } from "./TaskFiltersBar";
import type { Id } from "../../../convex/_generated/dataModel";

const teamMembers = [
  { _id: "m1" as Id<"teamMembers">, name: "Ana" },
  { _id: "m2" as Id<"teamMembers">, name: "Bia", removed: true },
  { _id: "m3" as Id<"teamMembers">, name: "Caio", removed: true },
];

function renderBar(filters: TaskFilters, assigneeIdsInUse: string[]) {
  render(
    <TaskFiltersBar
      filters={filters}
      onChange={vi.fn()}
      teamMembers={teamMembers}
      assigneeIdsInUse={assigneeIdsInUse}
      labels={[]}
      projects={[]}
      showProjectFilter={false}
    />
  );
  const select = screen.getByLabelText("Responsável") as HTMLSelectElement;
  return Array.from(select.options).map((o) => o.textContent);
}

describe("TaskFiltersBar filtro por responsável", () => {
  it("marca removido com tarefa como (removido) e esconde o removido sem tarefa", () => {
    // Filtro ativo deixa a barra aberta.
    expect(renderBar({ ...EMPTY_TASK_FILTERS, priority: "high" }, ["m3"])).toEqual([
      "Todos",
      "Ana",
      "Caio (removido)",
    ]);
  });

  it("mantém o removido que é o filtro atual", () => {
    expect(renderBar({ ...EMPTY_TASK_FILTERS, assigneeId: "m2" }, [])).toEqual([
      "Todos",
      "Ana",
      "Bia (removido)",
    ]);
  });
});
