import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../../convex/_generated/dataModel";
import { renderWithRouter } from "@/test/render";

const state = vi.hoisted(() => ({ viewAll: true }));

vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    if (name === "catalogSettings:getSettings") return { released: false };
    if (name === "organizations:getUserOrganizations") return [{ _id: "org1", settings: {} }];
    return [{ orderId: "order1", code: "A1", displayStatus: "sold", units: 2, totalCents: 1000, updatedAt: 0 }];
  },
}));
vi.mock("@/hooks/useOrgModules", () => ({ useOrgModules: () => ({ modules: { catalog: true } }) }));
vi.mock("@/hooks/useOrgTimezone", () => ({ useOrgTimezone: () => "America/Sao_Paulo" }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (category: string, level: string) => state.viewAll && category === "inbox" && level === "view_all",
  }),
}));

import { CustomerOrdersBlock } from "./CustomerOrdersBlock";

const render = () =>
  renderWithRouter(
    <CustomerOrdersBlock organizationId={"org1" as Id<"organizations">} leadId={"lead1" as Id<"leads">} />,
  );

describe("pedidos do cliente", () => {
  beforeEach(() => {
    state.viewAll = true;
  });

  it("quem vê a aba Pedidos abre o pedido pela linha", () => {
    render();
    expect(screen.getByRole("button", { name: /Pedido A1/ })).toBeInTheDocument();
  });

  it("sem inbox view_all a linha é só leitura", () => {
    state.viewAll = false;
    render();
    expect(screen.getByText("Pedido A1")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
