import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithRouter } from "@/test/render";
import { resolveLabels } from "../../../../convex/lib/orgLabels";
import { CatalogSalesView } from "./CatalogSalesCard";

const labels = resolveLabels({ industry: "clinica" });

describe("vendas do catálogo", () => {
  const data = { currency: "BRL", soldCents: 123_450, soldCount: 3, partial: false };
  it("valor e pedidos do mês, com a lista dos mesmos pedidos", () => {
    renderWithRouter(<CatalogSalesView status="ready" data={data} labels={labels} />);
    expect((screen.getByRole("region").textContent ?? "").replace(/\u00a0/g, " ")).toContain("R$ 1.234,50");
    expect(screen.getByText("3 pedidos fechados")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver lista" })).toHaveAttribute("href", "/app/catalogo?aba=pedidos&situacao=vendidos");
  });

  it("nenhum pedido tem frase própria, e a leitura cortada avisa", () => {
    const empty = renderWithRouter(<CatalogSalesView status="ready" data={{ ...data, soldCents: 0, soldCount: 0 }} labels={labels} />);
    expect(screen.getByText("Nenhum pedido do catálogo fechado este mês.")).toBeInTheDocument();
    empty.unmount();
    renderWithRouter(<CatalogSalesView status="ready" data={{ ...data, partial: true }} labels={labels} />);
    expect(screen.getByText(/contam só uma parte/)).toBeInTheDocument();
  });

  it("carregando, erro com nova tentativa e sem permissão", () => {
    const loading = renderWithRouter(<CatalogSalesView status="loading" labels={labels} />);
    expect(screen.getByRole("region")).toHaveAttribute("aria-busy", "true");
    loading.unmount();
    const failed = renderWithRouter(<CatalogSalesView status="error" labels={labels} onRetry={() => {}} />);
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    failed.unmount();
    renderWithRouter(<CatalogSalesView status="forbidden" labels={labels} />);
    expect(screen.getByText("Você não tem permissão para ver este número.")).toBeInTheDocument();
  });
});
