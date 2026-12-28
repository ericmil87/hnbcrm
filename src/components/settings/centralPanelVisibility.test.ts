import { describe, expect, it } from "vitest";
import { SETTINGS_PANELS } from "./registry";
import type { OrgModules } from "@/hooks/useOrgModules";
import { visibleSettingsPanels } from "@/lib/settingsNav";
import { resolvePermissions, hasPermission, type Role } from "../../../convex/lib/permissions";

const NO_MODULES: OrgModules = {
  units: false, departments: false, attribution: false, central: false, demoMode: false, catalog: false, metaMessaging: false, telegram: false, translation: false, scheduling: false, memberScope: false, privateContacts: false,
};

const sees = (role: Role, modules: Partial<OrgModules>, hotelReports?: boolean) => {
  const perms = resolvePermissions(role);
  const ctx = { can: (c: never, l: never) => hasPermission(perms, c, l), modules: { ...NO_MODULES, ...modules }, hotelReports };
  return visibleSettingsPanels(ctx as Parameters<typeof visibleSettingsPanels>[0]).some((p) => p.id === "central");
};

describe("seção de unidades e departamentos", () => {
  it("o painel existe", () => expect(SETTINGS_PANELS.some((p) => p.id === "central")).toBe(true));

  it("gerente de conta que já usava a Central, só com `central`, continua vendo", () => {
    expect(sees("manager", { central: true }, true)).toBe(true);
  });

  it("gerente de conta ligada pela op não passa a ver", () => {
    expect(sees("manager", { central: true }, false)).toBe(false);
    expect(sees("manager", {}, false)).toBe(false);
  });

  it("backend antigo (campo ausente): como hoje", () => {
    expect(sees("manager", { central: true })).toBe(true);
    expect(sees("manager", {})).toBe(false);
  });

  it.each(["units", "departments", "attribution"] as const)("com %s ligado continua vendo, com ou sem central, até na conta ligada pela op", (key) => {
    expect(sees("manager", { [key]: true })).toBe(true);
    expect(sees("manager", { [key]: true, central: true }, false)).toBe(true);
  });

  it("quem administra vê sempre", () => {
    expect(sees("admin", {})).toBe(true);
    for (const flag of [true, false, undefined]) expect(sees("admin", { central: true }, flag)).toBe(true);
  });
});
