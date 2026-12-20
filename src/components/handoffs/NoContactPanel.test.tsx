import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NoContactPanel, NoContactTabContent, type NoContactAttentionData } from "./NoContactPanel";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 20, 12);

type Lead = NoContactAttentionData["groups"][number]["leads"][number];
const lead = (over: Partial<Omit<Lead, "leadId">> & { leadId: string; title: string }) =>
  ({ kind: "no_team_contact", sinceAt: NOW - 9 * DAY, ...over }) as unknown as Lead;

function data(over: Partial<NoContactAttentionData> = {}): NoContactAttentionData {
  return {
    groups: [
      {
        boardId: "b1",
        boardName: "Vendas",
        stageId: "st1",
        stageName: "Proposta",
        stageColor: "#3B82F6",
        attentionAfterDays: 7,
        count: 2,
        truncated: false,
        leads: [
          lead({ leadId: "l1", title: "Casa no centro", contactName: "Maria Souza", assigneeName: "Carlos", kind: "customer_waiting", sinceAt: NOW - 3 * DAY }),
          lead({ leadId: "l2", title: "Apto 301", sinceAt: NOW - 1000 }),
        ],
      },
      {
        boardId: "b1",
        boardName: "Vendas",
        stageId: "st2",
        stageName: "Visita",
        stageColor: "#22C55E",
        attentionAfterDays: 1,
        count: 0,
        truncated: false,
        leads: [],
      },
    ],
    total: 2,
    totalTruncated: false,
    configuredStageCount: 2,
    ...over,
  } as unknown as NoContactAttentionData;
}

function setup(d: NoContactAttentionData, canEditStages = true) {
  const onOpenLead = vi.fn();
  const onGoToFunnel = vi.fn();
  render(<NoContactPanel data={d} now={NOW} canEditStages={canEditStages} onOpenLead={onOpenLead} onGoToFunnel={onGoToFunnel} />);
  return { onOpenLead, onGoToFunnel };
}

describe("NoContactPanel", () => {
  it("agrupa por etapa com cabeçalho, contagem e prazo", () => {
    setup(data());
    const group = screen.getByRole("region", { name: "Vendas · Proposta" });
    expect(within(group).getByText("2")).toBeInTheDocument();
    expect(within(group).getByText("aviso após 7 dias")).toBeInTheDocument();
    const empty = screen.getByRole("region", { name: "Vendas · Visita" });
    expect(within(empty).getByText("aviso após 1 dia")).toBeInTheDocument();
    expect(within(empty).getByText("Ninguém passou do prazo nesta etapa.")).toBeInTheDocument();
  });

  it("linha: título, contato, responsável e frase de tempo por tipo", () => {
    setup(data());
    expect(screen.getByText("Maria Souza · Carlos")).toBeInTheDocument();
    expect(screen.getByText("Cliente aguardando há 3 d")).toBeInTheDocument();
    expect(screen.getByText("Sem responsável")).toBeInTheDocument();
    expect(screen.getByText("Sem contato nosso há menos de 1 dia")).toBeInTheDocument();
  });

  it("abre o lead pelo toque na linha (alvo de 44 px)", async () => {
    const { onOpenLead } = setup(data());
    const btn = screen.getByRole("button", { name: /Casa no centro/ });
    expect(btn.className).toContain("min-h-[72px]");
    await userEvent.click(btn);
    expect(onOpenLead).toHaveBeenCalledWith("l1");
  });

  it("grupo cortado mostra N+", () => {
    const d = data();
    d.groups[0].count = 50;
    d.groups[0].truncated = true;
    setup(d);
    expect(within(screen.getByRole("region", { name: "Vendas · Proposta" })).getByText("50+")).toBeInTheDocument();
  });

  it("nenhuma etapa configurada: ensina a ligar e leva ao funil para quem edita etapas", async () => {
    const { onGoToFunnel } = setup(data({ groups: [], total: 0, configuredStageCount: 0 }));
    expect(screen.getByText(/Ligue o aviso na edição de uma etapa do funil/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Ir ao funil" }));
    expect(onGoToFunnel).toHaveBeenCalled();
  });

  it("nenhuma etapa configurada, sem permissão de editar: só texto", () => {
    setup(data({ groups: [], total: 0, configuredStageCount: 0 }), false);
    expect(screen.queryByRole("button", { name: "Ir ao funil" })).toBeNull();
    expect(screen.getByText("Quem administra o funil pode ligar o aviso.")).toBeInTheDocument();
  });

  it("configurado e ninguém atrasado: estado positivo", () => {
    setup(data({ total: 0, configuredStageCount: 2 }));
    expect(screen.getByText("Ninguém sem contato")).toBeInTheDocument();
    expect(screen.getByText("Nenhum lead passou do prazo nas 2 etapas com aviso ligado.")).toBeInTheDocument();
  });

  it("lista cortada com zero visível não diz que ninguém está sem contato", () => {
    const d = data({ total: 0, totalTruncated: true });
    d.groups[0].leads = [];
    d.groups[0].count = 0;
    d.groups[0].truncated = true;
    setup(d);
    expect(screen.queryByText("Ninguém sem contato")).toBeNull();
    const group = screen.getByRole("region", { name: "Vendas · Proposta" });
    expect(within(group).getByText("0+")).toBeInTheDocument();
    expect(within(group).queryByText("Ninguém passou do prazo nesta etapa.")).toBeNull();
    expect(within(group).getByText(/Lista parcial/)).toBeInTheDocument();
    expect(screen.getByText(/A lista não cobre todas as etapas ou todos os leads/)).toBeInTheDocument();
  });

  it("grupo vazio e não cortado continua dizendo que ninguém passou do prazo", () => {
    setup(data());
    expect(screen.queryByText(/Lista parcial/)).toBeNull();
  });

  it("sem grupos e cortado (quadro com etapas demais): não diz que nenhuma etapa tem aviso", () => {
    setup(data({ groups: [], total: 0, totalTruncated: true, configuredStageCount: 0 }));
    expect(screen.queryByText("Nenhuma etapa com aviso ligado")).toBeNull();
    expect(screen.queryByText("Ninguém sem contato")).toBeNull();
    expect(screen.getByText("Nem todos os funis e etapas foram conferidos. Abra o funil para ver tudo.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ir ao funil" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Configurar o aviso nas etapas" })).toBeInTheDocument();
  });

  it("o mesmo estado, sem permissão de editar etapas: só o botão de abrir o funil", () => {
    setup(data({ groups: [], total: 0, totalTruncated: true, configuredStageCount: 0 }), false);
    expect(screen.getByRole("button", { name: "Ir ao funil" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Configurar o aviso nas etapas" })).toBeNull();
  });
});

describe("NoContactTabContent", () => {
  const base = { now: NOW, canEditStages: false, onOpenLead: vi.fn(), onGoToFunnel: vi.fn() };

  it("relógio inválido: pede para conferir a data em vez de girar", () => {
    render(<NoContactTabContent {...base} clockInvalid data={undefined} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Confira a data e a hora do aparelho.");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("carregando com relógio certo: não mostra o aviso de data", () => {
    render(<NoContactTabContent {...base} clockInvalid={false} data={undefined} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
