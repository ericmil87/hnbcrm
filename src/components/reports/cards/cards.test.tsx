import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CardDataProvider } from "@/components/cards/CardDataProvider";
import { CardGrid } from "@/components/cards/CardGrid";
import type { CardFilters, CardProps } from "@/components/cards/registry";
import { renderWithRouter } from "@/test/render";
import { CLINIC, HOTEL, REAL_ESTATE, TODAY, fakeClient, labelsOf, ORG, type FakeAccount } from "@/test/reportsFixture";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { CardConfig, CardSize, WidgetId } from "../../../../convex/lib/widgetCatalog";
import { WIDGET_CATALOG } from "../../../../convex/lib/widgetCatalog";
import { ReportsPageProvider } from "../reportsContext";

const PERIOD = { from: "2026-11-28", to: TODAY };

interface Options {
  filters?: CardFilters;
  over?: Parameters<typeof fakeClient>[1];
  config?: CardProps["config"];
  period?: typeof PERIOD;
  compare?: boolean;
  size?: CardSize;
  personHref?: (id: string) => string | undefined;
}

/** O cartão de verdade (registro, moldura, leitura compartilhada), com o servidor de mentira. */
function show(widgetId: WidgetId, account: FakeAccount, { filters = {}, over, config, period = PERIOD, compare = true, size, personHref = () => undefined }: Options = {}) {
  const client = fakeClient(account, over);
  renderWithRouter(
    <ReportsPageProvider value={{ compare, putSheet: () => {}, personHref }}>
      <CardDataProvider client={client}>
        <CardGrid
          organizationId={ORG as Id<"organizations">}
          items={[{ widgetId, size: size ?? WIDGET_CATALOG[widgetId].defaultSize, config }]}
          canSeeTeam
          period={period}
          filters={filters}
          labels={labelsOf(account)}
        />
      </CardDataProvider>
    </ReportsPageProvider>
  );
  return client;
}

/** Texto do cartão depois de carregado, com espaço comum no lugar do que o Intl põe no dinheiro. */
async function cardText(): Promise<string> {
  await screen.findByRole("region", undefined, { timeout: 5000 });
  // Lê de novo a cada volta: o cartão de origem troca de componente quando descobre a fonte.
  await waitFor(() => expect(screen.getByRole("region")).not.toHaveAttribute("aria-busy"));
  return (screen.getByRole("region").textContent ?? "").replace(/\u00a0/g, " ");
}

const unit: CardFilters = { unitId: "u0" as Id<"units"> };
const board: CardFilters = { boardId: "b1" as Id<"boards"> };
const member: CardFilters = { memberId: "m0" as Id<"teamMembers"> };
const BLOCKED = /ainda não está disponível com este filtro/;

describe("conversão por coorte", () => {
  it("escreve x de y com porcentagem, nunca acima de 100%, e compara no mesmo ponto", async () => {
    show("lead_outcome", REAL_ESTATE);
    const text = await cardText();
    expect(text).toContain("11 de 186 leads já viraram venda (6%)");
    expect(text).toContain("Nos 30 dias anteriores, no mesmo ponto: 12 de 164 (7%)");
  });

  it("base menor que 20 não vira porcentagem", async () => {
    show("lead_outcome", { ...REAL_ESTATE, leads: 6, outcome: { won: 4, lost: 0 } }, { compare: false });
    const text = await cardText();
    expect(text).toContain("4 de 6 leads já viraram venda");
    expect(text).not.toContain("%");
  });

  it("usa as palavras da conta", async () => {
    show("lead_outcome", CLINIC);
    expect(await cardText()).toContain("pacientes já viraram tratamento");
  });
});

describe("os números do período", () => {
  it("leads novos com a variação e o valor de antes", async () => {
    show("new_leads", REAL_ESTATE);
    const text = await cardText();
    expect(text).toContain("186");
    expect(text).toContain("13%");
    expect(text).toContain("antes, 164");
  });

  it("hoje, incompleto, não ganha seta", async () => {
    show("new_leads", REAL_ESTATE, { period: { from: TODAY, to: TODAY } });
    const text = await cardText();
    expect(text).toContain("ontem, o dia todo: 164");
    expect(text).not.toContain("subiu");
  });

  it("sem comparação não lê nem mostra o período anterior", async () => {
    const client = show("new_leads", REAL_ESTATE, { compare: false });
    expect(await cardText()).not.toContain("antes");
    expect(client.calls.filter((c) => c.name === "reports:getLeadSplit")).toHaveLength(1);
  });

  it("dinheiro abreviado, e moedas nunca somadas", async () => {
    show("sales_value", { ...REAL_ESTATE, values: [{ currency: "BRL", total: 18_400 }, { currency: "USD", total: 900 }] });
    const text = await cardText();
    expect(text).toContain("R$ 18,4 mil e US$ 900");
    expect(text).not.toContain("19,3");
  });

  it("sem valor anotado vira convite, não R$ 0", async () => {
    show("sales_value", { ...REAL_ESTATE, values: [], previousValues: [] });
    const text = await cardText();
    expect(text).toContain("Anote o valor ao fechar cada venda");
    expect(text).not.toContain("R$");
  });
});

