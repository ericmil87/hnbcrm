import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeFunctionReference } from "convex/server";
import { renderWithRouter } from "@/test/render";
import type { Id } from "../../../convex/_generated/dataModel";
import { resolveLabels } from "../../../convex/lib/orgLabels";
import { WIDGET_CATALOG, WIDGET_IDS, type CardGroup } from "../../../convex/lib/widgetCatalog";
import { cardCopy, cardGroupCopy } from "./cardCopy";
import { CardDataProvider, CARD_DATA_STALE_MS, useCardData, useCardQuery, type CardQueryClient } from "./CardDataProvider";
import { CardFrame } from "./CardFrame";
import { CardGrid, type CardGridProps } from "./CardGrid";
import { loneMediumIndex } from "./layout";
import { lazyCard, type CardProps } from "./registry";

const page = {
  organizationId: "org" as Id<"organizations">,
  period: { from: "2026-12-01", to: "2026-12-07" },
  filters: {},
  canSeeTeam: true,
} satisfies Partial<CardGridProps>;

describe("CardFrame", () => {
  it("mostra conteúdo, avisos e o link da lista", () => {
    renderWithRouter(
      <CardFrame title="Leads novos" definition="Leads criados no período." truncated measuredSince="2026-11-13" listHref="/app/funil">
        186
      </CardFrame>
    );
    expect(screen.getByRole("region", { name: "Leads novos" })).toHaveTextContent("186");
    expect(screen.getByText(/dá para contar de uma vez/)).toBeInTheDocument();
    expect(screen.getByText("Medido desde 13/11/2026")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver lista" })).toHaveAttribute("href", "/app/funil");
  });

  it('o "i" abre a definição', () => {
    renderWithRouter(<CardFrame title="Leads novos" definition="Leads criados no período." />);
    expect(screen.queryByText("Leads criados no período.")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "O que este cartão conta" }));
    expect(screen.getByText("Leads criados no período.")).toBeInTheDocument();
  });

  it("no vazio mantém os avisos, sem o link", () => {
    renderWithRouter(
      <CardFrame title="Vendas" definition="x" status="empty" truncated measuredSince="2026-11-13" listHref="/app/funil">
        11
      </CardFrame>
    );
    expect(screen.getByText("Sem movimento neste período. Tente um período maior.")).toBeInTheDocument();
    expect(screen.getByText("Medido desde 13/11/2026")).toBeInTheDocument();
    expect(screen.getByText(/dá para contar de uma vez/)).toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.queryByText("11")).not.toBeInTheDocument();
  });

  it("sem permissão esconde o conteúdo; erro oferece tentar de novo; carregando marca ocupado", () => {
    const onRetry = vi.fn();
    renderWithRouter(
      <>
        <CardFrame title="A" definition="x" status="forbidden">11</CardFrame>
        <CardFrame title="B" definition="x" status="error" onRetry={onRetry} />
        <CardFrame title="C" definition="x" status="loading" />
      </>
    );
    expect(screen.getByText("Você não tem permissão para ver este número.")).toBeInTheDocument();
    expect(screen.queryByText("11")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.getByRole("region", { name: "C" })).toHaveAttribute("aria-busy", "true");
  });
});

