import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";

const state = vi.hoisted(() => ({ canView: false }));
vi.mock("convex/react", () => ({ useQuery: () => [] }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ can: (c: string, l: string) => state.canView && c === "settings" && l === "view", role: "agent" }),
}));
vi.mock("@/hooks/useOrgModules", async (orig) => ({
  ...(await orig<typeof import("@/hooks/useOrgModules")>()),
  useOrgModules: () => ({
    modules: { privateContacts: true, units: false, departments: false, attribution: false, central: false, demoMode: false, metaMessaging: false, telegram: false, translation: false, scheduling: false, memberScope: false },
    isLoading: false,
    anyEnabled: false,
  }),
}));
vi.mock("@/components/settings/PrivateContactsPanel", () => ({
  PrivateContactsPanel: () => <p>Painel pessoal</p>,
}));

import { Settings } from "./Settings";

function renderAt(route: string) {
  const router = createMemoryRouter(
    [{ path: "/", element: <Outlet context={{ organizationId: "org1" }} />, children: [{ path: "app/configuracoes", element: <Settings /> }] }],
    { initialEntries: [route] }
  );
  return render(<RouterProvider router={router} />);
}

describe("Settings sem settings:view", () => {
  it("?secao=private-contacts abre só a lista pessoal, com voltar e sem a navegação de Configurações", async () => {
    state.canView = false;
    renderAt("/app/configuracoes?secao=private-contacts");
    expect(await screen.findByText("Painel pessoal")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /voltar/i })).toBeInTheDocument();
    expect(screen.queryByText("Aparência")).not.toBeInTheDocument();
    expect(screen.queryByText(/não tem permissão/)).not.toBeInTheDocument();
  });

  it.each(["general", "channels", "appearance"])("?secao=%s é negada", (secao) => {
    state.canView = false;
    renderAt(`/app/configuracoes?secao=${secao}`);
    expect(screen.getByText(/Você não tem permissão para acessar as configurações/)).toBeInTheDocument();
    expect(screen.queryByText("Painel pessoal")).not.toBeInTheDocument();
  });

  it("sem secao também é negado", () => {
    state.canView = false;
    renderAt("/app/configuracoes");
    expect(screen.getByText(/Você não tem permissão/)).toBeInTheDocument();
  });
});
