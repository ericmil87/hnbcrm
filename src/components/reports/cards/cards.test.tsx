import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardDataProvider } from "@/components/cards/CardDataProvider";
import { CardGrid } from "@/components/cards/CardGrid";
import type { CardFilters, CardProps } from "@/components/cards/registry";
import { renderWithRouter } from "@/test/render";
import { CLINIC, HOTEL, NOW, REAL_ESTATE, TODAY, answers, fakeClient, labelsOf, ORG, type FakeAccount } from "@/test/reportsFixture";
import type { Id } from "../../../../convex/_generated/dataModel";
import { DEFAULT_PERMISSIONS } from "../../../../convex/lib/permissions";
import type { CardConfig, CardSize, WidgetId } from "../../../../convex/lib/widgetCatalog";
import { WIDGET_CATALOG } from "../../../../convex/lib/widgetCatalog";
import { ReportsPageProvider, type ReportsPageValue } from "../reportsContext";
import type { LeadSplit } from "./data";

const PERIOD = { from: "2026-11-28", to: TODAY };

// A fixture tem dia fixo: sem congelar o relógio, "o período termina hoje" deixa de valer no dia seguinte.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

interface Options {
  filters?: CardFilters;
  over?: Parameters<typeof fakeClient>[1];
  config?: CardProps["config"];
  period?: typeof PERIOD;
  compare?: boolean;
  size?: CardSize;
  personHref?: (id: string) => string | undefined;
  putSheet?: ReportsPageValue["putSheet"];
}

/** Texto do "i". */
async function definitionText(): Promise<string> {
  await cardText();
  fireEvent.click(screen.getByRole("button", { name: "O que este cartão conta" }));
  return (await screen.findByRole("note")).textContent ?? "";
}

/** O servidor de antes: não aceita `asOf` nem diz desde quando mede. */
const OLD_SERVER: FakeAccount = { ...REAL_ESTATE, measuredSince: undefined };
const YESTERDAY = { from: "2026-11-27", to: "2026-12-26" };

/** O cartão de verdade (registro, moldura, leitura compartilhada), com o servidor de mentira. */
function show(widgetId: WidgetId, account: FakeAccount, { filters = {}, over, config, period = PERIOD, compare = true, size, personHref = () => undefined, putSheet = () => {} }: Options = {}) {
  const client = fakeClient(account, over);
  renderWithRouter(
    <ReportsPageProvider value={{ compare, putSheet, personHref }}>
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
    expect(text).toContain("antes, no mesmo ponto: 164");
  });

  it("hoje se compara com ontem até a mesma hora", async () => {
    show("new_leads", REAL_ESTATE, { period: { from: TODAY, to: TODAY } });
    const text = await cardText();
    expect(text).toContain("ontem, até esta hora: 164");
    expect(text).toContain("subiu");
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
    show("waiting_time", { ...REAL_ESTATE, measured: false });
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
    expect(text).toContain("Entraram 186 leads, 22 a mais que no período anterior, no mesmo ponto.");
    expect(text).toContain("Fecharam 17 vendas, 3 a mais que no período anterior, no mesmo ponto.");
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
    const text = await cardText();
    // A conta inteira no cabeçalho, o valor de cada etapa ao lado dela e só o funil escolhido nas barras.
    expect(text).toContain("223 leads ativos");
    expect(text).toMatch(/R\$ 4,2 milhões em aberto/);
    expect(text).toMatch(/PropostaR\$ 2,1 milhões21/);
    expect(screen.getByRole("link", { name: /223 leads ativos/ })).toHaveAttribute("href", `/app/equipe/all/lista?balde=open&em=${NOW}`);
    expect(screen.getByRole("link", { name: "Proposta" })).toHaveAttribute("href", `/app/equipe/all/lista?balde=stage&etapa=b1e3&em=${NOW}`);
    fireEvent.click(screen.getByRole("radio", { name: "Entraram no período" }));
    expect(await screen.findByText(/do período, pela etapa em que estão agora/)).toBeInTheDocument();
  });
});

