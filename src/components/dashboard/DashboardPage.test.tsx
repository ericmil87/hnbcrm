import { render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { ConvexProvider } from "convex/react";
import { describe, expect, it, vi } from "vitest";
import { dashboardAnswers, ORG, REAL_ESTATE_12 } from "@/test/dashboardFixtures";
import { fakeConvexClient } from "@/test/fakeConvexClient";
import { DashboardPage } from "./DashboardPage";

vi.mock("@/components/DashboardOverview", () => ({ DashboardOverview: () => <p>Painel atual</p> }));

function open(access?: unknown) {
  const over = access === undefined ? {} : { "reports:getAccess": access };
  const fake = fakeConvexClient((name, args) => {
    if (name === "reports:getAccess" && access === "loading") return undefined;
    return dashboardAnswers({ account: REAL_ESTATE_12 }, over)(name, args);
  });
  const router = createMemoryRouter(
    [{ element: <Outlet context={{ organizationId: ORG }} />, children: [{ path: "*", element: <DashboardPage /> }] }],
    { initialEntries: ["/app/painel"] },
  );
  render(
    <ConvexProvider client={fake.client}>
      <RouterProvider router={router} />
    </ConvexProvider>,
  );
  return fake;
}
const access = (patch: object) => ({ enabled: true, access: "team", canSeeTeam: true, reports: "hidden", memberId: "m50", ...patch });

describe("porta do Painel novo", () => {
  it.each([
    ["desligado", access({ enabled: false })],
    ["carregando", "loading"],
    ["com erro", new Error("função não existe")],
    ["sem acesso", access({ access: "none" })],
  ])("%s mostra o Painel atual, sem leitura nova", async (_, value) => {
    const fake = open(value);
    expect(await screen.findByText("Painel atual")).toBeInTheDocument();
    expect(fake.watching()).toEqual(["reports:getAccess"]);
    expect(fake.reads).toEqual([]);
  });

  it("ligado mostra as três camadas no lugar do atual", async () => {
    const fake = open();
    expect(await screen.findByRole("region", { name: "Precisa de você" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByText("Painel atual")).not.toBeInTheDocument();
    await waitFor(() => expect(fake.reads.map((r) => r.name)).toContain("team:getTeamPeriod"));
  });
});
