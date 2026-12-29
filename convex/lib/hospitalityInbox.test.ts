import { describe, expect, test } from "vitest";
import { showsHospitalityInbox, showsHotelReports, type HospitalityInboxOrg } from "./hospitalityInbox";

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

  test.each(["departments", "attribution"] as const)("%s: a conversa mostra, a tela Central não", (key) => {
    const org = { ...byOp, settings: { modules: { central: true, [key]: true } } };
    expect(showsHospitalityInbox(org, true)).toBe(true);
    expect(showsHotelReports(org)).toBe(false);
  });

  // Antes do passo de ligar, a barra aparecia com qualquer um dos quatro módulos.
  const combos = Array.from({ length: 16 }, (_, n) => ({
    central: !!(n & 1), units: !!(n & 2), departments: !!(n & 4), attribution: !!(n & 8),
  })).filter((m) => m.central || m.units || m.departments || m.attribution);

  test.each(combos)("quem via a barra continua vendo depois de ligar: %o", (before) => {
    // Quem tinha `central` não é ligada pela op e é marcada como usuária antes da estreia.
    const after: HospitalityInboxOrg = {
      settings: { modules: { ...before, central: true } },
      ...(before.central ? { reportsCohortNoteFrom: 1 } : { reportsEnabledByMigrationAt: 1 }),
    };
    for (const reportsV2 of [false, true]) expect(showsHospitalityInbox(after, reportsV2)).toBe(true);
  });
});

describe("showsHotelReports: a tela Central é de quem já a tinha", () => {
  const units = { central: true, units: true };
  test.each<[string, HospitalityInboxOrg, boolean]>([
    ["clínica com unidades ligada pela op", { settings: { modules: units }, onboardingMeta: { industry: "saude" }, reportsEnabledByMigrationAt: 1 }, false],
    ["ramo hotelaria sem a Central antes, ligada pela op", { ...byOp, onboardingMeta: { industry: "hotelaria" } }, false],
    ["quem já tinha a Central", { settings: { modules: units }, reportsCohortNoteFrom: 1 }, true],
    ["quem já tinha, sem marca e sem unidades", { settings: { modules: { central: true } } }, true],
    ["a op ligou e alguém desligou e religou à mão", { ...byOp, reportsModuleChangedByOrgAt: 2 }, true],
    ["depois do desfazer (módulo desligado)", { settings: { modules: { central: false, units: true } } }, false],
    ["ligada à mão depois do desfazer", { settings: { modules: units }, reportsModuleChangedByOrgAt: 2 }, true],
  ])("%s", (_, org, expected) => {
    expect(showsHotelReports(org)).toBe(expected);
  });
});
