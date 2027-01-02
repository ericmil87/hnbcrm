import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithRouter } from "@/test/render";
import { AGENDA_ONLY_PERMISSIONS, DEFAULT_PERMISSIONS, hasPermission, type PermissionCategory, type Permissions } from "../../convex/lib/permissions";

const state = vi.hoisted(() => ({
  permissions: null as unknown,
  access: null as unknown,
  queryArgs: [] as unknown[],
}));

vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: unknown) => {
    state.queryArgs.push(args);
    return args === "skip" ? undefined : [];
  },
}));
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  useOutletContext: () => ({ organizationId: "org1" }),
}));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: () => {} }));
vi.mock("@/hooks/useReportsAccess", () => ({ useReportsAccess: () => state.access }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    isLoading: state.permissions === null,
    member: null,
    can: (c: PermissionCategory, l: string) => !!state.permissions && hasPermission(state.permissions as Permissions, c, l),
  }),
}));
vi.mock("@/components/team/InviteMemberModal", () => ({ InviteMemberModal: () => null }));
vi.mock("@/components/team/MemberDetailSlideOver", () => ({ MemberDetailSlideOver: () => null }));
vi.mock("@/components/guards/PermissionGate", () => ({ PermissionGate: () => null }));

import { TeamPage } from "./TeamPage";

const denied = () => screen.queryByText("Você não tem permissão para ver a equipe. Peça a um administrador.");

describe("TeamPage pelo endereço direto", () => {
  beforeEach(() => {
    state.permissions = AGENDA_ONLY_PERMISSIONS;
    state.access = { enabled: false, canSeeTeam: false };
    state.queryArgs = [];
  });

  it("sem team:view mostra a recusa e não lê a equipe", () => {
    renderWithRouter(<TeamPage />);
    expect(denied()).toBeInTheDocument();
    expect(state.queryArgs.every((a) => a === "skip")).toBe(true);
  });

  it("com team:view abre a tela", () => {
    state.permissions = DEFAULT_PERMISSIONS.manager;
    renderWithRouter(<TeamPage />);
    expect(denied()).toBeNull();
    expect(screen.getByRole("heading", { name: "Equipe" })).toBeInTheDocument();
  });

  it("quem vê os números da equipe entra mesmo sem team:view", () => {
    state.access = { enabled: true, canSeeTeam: true };
    renderWithRouter(<TeamPage />);
    expect(denied()).toBeNull();
    expect(screen.getByRole("heading", { name: "Equipe" })).toBeInTheDocument();
  });

  it("carregando as permissões não pisca a recusa", () => {
    state.permissions = null;
    renderWithRouter(<TeamPage />);
    expect(denied()).toBeNull();
  });
});
