import { useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";

const state = vi.hoisted(() => ({
  canView: false,
  canManage: false,
  catalogOn: false,
  /** `getModuleReleases`; `undefined` = loading. */
  released: false as boolean | undefined,
  /** `reports.getAccess` falha (backend sem a função). */
  reportsError: false,
  /** `enabled` de `reports.getAccess`; `undefined` = carregando. */
  reportsEnabled: undefined as boolean | undefined,
  listeners: new Set<() => void>(),
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    if (name === "orgModules:getModuleReleases") return state.released === undefined ? undefined : { catalog: state.released };
    if (name === "catalogSettings:getSettings") return {};
    return [];
  },
  useQueries: (queries: Record<string, unknown>) =>
    "access" in queries && state.reportsError ? { access: new Error("Could not find public function") } : "access" in queries && state.reportsEnabled !== undefined ? { access: { enabled: state.reportsEnabled } } : {},
  // Like the real client: the subscribers render the new value before the mutation resolves.
  useMutation: () => async () => {
    state.catalogOn = false;
    state.listeners.forEach((notify) => notify());
    await new Promise((resolve) => setTimeout(resolve, 20));
  },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (c: string, l: string) => c === "settings" && ((state.canView && l === "view") || (state.canManage && l === "manage")),
    role: "agent",
  }),
}));
vi.mock("@/hooks/useOrgModules", async (orig) => ({
  ...(await orig<typeof import("@/hooks/useOrgModules")>()),
  useOrgModules: () => {
    const catalog = useSyncExternalStore(
      (notify) => {
        state.listeners.add(notify);
        return () => state.listeners.delete(notify);
      },
      () => state.catalogOn
    );
    return {
      modules: { catalog, privateContacts: true, units: false, departments: false, attribution: false, central: false, demoMode: false, metaMessaging: false, telegram: false, translation: false, scheduling: false, memberScope: false },
      isLoading: false,
      anyEnabled: false,
    };
  },
}));
vi.mock("@/components/settings/DataSection", () => ({
  DataSection: () => <p>Painel de dados</p>,
}));
vi.mock("@/components/settings/OrgProfilePanel", () => ({
  OrgProfilePanel: () => <p>Painel inicial</p>,
}));
vi.mock("@/components/catalog/settings/CatalogSettingsSections", () => ({
  CatalogSettingsSections: () => null,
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
  return { router, ...render(<RouterProvider router={router} />) };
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

describe("Settings com reports.getAccess em erro", () => {
  it("a tela fica de pé, sem o painel de vocabulário", () => {
    Object.assign(state, { canView: true, canManage: true, catalogOn: false, released: false, reportsError: true });
    renderAt("/app/configuracoes?secao=general");
    expect(screen.getByText("Aparência")).toBeInTheDocument();
    expect(screen.queryByText("Palavras do seu negócio")).not.toBeInTheDocument();
    state.reportsError = false;
  });
});

describe("Configurações > Unidades e departamentos: os textos seguem o interruptor dos relatórios novos", () => {
  const OLD = [/KPIs por hotel/, /para quem atende várias unidades num só WhatsApp/];
  const NEW = [/Quem chegou, o que fechou/, /para quem quer relatórios/];
  const OLD_NAV = "Módulos opcionais, unidades, departamentos e anúncios";
  const NEW_NAV = "Módulos opcionais: relatórios, unidades, departamentos e anúncios";

  beforeEach(() => void Object.assign(state, { canView: true, canManage: true, catalogOn: false, released: false, reportsError: false }));
  afterEach(() => {
    Object.assign(state, { reportsEnabled: undefined, reportsError: false });
    vi.unstubAllGlobals();
  });

  it.each([
    ["ligado", { reportsEnabled: true }, NEW, OLD],
    ["desligado", { reportsEnabled: false }, OLD, NEW],
    ["com a consulta em erro", { reportsError: true }, OLD, NEW],
    ["carregando", {}, OLD, NEW],
  ])("a seção, com ele %s", async (_name, over, shown, absent) => {
    Object.assign(state, over);
    renderAt("/app/configuracoes?secao=central");
    for (const text of shown) expect(await screen.findByText(text)).toBeInTheDocument();
    for (const text of absent) expect(screen.queryByText(text)).not.toBeInTheDocument();
  });

  it.each([
    [true, NEW_NAV, OLD_NAV],
    [false, OLD_NAV, NEW_NAV],
  ])("a lista do celular, com ele %s", (reportsEnabled, shown, absent) => {
    state.reportsEnabled = reportsEnabled;
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    renderAt("/app/configuracoes");
    expect(screen.getByText(shown)).toBeInTheDocument();
    expect(screen.queryByText(absent)).not.toBeInTheDocument();
  });
});

describe("Settings: catálogo indisponível", () => {
  const UNAVAILABLE = /O catálogo ainda não está disponível para esta organização\./;
  const DENIED = /Você não tem permissão para abrir «Produtos e serviços»\./;

  beforeEach(() => {
    Object.assign(state, { canView: true, canManage: true, catalogOn: false, released: false });
  });

  it("link direto sem liberação: diz que não está disponível, não que falta permissão", async () => {
    renderAt("/app/configuracoes?secao=catalog");
    expect(await screen.findByText("Painel de dados")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(UNAVAILABLE);
    expect(screen.queryByText(/não tem permissão/)).not.toBeInTheDocument();
  });

  it("enquanto a liberação carrega, não acusa falta de permissão", () => {
    state.released = undefined;
    renderAt("/app/configuracoes?secao=catalog");
    expect(screen.queryByText(/não tem permissão/)).not.toBeInTheDocument();
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
    expect(screen.queryByText("Painel de dados")).not.toBeInTheDocument();
  });

  it.each([true, false])("quem não administra continua vendo o aviso de permissão (liberado: %s)", async (released) => {
    Object.assign(state, { canManage: false, released });
    renderAt("/app/configuracoes?secao=catalog");
    expect(await screen.findByText("Painel de dados")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(DENIED);
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
  });

  it("desligar sem volta, depois de confirmar, leva ao início das Configurações sem aviso", async () => {
    state.catalogOn = true;
    const { router } = renderAt("/app/configuracoes?secao=catalog");
    const user = userEvent.setup();
    await user.click(await screen.findByRole("switch", { name: "Usar o catálogo nesta organização" }));
    await user.click(screen.getByRole("button", { name: "Desligar" }));
    expect(await screen.findByText("Painel inicial")).toBeInTheDocument();
    expect(router.state.location.search).toBe("");
    expect(screen.queryByText(/não tem permissão/)).not.toBeInTheDocument();
    expect(screen.queryByText(UNAVAILABLE)).not.toBeInTheDocument();
  });
});
