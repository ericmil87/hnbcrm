import { describe, expect, it } from "vitest";
import { eventHref, upcomingEvents, upcomingRange, type CalendarItem } from "./upcomingEvents";

const TZ = "America/Sao_Paulo"; // UTC-3
const NOW = Date.parse("2026-06-03T01:00:00Z"); // ainda dia 2 em São Paulo
const HOUR = 3_600_000;
const event = (id: string, inHours: number, patch: Partial<CalendarItem> = {}): CalendarItem => ({
  _id: id,
  title: id,
  startTime: NOW + inHours * HOUR,
  endTime: NOW + (inHours + 1) * HOUR,
  allDay: false,
  status: "scheduled",
  eventType: "meeting",
  ...patch,
});
const ids = (items: CalendarItem[]) => items.map((e) => e._id);

describe("próximos compromissos", () => {
  it("7 dias no fuso da conta", () => {
    expect(upcomingRange(NOW, TZ)).toEqual({ startDate: Date.parse("2026-06-02T03:00:00Z"), endDate: Date.parse("2026-06-09T03:00:00Z") - 1 });
  });

  it("em ordem, sem encerrados, concluídos nem cancelados; o de dia inteiro vale o dia todo", () => {
    const list = [
      event("amanha", 20),
      event("passou", -5),
      event("agora", -0.5),
      event("cancelado", 2, { status: "cancelled" }),
      event("feito", 3, { status: "completed" }),
      event("dia", -20, { allDay: true }),
    ];
    expect(ids(upcomingEvents(list, NOW))).toEqual(["dia", "agora", "amanha"]);
  });

  it("só os da pessoa: responsável, convidada, ou criou e ninguém assumiu", () => {
    const list = [
      event("minha", 1, { assignedTo: "m1", createdBy: "m2" }),
      event("convite", 2, { assignedTo: "m2", attendees: ["m1"] }),
      event("criei", 3, { createdBy: "m1" }),
      event("passei", 4, { assignedTo: "m2", createdBy: "m1" }),
      event("colega", 5, { assignedTo: "m2", createdBy: "m2" }),
    ];
    expect(ids(upcomingEvents(list, NOW, "m1"))).toEqual(["minha", "convite", "criei"]);
  });

  it("o link abre o evento no dia dele, no fuso da conta", () => {
    expect(eventHref(event("e1", 0), TZ)).toBe("/app/calendario?date=2026-06-02&event=e1");
  });
});
