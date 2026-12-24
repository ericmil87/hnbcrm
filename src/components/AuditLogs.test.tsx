import { beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithRouter } from "@/test/render";

type Page = { logs: unknown[]; hasMore: boolean; nextCursor: string | null };
const state = vi.hoisted(() => ({ pages: {} as Record<string, Page> }));

vi.mock("convex/react", () => ({
  useQuery: (_ref: unknown, args: Record<string, unknown> | "skip") =>
    args === "skip" ? undefined : "cursor" in args ? state.pages[String(args.cursor ?? "inicio")] : { actors: [], actions: [], entityTypes: [] },
}));
vi.mock("react-router", async (orig) => ({
  ...(await orig<typeof import("react-router")>()),
  useOutletContext: () => ({ organizationId: "org1" }),
}));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: () => {} }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => true }) }));

import { AuditLogs } from "./AuditLogs";

const log = (id: string, description: string) => ({
  _id: id, action: "update", entityType: "lead", entityId: "l1", severity: "low", actorType: "human", actorName: "Ana", description, createdAt: Date.now(),
});
const next = () => screen.queryByRole("button", { name: "Próximo" });

describe("paginação da auditoria", () => {
  beforeEach(() => {
    state.pages = {};
  });

  it("página vazia com mais registros a seguir continua navegável, para a frente e para trás", async () => {
    state.pages = {
      inicio: { logs: [], hasMore: true, nextCursor: "c1" },
      c1: { logs: [log("1", "Alterou o lead de exemplo")], hasMore: true, nextCursor: "c2" },
      c2: { logs: [], hasMore: false, nextCursor: null },
    };
    renderWithRouter(<AuditLogs />);
    await userEvent.click(next()!);
    expect(screen.getByText("Página 2")).toBeInTheDocument();
    await userEvent.click(next()!);
    expect(next()).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Anterior" }));
    expect(screen.getByText("Página 2")).toBeInTheDocument();
  });

  it("sem registro nenhum não mostra paginação", () => {
    state.pages = { inicio: { logs: [], hasMore: false, nextCursor: null } };
    renderWithRouter(<AuditLogs />);
    expect(next()).toBeNull();
  });
});
