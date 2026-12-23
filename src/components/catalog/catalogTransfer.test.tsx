import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import * as XLSX from "xlsx";
import { toast } from "sonner";

const state = vi.hoisted(() => ({
  access: {} as { canImport: boolean; canExport: boolean; canEditAll: boolean; seesManagement: boolean },
  runs: [] as unknown[],
  jobs: [] as unknown[],
  queried: [] as string[],
  rows: [] as unknown[],
  sent: [] as [string, unknown][],
  results: {} as Record<string, unknown>,
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), promise: vi.fn() } }));
vi.mock("@/components/settings/ImportWizard", () => ({ saveBlob: vi.fn(), downloadFromUrl: vi.fn() }));
vi.mock("../../../convex/lib/catalogExportFile", async (orig) => {
  const actual = await orig<typeof import("../../../convex/lib/catalogExportFile")>();
  return { ...actual, buildCatalogTemplateXlsx: vi.fn(actual.buildCatalogTemplateXlsx) };
});
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn(async () => []) }),
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => async (args: unknown) => {
    const name = getFunctionName(ref);
    state.sent.push([name, args]);
    const result = state.results[name];
    if (result instanceof Error) throw result;
    return result;
  },
  usePaginatedQuery: (_ref: unknown, args: unknown) => ({ results: state.rows, status: args === "skip" ? "LoadingFirstPage" : "Exhausted", loadMore: () => {} }),
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    state.queried.push(name);
    if (name === "catalog:getViewerAccess") return state.access;
    if (name === "catalogImportRuns:listRuns") return state.runs;
    if (name === "catalogExport:listExports") return state.jobs;
    if (name === "catalogFields:listFieldDefs") return [{ key: "quartos", label: "Quartos" }];
    return undefined;
  },
}));

import { CatalogExportModal } from "./CatalogExportModal";
import { CatalogImportModal } from "./CatalogImportModal";
import { loadImportSettings, saveImportSettings } from "@/lib/catalogImportPresets";
import { emptyDiff } from "../../../convex/lib/catalogImportDiff";
import { saveBlob } from "@/components/settings/ImportWizard";
import { buildCatalogTemplateXlsx } from "../../../convex/lib/catalogExportFile";

const ORG = "org1" as never;
const access = (over: Partial<typeof state.access> = {}) => ({ canImport: true, canExport: true, canEditAll: true, seesManagement: true, ...over });
const run = (over: Record<string, unknown> = {}) => ({ _id: "r1", fileName: "itens.csv", status: "completed", created: 3, updated: 1, missingChanged: 0, createdAt: 0, ...over });

