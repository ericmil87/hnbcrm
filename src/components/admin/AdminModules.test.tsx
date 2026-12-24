import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { ConvexError } from "convex/values";
import { AdminModulesView, type AdminModuleRelease } from "./AdminModulesPage";
import { AdminCatalogCard, CatalogReleaseModal, type AdminCatalogRelease, type CatalogReleaseTarget } from "./AdminCatalogCard";

const inRouter = (ui: React.ReactElement) => render(<MemoryRouter>{ui}</MemoryRouter>);
const noop = () => undefined;

const catalog = (over: Partial<AdminModuleRelease> = {}): AdminModuleRelease => ({
  module: "catalog",
  mode: "selected",
  updatedAt: Date.UTC(2026, 11, 20, 15),
  counts: { organizations: 12, enabled: 2, released: 3, blocked: 1 },
  countsTruncated: false,
  ...over,
});

describe("AdminModulesView", () => {
  it("shows a spinner while loading", () => {
    inRouter(<AdminModulesView modules={undefined} onSetMode={vi.fn()} />);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });

  it("renders the mode, the counts, the last change and where the company control lives", () => {
    inRouter(<AdminModulesView modules={[catalog()]} onSetMode={vi.fn()} />);
    expect(screen.getByRole("heading", { name: "Produtos e serviços (catálogo)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Empresas escolhidas/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Fechado/ })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("12 empresas · 2 com o módulo ligado · 3 liberadas · 1 bloqueada")).toBeInTheDocument();
    expect(screen.getByText("Última mudança em 20/12/2026")).toBeInTheDocument();
    expect(screen.getByText("Quem já usa o módulo continua usando.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver empresas" })).toHaveAttribute("href", "/admin/empresas");
    expect(screen.queryByText(/Contagem parcial/)).toBeNull();
  });

  it("says when the counts are partial and hides the date of a mode never changed", () => {
    inRouter(<AdminModulesView modules={[catalog({ updatedAt: null, countsTruncated: true })]} onSetMode={vi.fn()} />);
    expect(screen.getByText(/Contagem parcial/)).toBeInTheDocument();
    expect(screen.queryByText(/Última mudança/)).toBeNull();
  });

  it("calls the mutation only after the confirmation", async () => {
    const onSetMode = vi.fn().mockResolvedValue(undefined);
    inRouter(<AdminModulesView modules={[catalog()]} onSetMode={onSetMode} />);
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: /Todas as empresas/ }));
    let dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("Toda empresa que não estiver bloqueada vai poder ligar o módulo");
    expect(dialog).toHaveTextContent("Quem já usa o módulo continua usando.");
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onSetMode).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /Fechado/ }));
    dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Mudar modo" }));
    await waitFor(() => expect(onSetMode).toHaveBeenCalledWith("catalog", "closed"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("does nothing when the current mode is picked again, and keeps the dialog open on a server error", async () => {
    const onSetMode = vi.fn().mockRejectedValue(new ConvexError("Acesso negado"));
    inRouter(<AdminModulesView modules={[catalog()]} onSetMode={onSetMode} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Empresas escolhidas/ }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: /Fechado/ }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Mudar modo" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Acesso negado");
  });
});

describe("AdminCatalogCard", () => {
  const release = (over: Partial<AdminCatalogRelease> = {}): AdminCatalogRelease => ({
    state: "default",
    moduleEnabled: false,
    canEnable: false,
    mode: "selected",
    ...over,
  });
  const buttons = () => screen.queryAllByRole("button").map((b) => b.textContent);

  it.each([
    ["default", "Segue o modo geral", ["Liberar", "Bloquear"]],
    ["released", "Liberada", ["Bloquear", "Voltar ao modo geral"]],
    ["blocked", "Bloqueada", ["Liberar", "Voltar ao modo geral"]],
  ] as const)("state %s offers only what changes something", (state, label, expected) => {
    render(<AdminCatalogCard release={release({ state })} onPick={noop} />);
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(buttons()).toEqual(expected);
  });

  it("shows the module, the mode and the resulting sentence", async () => {
    const onPick = vi.fn();
    const { rerender } = render(<AdminCatalogCard release={release()} onPick={onPick} />);
    expect(screen.getByText("Módulo desligado")).toBeInTheDocument();
    expect(screen.getByText("Empresas escolhidas")).toBeInTheDocument();
    expect(screen.getByText("Esta empresa não consegue ligar o catálogo.")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Liberar" }));
    expect(onPick).toHaveBeenCalledWith("released");
    rerender(<AdminCatalogCard release={release({ state: "released", moduleEnabled: true, canEnable: true })} />);
    expect(screen.getByText("Módulo ligado")).toBeInTheDocument();
    expect(screen.getByText("Esta empresa pode ligar o catálogo.")).toBeInTheDocument();
    expect(buttons()).toEqual([]);
  });
});

describe("CatalogReleaseModal", () => {
  const target = (over: Partial<CatalogReleaseTarget> = {}): CatalogReleaseTarget => ({
    organizationId: "o1" as CatalogReleaseTarget["organizationId"],
    name: "Padaria Exemplo",
    currentState: "default",
    state: "blocked",
    moduleEnabled: true,
    mode: "selected",
    ...over,
  });
  const warning = "O módulo já está ligado e continua ligado. O bloqueio só impede ligar de novo.";

  it("warns when blocking a company whose module is already on, and writes only on confirm", async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(<CatalogReleaseModal target={target()} onClose={onClose} onConfirm={onConfirm} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("note")).toHaveTextContent(warning);
    expect(dialog).toHaveTextContent("Padaria Exemplo");
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "Bloquear" }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ state: "blocked" })));
    expect(onClose).toHaveBeenCalled();
  });

  it.each([
    ["blocking with the module off", { moduleEnabled: false }],
    ["releasing with the module on", { state: "released" as const }],
  ])("no warning when %s", (_name, over) => {
    render(<CatalogReleaseModal target={target(over)} onClose={noop} onConfirm={vi.fn()} />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  const lostRelease = /a liberação não volta: libere de novo se for o caso/;

  it("removing a release with the module on says it stays on, without the block sentence", () => {
    render(<CatalogReleaseModal target={target({ currentState: "released", state: "default" })} onClose={noop} onConfirm={vi.fn()} />);
    expect(screen.getByRole("note")).toHaveTextContent("O módulo já está ligado e continua ligado.");
    expect(screen.getByRole("note")).not.toHaveTextContent("O bloqueio só impede");
    expect(screen.queryByText(lostRelease)).toBeNull();
  });

  it("leaving a block says an earlier release does not come back", () => {
    render(<CatalogReleaseModal target={target({ currentState: "blocked", state: "default", moduleEnabled: false })} onClose={noop} onConfirm={vi.fn()} />);
    expect(screen.getByRole("dialog")).toHaveTextContent("A empresa passa a seguir o modo geral");
    expect(screen.getByText(lostRelease)).toBeInTheDocument();
    expect(screen.queryByRole("note")).toBeNull();
  });
});
