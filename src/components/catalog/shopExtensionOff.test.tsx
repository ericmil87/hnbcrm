import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { Id } from "../../../convex/_generated/dataModel";
import { ConversationOrderCard } from "@/components/inbox/ConversationOrderCard";
import { CatalogSalesShortcut } from "@/components/catalog/orders/CatalogSalesShortcut";
import { CustomerOrdersBlock } from "@/components/catalog/orders/CustomerOrdersBlock";
import { renderWithRouter } from "@/test/render";

const state = vi.hoisted(() => ({
  shop: undefined as boolean | undefined,
  released: true,
  queried: [] as string[],
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref);
    if (args === "skip") return undefined;
    state.queried.push(name);
    if (name === "catalogSettings:getSettings") return { released: state.released };
    if (name === "organizations:getUserOrganizations") {
      const catalog = state.shop === undefined ? {} : { extensions: { shop: state.shop } };
      return [{ _id: "org1", settings: { currency: "BRL", catalog } }];
    }
    if (name === "catalogOrders:getForConversation") {
      return { orderId: "order1", status: "sent", summaryText: "1x Exemplo", totalCents: 1000, updatedAt: 0 };
    }
    if (name === "catalogOrders:getSalesSummary") return { soldCents: 1000, soldCount: 1, currency: "BRL" };
    return [{ orderId: "order1", code: "A1", displayStatus: "sold", units: 1, totalCents: 1000, updatedAt: 0 }];
  },
  useMutation: () => vi.fn(),
}));
vi.mock("@/hooks/useOrgModules", () => ({ useOrgModules: () => ({ modules: { catalog: true } }) }));
vi.mock("@/hooks/useOrgTimezone", () => ({ useOrgTimezone: () => "America/Sao_Paulo" }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true }) }));

const organizationId = "org1" as Id<"organizations">;
const renderAll = () =>
  renderWithRouter(
    <>
      <ConversationOrderCard organizationId={organizationId} conversationId={"conv1" as Id<"conversations">} canReply />
      <CustomerOrdersBlock organizationId={organizationId} leadId={"lead1" as Id<"leads">} />
      <CustomerOrdersBlock organizationId={organizationId} contactId={"c1" as Id<"contacts">} />
      <CatalogSalesShortcut organizationId={organizationId} />
    </>,
  );
const orderQueries = () => state.queried.filter((name) => name.startsWith("catalogOrders:"));

describe("extensão Loja", () => {
  beforeEach(() => {
    state.shop = undefined;
    state.released = true;
    state.queried = [];
  });

  it.each([
    ["desligada", false],
    ["nunca escolhida em quem foi liberado", undefined],
  ])("%s: nada de pedido aparece nem é consultado", (_label, shop) => {
    state.shop = shop;
    const { container } = renderAll();
    expect(container).toHaveTextContent("");
    expect(orderQueries()).toEqual([]);
  });

  it.each([
    ["ligada", true, true],
    ["nunca escolhida em quem já usava o catálogo antes da liberação", undefined, false],
  ])("%s: cartão, blocos e atalho aparecem", (_label, shop, released) => {
    state.shop = shop;
    state.released = released;
    renderAll();
    expect(screen.getByText(/Total R\$/)).toBeInTheDocument();
    expect(screen.getAllByText("Pedido A1")).toHaveLength(2);
    expect(screen.getByText("Vendas pelo catálogo este mês")).toBeInTheDocument();
  });
});
