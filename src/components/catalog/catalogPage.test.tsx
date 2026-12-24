import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName, type FunctionReference } from "convex/server";
import { renderWithRouter } from "@/test/render";

type Call = [name: string, args: unknown];

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  list: { results: [] as unknown[], status: "Exhausted", loadMore: (() => {}) as (n: number) => void },
  calls: [] as unknown[],
  sent: [] as unknown[],
  results: {} as Record<string, unknown>,
  watchers: new Set<() => void>(),
}));

const nameOf = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);
const calls = () => (state.calls as Call[]).filter(([, args]) => args !== "skip");
const listArgs = () => calls().filter(([name]) => name === "catalog:listItems").at(-1)?.[1];

vi.mock("convex/react", async () => {
  const { useSyncExternalStore } = await import("react");
  const watch = (notify: () => void) => {
    state.watchers.add(notify);
    return () => state.watchers.delete(notify);
  };
  const EMPTY = { results: [], status: "Exhausted", loadMore: () => {} };
  const mutation = (ref: unknown) => (args: unknown) => {
    const name = nameOf(ref);
    state.sent.push([name, args]);
    const result = state.results[name];
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  };
  return {
    usePaginatedQuery: (ref: unknown, args: unknown) => {
      state.calls.push([nameOf(ref), args]);
      return nameOf(ref) === "catalog:listItems" ? state.list : EMPTY;
    },
    useQuery: (ref: unknown, args: unknown) => {
      state.calls.push([nameOf(ref), args]);
      return useSyncExternalStore(watch, () => (args === "skip" ? undefined : state.queries[nameOf(ref)]));
    },
    useMutation: mutation,
    useAction: mutation,
    useConvex: () => ({ query: vi.fn() }),
  };
});
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  useOutletContext: () => ({ organizationId: "org1" }),
}));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: () => {} }));
vi.mock("@/hooks/useOrgModules", () => ({ useOrgModules: () => ({ modules: { catalog: true }, isLoading: false }) }));
const permission = vi.hoisted(() => ({ settings: false }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (category: string, level: string) => permission.settings && category === "settings" && level === "manage",
    role: "agent",
    member: { _id: "m1" },
  }),
}));

import { CatalogPage } from "./CatalogPage";

const MANAGER = {
  canWrite: true,
  canEditAll: true,
  canManage: false,
  canImport: true,
  canExport: true,
  seesManagement: true,
  allowedNewItem: { own: ["team", "admins"], company: ["team", "admins"] },
  memberItems: { enabled: true, allowAdmins: true, allowTeam: true, defaultVisibility: "team", teamUpdatesAvailability: false },
  labels: { singular: "produto", plural: "produtos" },
  customLabels: false,
  extensions: { shop: false },
};
const READER = {
  ...MANAGER,
  canWrite: false,
  canEditAll: false,
  canImport: false,
  canExport: false,
  seesManagement: false,
  allowedNewItem: { own: [], company: [] },
  memberItems: { ...MANAGER.memberItems, enabled: false },
};
const ROW = {
  _id: "p1",
  code: "P1",
  name: "Item de exemplo",
  priceCents: 1000,
  availability: "available",
  visible: true,
  variantCount: 0,
  ownVariantPrices: [],
  visibility: "team",
  canEdit: true,
  canSetAvailability: true,
};
const DETAIL = {
  item: {
    _id: "p1", _creationTime: 0, organizationId: "org1", code: "P1", name: "Item de exemplo", description: "Texto do item", itemType: "product",
    priceMode: "fixed", priceCents: 1000, availability: "available", visible: true, imageUrls: [], variants: [], attributes: [], aliases: [], tags: [],
    searchText: "", visibility: "team", canEdit: true, canSetAvailability: true, createdAt: 0, updatedAt: 0,
  },
  fields: [],
  pricing: {},
  attachments: [],
  openFlags: 0,
};
const FIELD = { _id: "f1", key: "cor", label: "Cor", type: "text", required: true, filterable: false, order: 0, archived: false };

beforeEach(() => {
  permission.settings = false;
  state.calls = [];
  state.sent = [];
  state.results = { "catalog:updateProduct": null, "catalog:createProduct": "p9" };
  state.list = { results: [ROW], status: "Exhausted", loadMore: vi.fn() };
  state.queries = {
    "catalog:getViewerAccess": MANAGER,
    "catalog:listItems": { page: [], isDone: true, continueCursor: "" },
    "catalog:listFilterOptions": { categories: [], brands: [], tags: [], partial: false },
    "catalog:getItemDetail": DETAIL,
    "catalogFields:listFieldDefs": [],
    "catalogProfile:listTraits": [],
    "organizations:getUserOrganizations": [{ _id: "org1", settings: { currency: "BRL" } }],
    "catalogSettings:getSettings": { released: true },
  };
});

