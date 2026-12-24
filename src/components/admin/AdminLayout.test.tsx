import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { HelmetProvider } from "react-helmet-async";
import { createMemoryRouter, RouterProvider } from "react-router";
import { getFunctionName } from "convex/server";
import { useEffect } from "react";

// Only the Convex edge is replaced; the layout, shell and 404 page run for real.
const h = vi.hoisted(() => ({
  auth: { isAuthenticated: true, isLoading: false },
  answers: {} as Record<string, unknown>,
  asked: [] as string[],
  heartbeat: vi.fn(async () => ({ written: true })),
  mounted: vi.fn(),
  unmounted: vi.fn(),
}));

vi.mock("convex/react", async () => {
  const server = await import("convex/server");
  return {
    useConvexAuth: () => h.auth,
    useQuery: (ref: Parameters<typeof server.getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = server.getFunctionName(ref);
      h.asked.push(name);
      return h.answers[name];
    },
    useMutation: () => h.heartbeat,
  };
});

function Probe() {
  useEffect(() => {
    h.mounted();
    return () => h.unmounted();
  }, []);
  return <p>pagina admin</p>;
}

async function renderAdmin(route = "/admin/visao-geral") {
  const { AdminLayout } = await import("./AdminLayout");
  const router = createMemoryRouter(
    [
      { path: "/admin", element: <AdminLayout />, children: [
        { path: "visao-geral", element: <Probe /> },
        { path: "modulos", element: <Probe /> },
      ] },
      { path: "/entrar", element: <p>tela de entrada</p> },
      { path: "/app", element: <p>tela do app</p> },
    ],
    { initialEntries: [route] },
  );
  const view = render(
    <HelmetProvider>
      <RouterProvider router={router} />
    </HelmetProvider>,
  );
  return { router, ...view };
}