describe("filtros", () => {
  it.each(["response_time", "waiting_time", "ai_help_requests"] as const)("%s não aceita funil, origem nem pessoa", async (id) => {
    show(id, REAL_ESTATE, { filters: board });
    expect(await cardText()).toMatch(BLOCKED);
  });

  it("o filtro que o cartão aceita vai para a consulta", async () => {
    const client = show("sales", REAL_ESTATE, { filters: member });
    await cardText();
    const split = client.calls.filter((c) => c.name === "reports:getLeadSplit");
    expect(split.length).toBeGreaterThan(0);
    expect(split.every((c) => c.args.memberId === "m0")).toBe(true);
  });

  it("com unidade, leads e reservas saem da mesma consulta da Central", async () => {
    const client = show("new_leads", HOTEL, { filters: unit });
    expect(await cardText()).toContain("201");
    expect(client.calls.some((c) => c.name === "reports:getLeadSplit")).toBe(false);
    expect(client.calls.find((c) => c.name === "centralAnalytics:getCentralDashboard")?.args.unitId).toBe("u0");
  });

  it("cartão da Central com filtro de funil não mostra o número da conta inteira", async () => {
    show("conversations", HOTEL, { filters: board });
    const text = await cardText();
    expect(text).toMatch(BLOCKED);
    expect(text).not.toMatch(/\d{2}/);
  });
});

describe("estados", () => {
  it("cortado tem o aviso do tipo de corte", async () => {
    show("new_leads", { ...REAL_ESTATE, truncated: true });
    expect(await cardText()).toContain("contamos só os mais recentes do período");
  });

  it("cortado na leitura da Central avisa outra coisa", async () => {
    show("loss_reasons", { ...REAL_ESTATE, truncated: true });
    expect(await cardText()).toContain("os números são parciais");
  });

  it("coleta desligada diz não medido, nunca zero", async () => {
    show("response_time", { ...REAL_ESTATE, measured: false });
    const text = await cardText();
    expect(text).toContain("Não medido");
    expect(text).not.toContain("0");
  });

  it("null do servidor é falta de permissão", async () => {
    show("new_leads", REAL_ESTATE, { over: { "reports:getLeadSplit": () => null } });
    expect(await cardText()).toContain("Você não tem permissão para ver este número.");
  });

  it("erro tem nova tentativa, que relê", async () => {
    let fail = true;
    show("new_leads", REAL_ESTATE, {
      compare: false,
      over: {
        "reports:getLeadSplit": () => {
          if (fail) throw new Error("caiu");
          return { total: { key: "total", kind: "total", label: null, count: 42, base: null, values: [] }, groups: [], measured: true, truncated: false };
        },
      },
    });
    const button = await screen.findByRole("button", { name: "Tentar de novo" });
    fail = false;
    fireEvent.click(button);
    expect(await screen.findByText("42")).toBeInTheDocument();
  });

  it("vazio orienta", async () => {
    show("attendance", { ...CLINIC, attendance: { completed: 0, no_show: 0, cancelled: 0 } });
    expect(await cardText()).toContain("Marque na Agenda");
  });
});

describe("os blocos da Central, com os mesmos números", () => {
  // Os valores vêm da resposta de `getCentralDashboard` da conta de mentira, sem conta nova na tela.
  it.each([
    ["conversations", ["556"]],
    ["open_conversations", ["47"]],
    ["avg_sale_value", ["R$ 1,8 mil"]],
    ["contact_kinds", ["Hóspedes", "83"]],
    ["loss_reasons", ["Sem vaga na data", "52", "131 leads perdidos"]],
    ["unit_sales", ["Pousada da Praia", "52"]],
    ["unit_performance", ["Pousada da Serra", "143", "R$ 58.100"]],
    ["by_department", ["Recepção", "391", "19 transferências"]],
    ["service_by_member", ["Marina Costa", "184", "Atendimento da IA"]],
    ["source_performance", ["Meta Ads · Verão na praia", "148", "R$ 71.200", "R$ 6.400"]],
    ["ad_spend", ["R$ 12,3 mil no período"]],
    ["cost_per_sale", ["R$ 208,47", "59 reservas de campanhas pagas"]],
    ["ad_return", ["R$ 9,00", "para cada R$ 1 gasto"]],
  ] as Array<[WidgetId, string[]]>)("%s", async (id, texts) => {
    show(id, HOTEL);
    const text = await cardText();
    for (const expected of texts) expect(text).toContain(expected);
  });

  it("a conta que vende em duas moedas não vê a soma que a Central faria", async () => {
    show("unit_performance", { ...HOTEL, values: [{ currency: "BRL", total: 100 }, { currency: "USD", total: 100 }] });
    expect(await cardText()).toContain("mais de uma moeda");
  });
});

