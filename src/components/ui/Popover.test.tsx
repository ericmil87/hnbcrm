import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Popover } from "./Popover";

function Harness({ sheet = false }: { sheet?: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button ref={ref} onClick={() => setOpen((v) => !v)}>
        gatilho
      </button>
      <p>fora</p>
      <Popover open={open} onOpenChange={setOpen} anchor={ref} sheet={sheet} role="dialog" aria-label="Conteúdo">
        <button>dentro</button>
      </Popover>
    </div>
  );
}

describe("Popover", () => {
  it("renderiza em portal no body só quando aberto", async () => {
    const { container } = render(<Harness />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByText("gatilho"));
    const dialog = screen.getByRole("dialog");
    expect(container.contains(dialog)).toBe(false);
    expect(document.body.contains(dialog)).toBe(true);
  });

  it("Esc fecha e devolve o foco ao gatilho", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByText("gatilho"));
    screen.getByText("dentro").focus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("gatilho")).toHaveFocus();
  });

  it("clique fora fecha; clique dentro não", async () => {
    render(<Harness />);
    await userEvent.click(screen.getByText("gatilho"));
    await userEvent.click(screen.getByText("dentro"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    await userEvent.click(screen.getByText("fora"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("modo folha também renderiza e fecha com Esc", async () => {
    render(<Harness sheet />);
    await userEvent.click(screen.getByText("gatilho"));
    expect(screen.getByRole("dialog")).toHaveClass("pb-safe");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("folha: fecha pelo clique no fundo, não pelo touchstart, e restaura a rolagem do body", async () => {
    document.body.style.overflow = "scroll";
    render(<Harness sheet />);
    await userEvent.click(screen.getByText("gatilho"));
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.touchStart(screen.getByText("fora"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("dialog").previousElementSibling!);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.body.style.overflow).toBe("scroll");
    document.body.style.overflow = "";
  });

  it("folha com teclado aberto: segue a área visível e cabe nela (campo e botões acima do teclado)", async () => {
    const vv = Object.assign(new EventTarget(), { height: 420, offsetTop: 180, width: 390 });
    const prevVv = Object.getOwnPropertyDescriptor(window, "visualViewport");
    const prevInner = window.innerHeight;
    Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    try {
      render(<Harness sheet />);
      await userEvent.click(screen.getByText("gatilho"));
      const dialog = screen.getByRole("dialog");
      const layer = dialog.parentElement!;
      expect(layer).toHaveAttribute("data-keyboard", "open");
      expect(layer.style.top).toBe("180px");
      expect(layer.style.height).toBe("420px");
      expect(layer.style.bottom).toBe("auto");
      expect(dialog).toHaveClass("max-h-full");
      expect(dialog).not.toHaveClass("max-h-[80dvh]");
    } finally {
      if (prevVv) Object.defineProperty(window, "visualViewport", prevVv);
      else delete (window as { visualViewport?: unknown }).visualViewport;
      Object.defineProperty(window, "innerHeight", { configurable: true, value: prevInner });
    }
  });

  it("folha com teclado fechado: classes padrão (inset-0, 80dvh), sem estilo inline", async () => {
    render(<Harness sheet />);
    await userEvent.click(screen.getByText("gatilho"));
    const dialog = screen.getByRole("dialog");
    expect(dialog.parentElement).toHaveAttribute("data-keyboard", "closed");
    expect(dialog.parentElement!.getAttribute("style")).toBeNull();
    expect(dialog).toHaveClass("max-h-[80dvh]");
  });

  it("rolagem/resize com foco dentro e âncora fora da tela não fecha; sem foco dentro, fecha", async () => {
    function Field() {
      const [open, setOpen] = useState(true);
      const ref = useRef<HTMLButtonElement>(null);
      return (
        <div>
          <button ref={ref}>gatilho</button>
          <input aria-label="campo" />
          <Popover open={open} onOpenChange={setOpen} anchor={ref} role="dialog" aria-label="Conteúdo">
            <input aria-label="dentro" />
          </Popover>
        </div>
      );
    }
    render(<Field />);
    const rect = { top: -500, bottom: -460, left: 0, right: 40, width: 40, height: 40, x: 0, y: -500, toJSON() {} };
    screen.getByText("gatilho").getBoundingClientRect = () => rect as DOMRect;
    screen.getByLabelText("dentro").focus();
    fireEvent.scroll(window);
    fireEvent(window, new Event("resize"));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    screen.getByLabelText("campo").focus();
    fireEvent.scroll(window);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("fechado, o Esc chega a listeners do document", async () => {
    const seen = vi.fn();
    document.addEventListener("keydown", seen);
    render(<Harness />);
    await userEvent.keyboard("{Escape}");
    document.removeEventListener("keydown", seen);
    expect(seen).toHaveBeenCalled();
  });
});
