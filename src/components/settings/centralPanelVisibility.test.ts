import { describe, expect, it } from "vitest";
import { SETTINGS_PANELS } from "./registry";
import type { OrgModules } from "@/hooks/useOrgModules";
import { visibleSettingsPanels } from "@/lib/settingsNav";
import { resolvePermissions, hasPermission, type Role } from "../../../convex/lib/permissions";

const NO_MODULES: OrgModules = {
  units: false, departments: false, attribution: false, central: false, demoMode: false, catalog: false, metaMessaging: false, telegram: false, translation: false, scheduling: false, memberScope: false, privateContacts: false,
};

const sees = (role: Role, modules: Partial<OrgModules>) => {
  const perms = resolvePermissions(role);
  const ctx = { can: (c: never, l: never) => hasPermission(perms, c, l), modules: { ...NO_MODULES, ...modules } };
  return visibleSettingsPanels(ctx as Parameters<typeof visibleSettingsPanels>[0]).some((p) => p.id === "central");
};

describe("seção de unidades e departamentos", () => {
  it("o painel existe", () => expect(SETTINGS_PANELS.some((p) => p.id === "central")).toBe(true));

  it("quem só vê configurações não a ganha quando só `central` está ligado", () => {
    expect(sees("manager", { central: true })).toBe(false);
    expect(sees("manager", {})).toBe(false);
  });

  it.each(["units", "departments", "attribution"] as const)("com %s ligado continua vendo, com ou sem central", (key) => {
    expect(sees("manager", { [key]: true })).toBe(true);
    expect(sees("manager", { [key]: true, central: true })).toBe(true);
  });

  it("quem administra vê sempre", () => {
    expect(sees("admin", {})).toBe(true);
    expect(sees("admin", { central: true })).toBe(true);
  });
});