describe("CardGrid", () => {
  const Ok = ({ widgetId, size }: CardProps) => (
    <p>
      {widgetId} {size}
    </p>
  );

  it("pula cartão sem componente ou desconhecido e corrige tamanho não permitido", () => {
    const { container } = renderWithRouter(
      <CardGrid
        {...page}
        components={{ response_time: Ok }}
        items={[
          { widgetId: "response_time", size: "G" },
          { widgetId: "new_leads", size: "P" },
          { widgetId: "cartao_do_futuro", size: "M" },
        ]}
      />
    );
    expect(screen.getByText("response_time P")).toBeInTheDocument();
    expect(container.querySelectorAll("[data-size]")).toHaveLength(1);
  });

  it("sem acesso de equipe nem monta o cartão de equipe ou dividido por pessoa", () => {
    const mounted = vi.fn(Ok);
    renderWithRouter(
      <CardGrid
        {...page}
        canSeeTeam={false}
        components={{ team_now: mounted, custom_card: mounted, new_leads: mounted }}
        items={[
          { widgetId: "team_now", size: "G" },
          { widgetId: "custom_card", size: "M", config: { metric: "sales", splitBy: "member", view: "bars", period: "page" } },
          { widgetId: "new_leads", size: "P" },
        ]}
      />
    );
    expect(screen.getByText("new_leads P")).toBeInTheDocument();
    expect(screen.queryByText(/team_now|custom_card/)).not.toBeInTheDocument();
    expect(mounted.mock.calls.every(([props]) => props.widgetId === "new_leads")).toBe(true);
  });

  it("um cartão que quebra (render ou lazy) não derruba os outros e pode tentar de novo", async () => {
    const silence = vi.spyOn(console, "error").mockImplementation(() => {});
    let broken = true;
    const Flaky = () => {
      if (broken) throw new Error("boom");
      return <p>voltou</p>;
    };
    const load = vi
      .fn<() => Promise<{ default: typeof Ok }>>()
      .mockRejectedValueOnce(new Error("chunk"))
      .mockResolvedValue({ default: Ok });
    renderWithRouter(
      <CardGrid
        {...page}
        components={{ sales: Flaky, new_leads: Ok, funnel_now: lazyCard(load) }}
        items={[
          { widgetId: "sales", size: "P" },
          { widgetId: "new_leads", size: "P" },
          { widgetId: "funnel_now", size: "M" },
        ]}
      />
    );
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Tentar de novo" })).toHaveLength(2));
    expect(screen.getByText("new_leads P")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Vendas no período" })).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(1);
    broken = false;
    screen.getAllByRole("button", { name: "Tentar de novo" }).forEach((button) => fireEvent.click(button));
    expect(await screen.findByText("voltou")).toBeInTheDocument();
    expect(await screen.findByText("funnel_now M")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
    silence.mockRestore();
  });

  it("trocar o filtro ou a pessoa tira o cartão do erro", () => {
    const silence = vi.spyOn(console, "error").mockImplementation(() => {});
    const Picky = ({ filters, memberId }: CardProps) => {
      if (!filters.boardId && !memberId) throw new Error("boom");
      return <p>ok {filters.boardId ?? memberId}</p>;
    };
    function Page() {
      const [filters, setFilters] = useState<CardProps["filters"]>({});
      const [memberId, setMemberId] = useState<Id<"teamMembers">>();
      return (
        <>
          <button onClick={() => setFilters({ boardId: "funil" as Id<"boards"> })}>filtrar</button>
          <button onClick={() => setMemberId("pessoa" as Id<"teamMembers">)}>pessoa</button>
          <button onClick={() => setFilters({})}>limpar</button>
          <CardGrid {...page} filters={filters} memberId={memberId} components={{ sales: Picky }} items={[{ widgetId: "sales", size: "P" }]} />
        </>
      );
    }
    renderWithRouter(<Page />);
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "filtrar" }));
    expect(screen.getByText("ok funil")).toBeInTheDocument();
    // Volta a falhar e a troca de pessoa também tira do erro.
    fireEvent.click(screen.getByRole("button", { name: "limpar" }));
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "pessoa" }));
    expect(screen.getByText("ok pessoa")).toBeInTheDocument();
    silence.mockRestore();
  });

  it("2 colunas no celular; o M sozinho na última linha ocupa a linha", () => {
    expect(loneMediumIndex(["G", "P", "P", "M", "M"])).toBe(4);
    expect(loneMediumIndex(["P", "P", "M"])).toBeNull();
    expect(loneMediumIndex(["M", "P"])).toBeNull();
    expect(loneMediumIndex([])).toBeNull();
    const { container } = renderWithRouter(
      <CardGrid {...page} components={{ funnel_now: Ok, new_leads: Ok }} items={[{ widgetId: "new_leads", size: "P" }, { widgetId: "funnel_now", size: "M" }, { widgetId: "funnel_now", size: "M" }]} />
    );
    const cells = container.querySelectorAll("[data-size]");
    expect(cells[0].parentElement).toHaveClass("grid-cols-2");
    expect(cells[2]).toHaveClass("col-span-2", "lg:col-span-4");
    expect(cells[1]).not.toHaveClass("lg:col-span-4");
  });
});

