import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from "react-router";
import { getFunctionName } from "convex/server";

const { queries } = vi.hoisted(() => ({ queries: {} as Record<string, unknown> }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn().mockResolvedValue(null) }),
  useQuery: (ref: never, args: unknown) => (args === "skip" ? undefined : queries[getFunctionName(ref)]),
  useMutation: () => vi.fn().mockResolvedValue(null),
}));
vi.mock("@/hooks/useAgendaAccess", () => ({ useAgendaAccess: () => ({ canEdit: true, canManage: true, canView: true, isLoading: false }) }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true, isLoading: false }) }));
vi.mock("@/hooks/useOrgTimezone", () => ({ useOrgTimezone: () => "America/Sao_Paulo" }));

import { AgendaPageView } from "./AgendaPageView";

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{loc.search}</output>;
}

function renderPage(route: string) {
  const router = createMemoryRouter(
    [
      {
        path: "/app/calendario",
        element: (
          <>
            <Outlet context={{ organizationId: "org1" }} />
            <Where />
          </>
        ),
        children: [{ index: true, element: <AgendaPageView /> }],
      },
    ],
    { initialEntries: [route] }
  );
  return render(<RouterProvider router={router} />);
}

const dialog = (name: string) => screen.findByRole("dialog", { name, hidden: true }, { timeout: 8000 });

describe("AgendaPageView: horário aberto POR CIMA da fila de Pendências (?appt= e ?pendencias= juntos)", () => {
  beforeEach(() => {
    for (const k of Object.keys(queries)) delete queries[k];
    queries["schedulingConfig:getConfig"] = { enabled: true, resources: [], services: [], closures: [], settings: {} };
    queries["scheduling:getAppointment"] = null;
  });

  it("o detalhe vem DEPOIS da fila no DOM, a fila fica inerte e o detalhe interativo", async () => {
    renderPage("/app/calendario?pendencias=1&appt=a1");
    const queue = await dialog("Pendências");
    const detail = await dialog("Horário marcado");
    const all = screen.getAllByRole("dialog", { hidden: true });
    expect(all.indexOf(queue)).toBeLessThan(all.indexOf(detail));
    // O `inert` entra no efeito que registra a camada de cima: sob carga pode vir um tique depois de o diálogo aparecer.
    await waitFor(() => expect(queue.parentElement).toHaveAttribute("inert"));
    expect(detail.parentElement).not.toHaveAttribute("inert");
  });

  it("Esc fecha só o detalhe: `?appt=` sai da URL, a fila continua e volta a ser interativa", async () => {
    renderPage("/app/calendario?pendencias=1&appt=a1");
    await dialog("Horário marcado");
    await userEvent.keyboard("{Escape}");
    expect(screen.getByTestId("where")).toHaveTextContent("?pendencias=1");
    expect(screen.getByTestId("where")).not.toHaveTextContent("appt=");
    const queue = await dialog("Pendências");
    expect(screen.queryByRole("dialog", { name: "Horário marcado", hidden: true })).toBeNull();
    expect(queue.parentElement).not.toHaveAttribute("inert");
  });
});

describe("AgendaPageView: ?nova=1 (atalho 'Marcar horário' do Painel)", () => {
  beforeEach(() => {
    for (const k of Object.keys(queries)) delete queries[k];
    queries["schedulingConfig:getConfig"] = { enabled: true, resources: [], services: [], closures: [], settings: {} };
  });

  it("abre a escolha do cliente direto e tira `?nova=` da URL (voltar não reabre a folha)", async () => {
    renderPage("/app/calendario?nova=1");
    await dialog("Marcar horário");
    expect(screen.getByTestId("where")).not.toHaveTextContent("nova=");
  });

  it("sem o parâmetro, a folha não abre", async () => {
    renderPage("/app/calendario");
    await screen.findByRole("toolbar", { name: "Agenda" });
    expect(screen.queryByRole("dialog", { name: "Marcar horário", hidden: true })).toBeNull();
  });
});
