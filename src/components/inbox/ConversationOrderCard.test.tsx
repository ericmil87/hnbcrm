import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { renderWithRouter } from "@/test/render";

const state = vi.hoisted(() => ({
  viewAll: true,
  currency: "BRL",
  totalCents: 30000,
  orderName: "",
  organizations: [] as unknown[],
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "catalogSettings:getSettings"
      ? { released: false }
      : getFunctionName(ref) === state.orderName
      ? {
          orderId: "order1",
          status: "sent",
          // Spanish on purpose: the header must not depend on the text of the summary.
          summaryText: "Su pedido:\n1x Producto de ejemplo: R$ 999,00\nImporte: R$ 999,00",
          totalCents: state.totalCents,
          updatedAt: 0,
        }
      : [{ _id: "org1", settings: { currency: state.currency } }],
  useMutation: () => vi.fn(),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (category: string, level: string) => state.viewAll && category === "inbox" && level === "view_all",
  }),
}));

import { ConversationOrderCard } from "./ConversationOrderCard";

async function renderOpen() {
  renderWithRouter(
    <ConversationOrderCard
      organizationId={"org1" as Id<"organizations">}
      conversationId={"conv1" as Id<"conversations">}
      canReply
    />,
  );
  await userEvent.click(screen.getByRole("button", { expanded: false }));
}

describe("cartão de pedido na conversa", () => {
  beforeEach(() => {
    state.orderName = getFunctionName(api.catalogOrders.getForConversation);
    state.viewAll = true;
    state.currency = "BRL";
    state.totalCents = 30000;
  });

  it("mostra o total a partir de totalCents, não do texto do resumo", async () => {
    await renderOpen();
    expect(screen.getByRole("button", { expanded: true })).toHaveTextContent(/Total R\$\s300,00/);
  });

  it("usa a moeda da organização", async () => {
    state.currency = "USD";
    await renderOpen();
    expect(screen.getByRole("button", { expanded: true })).toHaveTextContent(/Total US\$\s300,00/);
  });

  it("sem item de preço fixo, mostra que não há total", async () => {
    state.totalCents = 0;
    await renderOpen();
    expect(screen.getByRole("button", { expanded: true })).toHaveTextContent("Sem total");
  });

  it("quem vê todas as conversas tem o link para o pedido", async () => {
    await renderOpen();
    expect(screen.getByRole("link", { name: "Ver detalhes" })).toHaveAttribute(
      "href",
      expect.stringContaining("aba=pedidos&pedido=order1"),
    );
  });

  it("sem inbox view_all não há link, mas concluir continua", async () => {
    state.viewAll = false;
    await renderOpen();
    expect(screen.queryByRole("link", { name: "Ver detalhes" })).toBeNull();
    expect(screen.getByRole("button", { name: "Concluir" })).toBeInTheDocument();
  });
});