describe("demais cartões", () => {
  it("o que mudou: volume, resultado e espera, em frases", async () => {
    show("what_changed", REAL_ESTATE);
    const text = await cardText();
    expect(text).toContain("Entraram 186 leads, 22 a mais que no período anterior.");
    expect(text).toContain("Fecharam 17 vendas, 3 a mais que no período anterior.");
    expect(text).toContain("Demoraram mais de 1 h: 92 de 437 respostas (21%).");
  });

  it("pessoas em ordem de nome, com o grupo sem responsável no fim", async () => {
    show("sales_by_member", REAL_ESTATE);
    await cardText();
    const names = within(screen.getByRole("list", { name: /Vendas por corretor/ })).getAllByRole("listitem").map((li) => li.textContent);
    expect(names[0]).toContain("Ana Lima");
    expect(names[3]).toContain("Diego Alves");
    expect(names[4]).toContain("Sem corretor");
  });

  it.each(["sales_by_member", "lost_by_member", "service_by_member"] as const)("em %s o nome abre a ficha, e quem não tem ficha fica sem link", async (id) => {
    show(id, REAL_ESTATE, { personHref: (m) => (m === "m0" ? "/app/equipe/m0" : undefined) });
    await cardText();
    const links = screen.getAllByRole("link");
    // A tabela e a lista do celular convivem no DOM.
    expect(new Set(links.map((l) => l.textContent))).toEqual(new Set(["Ana Lima"]));
    expect(links[0]).toHaveAttribute("href", "/app/equipe/m0");
  });

  it("origem sem atribuição usa a origem do lead e mostra x de y", async () => {
    show("source_performance", REAL_ESTATE);
    const text = await cardText();
    expect(text).toContain("6 de 31 (19%)");
    expect(text).toContain("0 de 14");
    expect(text).not.toContain("Gasto");
  });

  it("campo da conta leva o nome do campo, com o não preenchido à parte", async () => {
    show("by_custom_field", REAL_ESTATE);
    const text = await cardText();
    expect(text).toContain("Leads por Tipo de imóvel");
    expect(text).toContain("Não preenchido");
  });

  it("comparecimento junta concluído e presente", async () => {
    show("attendance", CLINIC);
    expect(await cardText()).toContain("82 de 93 (88%) compareceram");
  });

  it("horário de pico e fora do horário leem a mesma série", async () => {
    show("peak_hours", REAL_ESTATE);
    expect(await cardText()).toMatch(/Pico: .+, das \d+h às \d+h/);
  });

  it("IA e equipe: três partes e o que ficou sem resposta", async () => {
    show("ai_team_split", REAL_ESTATE);
    const text = await cardText();
    for (const part of ["Só a IA", "IA e equipe", "Só a equipe"]) expect(text).toContain(part);
  });

  it("funil de agora: mostra as etapas e troca para quem entrou no período", async () => {
    show("funnel_now", REAL_ESTATE);
    expect(await cardText()).toContain("214 leads em aberto em Vendas");
    fireEvent.click(screen.getByRole("radio", { name: "Entraram no período" }));
    expect(await screen.findByText(/do período, pela etapa em que estão agora/)).toBeInTheDocument();
  });
});

