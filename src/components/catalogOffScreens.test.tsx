import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import type { Id } from "../../convex/_generated/dataModel";
import { renderWithRouter } from "@/test/render";

const state = vi.hoisted(() => ({
  catalog: false,
  mounted: [] as { name: string; props: Record<string, unknown> }[],
  queries: [] as string[],
}));

// Stable references, as Convex gives: a new object per render would loop the screens' effects.
const convex = vi.hoisted(() => {
  const noop = () => Promise.resolve();
  return {
    noop,
    // One-off reads (the pipeline snapshot) stay loading.
    client: { query: () => new Promise(() => {}), mutation: noop },
    results: {
      "contacts:getContactWithLeads": { _id: "contact1", organizationId: "org1", firstName: "Contato", leads: [] },
      "leads:getLead": { _id: "lead1", currency: "USD" },
      "dashboard:getOverviewHeader": { organizationName: "Org", teamMemberCount: 1 },
      "teamMembers:getCurrentTeamMember": { _id: "member1", name: "Pessoa" },
      "organizations:getUserOrganizations": [{ _id: "org1", settings: { currency: "USD" } }],
    } as Record<string, unknown>,
  };
});
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    const name = getFunctionName(ref);
    state.queries.push(name);
    return convex.results[name];
  },
  useMutation: () => convex.noop,
  useAction: () => convex.noop,
  useConvex: () => convex.client,
}));
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  useOutletContext: () => ({ organizationId: "org1" }),
}));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: () => {} }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true, role: "admin" }) }));
vi.mock("@/hooks/useOrgModules", async (orig) => ({
  ...(await orig<typeof import("@/hooks/useOrgModules")>()),
  useOrgModules: () => ({ modules: { catalog: state.catalog }, isLoading: false, anyEnabled: false }),
}));

const stub = vi.hoisted(() => (name: string) => (props: Record<string, unknown>) => {
  state.mounted.push({ name, props });
  return null;
});
vi.mock("@/components/catalog/orders/CatalogSalesShortcut", () => ({ CatalogSalesShortcut: stub("sales") }));
vi.mock("@/components/catalog/orders/CustomerOrdersBlock", () => ({ CustomerOrdersBlock: stub("orders") }));
vi.mock("@/components/catalog/CatalogExportModal", () => ({ CatalogExportModal: stub("export") }));
vi.mock("@/components/inbox/ProductSendPicker", () => ({ ProductSendPicker: stub("picker") }));

// Neighbor blocks of the two detail screens: not what is under test.
vi.mock("@/components/inbox/central/LeadCentralSection", () => ({ LeadCentralSection: () => null }));
vi.mock("@/components/agenda/detail/AppointmentsBlock", () => ({ AppointmentsBlock: () => null }));
vi.mock("@/components/leads/detail/LeadContactBlock", () => ({ LeadContactBlock: () => <p>bloco do contato</p> }));
vi.mock("@/components/leads/detail/LeadOwnerStageBlock", () => ({ LeadOwnerStageBlock: () => null }));
vi.mock("@/components/leads/detail/LeadBasicsBlock", () => ({ LeadBasicsBlock: () => null }));
vi.mock("@/components/leads/detail/LeadCustomFieldsBlock", () => ({ LeadCustomFieldsBlock: () => null }));
vi.mock("@/components/leads/detail/LeadQualificationBlock", () => ({ LeadQualificationBlock: () => null }));
vi.mock("@/components/leads/detail/LeadDocumentsBlock", () => ({ LeadDocumentsBlock: () => null }));
vi.mock("@/components/contacts/detail/ContactInfoTab", () => ({ ContactInfoTab: () => <p>aba de dados</p> }));
vi.mock("@/components/contacts/detail/ContactOptOutControl", () => ({ ContactOptOutControl: () => null }));

import { DashboardOverview } from "./DashboardOverview";
import { LeadDetailsTab } from "./leads/detail/LeadDetailsTab";
import { ContactDetailPanel } from "./contacts/detail/ContactDetailPanel";
import { DataSection } from "./settings/DataSection";
import { Composer } from "./inbox/Composer";
import { ConversationInteractionProvider, useInteractionState } from "./inbox/conversationInteraction";

function ComposerInConversation() {
  return (
    <ConversationInteractionProvider value={useInteractionState()}>
      <Composer organizationId={org} conversationId={"conv1" as Id<"conversations">} canReply />
    </ConversationInteractionProvider>
  );
}

const org = "org1" as Id<"organizations">;

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const mounted = (name: string) => state.mounted.filter((m) => m.name === name);
const catalogQueries = () => state.queries.filter((name) => name.startsWith("catalog"));

const SCREENS: { title: string; name: string; element: () => React.ReactElement; rendered: () => HTMLElement }[] = [
  { title: "painel inicial", name: "sales", element: () => <DashboardOverview />, rendered: () => screen.getByText("Leads ativos") },
  {
    title: "ficha do lead",
    name: "orders",
    element: () => <LeadDetailsTab leadId={"lead1" as Id<"leads">} organizationId={org} />,
    rendered: () => screen.getByText("bloco do contato"),
  },
  {
    title: "ficha do contato",
    name: "orders",
    element: () => <ContactDetailPanel contactId={"contact1" as Id<"contacts">} onClose={() => {}} />,
    rendered: () => screen.getByText("aba de dados"),
  },
  { title: "composer", name: "picker", element: () => <ComposerInConversation />, rendered: () => screen.getByRole("textbox") },
];

describe("telas existentes e o módulo de catálogo", () => {
  beforeEach(() => {
    state.mounted = [];
    state.queries = [];
  });

  describe.each(SCREENS)("$title", ({ name, element, rendered }) => {
    it("desligado: não monta nem assina nada do catálogo", async () => {
      state.catalog = false;
      renderWithRouter(element());
      await settle();
      expect(rendered()).toBeInTheDocument();
      expect(mounted(name)).toHaveLength(0);
      expect(catalogQueries()).toEqual([]);
    });

    it("ligado: monta o componente", async () => {
      state.catalog = true;
      renderWithRouter(element());
      await vi.waitFor(() => expect(mounted(name).length).toBeGreaterThan(0));
    });
  });

  it("a ficha do contato passa a moeda da organização ao bloco", async () => {
    state.catalog = true;
    renderWithRouter(<ContactDetailPanel contactId={"contact1" as Id<"contacts">} onClose={() => {}} />);
    await vi.waitFor(() => expect(mounted("orders").length).toBeGreaterThan(0));
    expect(mounted("orders")[0].props.currency).toBe("USD");
  });

  it("Dados: desligado não oferece exportar produtos; ligado abre a janela", async () => {
    const name = /produtos/i;
    state.catalog = false;
    const off = renderWithRouter(<DataSection organizationId={org} />);
    expect(screen.queryByRole("button", { name })).toBeNull();
    expect(mounted("export")).toHaveLength(0);
    off.unmount();

    state.catalog = true;
    renderWithRouter(<DataSection organizationId={org} />);
    await userEvent.click(screen.getByRole("button", { name }));
    await vi.waitFor(() => expect(mounted("export").length).toBeGreaterThan(0));
  });
});
