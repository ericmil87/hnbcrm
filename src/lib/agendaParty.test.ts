import { describe, expect, it } from "vitest";
import { partyHeading, partyRescheduleNote, type PartyView } from "./agendaParty";

const TZ = "America/Sao_Paulo";
const at = (h: number, m = 0) => Date.UTC(2026, 11, 14, h + 3, m);
const sib = (id: string, startTime: number, isTitular = false) => ({ _id: id, startTime, status: "scheduled", isTitular });

describe("partyRescheduleNote", () => {
  it("todos os outros na mesma hora: cita N e a hora", () => {
    const party: PartyView = { size: 3, siblings: [sib("a", at(18), true), sib("b", at(18))] };
    expect(partyRescheduleNote(party, "Ana", TZ)).toBe("Só o horário de Ana muda. Os outros 2 do grupo continuam às 18:00.");
  });
  it("um só outro: singular", () => {
    expect(partyRescheduleNote({ size: 2, siblings: [sib("a", at(9, 30), true)] }, "Ana", TZ)).toBe("Só o horário de Ana muda. O outro do grupo continua às 09:30.");
  });
  it("horas diferentes: não cita hora", () => {
    const party: PartyView = { size: 3, siblings: [sib("a", at(18), true), sib("b", at(19))] };
    expect(partyRescheduleNote(party, "Ana", TZ)).toBe("Só o horário de Ana muda. Os outros 2 do grupo continuam como estão.");
  });
  it("irmão que o leitor não vê (size maior que a lista): não afirma hora", () => {
    const party: PartyView = { size: 3, siblings: [sib("a", at(18), true)] };
    expect(partyRescheduleNote(party, "Ana", TZ)).toBe("Só o horário de Ana muda. Os outros 2 do grupo continuam como estão.");
  });
  it("sem `party` (ainda não veio): frase geral sem número nem hora; grupo de um só: vazio", () => {
    expect(partyRescheduleNote(undefined, "Ana", TZ)).toBe("Só o horário de Ana muda. Os outros do grupo continuam como estão.");
    expect(partyRescheduleNote({ size: 1, siblings: [] }, "Ana", TZ)).toBe("");
  });
});

describe("partyHeading", () => {
  it("'Grupo de N' só para grupo", () => {
    expect(partyHeading({ size: 3, siblings: [] })).toBe("Grupo de 3");
    expect(partyHeading({ size: 1, siblings: [] })).toBeNull();
    expect(partyHeading(undefined)).toBeNull();
  });
});
