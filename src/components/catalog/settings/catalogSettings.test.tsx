import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { CatalogPage } from "@/components/catalog/CatalogPage";
import { CatalogSettingsPanel } from "@/components/settings/CatalogSettingsPanel";
import { renderWithRouter } from "@/test/render";
import type { Id } from "../../../../convex/_generated/dataModel";

const state = vi.hoisted(() => ({
  moduleOn: true,
  released: true,
  /** `getModuleReleases`: whether the server would let this organization turn the module on. `undefined` = loading. */
  canEnable: true as boolean | undefined,
  manage: true,
  /** Member without `catalog: view`: the server answers `null`. */
  blind: false,
  /** `settings.catalog.extensions.shop` as stored in the organization. */
  storedShop: undefined as boolean | undefined,
  queries: [] as string[],
  calls: [] as { name: string; args: Record<string, unknown> }[],
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    state.queries.push(name);
    if (name === "catalog:getViewerAccess") return state.blind ? null : { canManage: state.manage };
    if (name === "orgModules:getModuleReleases") return state.canEnable === undefined ? undefined : { catalog: state.canEnable };
    if (name === "organizations:getUserOrganizations") {
      return [{ _id: "org1", settings: { currency: "BRL", catalog: { extensions: { shop: state.storedShop } } } }];
    }
    if (name === "catalogSettings:getSettings") {
      return {
        enabled: true,
        released: state.released,
        labels: { singular: "Item", plural: "Itens" },
        customLabels: false,
        template: null,
        memberItems: { enabled: false, allowAdmins: false, allowTeam: false, defaultVisibility: "team", teamUpdatesAvailability: false },
        extensions: { shop: state.storedShop === true },
        aiSharesQuantity: false,
      };
    }
    if (name === "catalogFields:listFieldDefs") {
      return [
        { _id: "f1", key: "bairro", label: "Bairro", type: "text", order: 0 },
        { _id: "f2", key: "quartos", label: "Quartos", type: "number", order: 1 },
      ];
    }
    if (name === "catalogFields:listTemplates") return [];
    return undefined;
  },
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => {} }),
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => async (args: Record<string, unknown>) => {
    state.calls.push({ name: getFunctionName(ref), args });
    return null;
  },
  useAction: () => async () => null,
  useConvex: () => ({}),
}));
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  useOutletContext: () => ({ organizationId: "org1" }),
}));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: () => {} }));
vi.mock("@/hooks/useOrgModules", () => ({
  useOrgModules: () => ({ modules: { catalog: state.moduleOn }, isLoading: false }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (category: string, level: string) =>
      state.manage || (category === "catalog" && level === "view") || (category === "inbox" && level === "view_all"),
    isLoading: false,
  }),
}));

const organizationId = "org1" as Id<"organizations">;
const openPanel = () => renderWithRouter(<CatalogSettingsPanel organizationId={organizationId} />);

beforeEach(() => {
  Object.assign(state, { moduleOn: true, released: true, canEnable: true, manage: true, blind: false, storedShop: undefined });
  state.queries.length = 0;
  state.calls.length = 0;
});

describe("configurações do catálogo", () => {
  it("sem catalog: manage mostra as regras só para leitura", () => {
    state.manage = false;
    openPanel();
    expect(screen.getByText(/só quem administra o catálogo pode mudá-las/)).toBeInTheDocument();
    for (const control of screen.getAllByRole("switch")) expect(control).toBeDisabled();
    expect(screen.getByLabelText("Singular")).toBeDisabled();
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(screen.queryByRole("button", { name: /Novo campo|Editar|Arquivar|Subir|Aplicar modelo|Salvar/ })).toBeNull();
    expect(state.queries).not.toContain("catalogFields:listTemplates");
  });

  it("quem decide é o servidor: sem acesso, nem os campos são lidos, mesmo que a permissão local diga que sim", () => {
    state.blind = true;
    openPanel();
    expect(screen.getByText("Você não tem acesso ao catálogo.")).toBeInTheDocument();
    expect(state.queries).not.toContain("catalogFields:listFieldDefs");
  });

  it("com manage, grava a regra com o nível que o servidor exige", async () => {
    openPanel();
    await userEvent.click(screen.getByRole("switch", { name: "Cada pessoa cadastra itens em nome próprio" }));
    expect(state.calls).toEqual([
      { name: "catalogSettings:updateSettings", args: { organizationId, patch: { memberItems: { enabled: true, allowTeam: true } } } },
    ]);
  });

  it("reordena os campos pelos botões", async () => {
    openPanel();
    await userEvent.click(screen.getByRole("button", { name: "Descer Bairro" }));
    expect(state.calls).toEqual([{ name: "catalogFields:reorderFieldDefs", args: { organizationId, fieldIds: ["f2", "f1"] } }]);
  });

  it("módulo desligado só mostra o interruptor, sem ler nada do catálogo", () => {
    state.moduleOn = false;
    openPanel();
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.queryByText("Campos do ramo")).toBeNull();
    expect(state.queries.filter((name) => name.startsWith("catalog"))).toEqual([]);
  });

  it("sem liberação e desligado: explica, sem interruptor que falharia", () => {
    state.moduleOn = false;
    state.canEnable = false;
    openPanel();
    expect(screen.getByText("O catálogo ainda não está disponível para esta organização.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  const moduleSwitch = () => screen.getByRole("switch", { name: "Usar o catálogo nesta organização" });

  // `released` stays true on purpose: blocked or closed mode is what the server answers, not the stored release.
  it.each([true, false])("ligado e o servidor não deixaria religar (released %s): desligar pede confirmação", async (released) => {
    state.released = released;
    state.canEnable = false;
    openPanel();
    await userEvent.click(moduleSwitch());
    expect(screen.getByRole("dialog", { name: "Desligar o catálogo?" })).toBeInTheDocument();
    expect(state.calls).toEqual([]);
  });

  it.each([true, false])("ligado e pode religar (released %s): desliga direto", async (released) => {
    state.released = released;
    openPanel();
    await userEvent.click(moduleSwitch());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(state.calls).toEqual([{ name: "orgModules:setOrgModules", args: { organizationId, modules: { catalog: false } } }]);
  });

  it("ligado sem a resposta da liberação: o interruptor espera", () => {
    state.canEnable = undefined;
    openPanel();
    expect(moduleSwitch()).toBeDisabled();
  });
});

describe("abas do catálogo e extensão Loja", () => {
  const SHOP_QUERIES = /^(catalogOrders|catalogPairings|catalogProfile):/;
  const tabs = () => screen.getAllByRole("tab").map((tab) => tab.textContent);

  it.each(["pedidos", "combinacoes", "perfil"])("desligada: sem as três abas, e ?aba=%s não consulta nada delas", (aba) => {
    state.storedShop = false;
    // `manage: false` keeps the products tab from reading the profile vocabulary on its own.
    state.manage = false;
    renderWithRouter(<CatalogPage />, { route: `/app/catalogo?aba=${aba}` });
    expect(tabs()).toEqual(["Itens", "Integrações"]);
    expect(state.queries.filter((name) => SHOP_QUERIES.test(name))).toEqual([]);
  });

  it.each([
    ["ligada", true, true],
    ["nunca escolhida por quem já usava (sem liberação)", undefined, false],
  ])("%s: as abas aparecem", (_name, storedShop, released) => {
    state.storedShop = storedShop;
    state.released = released;
    renderWithRouter(<CatalogPage />);
    expect(tabs()).toEqual(["Itens", "Pedidos", "Perfil", "Combinações", "Integrações"]);
  });
});
