import { afterEach, describe, expect, it, vi } from "vitest";
import { createMemoryRouter } from "react-router";
import { ROUTES, routingFor } from "./appRoutes";
import { PRERENDER_PATHS } from "./lib/prerender/routes";

afterEach(() => vi.unstubAllGlobals());

describe("routingFor (pages under /es, /en)", () => {
  it("Portuguese or no prefix: the plain table, no basename", () => {
    expect(routingFor(undefined)).toEqual({ routes: ROUTES });
    expect(routingFor("pt-BR")).toEqual({ routes: ROUTES });
  });

  it("a prefix: basename + the same public page routes (same objects) + one catch-all", () => {
    const { routes, basename } = routingFor("es");
    expect(basename).toBe("/es");
    expect(routingFor("en").basename).toBe("/en");
    const pages = routes.filter((r) => r.path !== "*");
    expect(pages.map((r) => r.path)).toEqual([...PRERENDER_PATHS]);
    for (const page of pages) expect(ROUTES).toContain(page);
    expect(routes.filter((r) => r.path === "*")).toHaveLength(1);
  });

  it("leaving the prefix for a page without a version per language reloads it without the prefix", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const { routes, basename } = routingFor("es");
    const router = createMemoryRouter(routes, { basename, initialEntries: ["/es/entrar?plano=pro"] });
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/entrar?plano=pro"));
    router.dispose();
  });

  it("/es/developers/playground goes to the (single-language) playground", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const { routes, basename } = routingFor("es");
    const router = createMemoryRouter(routes, { basename, initialEntries: ["/es/developers/playground"] });
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/developers/playground"));
    router.dispose();
  });
});
