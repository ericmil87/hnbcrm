import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SupportThread } from "./SupportThread";
import { SupportComposer } from "./SupportComposer";
import { SupportStatusBadge } from "./SupportStatusBadge";

// Optional props added for the /admin inbox; the defaults must keep the customer side unchanged.
describe("support pieces: admin variants", () => {
  const base = { _id: "m", authorType: "support" as const, authorName: "Eric", body: "texto", createdAt: 1, isMine: true, files: [] };

  it("thread: only messages flagged internal get the note surface and label", () => {
    render(<SupportThread messages={[{ ...base, _id: "a" }, { ...base, _id: "b", body: "interna", internal: true }]} />);
    expect(screen.getAllByText("Nota interna — o cliente não vê")).toHaveLength(1);
    expect(screen.getByText("interna").closest("div")?.className).toMatch(/border-dashed/);
    expect(screen.getByText("texto").closest("div")?.className).not.toMatch(/border-dashed/);
  });

  it("status badge: default labels are the customer's, `labels` overrides", () => {
    const { rerender } = render(<SupportStatusBadge status="waiting_customer" />);
    expect(screen.getByText("Aguardando você")).toBeInTheDocument();
    rerender(<SupportStatusBadge status="waiting_customer" labels={{ open: "a", waiting_customer: "Aguardando cliente", resolved: "c", closed: "d" }} />);
    expect(screen.getByText("Aguardando cliente")).toBeInTheDocument();
  });

  it("composer: defaults are unchanged; variant, labels and the secondary action are opt-in", async () => {
    const props = { value: "oi", onChange: vi.fn(), onSend: vi.fn(), attachments: [], onPickFiles: vi.fn(), onRemoveFile: vi.fn() };
    const { rerender } = render(<SupportComposer {...props} />);
    expect(screen.getByRole("textbox", { name: "Sua resposta" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Enviar" })).toBeInTheDocument();
    expect(screen.getAllByRole("button").filter((b) => b.textContent === "Enviar e resolver")).toHaveLength(0);

    const onSecondary = vi.fn();
    rerender(<SupportComposer {...props} variant="internal" fieldLabel="Nota" sendLabel="Salvar nota" toolbar={<p>barra</p>} secondaryAction={{ label: "Enviar e resolver", onClick: onSecondary }} />);
    expect(screen.getByText("barra")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Nota" }).closest("form")?.className).toMatch(/border-dashed/);
    await userEvent.setup().click(screen.getByRole("button", { name: "Enviar e resolver" }));
    expect(onSecondary).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Salvar nota" })).toBeInTheDocument();
  });
});
