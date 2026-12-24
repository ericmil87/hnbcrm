import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProductSendPicker } from "./ProductSendPicker";
import type { Id } from "../../../convex/_generated/dataModel";

const search = vi.hoisted(() => ({ result: undefined as unknown }));

vi.mock("convex/react", () => ({
  useQuery: () => search.result,
  useMutation: () => async () => null,
  useAction: () => async () => null,
}));

afterEach(() => {
  search.result = undefined;
  vi.unstubAllGlobals();
});

function renderPicker() {
  render(
    <MemoryRouter>
      <ProductSendPicker
        organizationId={"org1" as Id<"organizations">}
        conversationId={"conv1" as Id<"conversations">}
        open
        onClose={() => {}}
        interceptNotOnWhatsapp={() => false}
      />
    </MemoryRouter>,
  );
}

describe("ProductSendPicker: texto de exemplo da busca", () => {
  it.each([
    [true, "Buscar"],
    [false, "Buscar por nome, marca ou código"],
  ])("tela estreita = %s", (narrow, placeholder) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: narrow && query === "(max-width: 639px)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    renderPicker();
    expect(screen.getByRole("searchbox")).toHaveAttribute("placeholder", placeholder);
  });
});

describe("ProductSendPicker: linha do item no celular", () => {
  it("dá a largura ao nome e desce o preço abaixo de sm, sem mudar o desktop", () => {
    search.result = {
      currency: "BRL",
      products: [
        {
          _id: "p1",
          code: "C1",
          name: "Consultoria de implantação",
          priceCents: 18000,
          priceMode: "from",
          availability: "available",
          visible: true,
          variants: [],
          imageUrls: [],
        },
      ],
    };
    renderPicker();

    const name = screen.getByText("Consultoria de implantação");
    expect(name).toHaveClass("block", "truncate", "sm:line-clamp-2", "sm:whitespace-normal");
    const text = name.closest("button") as HTMLElement;
    expect(text).toHaveClass("min-w-0", "sm:flex-1");

    const price = screen.getByText(/A partir de/);
    expect(price).toHaveClass("whitespace-nowrap");
    expect(price.parentElement).toHaveClass("tabular-nums", "sm:text-right");
    expect(text).not.toContainElement(price);
    // Same column wrapper: stacked on the phone, side by side from `sm` up.
    expect(price.parentElement?.parentElement).toBe(text.parentElement);
    expect(text.parentElement).toHaveClass("flex-col", "min-w-0", "flex-1", "sm:flex-row", "sm:items-center");
  });
});
