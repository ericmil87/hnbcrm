import { describe, expect, it } from "vitest";
import { canRemoveRow, closureRows, groupClosureRows, removalSummary, removeAriaLabel, sourceLabel, upcomingClosures, stillCoveredNote } from "./agendaClosures";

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

describe("linhas irmãs", () => {
  const rows = closureRows(
    [
      { _id: "b1", localDate: "2026-12-12", mode: "block", resourceId: "r1", intervals: [{ startMin: 540, endMin: 600 }], source: "manual" },
      { _id: "b2", localDate: "2026-12-12", mode: "block", resourceId: "r1", intervals: [{ startMin: 720, endMin: 780 }], source: "manual" },
      { _id: "b3", localDate: "2026-12-12", mode: "block", resourceId: "r2", intervals: [{ startMin: 600, endMin: 660 }], source: "manual" },
      { _id: "b4", localDate: "2026-12-12", mode: "block", resourceId: "r1", intervals: [{ startMin: 900, endMin: 960 }], source: "system" },
      { _id: "b5", localDate: "2026-12-13", mode: "block", resourceId: "r1", intervals: [{ startMin: 540, endMin: 600 }], source: "manual" },
    ] as never,
    [{ _id: "r1", name: "Sala 1", kind: "room" }, { _id: "r2", name: "Sala 2", kind: "room" }]
  );
  it("junta as manuais do mesmo dia, tipo e recurso numa linha só com todos os horários", () => {
    const groups = groupClosureRows(rows, "2026-12-07");
    const day = groups[0].rows;
    expect(day).toHaveLength(3); // Sala 1 (2 juntas), Sala 2, Sala 1 do sistema (separada)
    expect(day[0]).toMatchObject({ resourceId: "r1", count: 2, intervals: "09:00–10:00 e 12:00–13:00" });
    expect(day[1]).toMatchObject({ resourceId: "r2", count: 1 });
    expect(day[2]).toMatchObject({ source: "system", count: 1 });
    expect(groups[1].rows[0].count).toBe(1);
  });
  it("o resumo da remoção lista tudo o que sai", () => {
    const merged = groupClosureRows(rows, "2026-12-07")[0].rows[0];
    expect(removalSummary(merged)).toBe("Remove 2 bloqueios: 09:00–10:00 e 12:00–13:00");
    expect(removalSummary(groupClosureRows(rows, "2026-12-07")[0].rows[1])).toBeNull();
    expect(removeAriaLabel(merged)).toContain("2 bloqueios");
  });
  it("fechamento por tipo também cobre o recurso", () => {
    const all = closureRows(
      [
        { _id: "a", localDate: "2026-12-14", mode: "closed", resourceId: "r1", source: "manual" },
        { _id: "k", localDate: "2026-12-14", mode: "closed", resourceKind: "room", source: "manual" },
        { _id: "p", localDate: "2026-12-14", mode: "closed", resourceId: "p1", source: "manual" },
      ] as never,
      [{ _id: "r1", name: "Sala 1", kind: "room" }, { _id: "p1", name: "Ana", kind: "person" }]
    );
    const by = (id: string) => all.find((r) => r.id === id)!;
    expect(stillCoveredNote(by("a"), all)).toBe("O fechamento de \u201cTodas as salas\u201d continua valendo neste dia.");
    expect(stillCoveredNote(by("p"), all)).toBeNull();
    expect(stillCoveredNote(by("k"), all)).toBeNull();
  });
});

describe("upcomingClosures", () => {
  it("tira o que já virou ontem", () => {
    const list = [{ localDate: "2026-12-06" }, { localDate: "2026-12-07" }, { localDate: "2026-12-08" }];
    expect(upcomingClosures(list, "2026-12-08")).toEqual([{ localDate: "2026-12-08" }]);
  });
});
