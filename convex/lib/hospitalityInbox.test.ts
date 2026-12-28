import { describe, expect, test } from "vitest";
import { showsHospitalityInbox, type HospitalityInboxOrg } from "./hospitalityInbox";

/** Ligada pela op, sem nada de hotel: o ponto de partida que NÃO mostra. */
const byOp: HospitalityInboxOrg = { settings: { modules: { central: true } }, reportsEnabledByMigrationAt: 1 };

describe("showsHospitalityInbox", () => {
  test.each<[string, HospitalityInboxOrg, boolean, boolean]>([
    ["central desligado, mesmo com tudo de hotel", { settings: { modules: { units: true } }, onboardingMeta: { industry: "hotelaria" }, reportsCohortNoteFrom: 1 }, false, false],
    ["ligada pela op", byOp, false, false],
    ["ligada pela op, depois da estreia", byOp, true, false],
    ["módulo de unidades", { ...byOp, settings: { modules: { central: true, units: true } } }, true, true],
    ["ramo hotelaria", { ...byOp, onboardingMeta: { industry: "Hotelaria " } }, true, true],
    ["ramo de outro tipo", { ...byOp, onboardingMeta: { industry: "imobiliaria" } }, true, false],
    ["usava a Central antes", { ...byOp, reportsCohortNoteFrom: 1 }, true, true],
    ["ligada à mão, antes da estreia (como hoje)", { settings: { modules: { central: true } } }, false, true],
    ["ligada à mão, depois da estreia", { settings: { modules: { central: true } } }, true, false],
  ])("%s", (_, org, reportsV2, expected) => {
    expect(showsHospitalityInbox(org, reportsV2)).toBe(expected);
  });
});
