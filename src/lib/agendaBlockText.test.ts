import { describe, expect, it } from "vitest";
import { quickStatusAction } from "./agendaBlockText";

const placed = { resources: [{ allocated: true }] };
const noPlace = { resources: [{ allocated: true }, { allocated: false }] };

describe("quickStatusAction", () => {
  it("marcado confirma e confirmado dá chegada; o resto abre o painel", () => {
    expect(quickStatusAction("scheduled", false, placed)).toEqual({ to: "confirmed" });
    expect(quickStatusAction("confirmed", false, placed)).toEqual({ to: "checked_in" });
    expect(quickStatusAction("checked_in", false, placed)).toBeNull();
    expect(quickStatusAction("scheduled", true, placed)).toBeNull();
  });
  it("sem lugar (recurso sem alocação) não oferece Confirmar nem Chegou", () => {
    expect(quickStatusAction("scheduled", false, noPlace)).toBeNull();
    expect(quickStatusAction("confirmed", false, noPlace)).toBeNull();
  });
  it("no_resource (resolvido por fora) segue oferecendo", () => {
    expect(quickStatusAction("scheduled", false, { ...noPlace, needsAttention: { code: "no_resource" } })).toEqual({ to: "confirmed" });
  });
});
