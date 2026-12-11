// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ADMIN_NAV_ITEMS } from "./adminNav";
import { PRERENDER_PATHS } from "./prerender/routes";

const read = (f: string) => readFileSync(join(__dirname, "..", "..", f), "utf8");
const routes = read("src/appRoutes.tsx");

describe("/admin routes (src/appRoutes.tsx)", () => {
  it("is a sibling of /app inside ConvexRoot, before the public 404, and not prerendered", () => {
    const convexAt = routes.indexOf(`import("./components/layout/ConvexRoot")`);
    const appAt = routes.indexOf(`path: "/app"`);
    const adminAt = routes.indexOf(`path: "/admin"`);
    const notFoundAt = routes.indexOf(`import("./pages/NotFoundPage")`);
    expect(adminAt).toBeGreaterThan(convexAt);
    expect(adminAt).toBeGreaterThan(appAt);
    expect(adminAt).toBeLessThan(notFoundAt);
    expect(PRERENDER_PATHS.some((p) => p.startsWith("/admin"))).toBe(false);
  });

  it("loads AdminLayout lazily and keeps it out of AuthLayout (no organization needed)", () => {
    expect(routes).toContain(`(await import("./components/admin/AdminLayout")).AdminLayout`);
    expect(routes).not.toMatch(/import \{[^}]*Admin[A-Za-z]*\} from/);
    const admin = routes.slice(routes.indexOf(`path: "/admin"`));
    expect(admin.slice(0, admin.indexOf("path: \"*\", ...publicPage"))).not.toContain("AuthLayout");
  });

  it("has a route for every menu item, the support detail route and an index redirect", () => {
    const admin = routes.slice(routes.indexOf(`path: "/admin"`));
    for (const item of ADMIN_NAV_ITEMS) expect(admin, item.id).toContain(`path: "${item.to.replace("/admin/", "")}"`);
    expect(admin).toContain(`path: "suporte/:ticketId"`);
    expect(admin).toContain(`path: "empresas/:organizationId"`);
    expect(admin).toContain(`<Navigate to="visao-geral" replace />`);
    expect(admin).toContain("support/AdminSupportPage");
  });

  it("the support inbox and the chamado page live in their own files", () => {
    expect(read("src/components/admin/support/AdminSupportPage.tsx")).toContain("export function AdminSupportPage");
    expect(read("src/components/admin/support/AdminSupportTicketPage.tsx")).toContain("export function AdminSupportTicketPage");
    expect(routes).toContain("support/AdminSupportTicketPage");
  });
});

describe("the admin chunk never leaks into public entries", () => {
  it("main.tsx does not import the admin panel", () => {
    expect(read("src/main.tsx")).not.toMatch(/components\/admin/);
  });
});