beforeEach(() => {
  state.access = access();
  state.runs = [];
  state.jobs = [];
  state.queried = [];
  state.rows = [];
  state.sent = [];
  state.results = {};
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("importar", () => {
  const open = () => render(<CatalogImportModal organizationId={ORG} onClose={() => {}} />);

  it("sem canImport não há envio de arquivo, modelo nem consulta das rodadas", () => {
    state.access = access({ canImport: false });
    open();
    expect(screen.queryByRole("button", { name: /Baixar planilha modelo/ })).toBeNull();
    expect(document.querySelector('input[type="file"]')).toBeNull();
    expect(screen.getByText(/não tem permissão para importar/)).toBeInTheDocument();
    expect(state.queried).not.toContain("catalogImportRuns:listRuns");
  });

  it("quem só importa os próprios é avisado e não vê responsável nem a cópia", async () => {
    state.access = access({ canEditAll: false, canExport: false, seesManagement: false });
    open();
    expect(screen.getByText(/cria e atualiza só o que está em seu nome/)).toBeInTheDocument();
    expect(screen.getByText(/Também são reconhecidas/)).not.toHaveTextContent("responsável");
    await userEvent.click(screen.getByRole("button", { name: "Personalizar opções" }));
    expect(screen.getByRole("checkbox", { name: "Quantidade" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Responsável" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Guardar uma cópia/ })).toBeNull();
  });

  it("quem edita todos vê as colunas de responsável e os campos do ramo", async () => {
    open();
    expect(screen.queryByText(/só o que está em seu nome/)).toBeNull();
    expect(screen.getByText(/Também são reconhecidas/)).toHaveTextContent("responsável");
    expect(screen.getByText(/Também são reconhecidas/)).toHaveTextContent("Quartos");
    await userEvent.click(screen.getByRole("button", { name: "Personalizar opções" }));
    expect(screen.getByRole("checkbox", { name: "Responsável" })).toBeInTheDocument();
  });

  it("desfazer parcial mostra o estado próprio e, fora da gestão, sem botão", () => {
    state.access = access({ canEditAll: false, seesManagement: false });
    state.runs = [run({ undoPartial: true, undoReverted: 2 })];
    open();
    expect(screen.getByText(/Desfeita em parte/)).toBeInTheDocument();
    expect(screen.getByText(/Alguém da gestão/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Desfazer|Concluir/ })).toBeNull();
  });

  it("para a gestão, o parcial oferece concluir", () => {
    state.runs = [run({ undoPartial: true, undoReverted: 2 })];
    open();
    expect(screen.getByRole("button", { name: "Concluir o desfazer" })).toBeInTheDocument();
  });
});

describe("ocultar o que está fora da planilha", () => {
  it("o que não pôde ser alterado aparece no resultado, com o motivo", async () => {
    state.rows = [{ _id: "p9", code: "FORA", name: "Item de fora", priceCents: 100, availability: "available", visible: true, canEdit: true, canSetAvailability: true, searchText: "" }];
    const totals = { created: 1, updated: 0, unchanged: 0, skipped: 0, notCreated: 0, errors: [], diff: emptyDiff() };
    state.results = {
      "catalog:importProducts": totals,
      "catalogImportRuns:startRun": "r1",
      "catalog:bulkUpdateProducts": { updated: 0, unchanged: 0, errors: [{ itemId: "p9", name: "Item de fora", message: "Motivo do servidor" }] },
    };
    state.access = access({ canExport: false });
    saveImportSettings(window.localStorage, ORG, { ...loadImportSettings(window.localStorage, ORG), missing: "hide" });
    render(<CatalogImportModal organizationId={ORG} onClose={() => {}} />);
    await userEvent.upload(document.querySelector<HTMLInputElement>('input[type="file"]')!, new File(["codigo;nome;preco\nN1;Novo;10,00\n"], "itens.csv", { type: "text/csv" }));
    await userEvent.click(await screen.findByRole("button", { name: /^Importar/ }));
    expect(await screen.findByText("Item de fora")).toBeInTheDocument();
    expect(screen.getByText(/Motivo do servidor/)).toBeInTheDocument();
    expect(state.sent.map(([name]) => name)).toContain("catalog:bulkUpdateProducts");
  });
});

describe("desfazer e planilha modelo", () => {
  const open = () => render(<CatalogImportModal organizationId={ORG} onClose={() => {}} />);
  const step = (over: Record<string, unknown>) => ({ done: true, reverted: 2, skipped: 0, partial: false, status: "undone", totalReverted: 2, totalSkipped: 0, ...over });
  const undo = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Desfazer" }));
    const confirm = screen.getAllByRole("button", { name: "Desfazer" }).at(-1)!;
    await userEvent.click(confirm);
  };

  it("parcial é o que o próprio retorno diz, sem reler as rodadas", async () => {
    state.runs = [run()];
    state.results["catalogImportRuns:undoRun"] = step({ partial: true, status: "completed" });
    open();
    await undo();
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith(expect.stringMatching(/^Desfeita em parte: 2 itens/)));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("completo avisa que foi desfeita", async () => {
    state.runs = [run()];
    state.results["catalogImportRuns:undoRun"] = step({});
    open();
    await undo();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Importação desfeita. Voltaram: 2 itens."));
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it.each([true, false])("o modelo só traz \"Responsável\" para quem edita todos (canEditAll=%s)", async (canEditAll) => {
    state.access = access({ canEditAll });
    open();
    await userEvent.click(screen.getByRole("button", { name: /Baixar planilha modelo/ }));
    await waitFor(() => expect(saveBlob).toHaveBeenCalled());
    const file = vi.mocked(buildCatalogTemplateXlsx).mock.results[0].value as Uint8Array;
    const book = XLSX.read(file, { type: "array" });
    const [headers] = XLSX.utils.sheet_to_json<string[]>(book.Sheets.Produtos, { header: 1 });
    expect(headers.includes("Responsável")).toBe(canEditAll);
  });
});

describe("exportar o recorte da lista", () => {
  const ROW = { _id: "p1", name: "Item de exemplo", searchText: "item de exemplo", priceCents: 100, availability: "available", visible: true };
  const fieldFilters = [{ key: "quartos", op: "gte" as const, value: 2 }];
  const open = () =>
    render(<CatalogExportModal organizationId={ORG} initialFilter={{ view: "mine", fieldFilters }} onClose={() => {}} />);
  const generate = () => userEvent.click(screen.getByRole("button", { name: "Gerar arquivo" }));
  const filterSent = () => (state.sent[0][1] as { filter: unknown }).filter;

  it("envia a aba e os filtros de campo e não mostra contagem que não conhece", async () => {
    state.rows = [ROW];
    open();
    expect(screen.queryByText(/Vão no arquivo/)).toBeNull();
    expect(screen.getByText("O arquivo leva o que atende à aba e aos filtros escolhidos.")).toBeInTheDocument();
    await generate();
    expect(filterSent()).toEqual({ view: "mine", fieldFilters });
  });

  it("tirado o recorte, a contagem volta e o pedido sai sem ele", async () => {
    state.rows = [ROW];
    open();
    await userEvent.click(screen.getByRole("button", { name: "Tirar esse recorte" }));
    expect(screen.getByText("Vão no arquivo: 1 de 1 itens")).toBeInTheDocument();
    await generate();
    expect(filterSent()).toEqual({});
  });

  it("exportação já em andamento aparece com a mensagem do servidor", async () => {
    state.rows = [ROW];
    state.results["catalogExport:createExport"] = new ConvexError("Já existe uma exportação em andamento nesta organização");
    open();
    await generate();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Já existe uma exportação em andamento nesta organização"));
  });
});

describe("exportar", () => {
  const open = () => render(<CatalogExportModal organizationId={ORG} onClose={() => {}} />);

  it("sem canExport não há botão de gerar nem consulta das exportações", () => {
    state.access = access({ canExport: false });
    open();
    expect(screen.queryByRole("button", { name: "Gerar arquivo" })).toBeNull();
    expect(state.queried).not.toContain("catalogExport:listExports");
  });

  it("oferece as colunas novas e os campos do ramo", () => {
    open();
    for (const name of ["Quantidade", "Quem vê", "Responsável"]) expect(screen.getByRole("checkbox", { name })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: /Campos do ramo/ })).toBeInTheDocument();
    expect(screen.getByText("Uma coluna para cada: Quartos")).toBeInTheDocument();
  });

  it("lista o que o servidor devolveu, com estados claros", () => {
    const base = { format: "csv", createdAt: 0 };
    state.jobs = [
      { ...base, _id: "j1", status: "completed", rowCount: 2, expiresAt: Date.now() + 60_000 },
      { ...base, _id: "j2", status: "expired", expiresAt: 0 },
      { ...base, _id: "j3", status: "failed", error: "Sem itens", expiresAt: 0 },
    ];
    open();
    expect(screen.getByText("Pronto: 2 itens")).toBeInTheDocument();
    expect(screen.getByText("Expirado: gere de novo")).toBeInTheDocument();
    expect(screen.getByText("Falhou: Sem itens")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Baixar" })).toHaveLength(1);
  });

  it("com uma exportação em andamento, avisa e não deixa gerar outra", () => {
    state.jobs = [{ _id: "j1", format: "csv", status: "queued", createdAt: Date.now(), expiresAt: Date.now() + 60_000 }];
    open();
    expect(screen.getByText(/exportação em andamento/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Gerar arquivo" })).toBeDisabled();
  });
});
