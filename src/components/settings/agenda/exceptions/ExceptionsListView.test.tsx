import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { closureRows, groupClosureRows } from "@/lib/agendaClosures";
import { ExceptionsListView } from "./ExceptionsListView";

const TODAY = "2026-12-07";
const rows = closureRows(
  [
    { _id: "a", localDate: "2026-12-07", mode: "closed", resourceId: "r1", reasonCode: "no_staff", reason: "Terapeuta fora", source: "manual" },
    { _id: "b", localDate: "2026-12-12", mode: "custom", resourceId: "p1", intervals: [{ startMin: 540, endMin: 720 }], source: "manual" },
    { _id: "c", localDate: "2026-12-12", mode: "closed", source: "manual", reasonCode: "holiday" },
    { _id: "d", localDate: "2026-12-12", mode: "block", resourceKind: "room", intervals: [{ startMin: 720, endMin: 780 }], source: "system" },
    { _id: "e", localDate: "2026-12-20", mode: "extra", resourceId: "p1", intervals: [{ startMin: 480, endMin: 600 }, { startMin: 840, endMin: 960 }] },
  ] as never,
  [{ _id: "r1", name: "Sala 1" }, { _id: "p1", name: "Dra. Ana" }]
);
const groups = groupClosureRows(rows, TODAY);

function setup(access = { canEdit: true, canManage: true }, over: Partial<Parameters<typeof ExceptionsListView>[0]> = {}) {
  const onRemove = vi.fn();
  render(<ExceptionsListView groups={groups} access={access} onRemove={onRemove} {...over} />);
  return { onRemove };
}

describe("ExceptionsListView", () => {
  it("agrupa por data, com hoje marcado, e descreve tipo, recurso, horários e motivo", () => {
    setup();
    expect(screen.getByRole("heading", { name: "seg, 07/12 (hoje)" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "sáb, 12/12" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "dom, 20/12" })).toBeInTheDocument();
    expect(screen.getByText("Sem equipe: Terapeuta fora")).toBeInTheDocument();
    expect(screen.getByText("09:00–12:00")).toBeInTheDocument();
    expect(screen.getByText("08:00–10:00 e 14:00–16:00")).toBeInTheDocument();
    expect(screen.getByText("Todas as salas")).toBeInTheDocument();
    expect(screen.getByText("Toda a agenda")).toBeInTheDocument();
    expect(screen.getByText("Dia extra")).toBeInTheDocument();
    expect(screen.getByText("Horário especial")).toBeInTheDocument();
    expect(screen.getByText("Automático")).toBeInTheDocument();
  });

  it("sem motivo entregue (acesso restrito ou nada gravado) a linha só não mostra o motivo", () => {
    setup();
    expect(screen.queryByText(/undefined/)).toBeNull();
    expect(screen.getByText("Toda a agenda").parentElement).toHaveTextContent("Feriado");
  });

  it("edit remove só linha de recurso; manage remove também org e tipo; sistema nunca", () => {
    const { onRemove } = setup({ canEdit: true, canManage: false });
    expect(screen.getAllByRole("button", { name: /^Remover/ })).toHaveLength(3); // a, b, e (de recurso)
    fireEvent.click(screen.getByRole("button", { name: "Remover fechado de seg, 07/12 (Sala 1)" }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: "a", kind: "closed" }));
  });
  it("manage vê Remover na linha da agenda inteira", () => {
    setup();
    expect(screen.getAllByRole("button", { name: /^Remover/ })).toHaveLength(4); // a, b, c, e; a "d" é do sistema
  });
  it("sem permissão de editar não há Remover", () => {
    setup({ canEdit: false, canManage: false });
    expect(screen.queryByRole("button", { name: /^Remover/ })).toBeNull();
  });
  it("vazio", () => {
    render(<ExceptionsListView groups={[]} access={{ canEdit: true, canManage: true }} onRemove={() => {}} />);
    expect(screen.getByText("Nenhuma exceção programada")).toBeInTheDocument();
  });
  it("leitura cortada avisa", () => {
    setup(undefined, { capped: true, cappedCount: 200 });
    expect(screen.getByText("Mostrando as primeiras 200 exceções.")).toBeInTheDocument();
  });
});