describe("funil agora", () => {
  it("com um funil filtrado, conta só ele e não abre a lista da conta toda", async () => {
    show("funnel_now", REAL_ESTATE, { filters: { boardId: "b2" as Id<"boards"> } });
    const text = await cardText();
    expect(text).toContain("9 leads ativos");
    expect(text).toContain("sem valor anotado");
    expect(text).not.toContain("R$ 0");
    expect(screen.queryByRole("link", { name: /leads ativos/ })).not.toBeInTheDocument();
  });

  it("leitura cortada: o número leva + e o cartão avisa", async () => {
    show("funnel_now", { ...REAL_ESTATE, truncated: true });
    const text = await cardText();
    expect(text).toContain("223+ leads ativos");
    expect(text).toContain("contam só uma parte");
  });

  it.each([
    ["pessoa", member],
    ["origem", { sourceId: "s0" as Id<"leadSources"> }],
    ["número", { channelConfigId: "n0" as Id<"channelConfigs"> }],
    ["funil", board],
  ])("quem entrou, com filtro de %s: avisa, deixa voltar e não trava a planilha", async (_, filters) => {
    const putSheet = vi.fn();
    show("funnel_now", REAL_ESTATE, { filters, putSheet });
    await cardText();
    fireEvent.click(screen.getByRole("radio", { name: "Entraram no período" }));
    expect(await cardText()).toMatch(BLOCKED);
    expect(screen.getByRole("radio", { name: "Agora" })).toBeInTheDocument();
    expect(putSheet.mock.calls.filter(([, sheet]) => sheet).at(-1)?.[1]).toMatchObject({ loading: false });
  });
});

/** Vendas por dia, pessoa ou origem em que o primeiro grupo fechou sem valor anotado. */
const firstWithoutValue: Options["over"] = {
  "reports:getLeadSplit": (args) => {
    const data = answers(REAL_ESTATE)("reports:getLeadSplit", args) as LeadSplit;
    const first = data.groups.findIndex((g) => g.count > 0);
    return { ...data, groups: data.groups.map((g, i) => (i === first ? { ...g, values: [] } : g)) };
  },
};

describe("cartão criado: venda sem valor anotado não é R$ 0", () => {
  const card = (splitBy: CardConfig["splitBy"], view: CardConfig["view"]) =>
    show("custom_card", REAL_ESTATE, { over: firstWithoutValue, config: { metric: "sales_value", splitBy, view, period: "page" } });

  it.each(["bars", "table"] as const)("em %s", async (view) => {
    card("member", view);
    const text = await cardText();
    expect(text).toContain("Ana Limasem valor anotado");
    // Quem não vendeu nada tem zero de verdade.
    expect(text).toContain("Diego AlvesR$ 0");
  });

  it("em colunas, ao tocar no dia", async () => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 600 });
    try {
      card("day", "columns");
      await cardText();
      const chart = await screen.findByRole("img", { name: "Valor em vendas por dia" });
      const seen = new Set<string>();
      for (let x = 0; x <= 600; x += 5) {
        fireEvent.pointerMove(chart, { clientX: x });
        seen.add(chart.parentElement?.textContent ?? "");
      }
      expect([...seen].filter((text) => text.includes("sem valor anotado"))).toHaveLength(1);
    } finally {
      // Volta a valer o `clientWidth` herdado de `Element`.
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
  });
});

