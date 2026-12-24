import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { getFunctionName } from "convex/server";
import { api } from "../../convex/_generated/api";

const state = vi.hoisted(() => ({ catalog: false, calls: [] as { ref: unknown; args: unknown }[] }));

vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    state.calls.push({ ref, args });
    // The order card only reads the order with the Shop extension on.
    const name = getFunctionName(ref as Parameters<typeof getFunctionName>[0]);
    if (name === "catalogSettings:getSettings") return { released: false };
    if (name === "organizations:getUserOrganizations") return [{ _id: "org1", settings: {} }];
    return undefined;
  },
  useMutation: () => vi.fn(),
}));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: () => {} }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock("@/hooks/useVisualViewport", () => ({ useChatFrame: () => ({}) }));
vi.mock("@/hooks/useInboxFilters", () => ({
  useInboxFilters: () => ({
    showArchived: false,
    centralModules: { catalog: state.catalog },
    centralEnabled: false,
    conversationLabels: [],
  }),
}));
vi.mock("@/hooks/useConversationList", () => ({
  useConversationList: () => ({ conversations: [], validConversations: [] }),
}));
vi.mock("@/hooks/useConversationSelection", () => ({
  useConversationSelection: () => ({ selectedConversation: "conv1", showMessages: true, currentConversation: null }),
}));
vi.mock("@/hooks/useBulkConversationSelection", () => ({
  useBulkConversationSelection: () => ({ selectedIds: new Set(), confirmBulk: null }),
}));
vi.mock("@/components/inbox/useConversationHeaderState", () => ({ useConversationHeaderState: () => ({}) }));
vi.mock("@/components/inbox/useGroupMode", () => ({
  useGroupMode: () => ({ isGroupConversation: false }),
}));
vi.mock("@/components/inbox/InboxOverlays", () => ({
  InboxOverlays: () => null,
  useInboxOverlays: () => ({ groupPanels: {} }),
}));
vi.mock("@/components/inbox/conversationInteraction", () => ({
  ConversationInteractionProvider: ({ children }: { children: React.ReactNode }) => children,
  useInteractionState: () => ({}),
}));
vi.mock("@/components/inbox/AttentionBanner", () => ({ usePendingAttentionCount: () => 0 }));
vi.mock("@/components/inbox/InboxListColumn", () => ({ InboxListColumn: () => null }));
vi.mock("@/components/inbox/ConversationThread", () => ({ ConversationThread: () => <p>thread</p> }));
vi.mock("@/components/inbox/Composer", () => ({ Composer: () => null }));
vi.mock("@/components/onboarding/SpotlightTooltip", () => ({ SpotlightTooltip: () => null }));

import { Inbox } from "./Inbox";

function renderInbox() {
  const router = createMemoryRouter([
    { path: "/", element: <Outlet context={{ organizationId: "org1" }} />, children: [{ index: true, element: <Inbox /> }] },
  ]);
  return render(<RouterProvider router={router} />);
}

const orderCalls = () => {
  const name = getFunctionName(api.catalogOrders.getForConversation);
  return state.calls.filter((c) => getFunctionName(c.ref as Parameters<typeof getFunctionName>[0]) === name);
};

/** Lets the lazy chunk resolve and Suspense retry. */
const settle = () =>
  act(async () => {
    await import("@/components/inbox/ConversationOrderCard");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

describe("Inbox e o cartão de pedido", () => {
  beforeEach(() => {
    state.calls = [];
  });

  // Runs first so the lazy chunk is already loaded when the "off" case renders.
  it("com o catálogo ligado, assina o pedido da conversa", async () => {
    state.catalog = true;
    renderInbox();
    await settle();
    expect(orderCalls().length).toBeGreaterThan(0);
    expect(orderCalls()[0].args).toEqual({ conversationId: "conv1" });
  });

  it("com o catálogo desligado, não assina o pedido", async () => {
    state.catalog = false;
    renderInbox();
    await settle();
    expect(screen.getByText("thread")).toBeInTheDocument();
    expect(orderCalls()).toHaveLength(0);
  });
});
