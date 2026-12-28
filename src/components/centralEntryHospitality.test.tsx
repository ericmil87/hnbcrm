import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import type { Id } from "../../convex/_generated/dataModel";
import { useNavModules } from "@/hooks/useNavModules";
import { renderWithRouter } from "@/test/render";
import { DashboardOverview } from "./DashboardOverview";

const state = vi.hoisted(() => ({ orgs: [] as Record<string, unknown>[], access: undefined as unknown }));

// Referências estáveis, como o Convex entrega: objeto novo a cada render prende os efeitos das telas em laço.
const stable = vi.hoisted(() => {
  const noop = () => Promise.resolve();
  return {
    noop,
    client: { query: () => new Promise(() => {}), mutation: noop },
    header: { organizationName: "Conta Exemplo", teamMemberCount: 1 },
    member: { _id: "member1", name: "Pessoa" },
    modules: { modules: { central: true }, isLoading: false, anyEnabled: true },
    permissions: { can: () => true, role: "admin" },
  };
});

vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args === "skip") return undefined;
    switch (getFunctionName(ref)) {
      case "organizations:getUserOrganizations":
        return state.orgs;
      case "dashboard:getOverviewHeader":
        return stable.header;
      case "teamMembers:getCurrentTeamMember":
        return stable.member;
      default:
        return undefined;
    }
  },
  useMutation: () => stable.noop,
  useAction: () => stable.noop,
  useConvex: () => stable.client,
}));
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  useOutletContext: () => ({ organizationId: "org1" }),
}));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: () => {} }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => stable.permissions }));
vi.mock("@/hooks/useReportsAccess", () => ({ useReportsAccess: () => state.access }));
vi.mock("@/hooks/useOrgModules", async (orig) => ({
  ...(await orig<typeof import("@/hooks/useOrgModules")>()),
  useOrgModules: () => stable.modules,
}));

const off = { enabled: false, access: "team", reports: "on" };
const nav = () => renderHook(() => useNavModules("org1" as Id<"organizations">)).result.current.central;

describe("entradas da tela Central por ramo", () => {
  const org = (hotelReports?: boolean) => [{ _id: "org1", ...(hotelReports === undefined ? {} : { hotelReports }) }];
  beforeEach(() => void Object.assign(state, { orgs: org(), access: off }));

  it.each([
    ["hotel ou quem já usava", true, true],
    ["campo ausente (como hoje)", undefined, true],
    ["ligada pela op, sem ser hotel", false, false],
  ])("%s: menu e atalho do Painel", (_name, hotelReports, visible) => {
    state.orgs = org(hotelReports);
    expect(nav()).toBe(visible);
    renderWithRouter(<DashboardOverview />);
    expect(screen.getByText("Leads ativos")).toBeInTheDocument();
    expect(!!screen.queryByText(/Reservas, receita/)).toBe(visible);
  });

  it("com REPORTS_V2 ligada o menu segue o servidor", () => {
    Object.assign(state, { orgs: org(false), access: { ...off, enabled: true } });
    expect(nav()).toBe(true);
  });
});