describe("cartão criado em 3 passos", () => {
  const card = (config: Omit<CardConfig, "period"> & { title?: string }, account = REAL_ESTATE, rest: Options = {}) =>
    show("custom_card", account, { ...rest, config: { period: "page", ...config } });

  it.each([
    ["number", { metric: "new_leads", splitBy: "total", view: "number" }, ["Leads novos", "186"]],
    ["ratio", { metric: "sales_conversion", splitBy: "total", view: "ratio" }, ["Quantos viraram venda", "11 de 186 (6%)", "antes, no mesmo ponto: 12 de 164 (7%)"]],
    ["band", { metric: "response_time", splitBy: "total", view: "band" }, ["5 a 15 min", "período anterior completo: 15 min a 1 h"]],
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
    for (const label of ["por tipo de imóvel", "Casa", "Outros valores", "Não preenchido"]) expect(text).toContain(label);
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

describe("a fonte do número", () => {
  it("sem filtro o \"i\" fala da divisão; com unidade, da Central, que inclui planilha e arquivado", async () => {
    show("new_leads", HOTEL);
    expect(await definitionText()).toContain("Importação de planilha não entra");
    expect(await cardText()).not.toContain("Inclui o que veio de planilha");
  });

  it.each(["new_leads", "sales", "sales_value", "avg_sale_value", "daily_movement", "daily_sales_value", "what_changed"] as const)("%s com unidade diz o que a Central conta", async (id) => {
    show(id, HOTEL, { filters: unit });
    const definition = await definitionText();
    expect(definition).toContain("Inclui o que veio de planilha e o que foi arquivado");
    expect(definition).not.toContain("não entra");
    expect(await cardText()).toContain("Inclui o que veio de planilha e o que foi arquivado");
  });

  it("origem por campanha também é da Central", async () => {
    show("leads_by_source", HOTEL);
    expect(await cardText()).toContain("Inclui o que veio de planilha e o que foi arquivado");
  });

  it("corte com unidade não diz que ficaram os mais recentes: a Central guarda os mais antigos", async () => {
    show("new_leads", { ...HOTEL, truncated: true }, { filters: unit });
    const text = await cardText();
    expect(text).toContain("os números são parciais");
    expect(text).not.toContain("mais recentes");
  });

  it("tempo de resposta por unidade é média, e o \"i\" não fala em faixa", async () => {
    show("response_time", HOTEL, { filters: unit });
    expect(await definitionText()).not.toContain("faixa");
  });
});

describe("medição parcial", () => {
  const since = (day: string | null): FakeAccount => ({ ...REAL_ESTATE, measuredSince: day });

  it.each(["response_time", "ai_only", "ai_help_requests"] as const)("%s: período anterior medido em parte não compara e diz desde quando", async (id) => {
    show(id, since("2026-11-10"));
    const text = await cardText();
    expect(text).toContain("Medido desde 10/11/2026");
    expect(text).not.toMatch(/antes|anterior/);
  });

  it.each(["response_time", "ai_only", "ai_help_requests"] as const)("%s: medido nos dois períodos compara, com o anterior inteiro", async (id) => {
    show(id, REAL_ESTATE);
    const text = await cardText();
    expect(text).toContain("período anterior completo: ");
    expect(text).not.toContain("Medido desde");
  });

  it("sem comparação ligada, medição de antes do período não vira aviso", async () => {
    show("response_time", since("2026-11-10"), { compare: false });
    expect(await cardText()).not.toContain("Medido desde");
  });

  it("nunca medido não é zero", async () => {
    show("waiting_time", since(null));
    const text = await cardText();
    expect(text).toContain("Não medido nestas datas");
    expect(text).not.toContain("0");
  });

  it.each(["peak_hours", "off_hours", "ai_team_split", "waiting_time"] as const)("%s mostra desde quando mede", async (id) => {
    show(id, since("2026-12-10"));
    expect(await cardText()).toContain("Medido desde 10/12/2026");
  });

  it("cartão criado: sem coluna nos dias não medidos, e o \"i\" cita o início", async () => {
    show("custom_card", since("2026-12-20"), { config: { metric: "inbound_messages", splitBy: "day", view: "columns", period: "page" } });
    const text = await cardText();
    expect(text).toContain("Medido desde 20/12/2026");
    expect(text).not.toContain("28/11");
    expect(await definitionText()).toContain("Medido desde 20/12/2026: dias anteriores não entram.");
  });

  it("cartão criado: a faixa do meio não se compara com o que não foi medido", async () => {
    show("custom_card", since("2026-11-10"), { config: { metric: "response_time", splitBy: "total", view: "band", period: "page" } });
    const text = await cardText();
    expect(text).toContain("5 a 15 min");
    expect(text).not.toMatch(/antes|anterior/);
  });

  it("servidor que ainda não diz: tudo como antes", async () => {
    show("response_time", OLD_SERVER);
    const text = await cardText();
    expect(text).toContain("período anterior completo: 15 min a 1 h");
    expect(text).not.toContain("Medido desde");
  });
});

describe("leitura cortada", () => {
  const previousCut: FakeAccount = { ...REAL_ESTATE, previousTruncated: true };

  it.each(["new_leads", "sales", "sales_value", "avg_sale_value", "response_time", "ai_only", "ai_help_requests", "conversations", "lead_outcome", "what_changed"] as const)(
    "%s: corte só no período anterior avisa e tira a comparação",
    async (id) => {
      show(id, previousCut);
      const text = await cardText();
      expect(text).toContain("O período anterior tem mais registros do que dá para contar de uma vez: não dá para comparar.");
      // O número de agora está inteiro.
      expect(text).not.toMatch(/mais recentes|parciais|incompleta|antes, |anterior completo|a mais que|subiu|caiu/);
    }
  );

  it("cartão criado: idem", async () => {
    show("custom_card", previousCut, { config: { metric: "new_leads", splitBy: "total", view: "number", period: "page" } });
    const text = await cardText();
    expect(text).toContain("O período anterior tem mais registros do que dá para contar de uma vez");
    expect(text).not.toContain("antes");
  });

  it("conversão cortada fica só com as contagens", async () => {
    show("lead_outcome", { ...REAL_ESTATE, truncated: true });
    const text = await cardText();
    expect(text).toContain("11 de 186 leads já viraram venda");
    expect(text).not.toMatch(/%|anteriores/);
  });

  it("origem cortada: x de y, sem porcentagem", async () => {
    show("source_performance", { ...REAL_ESTATE, truncated: true });
    const text = await cardText();
    expect(text).toContain("6 de 31");
    expect(text).not.toContain("%");
  });

  it.each([
    ["ratio", "total", "11 de 186"],
    ["bars", "source", "6 de 31"],
    ["table", "source", "6 de 31"],
  ] as const)("cartão criado de conversão em %s: sem porcentagem", async (view, splitBy, expected) => {
    show("custom_card", { ...REAL_ESTATE, truncated: true }, { config: { metric: "sales_conversion", splitBy, view, period: "page" } });
    const text = await cardText();
    expect(text).toContain(expected);
    expect(text).not.toMatch(/%|antes/);
  });
});

describe("moedas entre os dois períodos", () => {
  const usdBefore: FakeAccount = { ...HOTEL, previousValues: [{ currency: "USD", total: 30_000 }] };

  it.each(["sales_value", "avg_sale_value", "ad_return"] as const)("%s: outra moeda antes não vira comparação", async (id) => {
    show(id, usdBefore);
    const text = await cardText();
    expect(text).toContain("R$");
    expect(text).not.toMatch(/antes|anterior/);
  });

  it("com unidade, o valor de antes em outra moeda também não", async () => {
    show("sales_value", usdBefore, { filters: unit });
    const text = await cardText();
    expect(text).toContain("R$ 96,4 mil");
    expect(text).not.toMatch(/antes|anterior/);
  });

  it("duas moedas só no período anterior não escondem o número de agora", async () => {
    show("avg_sale_value", { ...REAL_ESTATE, previousValues: [{ currency: "BRL", total: 10 }, { currency: "USD", total: 10 }] });
    const text = await cardText();
    expect(text).toContain("R$ 432,4 mil");
    expect(text).not.toMatch(/antes|anterior/);
  });

  const soldInDollars: FakeAccount = { ...HOTEL, values: [{ currency: "USD", total: 40_000 }], previousValues: [{ currency: "USD", total: 30_000 }] };

  it("o gasto fica na moeda da conta, sem a venda em outra na mesma escala", async () => {
    show("ad_spend", soldInDollars);
    const text = await cardText();
    expect(text).toContain("R$ 12,3 mil no período");
    expect(text).toContain("Houve vendas em outra moeda");
    expect(text).not.toContain("US$");
  });

  it("o custo é na moeda da conta; o retorno não divide uma moeda pela outra", async () => {
    show("cost_per_sale", soldInDollars);
    expect(await cardText()).toContain("R$ 208,47");
  });

  it("retorno com venda em outra moeda", async () => {
    show("ad_return", soldInDollars);
    expect(await cardText()).toContain("As vendas foram em outra moeda");
  });
});

describe("o ponto da comparação", () => {
  const askedAsOf = (client: ReturnType<typeof show>) => client.calls.filter((c) => c.args.asOf !== undefined);

  it("período que ainda corre: o anterior vai só até o mesmo ponto", async () => {
    const client = show("new_leads", REAL_ESTATE);
    expect(await cardText()).toContain("antes, no mesmo ponto: 164");
    const [call] = askedAsOf(client);
    expect(call.args).toMatchObject({ fromDay: "2026-10-29", toDay: "2026-11-27" });
    expect(Number(call.args.now) - Number(call.args.asOf)).toBe(30 * 86_400_000);
  });

  it("servidor que não aceita: lê o anterior inteiro e diz isso", async () => {
    show("new_leads", OLD_SERVER);
    expect(await cardText()).toContain("período anterior completo: 171");
  });

  it("período que já terminou não precisa de ponto", async () => {
    const client = show("new_leads", REAL_ESTATE, { period: YESTERDAY });
    expect(await cardText()).toContain("antes, ");
    expect(askedAsOf(client)).toHaveLength(0);
  });

  it("a Central só sabe o período inteiro, e a tela diz", async () => {
    show("conversations", REAL_ESTATE);
    expect(await cardText()).toContain("período anterior completo: 243");
  });

  it("a média por dia do movimento usa o período anterior inteiro", async () => {
    show("daily_movement", REAL_ESTATE);
    expect(await cardText()).toContain("média do período anterior, 5,7 leads por dia");
  });

  it("hoje contra ontem inteiro não ganha seta", async () => {
    show("new_leads", OLD_SERVER, { period: { from: TODAY, to: TODAY } });
    const text = await cardText();
    expect(text).toContain("ontem, o dia todo: 171");
    expect(text).not.toMatch(/subiu|caiu/);
  });
});

describe("ver em tabela", () => {
  it.each(["daily_movement", "daily_sales_value"] as const)("%s mostra o valor de cada dia sem precisar de ponteiro", async (id) => {
    show(id, REAL_ESTATE);
    fireEvent.click(await screen.findByRole("button", { name: "Ver em tabela" }));
    const rows = within(screen.getByRole("table")).getAllByRole("rowheader");
    expect(rows).toHaveLength(30);
    expect(rows[0].textContent).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    expect(screen.getByRole("button", { name: "Ver gráfico" })).toBeInTheDocument();
  });
});

describe("tempo de resposta sem faixa", () => {
  it.each([
    ["coleta desligada", { measured: false }],
    ["nenhuma resposta contada", { replies: [0, 0, 0, 0, 0, 0, 0] }],
    ["ainda sem medição", { measuredSince: null }],
  ] as Array<[string, Partial<FakeAccount>]>)("%s: mostra a média que a Central tem", async (_name, over) => {
    show("response_time", { ...REAL_ESTATE, ...over });
    const text = await cardText();
    expect(text).toContain("primeira resposta, em média");
    expect(text).toMatch(/1[56] min/);
  });
});

describe("permissão e agenda", () => {
  it("recusa por permissão não vira \"tentar de novo\"", async () => {
    show("new_leads", REAL_ESTATE, {
      over: {
        "reports:getLeadSplit": () => {
          throw new ConvexError("Você não tem acesso aos relatórios.");
        },
      },
    });
    expect(await cardText()).toContain("Você não tem permissão para ver este número.");
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
  });

  it("agenda fechada para a pessoa é falta de permissão, não falta de horário", async () => {
    show("attendance", CLINIC, { over: { "scheduling:listAgendaAppointments": () => ({ enabled: false, appointments: [], next: null }) } });
    expect(await cardText()).toContain("Você não tem permissão para ver este número.");
  });

  it("quem só vê a própria agenda é avisado", async () => {
    show("attendance", CLINIC, { over: { "teamMembers:getCurrentTeamMember": () => ({ _id: "m0", role: "agent", permissions: { ...DEFAULT_PERMISSIONS.agent, agenda: "view_own" } }) } });
    expect(await cardText()).toContain("Só os seus horários");
  });

  it("quem vê a agenda toda não lê aviso", async () => {
    show("attendance", CLINIC);
    expect(await cardText()).not.toContain("Só os seus horários");
  });
});

it("campo que deixou de ser de seleção explica, sem tentar de novo", async () => {
  show("custom_card", REAL_ESTATE, {
    config: { metric: "new_leads", splitBy: "custom_field", fieldKey: "campo", view: "table", period: "page" },
    over: {
      "fieldDefinitions:getFieldDefinitions": () => [{ _id: "f1", key: "campo", name: "Tipo", type: "text", entityType: "lead", order: 0 }],
      "reports:getLeadSplit": () => {
        throw new ConvexError("Campo inválido.");
      },
    },
  });
  expect(await cardText()).toContain("Este campo não pode mais ser usado para dividir.");
  expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
});

describe("moeda que a leitura não garante", () => {
  // Só a leitura que confere a moeda bate no teto; a Central veio inteira.
  const salesCut: Options = {
    over: {
      "reports:getLeadSplit": (args) => {
        const data = answers(HOTEL)("reports:getLeadSplit", args) as object;
        return args.metric === "sales_value" ? { ...data, truncated: true } : data;
      },
    },
  };
  const CUT = "não dá para somar com segurança";

  it.each(["sales_value", "avg_sale_value", "daily_sales_value"] as const)("%s com unidade: leitura cortada não mostra o valor", async (id) => {
    show(id, HOTEL, { ...salesCut, filters: unit });
    const text = await cardText();
    expect(text).toContain(CUT);
    expect(text).not.toContain("R$");
  });

  it.each(["unit_performance", "source_performance", "ad_return"] as const)("%s: idem", async (id) => {
    show(id, HOTEL, salesCut);
    const text = await cardText();
    expect(text).toContain(CUT);
    expect(text).not.toContain("R$");
  });

  it("vendas por unidade ficam só na quantidade", async () => {
    show("unit_sales", HOTEL, salesCut);
    expect(await cardText()).toContain("Pousada da Praia");
    expect(screen.queryByRole("radio", { name: "Valor" })).not.toBeInTheDocument();
  });

  it("anúncios ficam só no gasto, sem dizer que houve outra moeda", async () => {
    show("ad_spend", HOTEL, salesCut);
    const text = await cardText();
    expect(text).toContain("R$ 12,3 mil no período");
    expect(text).toContain("vendas demais neste período para conferir a moeda");
    expect(text).not.toContain("71,2");
  });

  it("contar vendas não depende da moeda", async () => {
    show("sales", HOTEL, { ...salesCut, filters: unit });
    const text = await cardText();
    expect(text).toContain("52");
    expect(text).not.toContain(CUT);
  });

  // Vendas em reais e uma planilha de vendas em dólar: a divisão só vê os reais, a Central soma tudo.
  it.each([
    ["sales_value", unit],
    ["avg_sale_value", unit],
    ["daily_sales_value", unit],
    ["unit_sales", {}],
    ["unit_performance", {}],
    ["source_performance", {}],
    ["ad_spend", {}],
    ["ad_return", {}],
  ] as Array<[WidgetId, CardFilters]>)("%s: o \"i\" avisa que venda importada em outra moeda entra sem conversão", async (id, filters) => {
    show(id, HOTEL, { filters });
    const definition = await definitionText();
    expect(definition).toContain("o que veio de planilha e o que foi arquivado");
    expect(definition).toContain("Se houver venda importada em outra moeda, ela entra na soma sem conversão.");
  });

  it("o valor que vem da divisão, separado por moeda, não leva esse aviso", async () => {
    show("sales_value", HOTEL);
    expect(await definitionText()).not.toContain("sem conversão");
  });
});
