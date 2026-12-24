import { describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../../convex/_generated/dataModel";
import { renderWithRouter } from "@/test/render";
import { CatalogOrdersTab } from "./CatalogOrdersTab";

const summary = vi.hoisted(() => ({
  currency: "BRL", soldCents: 0, soldCount: 0, averageCents: 0, created: 0, createdSold: 0, partial: false,
  recommendationCents: 0, pairingCents: 0, teamCents: 0, recommendationUnits: 0, pairingUnits: 0, teamUnits: 0, topProducts: [],
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) =>
    args !== "skip" && getFunctionName(ref) === "catalogOrders:getSalesSummary" ? summary : undefined,
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: () => {} }),
  useMutation: () => vi.fn(),
}));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock("@/hooks/useOrgTimezone", () => ({ useOrgTimezone: () => "America/Sao_Paulo" }));
vi.mock("./CatalogOrderDetailSheet", () => ({ CatalogOrderDetailSheet: () => null }));

describe("aba Pedidos", () => {
  it("no celular os cartões empilham o ícone sobre o texto, para o rótulo caber", () => {
    renderWithRouter(<CatalogOrdersTab organizationId={"org1" as Id<"organizations">} currency="BRL" />);
    for (const label of ["Vendas", "Pedidos vendidos", "Ticket médio", "Conversão"]) {
      expect(screen.getByText(label).parentElement?.parentElement).toHaveClass("flex-col", "sm:flex-row");
    }
  });
});
