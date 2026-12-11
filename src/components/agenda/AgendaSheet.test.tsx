import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AgendaSheet } from "./AgendaSheet";

describe("AgendaSheet", () => {
  it("cabeçalho próprio fixo (sticky top-0, fundo opaco) com título e Fechar de 44 px; o do Modal fica escondido", async () => {
    const onClose = vi.fn();
    render(
      <AgendaSheet open onClose={onClose} title="Marcar horário">
        <p>corpo</p>
      </AgendaSheet>
    );
    const dialog = screen.getByRole("dialog", { name: "Marcar horário" });
    expect(dialog.className).toContain("[&>div:first-child]:hidden");
    const own = screen.getAllByRole("heading", { name: "Marcar horário" }).find((h) => h.parentElement?.className.includes("sticky"));
    expect(own?.parentElement?.className).toContain("sticky top-0");
    expect(own?.parentElement?.className).toContain("bg-surface-overlay");
    const close = own!.parentElement!.querySelector("button")!;
    expect(close.className).toContain("min-h-11");
    await userEvent.click(close);
    expect(onClose).toHaveBeenCalled();
  });
});
