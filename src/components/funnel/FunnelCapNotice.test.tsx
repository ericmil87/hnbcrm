import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FunnelCapNotice } from "./FunnelCapNotice";
import { funnelCapNotice } from "@/lib/funnelCap";

describe("FunnelCapNotice", () => {
  it("mostra o texto como status", () => {
    const notice = funnelCapNotice({ loaded: 200, counts: { count: 340, capped: false }, showArchived: false })!;
    render(<FunnelCapNotice notice={notice} />);
    expect(screen.getByRole("status").textContent).toContain("Mostrando os 200 leads mais recentes de 340");
  });
});