describe("cartão criado em 3 passos", () => {
  const card = (config: Omit<CardConfig, "period"> & { title?: string }, account = REAL_ESTATE, rest: Options = {}) =>
    show("custom_card", account, { ...rest, config: { period: "page", ...config } });

  it.each([
    ["number", { metric: "new_leads", splitBy: "total", view: "number" }, ["Leads novos", "186"]],
    ["ratio", { metric: "sales_conversion", splitBy: "total", view: "ratio" }, ["Quantos viraram venda", "11 de 186 (6%)", "antes, 12 de 164 (7%)"]],
    ["band", { metric: "response_time", splitBy: "total", view: "band" }, ["5 a 15 min", "antes, 15 min a 1 h"]],
    ["columns", { metric: "sales", splitBy: "day", view: "columns" }, ["Vendas por dia"]],
    ["line", { metric: "inbound_messages", splitBy: "day", view: "line" }, ["Mensagens recebidas por dia"]],
    ["bars", { metric: "sales_value", splitBy: "source", view: "bars" }, ["Valor em vendas por origem", "Indicação"]],
    ["bars das faixas", { metric: "response_time", splitBy: "total", view: "bars" }, ["mediana", "até 1 min"]],
    ["bars com base", { metric: "sales_conversion", splitBy: "source", view: "bars" }, ["Indicação", "6 de 31", "19%"]],
    ["table", { metric: "lost_leads", splitBy: "member", view: "table" }, ["Leads perdidos por corretor", "Bruno Reis", "21", "Sem corretor"]],
  ] as Array<[string, Omit<CardConfig, "period">, string[]]>)("mostra em %s", async (_name, config, texts) => {
    card(config);
    const text = await cardText();
    for (const expected of texts) expect(text).toContain(expected);
  });

  it("partes do total: até 3 na barra única, mais que isso em lista", async () => {
    const config = { metric: "new_leads", splitBy: "source", view: "stacked" } as const;
    card(config, { ...REAL_ESTATE, leads: 93, sources: REAL_ESTATE.sources.slice(0, 2) });
    await cardText();
    expect(document.querySelectorAll('[data-part="segment"]')).toHaveLength(2);
    expect(screen.getByText("Instagram")).toBeInTheDocument();
  });

  it("mais de 3 partes vira lista, sem perder nenhuma", async () => {
    card({ metric: "new_leads", splitBy: "source", view: "stacked" });
    const text = await cardText();
    expect(document.querySelectorAll('[data-part="segment"]')).toHaveLength(0);
    for (const label of ["Indicação", "Instagram", "Portal de imóveis", "Placa na rua", "Sem origem"]) expect(text).toContain(label);
  });

  it("dá nome a todo tipo de grupo, inclusive ao que o servidor manda sem nome", async () => {
    const kinds = ["person", "removed", "shared", "none"] as const;
    card({ metric: "sales", splitBy: "member", view: "bars" }, REAL_ESTATE, {
      over: {
        "reports:getLeadSplit": () => ({
          total: { key: "total", kind: "total", label: null, count: 4, base: null, values: [] },
          groups: kinds.map((kind) => ({ key: kind, kind, label: null, count: 1, base: null, values: [] })),
          measured: true,
          truncated: false,
        }),
      },
    });
    const text = await cardText();
    for (const label of ["Pessoa excluída", "Quem saiu da equipe", "Número compartilhado", "Sem corretor"]) expect(text).toContain(label);
  });

  it("campo da conta: opções, outros valores e não preenchido", async () => {
    card({ metric: "new_leads", splitBy: "custom_field", fieldKey: "campo", view: "table" }, REAL_ESTATE, {
      over: {
        "reports:getLeadSplit": () => ({
          total: { key: "total", kind: "total", label: null, count: 6, base: null, values: [] },
          groups: [
            { key: "opt:Casa", kind: "option", label: "Casa", count: 3, base: null, values: [] },
            { key: "other", kind: "other", label: null, count: 2, base: null, values: [] },
            { key: "empty", kind: "empty", label: null, count: 1, base: null, values: [] },
          ],
          measured: true,
          truncated: false,
        }),
      },
    });
    const text = await cardText();
    for (const label of ["por Tipo de imóvel", "Casa", "Outros valores", "Não preenchido"]) expect(text).toContain(label);
  });

  it("o nome que a pessoa deu vence", async () => {
    card({ metric: "sales", splitBy: "total", view: "number", title: "Fechados da loja" });
    expect(await cardText()).toContain("Fechados da loja");
  });

  it("valor por dia com duas moedas desenha uma e avisa", async () => {
    card({ metric: "sales_value", splitBy: "day", view: "columns" }, { ...REAL_ESTATE, values: [{ currency: "BRL", total: 9000 }, { currency: "USD", total: 100 }] });
    expect(await cardText()).toContain("Só o que foi vendido em BRL");
  });

  it("campo apagado e combinação desconhecida avisam, sem derrubar a página", async () => {
    card({ metric: "new_leads", splitBy: "custom_field", fieldKey: "sumiu", view: "bars" });
    expect(await cardText()).toContain("não existe mais");
  });

  it("combinação que esta versão não conhece", async () => {
    card({ metric: "response_time", splitBy: "day", view: "line" });
    expect(await cardText()).toContain("combinação que esta versão não conhece");
  });

  it("não aceita filtro nas medidas da conta inteira", async () => {
    card({ metric: "inbound_messages", splitBy: "day", view: "columns" }, REAL_ESTATE, { filters: board });
    expect(await cardText()).toMatch(BLOCKED);
  });
});
