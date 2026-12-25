import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { ConvexError } from "convex/values";
import { AdminModulesPage, AdminModulesView, type AdminModuleRelease } from "./AdminModulesPage";
import {
  AdminCatalogCard,
  CatalogReleaseDialog,
  CatalogReleaseModal,
  useCatalogReleaseSession,
  type AdminCatalogRelease,
  type CatalogReleaseOrg,
  type CatalogReleaseTarget,
} from "./AdminCatalogCard";

// Only the Convex edge is replaced (containers below); the views never touch it.
const h = vi.hoisted(() => ({
  modules: undefined as unknown,
  mutate: vi.fn<(name: string, args: unknown) => Promise<unknown>>(),
}));

vi.mock("convex/react", async () => {
  const server = await import("convex/server");
  return {
    useQuery: () => ({ modules: h.modules }),
    useMutation: (ref: Parameters<typeof server.getFunctionName>[0]) => (args: unknown) => h.mutate(server.getFunctionName(ref), args),
  };
});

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
    expect(screen.getByText("O catálogo está ligado. Se a empresa desligar, pode ligar de novo.")).toBeInTheDocument();
    expect(buttons()).toEqual([]);
  });

  it.each([
    [false, true, "Esta empresa pode ligar o catálogo."],
    [false, false, "Esta empresa não consegue ligar o catálogo."],
    [true, true, "O catálogo está ligado. Se a empresa desligar, pode ligar de novo."],
    [true, false, "O catálogo está ligado e continua ligado. Se a empresa desligar, não consegue ligar de novo."],
  ])("module on=%s, can enable=%s", (moduleEnabled, canEnable, sentence) => {
    render(<AdminCatalogCard release={release({ moduleEnabled, canEnable })} />);
    expect(screen.getByText(sentence)).toBeInTheDocument();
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

  it.each([
    ["released", true, "O catálogo já está ligado. A liberação garante que a empresa consiga ligar de novo se desligar."],
    ["released", false, "A empresa vai poder ligar o catálogo em Configurações."],
    ["default", true, "Se desligar o catálogo, não consegue ligar de novo."],
  ] as const)("%s with the module on=%s words the consequence", (state, moduleEnabled, sentence) => {
    render(<CatalogReleaseModal target={target({ state, moduleEnabled })} onClose={noop} onConfirm={vi.fn()} />);
    expect(screen.getByRole("dialog")).toHaveTextContent(sentence);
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

describe("ConfirmActionModal errors", () => {
  it("shows the Portuguese fallback for a technical error and moves the focus to it", async () => {
    const onSetMode = vi.fn().mockRejectedValue(new Error("[CONVEX M(x)] [Request ID: y] Server Error"));
    inRouter(<AdminModulesView modules={[catalog()]} onSetMode={onSetMode} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Fechado/ }));
    const dialog = screen.getByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Mudar modo" }));
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("Não foi possível alterar o modo geral.");
    expect(dialog).not.toHaveTextContent(/CONVEX|Request ID|Server Error/);
    await waitFor(() => expect(alert).toHaveFocus());
  });
});

describe("blocking a released company", () => {
  const lost = "A liberação atual sai. Para devolver depois, use Liberar.";
  const target = (currentState: CatalogReleaseTarget["currentState"], state: CatalogReleaseTarget["state"]): CatalogReleaseTarget => ({
    organizationId: "o1" as CatalogReleaseTarget["organizationId"],
    name: "Padaria Exemplo",
    currentState,
    state,
    moduleEnabled: false,
    mode: "selected",
  });

  it("says the current release goes away", () => {
    render(<CatalogReleaseModal target={target("released", "blocked")} onClose={noop} onConfirm={vi.fn()} />);
    expect(screen.getByRole("dialog")).toHaveTextContent(lost);
  });

  it.each([
    ["default", "blocked"],
    ["released", "default"],
  ] as const)("says nothing from %s to %s", (from, to) => {
    render(<CatalogReleaseModal target={target(from, to)} onClose={noop} onConfirm={vi.fn()} />);
    expect(screen.queryByText(lost)).toBeNull();
  });
});

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

/** Esc, backdrop and X: none may close while the write is running. */
async function tryToClose(user: ReturnType<typeof userEvent.setup>) {
  await user.keyboard("{Escape}");
  await user.click(document.querySelector<HTMLElement>(".backdrop-blur-sm")!);
  await user.click(screen.getByRole("button", { name: "Fechar" }));
}

describe("AdminModulesPage (container)", () => {
  beforeEach(() => {
    h.modules = [catalog()];
    h.mutate.mockReset().mockResolvedValue(undefined);
  });

  it.each([
    ["Fechado", "closed"],
    ["Todas as empresas", "all"],
  ])("writes %s only after the confirmation", async (label, mode) => {
    inRouter(<AdminModulesPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: new RegExp(label) }));
    expect(h.mutate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Mudar modo" }));
    expect(h.mutate).toHaveBeenCalledWith("platformModules:setModuleReleaseMode", { module: "catalog", mode });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("calls once on a double click and stays open while pending", async () => {
    const write = deferred();
    h.mutate.mockReturnValue(write.promise);
    inRouter(<AdminModulesPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Fechado/ }));
    await user.dblClick(screen.getByRole("button", { name: "Mudar modo" }));
    expect(h.mutate).toHaveBeenCalledTimes(1);
    await tryToClose(user);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    write.resolve();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("after an error the dialog closes, and the action can be tried again", async () => {
    h.mutate.mockRejectedValueOnce(new ConvexError("Acesso negado"));
    inRouter(<AdminModulesPage />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Fechado/ }));
    await user.click(screen.getByRole("button", { name: "Mudar modo" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Acesso negado");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: /Fechado/ }));
    expect(screen.queryByRole("alert")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Mudar modo" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.mutate).toHaveBeenCalledTimes(2);
  });
});

function CompanyHarness({ org }: { org: CatalogReleaseOrg }) {
  const session = useCatalogReleaseSession(org);
  return (
    <>
      <AdminCatalogCard release={org.catalogRelease} onPick={(state) => session.open({ organizationId: org._id, state })} />
      <CatalogReleaseDialog target={session.snapshot} onClose={session.close} />
    </>
  );
}

describe("company release dialog (container)", () => {
  const organizationId = "o1" as CatalogReleaseOrg["_id"];
  const company = (release: Partial<AdminCatalogRelease> = {}): CatalogReleaseOrg => ({
    _id: organizationId,
    name: "Padaria Exemplo",
    catalogRelease: { state: "default", moduleEnabled: false, canEnable: false, mode: "selected", ...release },
  });
  const confirmIn = (name: string) => within(screen.getByRole("dialog")).getByRole("button", { name });

  beforeEach(() => {
    h.mutate.mockReset().mockResolvedValue(undefined);
  });

  it.each([
    ["default", "Liberar", "released"],
    ["released", "Bloquear", "blocked"],
    ["blocked", "Voltar ao modo geral", "default"],
  ] as const)("from %s, %s writes the target state", async (current, button, state) => {
    render(<CompanyHarness org={company({ state: current })} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: button }));
    await user.click(confirmIn(button));
    expect(h.mutate).toHaveBeenCalledWith("platformModules:setOrgModuleRelease", { organizationId, module: "catalog", state });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("calls once on a double click and stays open while pending", async () => {
    const write = deferred();
    h.mutate.mockReturnValue(write.promise);
    render(<CompanyHarness org={company()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Liberar" }));
    await user.dblClick(confirmIn("Liberar"));
    expect(h.mutate).toHaveBeenCalledTimes(1);
    await tryToClose(user);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    write.resolve();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("after an error the dialog closes, and the action can be tried again", async () => {
    h.mutate.mockRejectedValueOnce(new Error("[CONVEX M(x)] [Request ID: y] Server Error"));
    render(<CompanyHarness org={company()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Liberar" }));
    await user.click(confirmIn("Liberar"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível alterar a liberação do catálogo.");
    await user.click(screen.getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    await user.click(screen.getByRole("button", { name: "Liberar" }));
    await user.click(confirmIn("Liberar"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(h.mutate).toHaveBeenCalledTimes(2);
  });

  it("the text follows a change made elsewhere while the dialog is open", async () => {
    const { rerender } = render(<CompanyHarness org={company()} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Bloquear" }));
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.getByRole("dialog")).not.toHaveTextContent("A liberação atual sai.");
    rerender(<CompanyHarness org={company({ state: "released", moduleEnabled: true })} />);
    expect(screen.getByRole("note")).toHaveTextContent("O módulo já está ligado e continua ligado.");
    expect(screen.getByRole("dialog")).toHaveTextContent("A liberação atual sai.");
  });
});
