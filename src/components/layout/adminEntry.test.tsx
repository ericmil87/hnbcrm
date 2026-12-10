import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { SidebarView } from "./Sidebar";
import { BottomTabBarView } from "./BottomTabBar";
import { groupNavItems, visibleNavItems } from "@/lib/nav";

// The "Administração" entry exists only when the container passes showAdmin (platformAdmin.me = true).
const items = visibleNavItems(() => true, { central: true });
const zero = { inboxUnread: 0, pendingAttention: 0, pausedCampaigns: 0 };

function sidebar(showAdmin?: boolean) {
  render(
    <MemoryRouter>
      <SidebarView
        items={items}
        groups={groupNavItems(items)}
        activeTab="inbox"
        badges={zero}
        collapsed={false}
        orgName="Acme"
        onNavigate={vi.fn()}
        onSignOut={vi.fn()}
        onOpenOrgSwitcher={vi.fn()}
        onOpenAppearance={vi.fn()}
        showAdmin={showAdmin}
      />
    </MemoryRouter>,
  );
}

function sheet(showAdmin?: boolean) {
  render(
    <MemoryRouter>
      <BottomTabBarView
        items={items}
        activeTab="dashboard"
        badges={zero}
        showMore
        orgName="Acme"
        onNavigate={vi.fn()}
        onToggleMore={vi.fn()}
        onOpenOrgSwitcher={vi.fn()}
        onSignOut={vi.fn()}
        theme="whatsapp"
        onOpenAppearance={vi.fn()}
        showAdmin={showAdmin}
      />
    </MemoryRouter>,
  );
}

describe("Administração entry point", () => {
  it("desktop sidebar: link to /admin for admins", () => {
    sidebar(true);
    expect(screen.getByRole("link", { name: "Administração" })).toHaveAttribute("href", "/admin");
  });
  it("desktop sidebar: no trace for non-admins", () => {
    sidebar(false);
    expect(screen.queryByText(/administra/i)).toBeNull();
    expect(screen.queryByRole("link", { name: /administra/i })).toBeNull();
  });
  it("desktop sidebar: absent by default", () => {
    sidebar();
    expect(screen.queryByText(/administra/i)).toBeNull();
  });
  it("mobile Mais sheet: link to /admin for admins", () => {
    sheet(true);
    expect(screen.getByRole("link", { name: "Administração" })).toHaveAttribute("href", "/admin");
  });
  it("mobile Mais sheet: no trace for non-admins", () => {
    sheet(false);
    expect(screen.queryByText(/administra/i)).toBeNull();
  });
  it("mobile Mais sheet: absent by default", () => {
    sheet();
    expect(screen.queryByText(/administra/i)).toBeNull();
  });
});