describe("leitura compartilhada", () => {
  const ref = makeFunctionReference<"query", { organizationId: string; now: number }, number>("team:getTeamSnapshot");

  function Reader({ name }: { name: string }) {
    const { now } = useCardData();
    const result = useCardQuery(ref, { organizationId: "org", now });
    return (
      <div>
        <p>
          {name}: {result.status} {result.data ?? ""}
        </p>
        {result.status === "error" && <button onClick={result.retry}>retry {name}</button>}
      </div>
    );
  }
  function Toolbar() {
    const { refresh, updatedAt } = useCardData();
    return <button onClick={refresh}>{updatedAt === null ? "sem leitura" : "atualizar"}</button>;
  }
  const setup = (query: ReturnType<typeof vi.fn>) =>
    renderWithRouter(
      <CardDataProvider client={{ query } as unknown as CardQueryClient}>
        <Toolbar />
        <Reader name="a" />
        <Reader name="b" />
      </CardDataProvider>
    );

  afterEach(() => {
    vi.useRealTimers();
  });

  it("dois cartões, uma leitura; refresh relê uma vez", async () => {
    const query = vi.fn().mockResolvedValueOnce(1).mockResolvedValue(2);
    setup(query);
    expect(await screen.findByText("a: ready 1")).toBeInTheDocument();
    expect(screen.getByText("b: ready 1")).toBeInTheDocument();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][1].now % 60_000).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "atualizar" }));
    expect(await screen.findByText("b: ready 2")).toBeInTheDocument();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("erro vira status error e tentar de novo relê para os dois", async () => {
    const query = vi.fn().mockRejectedValueOnce(new Error("x")).mockResolvedValue(3);
    setup(query);
    expect(await screen.findByText("a: error")).toBeInTheDocument();
    expect(screen.getByText("b: error")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "retry a" }));
    expect(await screen.findByText("a: ready 3")).toBeInTheDocument();
    expect(await screen.findByText("b: ready 3")).toBeInTheDocument();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("resposta atrasada de antes do Atualizar não carimba a hora", async () => {
    const answers: Array<(value: number) => void> = [];
    const query = vi.fn(() => new Promise<number>((resolve) => answers.push(resolve)));
    setup(query);
    fireEvent.click(screen.getByRole("button", { name: "sem leitura" }));
    expect(query).toHaveBeenCalledTimes(2);
    await act(async () => answers[0](1));
    expect(screen.getByRole("button", { name: "sem leitura" })).toBeInTheDocument();
    expect(screen.getByText("a: loading")).toBeInTheDocument();
    await act(async () => answers[1](2));
    expect(screen.getByRole("button", { name: "atualizar" })).toBeInTheDocument();
    expect(screen.getByText("a: ready 2")).toBeInTheDocument();
  });

  it("relê ao voltar para a aba só depois de 15 min", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const query = vi.fn().mockResolvedValue(1);
    setup(query);
    await screen.findByText("a: ready 1");
    const comeBack = () => act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    vi.setSystemTime(Date.now() + CARD_DATA_STALE_MS - 1000);
    await comeBack();
    expect(query).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + 2000);
    await comeBack();
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("everyMs relê só com a aba do navegador visível e para quando o cartão sai", async () => {
    vi.useFakeTimers();
    const query = vi.fn().mockResolvedValue(1);
    function Live() {
      return <p>{useCardQuery(ref, { organizationId: "org", now: 0 }, { everyMs: 60_000 }).status}</p>;
    }
    const { unmount } = renderWithRouter(
      <CardDataProvider client={{ query } as unknown as CardQueryClient}>
        <Live />
      </CardDataProvider>
    );
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    await pass(0);
    expect(query).toHaveBeenCalledTimes(1);
    await pass(60_000);
    expect(query).toHaveBeenCalledTimes(2);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await pass(180_000);
    expect(query).toHaveBeenCalledTimes(2);
    visibility.mockRestore();
    unmount();
    await pass(180_000);
    expect(query).toHaveBeenCalledTimes(2);
  });
});

