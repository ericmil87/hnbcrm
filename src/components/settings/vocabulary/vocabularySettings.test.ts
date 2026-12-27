import { describe, expect, it } from "vitest";
import { SETTINGS_PANELS, VOCABULARY_PANEL_ID } from "@/components/settings/registry";
import type { OrgModules } from "@/hooks/useOrgModules";
import { knownSettingsPanels, resolveSettingsPanelState, visibleSettingsPanels, type SettingsCtx } from "@/lib/settingsNav";
import { searchSettingsPanels } from "@/lib/settingsSearch";
import { hasPermission, resolvePermissions, type Role } from "../../../../convex/lib/permissions";

const NO_MODULES: OrgModules = {
  units: false, departments: false, attribution: false, central: false, demoMode: false, catalog: false, metaMessaging: false, telegram: false, translation: false, scheduling: false, memberScope: false, privateContacts: false,
};
const ctxFor = (role: Role, reportsEnabled?: boolean): SettingsCtx => {
  const perms = resolvePermissions(role);
  return { can: (c, l) => hasPermission(perms, c, l), modules: NO_MODULES, reportsEnabled };
};
const open = (ctx: SettingsCtx) =>
  resolveSettingsPanelState(VOCABULARY_PANEL_ID, visibleSettingsPanels(ctx), knownSettingsPanels(ctx));
const listed = (ctx: SettingsCtx) => visibleSettingsPanels(ctx).some((p) => p.id === VOCABULARY_PANEL_ID);

describe("painel Palavras do seu negócio no registro", () => {
  it("relatórios ligados e settings:manage: aparece e abre", () => {
    const ctx = ctxFor("admin", true);
    expect(listed(ctx)).toBe(true);
    expect(open(ctx).panel?.id).toBe(VOCABULARY_PANEL_ID);
    expect(searchSettingsPanels(visibleSettingsPanels(ctx), "vocabulário").map((p) => p.id)).toContain(VOCABULARY_PANEL_ID);
  });

  it("desligado (ou ainda sem resposta): igual a um painel que não existe, sem aviso", () => {
    for (const reportsEnabled of [false, undefined]) {
      const ctx = ctxFor("admin", reportsEnabled);
      expect(listed(ctx)).toBe(false);
      expect(open(ctx)).toEqual({ panel: null, denied: false, requested: null });
      expect(visibleSettingsPanels(ctx).map((p) => p.id)).toEqual(
        visibleSettingsPanels(ctx, SETTINGS_PANELS.filter((p) => p.id !== VOCABULARY_PANEL_ID)).map((p) => p.id),
      );
    }
  });

  it("sem settings:manage não aparece, mesmo ligado", () => {
    for (const role of ["manager", "agent"] as const) expect(listed(ctxFor(role, true)), role).toBe(false);
  });
});