const setAccess = (access: object) => {
  state.queries["catalog:getViewerAccess"] = access;
};
const setDetail = (item: object, rest: object = {}) => {
  state.queries["catalog:getItemDetail"] = { ...DETAIL, ...rest, item: { ...DETAIL.item, ...item } };
};
const sent = (name: string) => (state.sent as Call[]).filter(([sentName]) => sentName === name).map(([, args]) => args as Record<string, unknown>);

describe("lista do catálogo", () => {
  it("os botões de escrita seguem o acesso ao catálogo, não settings:manage", () => {
    const view = renderWithRouter(<CatalogPage />);
    for (const name of ["Exportar", "Importar", "Categorias e marcas", "Adicionar item"]) expect(screen.getByRole("button", { name })).toBeInTheDocument();
    view.unmount();

    permission.settings = true;
    setAccess(READER);
    state.list.results = [{ ...ROW, canEdit: false, canSetAvailability: false }];
    renderWithRouter(<CatalogPage />);
    expect(screen.getByText("Item de exemplo")).toBeInTheDocument();
    for (const name of ["Exportar", "Importar", "Categorias e marcas", "Adicionar item", "Alterar preço de Item de exemplo"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("editar o perfil segue `catalog: manage` (getViewerAccess), não settings:manage", () => {
    state.queries["organizations:getUserOrganizations"] = [{ _id: "org1", settings: { currency: "BRL", catalog: { extensions: { shop: true } } } }];
    const profile = () => renderWithRouter(<CatalogPage />, { route: "/?aba=perfil" });
    permission.settings = true;
    setAccess({ ...MANAGER, extensions: { shop: true } });
    const view = profile();
    expect(screen.queryByRole("button", { name: /Nova característica/ })).toBeNull();
    view.unmount();

    permission.settings = false;
    setAccess({ ...MANAGER, canManage: true, extensions: { shop: true } });
    profile();
    expect(screen.getByRole("button", { name: /Nova característica/ })).toBeInTheDocument();
  });

  it("o filtro vai para o servidor; abrir o painel não muda o que se pede", async () => {
    renderWithRouter(<CatalogPage />);
    const before = listArgs();
    await userEvent.click(screen.getByRole("button", { name: "Filtros" }));
    expect(listArgs()).toEqual(before);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Tipo" }), "servicos");
    expect(listArgs()).toEqual({ organizationId: "org1", view: "all", filters: { itemType: "service" } });
  });

  it("campo do ramo chamado \"Tipo\": o do sistema vira \"Tipo de cadastro\", nos filtros e na ficha", async () => {
    state.queries["catalogFields:listFieldDefs"] = [{ ...FIELD, key: "tipo", label: "Tipo", required: false, filterable: true }];
    const view = renderWithRouter(<CatalogPage />);
    await userEvent.click(screen.getByRole("button", { name: "Filtros" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Tipo de cadastro" }), "servicos");
    expect(listArgs()).toMatchObject({ filters: { itemType: "service" } });
    view.unmount();

    renderWithRouter(<CatalogPage />, { route: "/?item=p1" });
    expect(screen.getByRole("radiogroup", { name: "Tipo de cadastro" })).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Tipo" })).toBeNull();
  });

  it("página curta com mais a ler continua carregando e não diz que está vazio", async () => {
    state.list = { results: [], status: "CanLoadMore", loadMore: vi.fn() };
    renderWithRouter(<CatalogPage />);
    await waitFor(() => expect(state.list.loadMore).toHaveBeenCalled());
    expect(screen.getByText("Procurando no catálogo…")).toBeInTheDocument();
    expect(screen.queryByText(/ainda não tem|Nada encontrado/)).toBeNull();
  });

  it("vazio diz de qual visão é", () => {
    state.list.results = [];
    renderWithRouter(<CatalogPage />, { route: "/?visao=meus" });
    expect(screen.getByText("Nada em seu nome ainda")).toBeInTheDocument();
    expect(listArgs()).toMatchObject({ view: "mine" });
  });

  it("Loja desligada: nem a lista nem a ficha consultam o perfil", () => {
    renderWithRouter(<CatalogPage />, { route: "/?item=p1" });
    expect(screen.getByRole("dialog", { name: "Item de exemplo" })).toBeInTheDocument();
    expect(calls().filter(([name]) => /^catalog(Profile|Pairings)/.test(name))).toEqual([]);
  });

  it("Loja ligada: o perfil volta a ser lido", () => {
    setAccess({ ...MANAGER, extensions: { shop: true } });
    renderWithRouter(<CatalogPage />);
    expect(calls().some(([name]) => name === "catalogProfile:listTraits")).toBe(true);
  });

  it("sem acesso ao catálogo não pede a lista", () => {
    state.queries["catalog:getViewerAccess"] = null;
    renderWithRouter(<CatalogPage />);
    expect(screen.getByText("Você não tem acesso ao catálogo")).toBeInTheDocument();
    expect(listArgs()).toBeUndefined();
  });
});

describe("tela estreita e toque", () => {
  it("no celular a busca usa a dica curta, que não é cortada", () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({ ...original(query), matches: query === "(max-width: 639px)" })) as typeof window.matchMedia;
    try {
      renderWithRouter(<CatalogPage />);
      expect(screen.getByRole("searchbox", { name: "Buscar no catálogo" })).toHaveAttribute("placeholder", "Buscar");
    } finally {
      window.matchMedia = original;
    }
  });

  it("fotos: as ações têm 44 px no toque", () => {
    setDetail({ imageUrls: ["https://exemplo.test/a.jpg", "https://exemplo.test/b.jpg"] });
    renderWithRouter(<CatalogPage />, { route: "/?item=p1" });
    const sheet = within(screen.getByRole("dialog"));
    fireEvent.click(sheet.getByRole("button", { name: /^Fotos/ }));
    for (const name of ["Usar a foto 2 como principal", "Mover a foto 2 para antes", "Remover a foto 1"]) {
      expect(sheet.getByRole("button", { name })).toHaveClass("coarse:min-h-11", "coarse:min-w-11");
    }
  });
});

describe("ficha do item", () => {
  const openSheet = () => {
    renderWithRouter(<CatalogPage />, { route: "/?item=p1" });
    return within(screen.getByRole("dialog"));
  };

  it("sem canEdit abre em leitura, sem salvar nem excluir", () => {
    setDetail({ canEdit: false, canSetAvailability: false, visibility: "admins" });
    const sheet = openSheet();
    expect(sheet.getByText("Texto do item")).toBeInTheDocument();
    expect(sheet.queryByRole("textbox")).toBeNull();
    expect(sheet.queryByRole("combobox")).toBeNull();
    expect(sheet.queryByRole("button", { name: /Salvar|Excluir/ })).toBeNull();
  });

  it("item que a pessoa não vê: diz que não está disponível", () => {
    state.queries["catalog:getItemDetail"] = null;
    expect(openSheet().getByText("Este cadastro não está disponível")).toBeInTheDocument();
  });

  it("o erro de preço some ao corrigir o campo; o dos outros campos fica", async () => {
    const sheet = openSheet();
    const price = sheet.getByRole("textbox", { name: "Preço" });
    const name = sheet.getByRole("textbox", { name: "Nome" });
    await userEvent.clear(name);
    await userEvent.clear(price);
    await userEvent.type(price, "0");
    await userEvent.click(sheet.getByRole("button", { name: "Salvar" }));
    expect(sheet.getByText("Informe o preço, por exemplo 29,90")).toBeInTheDocument();

    await userEvent.type(price, "{Backspace}2.350,00");
    expect(sheet.queryByText("Informe o preço, por exemplo 29,90")).toBeNull();
    expect(sheet.getByText("Informe o nome")).toBeInTheDocument();
  });

  it("o erro de um campo do ramo some ao preencher", async () => {
    state.queries["catalogFields:listFieldDefs"] = [FIELD];
    const sheet = openSheet();
    await userEvent.click(sheet.getByRole("button", { name: "Salvar" }));
    const field = sheet.getByRole("textbox", { name: /Cor/ });
    await userEvent.type(field, "azul");
    expect(field).not.toHaveAttribute("aria-invalid");
  });

  it("campo obrigatório vazio não salva e aponta o erro", async () => {
    state.queries["catalogFields:listFieldDefs"] = [FIELD];
    const sheet = openSheet();
    await userEvent.click(sheet.getByRole("button", { name: "Salvar" }));
    expect(sent("catalog:updateProduct")).toEqual([]);
    expect(sheet.getByRole("textbox", { name: /Cor/ })).toHaveAttribute("aria-invalid", "true");
  });

  it("disponibilidade não tocada vai como está agora no servidor, e o preço agendado não é regravado", async () => {
    const sheet = openSheet();
    const name = sheet.getByRole("textbox", { name: "Nome" });
    // Another person changes it while the form is open.
    act(() => {
      setDetail({ availability: "unavailable" });
      state.watchers.forEach((notify) => notify());
    });
    await userEvent.clear(name);
    await userEvent.type(name, "Outro nome");
    await userEvent.click(sheet.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("catalog:updateProduct")).toHaveLength(1);
    expect(sent("catalog:updateProduct")[0]).toMatchObject({ productId: "p1", product: { name: "Outro nome", availability: "unavailable" } });
    expect(sent("catalogPrices:setScheduledPrices")).toEqual([]);
  });

  it("servidor recusa: a ficha fica aberta com o que foi digitado", async () => {
    state.results["catalog:updateProduct"] = new Error("falhou");
    const sheet = openSheet();
    await userEvent.type(sheet.getByRole("textbox", { name: "Nome" }), " novo");
    await userEvent.click(sheet.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(sheet.getByRole("button", { name: "Salvar" })).toBeEnabled());
    expect(sheet.getByRole("textbox", { name: "Nome" })).toHaveValue("Item de exemplo novo");
  });

  it("cadastro novo com preço agendado recusado: avisa, e tentar de novo atualiza em vez de duplicar", async () => {
    state.results["catalogPrices:setScheduledPrices"] = new Error("falhou");
    renderWithRouter(<CatalogPage />);
    await userEvent.click(screen.getByRole("button", { name: "Adicionar item" }));
    const sheet = within(screen.getByRole("dialog"));
    await userEvent.type(sheet.getByRole("textbox", { name: "Nome" }), "Item novo");
    await userEvent.type(sheet.getByRole("textbox", { name: "Preço" }), "10,00");
    await userEvent.click(sheet.getByRole("button", { name: /^Preço agendado/ }));
    await userEvent.click(sheet.getByRole("button", { name: "Agendar preço" }));
    await userEvent.type(sheet.getByRole("textbox", { name: "Preço no período" }), "8,00");
    fireEvent.change(sheet.getByLabelText("Começa em"), { target: { value: "2027-01-10T08:00" } });
    await userEvent.click(sheet.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(sent("catalogPrices:setScheduledPrices")).toHaveLength(1));
    await waitFor(() => expect(sheet.getByRole("button", { name: "Salvar" })).toBeEnabled());

    state.results["catalogPrices:setScheduledPrices"] = null;
    await userEvent.click(sheet.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent("catalog:createProduct")).toHaveLength(1);
    expect(sent("catalog:updateProduct")).toHaveLength(1);
    expect(sent("catalog:updateProduct")[0]).toMatchObject({ productId: "p9" });
    expect(sent("catalogPrices:setScheduledPrices").at(-1)).toMatchObject({ itemId: "p9", scheduledPrices: [{ priceCents: 800 }] });
  });
});

describe("sinalizações na lista", () => {
  it("o selo vem da linha, sem depender da fila de sinalizações", () => {
    state.list.results = [{ ...ROW, openFlags: 10 }];
    renderWithRouter(<CatalogPage />);
    expect(screen.getByText("Sinalizações: 9+")).toBeInTheDocument();
  });

  it("quem só lê vê o selo sem nenhuma consulta de sinalizações", () => {
    setAccess(READER);
    state.list.results = [{ ...ROW, openFlags: 1, canEdit: false, canSetAvailability: false }];
    renderWithRouter(<CatalogPage />);
    expect(screen.getByText("Sinalizações: 1")).toBeInTheDocument();
    expect(calls().filter(([name]) => name.startsWith("catalogFlags:"))).toEqual([]);
  });
});

describe("exportar a partir da lista", () => {
  it("a janela recebe a aba e os filtros de campo ativos", async () => {
    state.queries["catalogFields:listFieldDefs"] = [{ ...FIELD, type: "boolean", required: false, filterable: true }];
    renderWithRouter(<CatalogPage />, { route: "/?visao=meus&campos=cor.eq%3Dsim" });
    await userEvent.click(screen.getByRole("button", { name: "Exportar" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText("Aba da lista: Em meu nome")).toBeInTheDocument();
    expect(dialog.getByText("Filtros de campo da lista: 1")).toBeInTheDocument();
  });
});
