import { screen } from "@testing-library/react";
import { Outlet } from "react-router";
import { render } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReportsAccessResult } from "@/hooks/useReportsAccess";
import { ReportsEntry } from "./ReportsEntry";

const state = vi.hoisted(() => ({ access: undefined as unknown }));
vi.mock("@/hooks/useReportsAccess", () => ({ useReportsAccess: () => state.access }));
vi.mock("@/components/central/CentralPage", () => ({ CentralPage: () => <p>tela de antes</p> }));
vi.mock("./ReportsPage", () => ({ ReportsPage: () => <p>tela nova</p> }));

const access = (over: Partial<ReportsAccessResult> = {}) => ({ enabled: true, access: "team", canSeeTeam: true, reports: "on", memberId: "m1", ...over });

function show(value: unknown) {
  state.access = value;
  const router = createMemoryRouter([{ element: <Outlet context={{ organizationId: "org1" }} />, children: [{ path: "*", element: <ReportsEntry /> }] }]);
  return render(<RouterProvider router={router} />);
}

describe("ReportsEntry", () => {
  beforeEach(() => (state.access = undefined));

  it.each([
    ["carregando", undefined],
    ["erro", null],
    ["interruptor desligado", access({ enabled: false })],
    ["desligado, com plano que não inclui", access({ enabled: false, reports: "needs_plan" as const })],
  ])("%s: a tela de antes", (_name, value) => {
    show(value);
    expect(screen.getByText("tela de antes")).toBeInTheDocument();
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
    expect(screen.queryByText(/plano/i)).not.toBeInTheDocument();
    unmount();
    show(access({ access: "none" }));
    expect(screen.getByText("Você não tem permissão para ver relatórios.")).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
