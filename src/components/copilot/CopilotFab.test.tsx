import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { Id } from "../../../convex/_generated/dataModel";

const { useQuery } = vi.hoisted(() => ({ useQuery: vi.fn() }));
vi.mock("convex/react", () => ({ useQuery }));

import { CopilotFab } from "./CopilotFab";

const org = "org1" as Id<"organizations">;

describe("CopilotFab: selo de propostas abertas", () => {
  beforeEach(() => useQuery.mockReset());

  it("conta as propostas e diz o número no nome do botão", () => {
    useQuery.mockReturnValue(2);
    render(<CopilotFab onOpen={() => {}} organizationId={org} />);
    expect(screen.getByRole("button", { name: "Abrir Copiloto: 2 propostas para confirmar" })).toHaveTextContent("2");
  });

  it("singular, e 9+ no teto", () => {
    useQuery.mockReturnValue(1);
    const view = render(<CopilotFab onOpen={() => {}} organizationId={org} />);
    expect(screen.getByRole("button", { name: "Abrir Copiloto: 1 proposta para confirmar" })).toBeInTheDocument();
    useQuery.mockReturnValue(10);
    view.rerender(<CopilotFab onOpen={() => {}} organizationId={org} />);
    expect(screen.getByRole("button", { name: "Abrir Copiloto: mais de 9 propostas esperando" })).toHaveTextContent("9+");
  });

  it("sem propostas não há selo; sem empresa não assina", () => {
    useQuery.mockReturnValue(undefined);
    render(<CopilotFab onOpen={() => {}} />);
    expect(screen.getByRole("button", { name: "Abrir Copiloto" })).toHaveTextContent("");
    expect(useQuery.mock.calls[0][1]).toBe("skip");
  });
});
