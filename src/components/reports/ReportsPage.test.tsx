import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CardDataProvider } from "@/components/cards/CardDataProvider";
import { cardCopy } from "@/components/cards/cardCopy";
import { preloadCards } from "@/test/preloadCards";
import { renderWithRouter } from "@/test/render";
import { answers, CLINIC, factsOf, fieldsOf, fakeClient, HOTEL, labelsOf, listsOf, NOW, ORG, pagesOf, REAL_ESTATE, ZONE, type FakeAccount } from "@/test/reportsFixture";
import type { Id } from "../../../convex/_generated/dataModel";
import type { WidgetId } from "../../../convex/lib/widgetCatalog";
import { wantsCohortNote } from "@/lib/reportsPrefs";
import { ReportsBody, type ReportsBodyProps } from "./ReportsPage";

/** O ambiente do projeto não tem `localStorage`. */
function fakeStorage() {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
}

// Os arquivos dos cartões (`lazyCard`) e o do modo Personalizar carregados antes: a espera de 1 s de cada teste fica
// para a tela, não para o Vite transformar módulos com a máquina ocupada.
beforeAll(async () => {
  await Promise.all([preloadCards(), import("@/components/customize/PageCustomizer")]);
}, 120_000);

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubGlobal("localStorage", fakeStorage());
});
const media = window.matchMedia;
/** As páginas são abas no computador e um seletor no celular (o padrão do jsdom). */
const onDesktop = () => {
  window.matchMedia = ((query: string) => ({ ...media(query), matches: query.includes("min-width") })) as typeof window.matchMedia;
};
afterEach(() => {
  window.matchMedia = media;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function show(account: FakeAccount, { route = "/app/central", role = "gestor" as "gestor" | "atendente", pages, cohortNote = false, over, labels = labelsOf(account) }: { labels?: ReportsBodyProps["labels"]; over?: Parameters<typeof fakeClient>[1]; cohortNote?: boolean; route?: string; role?: "gestor" | "atendente"; pages?: unknown } = {}) {
  const client = fakeClient(account, over);
  const layout = { pages: pages ?? pagesOf(account, role) } as ReportsBodyProps["layout"];
  const view = renderWithRouter(
    <CardDataProvider client={client}>
      <ReportsBody
        organizationId={ORG as Id<"organizations">}
        memberId="m1"
        cohortNote={cohortNote}
        canSeeTeam={role === "gestor"}
        labels={labels}
        orgName={account.name}
        timeZone={ZONE}
        layout={layout}
        facts={factsOf(account)}
        fields={fieldsOf(account)}
        lists={listsOf(account)}
      />
    </CardDataProvider>,
    { route }
  );
  return { client, ...view };
}

const titles = () => screen.getAllByRole("region").map((r) => within(r).getByRole("heading").textContent);
const titleOf = (id: WidgetId, account: FakeAccount) => cardCopy(id, labelsOf(account)).title;
const settled = () => waitFor(() => expect(document.querySelector('section[aria-busy="true"]')).toBeNull(), { timeout: 5000 });

describe("Relatórios", () => {
  it("conta sem unidades abre com conteúdo, na ordem do layout", async () => {
    onDesktop();
    show(REAL_ESTATE);
    await screen.findByRole("region", { name: "O que mudou" });
    await settled();
    expect(titles()).toEqual([
      "O que mudou",
      titleOf("lead_outcome", REAL_ESTATE),
      "Leads novos",
      "Vendas no período",
      "Valor em vendas",
      "Tempo de resposta",
      "Movimento por dia",
      "Vendas por corretor",
      "Leads por Tipo de imóvel",
      "Quanto tempo a pessoa espera",
      "Por que não fechou",
      "Funil agora",
    ]);
    expect(screen.queryByRole("tab", { name: "Unidades" })).not.toBeInTheDocument();
  });

  it("respeita a ordem que o servidor devolve, seja qual for", async () => {
    const items = ["funnel_now", "sales", "lead_outcome"].map((widgetId) => ({ key: widgetId, widgetId, size: "M" }));
    show(REAL_ESTATE, { pages: [{ kind: "builtin", source: "member", items, templateItems: items }] });
    await screen.findByRole("region", { name: "Funil agora" });
    await settled();
    expect(titles()).toEqual(["Funil agora", "Vendas no período", titleOf("lead_outcome", REAL_ESTATE)]);
  });

  it("hotelaria tem os blocos da Central, com as palavras dela", async () => {
    onDesktop();
    show(HOTEL);
    await screen.findByRole("region", { name: "O que mudou" });
    await settled();
    expect(titles()).toEqual(
      expect.arrayContaining(["Reservas por unidade", "Conversas", "Abertas agora", "Valor médio por reserva", "Valor vendido por dia", "Tipo de contato", "Pedidos de ajuda da IA"])
    );
    expect(screen.getByRole("tab", { name: "Unidades" })).toBeInTheDocument();
  });

  it("a aba vai para a URL, e o endereço da tela de antes abre a página certa", async () => {
    onDesktop();
    const { router } = show(HOTEL, { route: "/app/central?aba=marketing" });
    expect(await screen.findByRole("tab", { name: "Origem e anúncios", selected: true })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Atendimento" }));
    await waitFor(() => expect(router.state.location.search).toBe("?pagina=service"));
    expect(await screen.findByRole("region", { name: "Por departamento" })).toBeInTheDocument();
  });

  it("atendente não vê a página nem os cartões de equipe, nem o filtro de pessoa", async () => {
    show(REAL_ESTATE, { role: "atendente" });
    await screen.findByRole("region", { name: "O que mudou" });
    expect(within(screen.getByLabelText("Página")).getAllByRole("option").map((o) => o.textContent)).toEqual(["Visão geral", "Atendimento", "Origem e anúncios"]);
    expect(screen.queryByRole("region", { name: "Vendas por corretor" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Filtros" }));
    expect(await screen.findByLabelText("Origem")).toBeInTheDocument();
    expect(screen.queryByLabelText("Corretor")).not.toBeInTheDocument();
  });

  it("período e filtro vão para a URL e para as consultas", async () => {
    const { client, router } = show(REAL_ESTATE);
    fireEvent.change(await screen.findByLabelText("Período"), { target: { value: "7" } });
    await waitFor(() => expect(router.state.location.search).toBe("?periodo=7"));
    fireEvent.click(screen.getByRole("button", { name: "Filtros" }));
    fireEvent.change(await screen.findByLabelText("Funil"), { target: { value: "b1" } });
    await waitFor(() => expect(router.state.location.search).toBe("?periodo=7&funil=b1"));
    await waitFor(() =>
      expect(client.calls.some((c) => c.name === "reports:getLeadSplit" && c.args.fromDay === "2026-12-21" && c.args.boardId === "b1")).toBe(true)
    );
  });

  it("filtro de um funil que não existe mais é ignorado", async () => {
    const { client } = show(REAL_ESTATE, { route: "/app/central?funil=apagado" });
    await screen.findByRole("region", { name: "O que mudou" });
    await settled();
    expect(client.calls.every((c) => c.args.boardId === undefined)).toBe(true);
  });

  it("cartões com a mesma leitura leem uma vez, todos com o mesmo instante em minuto cheio", async () => {
    const { client } = show(REAL_ESTATE);
    await screen.findByRole("region", { name: "O que mudou" });
    await settled();
    const splits = client.calls.filter((c) => c.name === "reports:getLeadSplit").map((c) => JSON.stringify(c.args));
    expect(new Set(splits).size).toBe(splits.length);
    const instants = new Set(client.calls.map((c) => c.args.now).filter((n) => n !== undefined));
    expect([...instants]).toEqual([NOW]);
  });

  it("intervalo: as datas começam do período da tela e as que não servem explicam", async () => {
    const { router } = show(REAL_ESTATE);
    fireEvent.change(await screen.findByLabelText("Período"), { target: { value: "custom" } });
    const start = await screen.findByLabelText("De");
    expect(start).toHaveValue("2026-11-28");
    fireEvent.change(start, { target: { value: "2026-08-01" } });
    fireEvent.blur(start);
    expect(screen.getByRole("alert")).toHaveTextContent("no máximo 92 dias");
    expect(router.state.location.search).toContain("de=2026-11-28");
    fireEvent.change(start, { target: { value: "2026-12-01" } });
    fireEvent.blur(start);
    await waitFor(() => expect(router.state.location.search).toContain("de=2026-12-01"));
  });

  it("data digitada em partes: o campo continua o mesmo e só a data inteira vale", async () => {
    const { router, client } = show(REAL_ESTATE, { route: "/app/central?periodo=intervalo&de=2026-11-28&ate=2026-12-27" });
    const start = await screen.findByLabelText("De");
    await settled();
    start.focus();
    const before = client.calls.length;
    // "2026-12-15" passa por 01/12 e por um ano pela metade.
    for (const value of ["2026-12-28", "0002-12-15", "2026-12-01", "2026-12-15"]) fireEvent.change(start, { target: { value } });
    expect(screen.getByLabelText("De")).toBe(start);
    expect(start).toHaveFocus();
    expect(start).toHaveValue("2026-12-15");
    expect(router.state.location.search).toContain("de=2026-11-28");
    expect(client.calls).toHaveLength(before);
    // Sem sair do campo (calendário aberto), vale depois de uma pausa.
    await waitFor(() => expect(router.state.location.search).toContain("de=2026-12-15"), { timeout: 3000 });
    expect(screen.getByLabelText("De")).toBe(start);
    expect(start).toHaveFocus();
  });

  it("a nota da conversão some para sempre depois de dispensada", async () => {
    const first = show(CLINIC, { cohortNote: true });
    const note = await screen.findByRole("complementary", { name: "O que mudou na conversão" });
    fireEvent.click(within(note).getByRole("button", { name: "Entendi, não mostrar de novo" }));
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    first.unmount();
    show(CLINIC, { cohortNote: true });
    await screen.findByRole("region", { name: "O que mudou" });
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("a nota fica só na página que tem a conversão, uma vez", async () => {
    onDesktop();
    show(REAL_ESTATE, { cohortNote: true });
    expect(await screen.findAllByRole("complementary", { name: "O que mudou na conversão" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("tab", { name: "Equipe" }));
    await screen.findByRole("region", { name: "Vendas por corretor" });
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("a nota só aparece quando o servidor diz que a conta vinha da Central", async () => {
    expect([{}, { cohortNote: false }, { cohortNote: "sim" }, { cohortNote: true }].map(wantsCohortNote)).toEqual([false, false, false, true]);
    show(CLINIC);
    await screen.findByRole("region", { name: "O que mudou" });
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
  });

  it("o nome da pessoa abre a ficha com os dias da página", async () => {
    show(REAL_ESTATE, { route: "/app/central?pagina=team" });
    const card = await screen.findByRole("region", { name: "Vendas por corretor" });
    const link = await within(card).findByRole("link", { name: "Ana Lima" });
    expect(link.getAttribute("href")).toMatch(/^\/app\/equipe\/m0\?periodo=datas&de=2026-11-28&ate=2026-12-27&/);
    expect(within(card).queryByRole("link", { name: /Sem corretor/ })).not.toBeInTheDocument();
  });

  it("página própria sem cartão orienta, e continua na lista", async () => {
    onDesktop();
    const pages = [...pagesOf(REAL_ESTATE), { pageKey: "p1", kind: "org", title: "Lançamento do Lago", source: "org", items: [], templateItems: [] }];
    show(REAL_ESTATE, { pages, route: "/app/central?pagina=p1" });
    expect(await screen.findByRole("tab", { name: "Lançamento do Lago", selected: true })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Esta página ainda não tem cartões" })).toBeInTheDocument();
    // Sem cartão não há leitura: "Carregando os números" ficaria para sempre.
    expect(screen.queryByText("Carregando os números")).not.toBeInTheDocument();
  });

  it("a planilha leva o que está na página, na ordem dos cartões", async () => {
    let content = "";
    vi.stubGlobal("Blob", class { constructor(parts: string[]) { content = parts.join(""); } });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    show(REAL_ESTATE);
    await screen.findByRole("region", { name: "O que mudou" });
    await settled();
    await waitFor(() => expect(screen.getByRole("button", { name: "Baixar planilha" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Baixar planilha" }));
    expect(click).toHaveBeenCalledOnce();
    expect(content).toContain("Período;2026-11-28;2026-12-27");
    expect(content).toContain("Ana Lima;6;");
    expect(content.indexOf("O que mudou")).toBeLessThan(content.indexOf("Funil agora"));
    click.mockRestore();
  });

  /** Baixa e devolve o texto da planilha. */
  async function sheet(): Promise<string> {
    let content = "";
    vi.stubGlobal("Blob", class { constructor(parts: string[]) { content = parts.join(""); } });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await waitFor(() => expect(screen.getByRole("button", { name: "Baixar planilha" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Baixar planilha" }));
    click.mockRestore();
    return content;
  }

  it("o link copiado de \"30 dias\" leva as datas, e quem abrir depois vê o mesmo intervalo", async () => {
    const writeText = vi.fn<(link: string) => Promise<void>>(() => Promise.resolve());
    vi.stubGlobal("navigator", Object.assign(navigator, { clipboard: { writeText } }));
    const before = window.location.href;
    window.history.replaceState(null, "", "/app/central?funil=b1&comparar=0");
    const first = show(REAL_ESTATE, { route: "/app/central?funil=b1&comparar=0" });
    fireEvent.click(await screen.findByRole("button", { name: "Copiar link deste período" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    const link = new URL(writeText.mock.calls[0][0]);
    window.history.replaceState(null, "", before);
    expect(link.pathname).toBe("/app/central");
    expect(link.search).toBe("?funil=b1&comparar=0&periodo=intervalo&de=2026-11-28&ate=2026-12-27");
    first.unmount();

    // Três dias depois, "30 dias" já seria outro período.
    vi.setSystemTime(NOW + 3 * 86_400_000);
    const { client } = show(REAL_ESTATE, { route: `${link.pathname}${link.search}` });
    expect(await screen.findByLabelText("De")).toHaveValue("2026-11-28");
    expect(screen.getByLabelText("Até")).toHaveValue("2026-12-27");
    await waitFor(() =>
      expect(client.calls.some((c) => c.name === "reports:getLeadSplit" && c.args.fromDay === "2026-11-28" && c.args.toDay === "2026-12-27")).toBe(true)
    );
  });

  it("a planilha só abre com todos os cartões assentados", async () => {
    let release = () => {};
    const held = new Promise<null>((resolve) => (release = () => resolve(null)));
    show(REAL_ESTATE, { over: { "dashboard:getPipelineOverview": () => held } });
    await waitFor(() => expect(document.querySelectorAll('section[aria-busy="true"]')).toHaveLength(1), { timeout: 5000 });
    expect(screen.getByRole("button", { name: "Baixar planilha" })).toBeDisabled();
    // Desligado, o botão diz por quê.
    expect(screen.getByRole("button", { name: "Baixar planilha" })).toHaveAccessibleDescription(
      "A planilha fica disponível quando os números terminarem de carregar."
    );
    release();
    await waitFor(() => expect(screen.getByRole("button", { name: "Baixar planilha" })).toBeEnabled());
  });

  it("a planilha leva os avisos de corte e de filtro, e os cartões criados na ordem da página", async () => {
    const config = { metric: "new_leads", splitBy: "total", view: "number", period: "page" };
    const items = [
      { key: "c1", widgetId: "custom_card", size: "P", config: { ...config, title: "Primeiro" } },
      { key: "w", widgetId: "waiting_time", size: "M" },
      { key: "c2", widgetId: "custom_card", size: "P", config: { ...config, title: "Segundo" } },
      { key: "c3", widgetId: "custom_card", size: "P", config: { ...config, title: "Terceiro" } },
    ];
    const pages = [{ kind: "builtin", source: "member", items, templateItems: items }];
    show({ ...REAL_ESTATE, truncated: true }, { pages, route: "/app/central?funil=b1" });
    await screen.findByRole("region", { name: "Terceiro" });
    await settled();
    const content = await sheet();
    const order = ["Primeiro", "Quanto tempo a pessoa espera", "Segundo", "Terceiro"].map((x) => content.indexOf(x));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
    expect(content).toContain("contamos só os mais recentes do período");
    expect(content).toContain("ainda não está disponível com este filtro");
  });

  it("a planilha do cartão criado tem cabeçalho, e a venda sem valor anotado sai vazia", async () => {
    const created = (key: string, config: object) => ({ key, widgetId: "custom_card", size: "M", config: { period: "page", title: key, ...config } });
    const items = [
      created("Valor", { metric: "sales_value", splitBy: "member", view: "bars" }),
      created("Conversão", { metric: "sales_conversion", splitBy: "source", view: "bars" }),
      created("Tempo", { metric: "response_time", splitBy: "total", view: "bars" }),
      created("Total", { metric: "new_leads", splitBy: "total", view: "number" }),
      created("Dias", { metric: "sales", splitBy: "day", view: "columns" }),
    ];
    const over = {
      "reports:getLeadSplit": (args: Parameters<ReturnType<typeof answers>>[1]) => {
        const data = answers(REAL_ESTATE)("reports:getLeadSplit", args) as { groups: { key: string }[] };
        return { ...data, groups: data.groups.map((g) => (g.key === "m0" ? { ...g, values: [] } : g)) };
      },
    };
    show(REAL_ESTATE, { over, pages: [{ kind: "builtin", source: "member", items, templateItems: items }] });
    await screen.findByRole("region", { name: "Dias" });
    await settled();
    const content = await sheet();
    expect(content).toContain("Valor\r\nCorretor;Valor em vendas\r\nAna Lima;\r\n");
    expect(content).toMatch(/Bruno Reis;"?R\$/);
    expect(content).toContain("Conversão\r\nOrigem;Viraram venda;Leads\r\n");
    expect(content).toContain("Tempo\r\nFaixa de tempo;Respostas\r\naté 1 min;");
    expect(content).toContain("Total\r\nDivisão;Leads novos\r\nTotal;186");
    expect(content).toContain("Dias\r\nDia;Vendas\r\n2026-11-28;");
  });

  it("a impressão diz qual página é", async () => {
    show(REAL_ESTATE, { route: "/app/central?pagina=team&funil=b1" });
    const line = screen.getByText(new RegExp(`^${REAL_ESTATE.name} · Equipe · Funil: `));
    expect(line).toHaveClass("hidden", "print:block");
  });

  it("Equipe: a planilha habilita e leva os cartões de tempo e de recebidos", async () => {
    show(REAL_ESTATE, { route: "/app/central?pagina=team" });
    await screen.findByRole("region", { name: "Quanto tempo a equipe leva" });
    await settled();
    const content = await sheet();
    expect(content).toContain("Pessoa;Recebidos;Vendas;%");
    expect(content).toMatch(/Ana Lima;21;6;29/);
    expect(content).toContain("Até a primeira resposta, mediana (min)");
    expect(content).toMatch(/Mediana da equipe;;8;;5 a 15 min/);
    expect(content).toMatch(/Período anterior;;9;/);
  });

  it("Equipe com filtro ou com a leitura em erro: a planilha sai com o aviso", async () => {
    const filtered = show(REAL_ESTATE, { route: "/app/central?pagina=team&funil=b1" });
    await screen.findByRole("region", { name: "Quanto tempo a equipe leva" });
    await settled();
    expect(await sheet()).toContain("Quanto tempo a equipe leva\r\nEste número ainda não está disponível com este filtro.");
    filtered.unmount();
    const fail = () => Promise.reject(new Error("x"));
    show(REAL_ESTATE, { route: "/app/central?pagina=team", over: { "team:getTeamPeriod": fail } });
    await screen.findByRole("region", { name: "Quanto tempo a equipe leva" });
    await settled();
    expect(await sheet()).toContain("Quanto tempo a equipe leva\r\nNão foi possível carregar este cartão.");
  });

  it("Equipe num período passado: a ficha abre nas mesmas datas", async () => {
    show(REAL_ESTATE, { route: "/app/central?pagina=team&periodo=intervalo&de=2026-11-01&ate=2026-11-30" });
    for (const name of ["Quanto tempo a equipe leva", "Leads recebidos e quantos fecharam"]) {
      const link = await within(await screen.findByRole("region", { name })).findByRole("link", { name: /Ana Lima/ });
      expect(link).toHaveAttribute("href", expect.stringMatching(/^\/app\/equipe\/m0\?periodo=datas&de=2026-11-01&ate=2026-11-30&/));
    }
  });

  it("sem comparar, os cartões de equipe também não pedem nem mostram o período anterior", async () => {
    const { client } = show(REAL_ESTATE, { route: "/app/central?pagina=team&comparar=0" });
    const card = await screen.findByRole("region", { name: "Quanto tempo a equipe leva" });
    await within(card).findByText("Ana Lima");
    expect(client.calls.filter((c) => c.name === "team:getTeamPeriod").map((c) => c.args.compare)).toEqual([false]);
    expect(card).not.toHaveTextContent("antes,");
  });

  it("cartão que quebra ao desenhar não trava a planilha", async () => {
    const silence = vi.spyOn(console, "error").mockImplementation(() => {});
    const items = ["sales", "team_received_closed"].map((widgetId) => ({ key: widgetId, widgetId, size: "M" }));
    const pages = [{ kind: "builtin", source: "member", items, templateItems: items }];
    show(REAL_ESTATE, { pages, over: { "team:getTeamPeriod": () => ({ current: {} }) } });
    await screen.findByRole("button", { name: "Tentar de novo" });
    await settled();
    const content = await sheet();
    expect(content).toContain("Leads recebidos e quantos fecharam\r\nNão foi possível carregar este cartão.");
    expect(content).toContain("Vendas no período");
    silence.mockRestore();
  });

  it("Movimento por dia: vendas de antes cortadas não viram aviso de comparação", async () => {
    const items = [{ key: "d", widgetId: "daily_movement", size: "G" }];
    const pages = [{ kind: "builtin", source: "member", items, templateItems: items }];
    const cutIn = async (metric: string) => {
      const known = answers(REAL_ESTATE);
      const view = show(REAL_ESTATE, {
        pages,
        over: {
          "reports:getLeadSplit": (args) => {
            const data = known("reports:getLeadSplit", args) as object;
            return args.metric === metric && String(args.toDay) < "2026-12-27" ? { ...data, truncated: true } : data;
          },
        },
      });
      const card = await screen.findByRole("region", { name: "Movimento por dia" });
      await settled();
      const seen = card.textContent ?? "";
      view.unmount();
      return seen.includes("não dá para comparar");
    };
    expect(await cutIn("sales_value")).toBe(false);
    expect(await cutIn("new_leads")).toBe(true);
  });

  it("o filtro de pessoa concorda com a palavra da conta", async () => {
    const labels = { ...labelsOf(REAL_ESTATE), member: { ...labelsOf(REAL_ESTATE).member, one: "consultora", many: "consultoras", gender: "f" as const } };
    show(REAL_ESTATE, { labels });
    fireEvent.click(await screen.findByRole("button", { name: "Filtros" }));
    expect(await screen.findByRole("option", { name: "Todas as consultoras" })).toBeInTheDocument();
  });
});