beforeEach(() => {
  h.auth = { isAuthenticated: true, isLoading: false };
  h.answers = {};
  h.asked = [];
  h.heartbeat.mockClear();
  h.mounted.mockClear();
  h.unmounted.mockClear();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

describe("AdminLayout guard", () => {
  it("shows a spinner while the session is loading", async () => {
    h.auth = { isAuthenticated: false, isLoading: true };
    await renderAdmin();
    expect(await screen.findByRole("status")).toBeInTheDocument();
    expect(h.asked).toEqual([]);
  });

  it("redirects anonymous visitors to /entrar and asks for nothing", async () => {
    h.auth = { isAuthenticated: false, isLoading: false };
    const { router } = await renderAdmin();
    expect(await screen.findByText("tela de entrada")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/entrar");
    expect(router.state.location.state).toMatchObject({ from: expect.stringContaining("/admin/visao-geral") });
    expect(h.asked).toEqual([]);
  });

  it("waits for platformAdmin.me with a spinner", async () => {
    await renderAdmin();
    expect(await screen.findByRole("status")).toBeInTheDocument();
    expect(h.mounted).not.toHaveBeenCalled();
  });

  it("shows the normal 404 to a non-admin and mounts no admin page nor data query", async () => {
    h.answers["platformAdmin:me"] = { isAdmin: false };
    await renderAdmin();
    expect(await screen.findByRole("heading", { name: "Página não encontrada" })).toBeInTheDocument();
    expect(screen.queryByText("pagina admin")).toBeNull();
    expect(screen.queryByText(/administra/i)).toBeNull();
    expect(h.mounted).not.toHaveBeenCalled();
    expect(h.heartbeat).not.toHaveBeenCalled();
    expect(new Set(h.asked)).toEqual(new Set(["platformAdmin:me"]));
  });

  it("treats a missing needsEmailVerification as false (404)", async () => {
    h.answers["platformAdmin:me"] = { isAdmin: false };
    await renderAdmin();
    expect(await screen.findByRole("heading", { name: "Página não encontrada" })).toBeInTheDocument();
    expect(screen.queryByText(/Confirme o seu e-mail/)).toBeNull();
  });

  it("shows the e-mail confirmation card to the allowlisted owner and mounts no admin query", async () => {
    h.answers["platformAdmin:me"] = { isAdmin: false, needsEmailVerification: true };
    h.answers["emailVerification:getEmailVerificationStatus"] = { verified: false, maskedEmail: "er…il@dominio.com" };
    await renderAdmin();
    expect(await screen.findByRole("heading", { name: "Confirme o seu e-mail para acessar a administração" })).toBeInTheDocument();
    expect(screen.getByText(/er…il@dominio\.com/)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Página não encontrada" })).toBeNull();
    expect(screen.queryByText("pagina admin")).toBeNull();
    expect(h.mounted).not.toHaveBeenCalled();
    expect(h.heartbeat).not.toHaveBeenCalled();
    expect(new Set(h.asked)).toEqual(new Set(["platformAdmin:me", "emailVerification:getEmailVerificationStatus"]));
  });

  it("swaps the card for the panel when me flips to admin", async () => {
    h.answers["platformAdmin:me"] = { isAdmin: false, needsEmailVerification: true };
    h.answers["teamMembers:getMustChangePassword"] = false;
    const { router } = await renderAdmin();
    expect(await screen.findByText(/Confirme o seu e-mail/)).toBeInTheDocument();
    h.answers["platformAdmin:me"] = { isAdmin: true, needsEmailVerification: false };
    await act(async () => {
      await router.navigate("/admin/visao-geral?refresh=1");
    });
    expect(await screen.findByText("pagina admin")).toBeInTheDocument();
    expect(screen.queryByText(/Confirme o seu e-mail/)).toBeNull();
  });

  it("renders the shell, the page and the heartbeat (area admin) for an admin", async () => {
    h.answers["platformAdmin:me"] = { isAdmin: true };
    h.answers["teamMembers:getMustChangePassword"] = false;
    await renderAdmin();
    expect(await screen.findByText("pagina admin")).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: /Voltar ao app/ }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("link", { name: "Suporte" })[0]).toHaveAttribute("href", "/admin/suporte");
    expect(h.heartbeat).toHaveBeenCalledWith({ area: "admin" });
  });

  it("scrolls the current section of the mobile strip into view, on mount and on route change", async () => {
    const scrolled: [string | null, unknown][] = [];
    // jsdom has no scrollIntoView (the other tests of this file run without it).
    Element.prototype.scrollIntoView = function (this: Element, options?: boolean | ScrollIntoViewOptions) {
      scrolled.push([this.getAttribute("href"), options]);
    };
    try {
      h.answers["platformAdmin:me"] = { isAdmin: true };
      h.answers["teamMembers:getMustChangePassword"] = false;
      const { router } = await renderAdmin("/admin/modulos");
      expect(await screen.findByText("pagina admin")).toBeInTheDocument();
      const options = { inline: "nearest", block: "nearest" };
      expect(scrolled).toEqual([["/admin/modulos", options]]);
      await act(async () => {
        await router.navigate("/admin/visao-geral");
      });
      expect(scrolled.at(-1)).toEqual(["/admin/visao-geral", options]);
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it("sends an admin with a temporary password through the app screen first", async () => {
    h.answers["platformAdmin:me"] = { isAdmin: true };
    h.answers["teamMembers:getMustChangePassword"] = true;
    const { router } = await renderAdmin();
    expect(await screen.findByText("tela do app")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/app");
  });

  it("drops to the 404 and unmounts the page when the role is revoked mid-session", async () => {
    h.answers["platformAdmin:me"] = { isAdmin: true };
    h.answers["teamMembers:getMustChangePassword"] = false;
    const { router } = await renderAdmin();
    expect(await screen.findByText("pagina admin")).toBeInTheDocument();
    h.answers["platformAdmin:me"] = { isAdmin: false };
    // The real client re-renders on the subscription update; here a navigation re-runs the layout.
    await act(async () => {
      await router.navigate("/admin/visao-geral?refresh=1");
    });
    expect(await screen.findByRole("heading", { name: "Página não encontrada" })).toBeInTheDocument();
    expect(screen.queryByText("pagina admin")).toBeNull();
  });
});

describe("getFunctionName", () => {
  it("uses the colon form the mock keys rely on", async () => {
    const { api } = await import("../../../convex/_generated/api");
    expect(getFunctionName(api.platformAdmin.me)).toBe("platformAdmin:me");
  });
});
