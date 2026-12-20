import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { StageColumn } from "./StageColumn";

function setup(countCapped: boolean, count = 2) {
  const leads = Array.from({ length: count }, (_, i) => ({
    _id: `l${i}`,
    title: `Lead ${i}`,
    value: 100,
    priority: "medium",
    temperature: "cold",
    stageId: "s1",
    lastActivityAt: 0,
  }));
  render(
    <DndContext>
      <StageColumn
        stage={{ _id: "s1", name: "Novo", color: "#000" } as never}
        leads={leads as never}
        totalValue={200}
        isDragActive={false}
        onLeadClick={vi.fn()}
        onQuickAdd={vi.fn()}
        onStageMenu={vi.fn()}
        justDraggedRef={{ current: false }}
        countCapped={countCapped}
      />
    </DndContext>
  );
}

describe("StageColumn contagem", () => {
  it("etapa cortada pelo servidor mostra N+", () => {
    setup(true);
    expect(screen.getByText(/2\+ leads/)).toBeInTheDocument();
  });

  it("etapa completa mostra o número exato", () => {
    setup(false);
    expect(screen.getByText(/^2 leads/)).toBeInTheDocument();
    expect(screen.queryByText(/2\+/)).not.toBeInTheDocument();
  });
});
