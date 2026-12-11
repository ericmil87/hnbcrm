import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FEATURE_KEYS } from "../../../convex/lib/platformFeatureCatalog";
import { AdminUsageView, type FeatureUsageData } from "./AdminUsagePage";
import { OrgFeatureUsageView } from "./OrgFeatureUsageCard";

const NOW = Date.UTC(2026, 11, 11, 18);
const noop = () => undefined;

const fleet = (over: Record<string, Partial<{ orgs: number; volume: number; volumeUnit: string }>> = {}): FeatureUsageData => ({
  computedAt: Date.UTC(2026, 11, 11, 10, 10),
  totalOrgs: 38,
  features: FEATURE_KEYS.map((key) => ({ key, orgs: 0, volume: null, volumeUnit: null, ...over[key] })),
});

describe("AdminUsageView", () => {
  it("shows a spinner while loading, never numbers", () => {
    render(<AdminUsageView now={NOW} data={undefined} sort="catalogo" onSortChange={noop} />);
    expect(screen.getByRole("heading", { name: "Uso por funcionalidade" })).toBeInTheDocument();
    expect(screen.queryByText(/de 38/)).toBeNull();
  });

  it("never computed: empty state, no zeros", () => {
    render(<AdminUsageView now={NOW} data={{ computedAt: null, totalOrgs: 0, features: [] }} sort="catalogo" onSortChange={noop} />);
    expect(screen.getByText("Ainda não medido")).toBeInTheDocument();
    expect(screen.queryByText(/0%/)).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("renders the measured line, one card per group and adoption numbers", () => {
    render(<AdminUsageView now={NOW} data={fleet({ tasks: { orgs: 12 } })} sort="catalogo" onSortChange={noop} />);
    expect(screen.getByText(/Medido em 11\/12\/2026 07:10 · 38 empresas \(sem contas de demonstração\)/)).toBeInTheDocument();
    for (const t of ["Canais", "IA", "Mensagens e campanhas", "Agenda", "Trabalho do dia a dia", "Integrações", "Conta e equipe"]) {
      expect(screen.getByRole("heading", { name: t, level: 2 })).toBeInTheDocument();
    }
    const work = screen.getByRole("heading", { name: "Trabalho do dia a dia" }).closest("section") as HTMLElement;
    const row = within(work).getByText("Tarefas e lembretes").closest("li") as HTMLElement;
    expect(within(row).getByText("12 de 38")).toBeInTheDocument();
    expect(within(row).getByText("32%")).toBeInTheDocument();
  });

  it("warns about failed orgs and stale measurements, quietly absent otherwise", () => {
    const { rerender } = render(<AdminUsageView now={NOW} data={fleet()} sort="catalogo" onSortChange={noop} />);
    expect(screen.queryByText(/não puderam ser medidas/)).toBeNull();
    expect(screen.queryByText(/Medição desatualizada/)).toBeNull();
    rerender(<AdminUsageView now={NOW + 40 * 3_600_000} data={{ ...fleet(), failedOrgs: 3 }} sort="catalogo" onSortChange={noop} />);
    expect(screen.getByText("3 empresas não puderam ser medidas nesta rodada")).toBeInTheDocument();
    expect(screen.getByText("Medição desatualizada: a última rodada foi em 11/12 07:10")).toBeInTheDocument();
  });

  it("keeps a zero-adoption feature visible and muted", () => {
    render(<AdminUsageView now={NOW} data={fleet({ tasks: { orgs: 12 } })} sort="catalogo" onSortChange={noop} />);
    const work = screen.getByRole("heading", { name: "Trabalho do dia a dia" }).closest("section") as HTMLElement;
    const row = within(work).getByText("Projetos de tarefas").closest("li") as HTMLElement;
    expect(within(row).getByText("0 de 38")).toBeInTheDocument();
    expect(within(row).getByText("Projetos de tarefas")).toHaveClass("text-text-muted");
  });

  it("shows fleet volume with its unit", () => {
    render(<AdminUsageView now={NOW} data={fleet({ ai_attendances_month: { orgs: 9, volume: 1240, volumeUnit: "attendances_month" } })} sort="catalogo" onSortChange={noop} />);
    expect(screen.getByText("1.240 atendimentos no mês")).toBeInTheDocument();
  });

  it("ranks most and least used lists", () => {
    render(<AdminUsageView now={NOW} data={fleet({ tasks: { orgs: 30 }, whatsapp_connected: { orgs: 25 } })} sort="catalogo" onSortChange={noop} />);
    const top = screen.getByRole("heading", { name: "Mais usadas" }).closest("section") as HTMLElement;
    const items = within(top).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Tarefas e lembretes");
    expect(items[1]).toHaveTextContent("WhatsApp conectado");
    const bottom = screen.getByRole("heading", { name: "Menos usadas" }).closest("section") as HTMLElement;
    expect(within(bottom).getAllByRole("listitem")).toHaveLength(5);
  });

  it("sort toggle reports the choice and reorders inside the group", async () => {
    const onSort = vi.fn();
    const data = fleet({ messenger_connected: { orgs: 7 } });
    const { rerender } = render(<AdminUsageView now={NOW} data={data} sort="catalogo" onSortChange={onSort} />);
    await userEvent.click(screen.getByRole("radio", { name: "Mais usadas" }));
    expect(onSort).toHaveBeenCalledWith("adocao");
    const channelRows = () => {
      const sec = screen.getByRole("heading", { name: "Canais", level: 2 }).closest("section") as HTMLElement;
      return within(sec).getAllByRole("listitem").map((li) => li.querySelector("p")?.textContent);
    };
    expect(channelRows()[0]).toBe("WhatsApp conectado");
    rerender(<AdminUsageView now={NOW} data={data} sort="adocao" onSortChange={onSort} />);
    expect(channelRows()[0]).toBe("Messenger conectado");
  });

  it("zero total shows the dash instead of a percent", () => {
    render(<AdminUsageView now={NOW} data={{ ...fleet(), totalOrgs: 0 }} sort="catalogo" onSortChange={noop} />);
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
    expect(screen.queryByText("0%")).toBeNull();
  });
});

describe("OrgFeatureUsageView", () => {
  const row = (key: string, over = {}) => ({ key, inUse: false, volume: null, capped: false, lastUsedAt: null, ...over });

  it("loading and never computed", () => {
    const { rerender } = render(<OrgFeatureUsageView data={undefined} now={NOW} />);
    expect(screen.getByRole("heading", { name: "Uso por funcionalidade" })).toBeInTheDocument();
    rerender(<OrgFeatureUsageView data={{ computedAt: null, features: [] }} now={NOW} />);
    expect(screen.getByText(/Ainda não medido/)).toBeInTheDocument();
    rerender(<OrgFeatureUsageView data={{ computedAt: NOW, features: [] }} now={NOW} />);
    expect(screen.getByText(/Ainda não medido/)).toBeInTheDocument();
  });

  it("shows capped volume, last use and muted features out of use", () => {
    const features = FEATURE_KEYS.map((k) => (k === "api_keys" ? row(k, { inUse: true, volume: 25, capped: true, lastUsedAt: NOW - 3 * 86_400_000 }) : row(k)));
    render(<OrgFeatureUsageView data={{ computedAt: NOW, features }} now={NOW} />);
    const li = screen.getByText("Chaves de integração").closest("li") as HTMLElement;
    expect(li).toHaveTextContent("25+ chaves · último uso há 3 dias");
    expect(li).toHaveTextContent("Em uso:");
    const off = screen.getByText("Integração em uso").closest("li") as HTMLElement;
    expect(off).toHaveTextContent("Sem uso:");
    expect(screen.getByText("Integração em uso")).toHaveClass("text-text-muted");
    expect(screen.getByText("1 de 5 em uso")).toBeInTheDocument();
  });
});
