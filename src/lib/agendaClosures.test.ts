import { describe, expect, it } from "vitest";
import { canRemoveRow, closureRows, groupClosureRows, sourceLabel, stillCoveredNote } from "./agendaClosures";

describe("closureRows", () => {
  it("ordena por data e descreve escopo, modo, horários e motivo", () => {
    const rows = closureRows(
      [
        { _id: "b", localDate: "2026-12-25", mode: "closed", reasonCode: "holiday", reason: "Natal" },
        { _id: "a", localDate: "2026-11-30", mode: "custom", resourceId: "r1", intervals: [{ startMin: 540, endMin: 720 }] },
        { _id: "c", localDate: "2026-12-01", mode: "block", resourceKind: "room", intervals: [{ startMin: 600, endMin: 660 }] },
      ] as never,
      [{ _id: "r1", name: "Sala 1" }]
    );
    expect(rows.map((r) => r.id)).toEqual(["a", "c", "b"]);
    expect(rows[0]).toMatchObject({ scope: "Sala 1", mode: "Horário especial", intervals: "09:00–12:00" });
    expect(rows[1].scope).toBe("Todas as salas");
    expect(rows[2]).toMatchObject({ scope: "Toda a agenda", mode: "Fechado", reason: "Feriado: Natal" });
  });
});

describe("groupClosureRows e remoção", () => {
  const rows = closureRows(
    [
      { _id: "a", localDate: "2026-12-07", mode: "closed", resourceId: "r1", source: "manual" },
      { _id: "b", localDate: "2026-12-07", mode: "closed", source: "manual" },
      { _id: "c", localDate: "2026-12-12", mode: "custom", resourceId: "r1", intervals: [{ startMin: 540, endMin: 720 }], source: "manual" },
      { _id: "d", localDate: "2026-12-12", mode: "extra", resourceKind: "room", intervals: [{ startMin: 600, endMin: 660 }], source: "system" },
    ] as never,
    [{ _id: "r1", name: "Sala 1" }]
  );
  const byId = (id: string) => rows.find((r) => r.id === id)!;
  it("agrupa por data e marca hoje", () => {
    const groups = groupClosureRows(rows, "2026-12-07");
    expect(groups.map((g) => [g.localDate, g.rows.length, g.isToday])).toEqual([["2026-12-07", 2, true], ["2026-12-12", 2, false]]);
    expect(groups[0].dateLabel).toBe("seg, 07/12 (hoje)");
    expect(groups[1].dateLabel).toBe("sáb, 12/12");
  });
  it("cada linha sabe o escopo e o tipo para remover", () => {
    expect(byId("a")).toMatchObject({ scopeType: "resource", resourceId: "r1", kind: "closed" });
    expect(byId("b")).toMatchObject({ scopeType: "org", kind: "closed" });
    expect(byId("d")).toMatchObject({ scopeType: "kind", resourceKind: "room", kind: "extra", mode: "Dia extra" });
  });
  it("remover: recurso com edit; org e tipo só com manage; só linha manual", () => {
    const edit = { canEdit: true, canManage: false };
    const manage = { canEdit: true, canManage: true };
    expect(canRemoveRow(byId("a"), edit)).toBe(true);
    expect(canRemoveRow(byId("b"), edit)).toBe(false);
    expect(canRemoveRow(byId("b"), manage)).toBe(true);
    expect(canRemoveRow(byId("d"), manage)).toBe(false);
    expect(canRemoveRow(byId("a"), { canEdit: false, canManage: false })).toBe(false);
  });
  it("avisa que a agenda inteira continua fechada", () => {
    expect(stillCoveredNote(byId("a"), rows)).toBe("A agenda inteira continua fechada neste dia.");
    expect(stillCoveredNote(byId("b"), rows)).toBeNull();
    expect(stillCoveredNote(byId("c"), rows)).toBeNull();
  });
  it("origem não manual vira etiqueta", () => {
    expect(sourceLabel("system")).toBe("Automático");
    expect(sourceLabel("external")).toBe("Externo");
    expect(sourceLabel("manual")).toBeNull();
  });
});
