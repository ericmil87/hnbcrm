// The organization's item name on the main catalog screens. "Consulta" is feminine on purpose: no sentence around the
// name may carry a masculine article, pronoun or adjective.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
import { ProductSendPicker } from "@/components/inbox/ProductSendPicker";
import { renderWithRouter } from "@/test/render";
import { CatalogImportModal } from "./CatalogImportModal";
import { CatalogProductsTab } from "./CatalogProductsTab";

const state = vi.hoisted(() => ({
  named: true,
  products: [] as unknown[],
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), promise: vi.fn() } }));
vi.mock("@/hooks/useOrgModules", () => ({ useOrgModules: () => ({ modules: { catalog: true }, isLoading: false }) }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true, member: { _id: "m1" } }) }));
vi.mock("convex/react", () => {
  const access = () => ({
    canWrite: true,
    canEditAll: true,
    canManage: true,
    canImport: true,
    canExport: true,
    seesManagement: true,
    allowedNewItem: { own: ["team"], company: ["team"] },
    memberItems: { enabled: false, allowAdmins: true, allowTeam: true, defaultVisibility: "team", teamUpdatesAvailability: false },
    labels: state.named ? { singular: "Consulta", plural: "Consultas" } : { singular: "Item", plural: "Itens" },
    customLabels: state.named,
    extensions: { shop: false },
  });
  const answer = async () => ({ created: 1, updated: 0, unchanged: 0, errors: [] });
  return {
    useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
      if (args === "skip") return undefined;
      const name = getFunctionName(ref);
      if (name === "catalog:getViewerAccess") return access();
      if (name === "catalogSend:searchForSend") return { currency: "BRL", products: state.products };
      if (name === "catalog:listItems") return { page: [], isDone: true, continueCursor: "" };
      if (name === "catalog:listFilterOptions") return { categories: [], brands: [], tags: [], partial: false };
      return [];
    },
    usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => {} }),
    useMutation: () => answer,
    useAction: () => answer,
    useConvex: () => ({ query: async () => [] }),
  };
});

const ORG = "org1" as Id<"organizations">;
/** Masculine (or agreeing) words right before the name. */
const AGREEMENT = /\b(novos?|nenhum|um|uns|o|os|do|dos|no|nos|este|estes|esse|esses|seus?)\s+(consultas?)\b/i;
const text = () => document.body.textContent ?? "";

const openList = () => renderWithRouter(<CatalogProductsTab organizationId={ORG} currency="BRL" />);
const openPicker = () =>
  renderWithRouter(
    <ProductSendPicker organizationId={ORG} conversationId={"c1" as Id<"conversations">} open onClose={() => {}} interceptNotOnWhatsapp={() => false} />,
  );
const openImporter = async () => {
  renderWithRouter(<CatalogImportModal organizationId={ORG} onClose={() => {}} />);
  const file = new File(["nome,preco\nExemplo,10\n"], "planilha.csv", { type: "text/csv" });
  // jsdom's File has no `text()`.
  Object.defineProperty(file, "text", { value: async () => "nome,preco\nExemplo,10\n" });
  await userEvent.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file);
  await waitFor(() => expect(screen.getByText("Como importar")).toBeInTheDocument());
  await screen.findByText(/Nada foi gravado ainda/);
};

beforeEach(() => {
  state.named = true;
  state.products = [];
  window.localStorage.clear();
});

describe("com o nome da organização (Consulta / Consultas)", () => {
  it("lista", () => {
    openList();
    expect(screen.getByRole("button", { name: "Adicionar consulta" })).toBeInTheDocument();
    expect(screen.getByText("Ainda sem consultas")).toBeInTheDocument();
    expect(screen.getByText("Importe uma planilha ou cadastre consultas aqui.")).toBeInTheDocument();
    expect(text()).not.toMatch(AGREEMENT);
  });

  it("seletor de envio", () => {
    openPicker();
    expect(screen.getByRole("dialog", { name: "Enviar consultas" })).toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Buscar consulta" })).toBeInTheDocument();
    expect(screen.getByText("Sem consultas no catálogo")).toBeInTheDocument();
    expect(screen.getByText("Cadastre ou importe consultas para enviar por aqui.")).toBeInTheDocument();
    expect(text()).not.toMatch(AGREEMENT);
  });

  it("o seletor, mesmo fechado, informa o nome ao botão do composer", () => {
    const onItemsName = vi.fn();
    renderWithRouter(
      <ProductSendPicker organizationId={ORG} conversationId={"c1" as Id<"conversations">} open={false} onClose={() => {}} interceptNotOnWhatsapp={() => false} onItemsName={onItemsName} />,
    );
    expect(onItemsName).toHaveBeenLastCalledWith("consultas");
  });

  it("importador, até a conferência", async () => {
    await openImporter();
    expect(screen.getByRole("dialog", { name: "Importar consultas" })).toBeInTheDocument();
    expect(screen.getByText("Vão entrar fora do atendimento: 1 consulta. O atendente só oferece depois que você mostrar.")).toBeInTheDocument();
    expect(text()).not.toMatch(AGREEMENT);
  });
});

describe("sem nome salvo, vale item / itens", () => {
  beforeEach(() => {
    state.named = false;
  });

  it("lista", () => {
    openList();
    expect(screen.getByRole("button", { name: "Adicionar item" })).toBeInTheDocument();
    expect(screen.getByText("Ainda sem itens")).toBeInTheDocument();
  });

  it("seletor de envio", () => {
    openPicker();
    expect(screen.getByRole("dialog", { name: "Enviar itens" })).toBeInTheDocument();
    expect(screen.getByText("Sem itens no catálogo")).toBeInTheDocument();
  });

  it("importador", async () => {
    await openImporter();
    expect(screen.getByRole("dialog", { name: "Importar itens" })).toBeInTheDocument();
    expect(screen.getByText(/1 item\. O atendente/)).toBeInTheDocument();
  });
});
