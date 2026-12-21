import { describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { createRef } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StageEditPopover } from "./StageEditPopover";
import type { Stage } from "./types";

let mobile = false;
vi.mock("@/hooks/useMediaQuery", () => ({ useMediaQuery: () => mobile }));

const stage = { _id: "s1", name: "Proposta", color: "#3B82F6" } as unknown as Stage;

function setup(over: Partial<Stage> = {}) {
  const onUpdate = vi.fn();
  const anchor = createRef<HTMLElement>();
  const el = document.createElement("button");
  document.body.appendChild(el);
  (anchor as { current: HTMLElement | null }).current = el;
  render(
    <StageEditPopover
      stage={{ ...stage, ...over }}
      anchor={anchor}
      onClose={vi.fn()}
      onUpdate={onUpdate}
      onDelete={vi.fn()}
    />
  );
  return { onUpdate };
}

describe("StageEditPopover › aviso de sem contato", () => {
  it("ligar manda attentionAfterDays: 7 e desligar manda null", async () => {
    const { onUpdate } = setup();
    await userEvent.click(screen.getByRole("switch", { name: "Avisar quando ficar sem contato nosso" }));
    expect(onUpdate).toHaveBeenCalledWith("s1", { attentionAfterDays: 7 });
  });

  it("com o aviso ligado, desligar manda null", async () => {
    const { onUpdate } = setup({ attentionAfterDays: 10 });
    await userEvent.click(screen.getByRole("switch"));
    expect(onUpdate).toHaveBeenCalledWith("s1", { attentionAfterDays: null });
  });

  it("etapa de perda não oferece o aviso", () => {
    setup({ isClosedLost: true });
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getByText("Etapas de ganho e de perda não têm aviso de sem contato.")).toBeInTheDocument();
  });
});

describe("StageEditPopover › mobile", () => {
  it("vira folha e não fecha com scroll ao focar o campo de dias", async () => {
    mobile = true;
    const onClose = vi.fn();
    const anchor = { current: document.createElement("button") };
    document.body.appendChild(anchor.current);
    render(
      <StageEditPopover
        stage={{ ...stage, attentionAfterDays: 7 } as Stage}
        anchor={anchor}
        onClose={onClose}
        onUpdate={vi.fn()}
        onDelete={vi.fn()}
      />
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveClass("pb-safe");
    expect(dialog).not.toHaveClass("w-72");
    const input = screen.getByLabelText("Após");
    input.focus();
    fireEvent.scroll(window);
    fireEvent(window, new Event("resize"));
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Excluir etapa" }));
    expect(screen.getByText("Excluir", { selector: "button" })).toBeInTheDocument();
    mobile = false;
  });
});
