import { fireEvent, screen } from "@testing-library/react";
import { Outlet } from "react-router";
import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import type { ReportsAccessResult } from "@/hooks/useReportsAccess";
import { ReportsEntry } from "./ReportsEntry";

const state = vi.hoisted(() => ({ access: undefined as unknown, role: "admin", canView: true, loading: false, memberScope: false, crash: null as Error | null, asked: 0, hotel: true }));
vi.mock("@/hooks/useReportsAccess", () => ({ useReportsAccess: () => state.access }));
vi.mock("@/hooks/useHospitalityInbox", () => ({ useHotelReports: () => state.hotel }));
vi.mock("@/components/central/CentralPage", () => ({ CentralPage: () => <p>tela de antes</p> }));
vi.mock("./ReportsPage", () => ({
  ReportsPage: () => {
    if (state.crash) throw state.crash;
    return <p>tela nova</p>;
  },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => {
    state.asked += 1;
    return { role: state.role, isLoading: state.loading, can: (category: string, level: string) => category === "reports" && level === "view" && state.canView };
  },
}));
vi.mock("@/hooks/useOrgModules", () => ({ useOrgModules: () => ({ modules: { memberScope: state.memberScope }, isLoading: false }) }));

const access = (over: Partial<ReportsAccessResult> = {}) => ({ enabled: true, access: "team", canSeeTeam: true, reports: "on", memberId: "m1", ...over });

function show(value: unknown) {
  state.access = value;
  const router = createMemoryRouter([{ element: <Outlet context={{ organizationId: "org1" }} />, children: [{ path: "*", element: <ReportsEntry /> }] }]);
  return render(<RouterProvider router={router} />);
}

describe("ReportsEntry", () => {
  beforeEach(() => void Object.assign(state, { access: undefined, role: "admin", canView: true, loading: false, memberScope: false, crash: null, asked: 0, hotel: true }));
  afterEach(() => vi.restoreAllMocks());

  it.each([
    ["carregando", undefined],
    ["erro", null],
    ["interruptor desligado", access({ enabled: false })],
    ["desligado, com plano que não inclui", access({ enabled: false, reports: "needs_plan" as const })],
  ])("%s: a tela de antes", (_name, value) => {
    show(value);
    expect(screen.getByText("tela de antes")).toBeInTheDocument();
    expect(state.asked).toBe(0);
  });

  it.each([
    ["carregando", undefined, false],
    ["erro", null, true],
    ["interruptor desligado", access({ enabled: false }), true],
  ])("conta que não é de hotelaria, %s: nunca a tela de antes", (_name, value, notice) => {
    state.hotel = false;
    show(value);
    expect(screen.queryByText("tela de antes")).not.toBeInTheDocument();
    expect(!!screen.queryByRole("heading", { name: "Os relatórios ainda não estão disponíveis nesta conta." })).toBe(notice);
  });

  it("conta que não é de hotelaria, ligado: a tela nova assume", async () => {
    state.hotel = false;
    show(access());
    expect(await screen.findByText("tela nova")).toBeInTheDocument();
  });

  it("ligado: a tela nova", async () => {
    show(access());
    expect(await screen.findByText("tela nova")).toBeInTheDocument();
    expect(screen.queryByText("tela de antes")).not.toBeInTheDocument();
  });

  it("pode ligar: convite que abre a seção certa das configurações", () => {
    show(access({ reports: "can_enable" }));
    expect(screen.getByRole("heading", { name: "Ligue os Relatórios" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir configurações" })).toHaveAttribute("href", "/app/configuracoes?secao=central");
  });

  it("precisa de plano: diz o plano que o servidor mandou", () => {
    show(access({ reports: "needs_plan", upgradeTo: "escala" }));
    expect(screen.getByText(/Relatórios está no plano Escala/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver planos" })).toHaveAttribute("href", "/app/configuracoes?secao=billing");
  });

  it("escondido e sem permissão não falam de plano nem de cobrança", () => {
    const { unmount } = show(access({ reports: "hidden" }));
    expect(screen.getByRole("heading", { name: "Relatórios desligados" })).toBeInTheDocument();
    expect(screen.getByText("Fale com um administrador da conta.")).toBeInTheDocument();
    expect(screen.queryByText(/plano/i)).not.toBeInTheDocument();
    unmount();
    show(access({ access: "none" }));
    expect(screen.getByText("Você não tem permissão para ver relatórios.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it.each(["on", "can_enable", "needs_plan"] as const)("sem reports:view (o servidor responde \"a própria ficha\"), com %s: sem permissão", (reports) => {
    state.canView = false;
    show(access({ access: "self", canSeeTeam: false, reports }));
    expect(screen.getByText("Você não tem permissão para ver relatórios.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("enquanto a permissão carrega, não monta a página nem nega", () => {
    Object.assign(state, { loading: true, canView: false });
    show(access());
    expect(screen.queryByText("tela nova")).not.toBeInTheDocument();
    expect(screen.queryByText(/permissão/)).not.toBeInTheDocument();
  });

  it.each([new Error("[CONVEX Q(dashboardLayouts:get)] Permissão insuficiente"), new ConvexError("Você não tem acesso aos relatórios.")])(
    "recusa por permissão numa consulta da página: sem permissão, nunca a mensagem crua",
    async (error) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      state.crash = error;
      show(access());
      expect(await screen.findByText("Você não tem permissão para ver relatórios.")).toBeInTheDocument();
      expect(screen.queryByText(/CONVEX/)).not.toBeInTheDocument();
    }
  );

  it("outra falha tem frase nossa e nova tentativa", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.crash = new Error("[CONVEX Q(boards:getBoards)] Server Error");
    show(access());
    expect(await screen.findByText("Não foi possível abrir os relatórios")).toBeInTheDocument();
    expect(screen.queryByText(/CONVEX/)).not.toBeInTheDocument();
    state.crash = null;
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("tela nova")).toBeInTheDocument();
  });

  it("carteira restrita: um aviso só, com o caminho do Painel", () => {
    Object.assign(state, { memberScope: true, role: "agent" });
    show(access({ access: "self", canSeeTeam: false }));
    expect(screen.getByRole("heading", { name: "Relatórios mostram a conta toda" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir o Painel" })).toHaveAttribute("href", "/app/painel");
    expect(screen.queryByText("tela nova")).not.toBeInTheDocument();
  });

  it("a carteira não restringe a gestão", async () => {
    Object.assign(state, { memberScope: true, role: "manager" });
    show(access());
    expect(await screen.findByText("tela nova")).toBeInTheDocument();
  });
});