describe("releitura de fundo que falha", () => {
  const ref = makeFunctionReference<"query", { organizationId: string }, number>("metrics:getToday");
  afterEach(() => {
    vi.useRealTimers();
  });

  it("mantém o número anterior e volta a ler depois; o erro da primeira leitura continua erro", async () => {
    vi.useFakeTimers();
    const query = vi.fn().mockResolvedValueOnce(1).mockRejectedValueOnce(new Error("x")).mockRejectedValueOnce(new Error("x")).mockResolvedValue(4);
    function Live() {
      const { status, data } = useCardQuery(ref, { organizationId: "org" }, { everyMs: 60_000 });
      return (
        <p>
          {status} {data}
        </p>
      );
    }
    const show = () =>
      renderWithRouter(
        <CardDataProvider client={{ query } as unknown as CardQueryClient}>
          <Live />
        </CardDataProvider>
      );
    const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
    const view = show();
    await pass(0);
    expect(screen.getByText("ready 1")).toBeInTheDocument();
    for (const calls of [2, 3]) {
      await pass(60_000);
      expect(query).toHaveBeenCalledTimes(calls);
      expect(screen.getByText("ready 1")).toBeInTheDocument();
    }
    await pass(60_000);
    expect(screen.getByText("ready 4")).toBeInTheDocument();
    view.unmount();
    query.mockReset().mockRejectedValue(new Error("x"));
    show();
    await pass(60_000);
    expect(screen.getByText("error")).toBeInTheDocument();
  });
});

describe("textos dos cartões", () => {
  const general = resolveLabels({});
  const clinic = resolveLabels({ industry: "saude" });
  const realEstate = resolveLabels({ industry: "imobiliaria" });
  const all = (labels: typeof general) =>
    WIDGET_IDS.map((id) => ({ id, text: Object.values(cardCopy(id, labels)).join(" | ") }));

  it("todo cartão tem título, pergunta e definição, sem sobra de variável", () => {
    for (const { id, text } of all(general)) {
      expect(text, id).not.toMatch(/undefined|\{|\$/);
      expect(text.split(" | ").every(Boolean), id).toBe(true);
    }
  });

  it("sem ramo nem rótulo, o texto geral", () => {
    expect(cardCopy("new_leads", general).title).toBe("Leads novos");
    expect(cardCopy("sales", general).question).toBe("Quantas vendas fechamos?");
    expect(cardCopy("sales_by_member", general).title).toBe("Vendas por pessoa");
  });

  it("dois ramos falam as próprias palavras", () => {
    expect(cardCopy("new_leads", clinic).title).toBe("Pacientes novos");
    expect(cardCopy("sales", clinic).question).toBe("Quantos tratamentos fechamos?");
    expect(cardCopy("sales_by_member", clinic).title).toBe("Tratamentos por terapeuta");
    expect(cardCopy("sales_by_member", realEstate).title).toBe("Vendas por corretor");
    for (const { id, text } of all(clinic)) expect(text, id).not.toMatch(/\bleads?\b|\bvendas?\b/i);
    const groups: CardGroup[] = WIDGET_IDS.map((id) => WIDGET_CATALOG[id].group);
    for (const group of groups) expect(cardGroupCopy(group, clinic)).not.toMatch(/\bleads?\b/i);
  });

  it("palavra feminina da conta concorda", () => {
    const own = resolveLabels({ labels: { contact: { one: "aluna", many: "alunas", gender: "f" } } });
    expect(cardCopy("new_leads", own).title).toBe("Alunas novas");
    expect(cardCopy("loss_reasons", own).definition).toBe("Motivo escolhido ao marcar a aluna como perdida.");
  });
});
