import { render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { CatalogPage } from "./CatalogPage";

let released = false;
let manages = true;
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0]) =>
    getFunctionName(ref) === "orgModules:getModuleReleases" ? { catalog: released } : undefined,
}));
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  useOutletContext: () => ({ organizationId: "org1" }),
}));
vi.mock("@/hooks/useOrgModules", () => ({ useOrgModules: () => ({ modules: { catalog: false }, isLoading: false }) }));
vi.mock("@/hooks/usePermissions", () => ({ usePermissions: () => ({ can: () => manages }) }));

const open = () => render(<MemoryRouter><CatalogPage /></MemoryRouter>);

describe("CatalogPage com o módulo desligado", () => {
  it.each([
    [true, true, true],
    [true, false, false],
    [false, true, false],
  ])("liberado %s, pode ligar %s: convite %s", (isReleased, canManage, invites) => {
    released = isReleased;
    manages = canManage;
    open();
    expect(screen.getByText("O catálogo está desligado")).toBeInTheDocument();
    expect(screen.queryByText("Abrir configurações") !== null).toBe(invites);
    expect(screen.queryByText(/ainda não está disponível/) !== null).toBe(!isReleased);
  });
});
