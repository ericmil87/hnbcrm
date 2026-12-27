import { describe, expect, it } from "vitest";
import { ADMIN_NAV_ITEMS, activeAdminItem } from "./adminNav";

describe("adminNav", () => {
  it("has a Suporte slot pointing to /admin/suporte", () => {
    expect(ADMIN_NAV_ITEMS.find((i) => i.label === "Suporte")?.to).toBe("/admin/suporte");
  });
  it("has the Uso section right after Usuários", () => {
    const ids = ADMIN_NAV_ITEMS.map((i) => i.id);
    expect(ids.indexOf("uso")).toBe(ids.indexOf("usuarios") + 1);
    expect(activeAdminItem("/admin/uso")?.id).toBe("uso");
  });
  it("has the Módulos section pointing to /admin/modulos", () => {
    expect(ADMIN_NAV_ITEMS.find((i) => i.id === "modulos")?.to).toBe("/admin/modulos");
    expect(activeAdminItem("/admin/modulos")?.label).toBe("Módulos");
  });
  it("has unique ids and paths", () => {
    expect(new Set(ADMIN_NAV_ITEMS.map((i) => i.id)).size).toBe(ADMIN_NAV_ITEMS.length);
    expect(new Set(ADMIN_NAV_ITEMS.map((i) => i.to)).size).toBe(ADMIN_NAV_ITEMS.length);
  });
  it("activates by prefix, including detail routes", () => {
    expect(activeAdminItem("/admin/empresas")?.id).toBe("empresas");
    expect(activeAdminItem("/admin/empresas/abc123")?.id).toBe("empresas");
    expect(activeAdminItem("/admin/suporte/t1")?.id).toBe("suporte");
    expect(activeAdminItem("/admin")).toBeUndefined();
    expect(activeAdminItem("/admin/empresasx")).toBeUndefined();
  });
});
