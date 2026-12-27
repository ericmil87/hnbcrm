import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithRouter } from "@/test/render";
import type { Id } from "../../../convex/_generated/dataModel";
import { WIDGET_IDS } from "../../../convex/lib/widgetCatalog";
import { CARD_COPY } from "./cardCopy";
import { CardFrame } from "./CardFrame";
import { CardGrid } from "./CardGrid";
import type { CardProps } from "./registry";

describe("CardFrame", () => {
  it("mostra conteúdo, avisos e o link da lista", () => {
    renderWithRouter(
      <CardFrame title="Leads novos" definition="Leads criados no período." truncated measuredSince={Date.UTC(2026, 10, 13, 12)} listHref="/app/funil">
        186
      </CardFrame>
    );
    expect(screen.getByRole("region", { name: "Leads novos" })).toHaveTextContent("186");
    expect(screen.getByText(/limite de leitura/)).toBeInTheDocument();
    expect(screen.getByText("Medido desde 13/11/2026")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver lista" })).toHaveAttribute("href", "/app/funil");
  });

  it('o "i" abre a definição', () => {
    renderWithRouter(<CardFrame title="Leads novos" definition="Leads criados no período." />);
    expect(screen.queryByText("Leads criados no período.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "O que este cartão conta" }));
    expect(screen.getByText("Leads criados no período.")).toBeInTheDocument();
  });

  it.each([
    ["empty", "Sem movimento neste período. Tente um período maior."],
    ["forbidden", "Você não tem permissão para ver este número."],
  ] as const)("estado %s esconde o conteúdo", (status, text) => {
    renderWithRouter(
      <CardFrame title="Vendas" definition="x" status={status}>
        11
      </CardFrame>
    );
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText("11")).not.toBeInTheDocument();
  });

  it("carregando marca a moldura como ocupada", () => {
    renderWithRouter(<CardFrame title="Vendas" definition="x" status="loading" />);
    expect(screen.getByRole("region", { name: "Vendas" })).toHaveAttribute("aria-busy", "true");
  });
});

describe("CardGrid", () => {
  it("pula cartão sem componente ou desconhecido e corrige tamanho não permitido", () => {
    const { container } = renderWithRouter(
      <CardGrid
        organizationId={"org" as Id<"organizations">}
        period={{ from: "2026-12-01", to: "2026-12-07" }}
        filters={{}}
        components={{ response_time: ({ size }: CardProps) => <p>cartão {size}</p> }}
        items={[
          { widgetId: "response_time", size: "G" },
          { widgetId: "new_leads", size: "P" },
          { widgetId: "cartao_do_futuro", size: "M" },
        ]}
      />
    );
    expect(screen.getByText("cartão P")).toBeInTheDocument();
    expect(container.querySelectorAll("[data-size]")).toHaveLength(1);
  });
});

describe("textos dos cartões", () => {
  it("todo cartão do catálogo tem título, pergunta e definição", () => {
    for (const id of WIDGET_IDS) {
      const copy = CARD_COPY[id];
      expect(copy.title && copy.question && copy.definition, id).toBeTruthy();
    }
  });
});
