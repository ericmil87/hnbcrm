import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ConvexProvider } from "convex/react";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardDataProvider } from "@/components/cards/CardDataProvider";
import { DashboardV2 } from "@/components/dashboard/v2/DashboardV2";
import { ReportsBody, type ReportsBodyProps } from "@/components/reports/ReportsPage";
import { dashboardAnswers, ORG, REAL_ESTATE_12, type FakeViewer } from "@/test/dashboardFixtures";
import { fakeConvexClient, type FakeAnswers } from "@/test/fakeConvexClient";
import { renderWithRouter } from "@/test/render";
import { factsOf, fakeClient, fieldsOf, labelsOf, listsOf, NOW, pagesOf, REAL_ESTATE, ZONE } from "@/test/reportsFixture";
import type { Id } from "../../../convex/_generated/dataModel";

const media = window.matchMedia;
const onDesktop = () => {
  window.matchMedia = ((query: string) => ({ ...media(query), matches: query.includes("min-width") })) as typeof window.matchMedia;
};
/** O jsdom não mede nada: cada cartão ocupa uma faixa de 60 px, na ordem da lista. */
const measure = () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const place = this.hasAttribute("data-card") ? [...document.querySelectorAll("[data-card]")].indexOf(this) : 0;
    return new DOMRect(0, place * 60, 300, 52);
  });
};
beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
});
afterEach(() => {
  window.matchMedia = media;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const items = (...ids: string[]) => ids.map((widgetId) => ({ key: widgetId, widgetId, size: "M" }));
const order = () => [...document.querySelectorAll("[data-card]")].map((el) => el.getAttribute("data-card"));
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const dialog = (name: string) => screen.findByRole("dialog", { name });
const editor = () => screen.findByRole("region", { name: "Personalizar" }, { timeout: 5000 });

async function openPanel(viewer: FakeViewer, { over = {}, onWrite, reportsOn = false }: { over?: Record<string, unknown>; onWrite?: FakeAnswers; reportsOn?: boolean } = {}) {
  const fake = fakeConvexClient(dashboardAnswers(viewer, over), onWrite);
  const team = viewer.self === undefined;
  const view = renderWithRouter(
    <ConvexProvider client={fake.client}>
      <DashboardV2 organizationId={ORG} memberId={(team ? "m50" : `m${viewer.self}`) as Id<"teamMembers">} canSeeTeam={team} reportsOn={reportsOn} />
    </ConvexProvider>,
    { route: "/app/painel" }
  );
  const button = await screen.findByRole("button", { name: "Personalizar" }, { timeout: 5000 });
  await waitFor(() => expect(document.querySelector("[aria-busy=true], .skeleton-shimmer")).toBeNull(), { timeout: 5000 });
  return { ...fake, ...view, button };
}
async function editPanel(...args: Parameters<typeof openPanel>) {
  const view = await openPanel(...args);
  fireEvent.click(view.button);
  await editor();
  return view;
}

async function editReports({ pages, onWrite, role = "gestor", route = "/app/central", canSaveOrgDefault = false }: { pages?: unknown; onWrite?: FakeAnswers; role?: "gestor" | "atendente"; route?: string; canSaveOrgDefault?: boolean } = {}) {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  const fake = fakeConvexClient(() => undefined, onWrite);
  const client = fakeClient(REAL_ESTATE);
  const body = (layoutPages: unknown) => (
    <ConvexProvider client={fake.client}>
      <CardDataProvider client={client}>
        <ReportsBody
          organizationId={ORG as Id<"organizations">}
          memberId="m1"
          cohortNote={false}
          canSeeTeam={role === "gestor"}
          labels={labelsOf(REAL_ESTATE)}
          orgName="Imobiliária Horizonte"
          timeZone={ZONE}
          layout={{ pages: layoutPages, canSaveOrgDefault } as ReportsBodyProps["layout"]}
          facts={factsOf(REAL_ESTATE)}
          fields={fieldsOf(REAL_ESTATE)}
          lists={listsOf(REAL_ESTATE)}
        />
      </CardDataProvider>
    </ConvexProvider>
  );
  const view = renderWithRouter(body(pages ?? pagesOf(REAL_ESTATE, role)), { route });
  fireEvent.click(await screen.findByRole("button", { name: "Personalizar" }));
  await editor();
  return { ...fake, ...view, client };
}

describe("entrar e sair", () => {
  it("entra com os cartões do layout, sem ler nada novo, e Descartar volta com o foco no botão", async () => {
    onDesktop();
    const { reads, writes, watching } = await openPanel({ account: REAL_ESTATE_12 });
    const before = { reads: reads.length, watching: watching() };
    click("Personalizar");
    await editor();
    expect(order()).toEqual(["day_summary", "today_so_far", "needs_you", "tasks_mine", "agenda_upcoming", "funnel_now", "team_now", "tasks_team", "team_response_time", "team_received_closed", "tasks_period"]);
    await screen.findByRole("region", { name: "Precisa de você" });
    click("Descer Precisa de você");
    expect(reads).toHaveLength(before.reads);
    expect(before.watching).toEqual(expect.arrayContaining(watching()));
    click("Subir Precisa de você");
    click("Descartar");
    expect(await screen.findByRole("button", { name: "Personalizar" })).toHaveFocus();
    expect(writes).toEqual([]);
  });

  it("sem o layout do servidor não há o que personalizar", async () => {
    const fake = fakeConvexClient(dashboardAnswers({ account: REAL_ESTATE_12 }, { "dashboardLayouts:get": new Error("x") }));
    renderWithRouter(
      <ConvexProvider client={fake.client}>
        <DashboardV2 organizationId={ORG} memberId={"m50" as Id<"teamMembers">} canSeeTeam reportsOn={false} />
      </ConvexProvider>
    );
    expect(await screen.findByRole("region", { name: "Precisa de você" }, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Personalizar" })).not.toBeInTheDocument();
  });

  it("sair da página com mudança pede confirmação; voltar atrás na mudança, não", async () => {
    const { router } = await editPanel({ account: REAL_ESTATE_12 });
    click("Descer Precisa de você");
    await act(() => router.navigate("/app/conversas"));
    const ask = await dialog("Descartar as mudanças desta página?");
    fireEvent.click(within(ask).getByRole("button", { name: "Continuar editando" }));
    expect(router.state.location.pathname).toBe("/app/painel");
    expect(order()[3]).toBe("needs_you");

    await act(() => router.navigate("/app/conversas"));
    fireEvent.click(within(await dialog("Descartar as mudanças desta página?")).getByRole("button", { name: "Descartar" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/app/conversas"));
  });

  it("Descartar com mudança pergunta antes e não grava", async () => {
    const { writes } = await editPanel({ account: REAL_ESTATE_12 });
    fireEvent.click(screen.getByRole("switch", { name: "Mostrar Equipe agora" }));
    click("Descartar");
    fireEvent.click(within(await dialog("Descartar as mudanças desta página?")).getByRole("button", { name: "Descartar" }));
    expect(await screen.findByRole("button", { name: "Personalizar" })).toBeInTheDocument();
    expect(writes).toEqual([]);
  });
});

describe("mudar e salvar", () => {
  it("arrasta só com o teclado, anuncia em português e salva a ordem", async () => {
    onDesktop();
    measure();
    const { writes } = await editPanel({ account: REAL_ESTATE_12 });
    const grip = screen.getByRole("button", { name: "Arrastar Resumo do dia" });
    expect(grip).toHaveAccessibleDescription(/aperte espaço/);
    grip.focus();
    const key = async (code: string) => {
      await act(async () => {
        fireEvent.keyDown(document.activeElement ?? document.body, { code });
        await new Promise((r) => setTimeout(r, 30));
      });
    };
    await key("Space");
    await key("ArrowDown");
    await key("ArrowDown");
    expect(screen.getByText("Resumo do dia: posição 3 de 11.")).toBeInTheDocument();
    await key("Space");
    expect(order().slice(0, 3)).toEqual(["today_so_far", "needs_you", "day_summary"]);
    expect(screen.getByText("Resumo do dia: ficou na posição 3 de 11.")).toBeInTheDocument();
    click("Concluir");
    await waitFor(() => expect(writes).toHaveLength(1));
    expect((writes[0].args.items as { key: string }[]).map((i) => i.key).slice(0, 3)).toEqual(["today_so_far", "needs_you", "day_summary"]);
  });

  it("esconder, mudar o tamanho e salvar mandam o layout inteiro, com o que a tela não desenha", async () => {
    const saved = [...items("needs_you", "team_now", "today_so_far"), { key: "z", widgetId: "from_the_future", size: "M" }];
    const { writes } = await editPanel(
      { account: REAL_ESTATE_12 },
      { over: { "dashboardLayouts:get": { surface: "painel", canSeeTeam: true, pages: [{ kind: "builtin", source: "member", updatedAt: 77, items: saved, templateItems: saved }] } } }
    );
    expect(order()).toEqual(["needs_you", "team_now", "today_so_far"]);
    fireEvent.click(screen.getByRole("switch", { name: "Mostrar Equipe agora" }));
    click(/Precisa de você.*Tamanho:.*Médio/);
    fireEvent.click(screen.getByRole("radio", { name: "Pequeno" }));
    expect(screen.queryByRole("radio", { name: "Grande" })).not.toBeInTheDocument();
    click("Concluir");
    await waitFor(() =>
      expect(writes).toEqual([
        {
          name: "dashboardLayouts:saveMine",
          args: {
            organizationId: ORG,
            surface: "painel",
            expectedUpdatedAt: 77,
            items: [
              { key: "needs_you", widgetId: "needs_you", size: "P" },
              { key: "team_now", widgetId: "team_now", size: "M", hidden: true },
              { key: "today_so_far", widgetId: "today_so_far", size: "M" },
              { key: "z", widgetId: "from_the_future", size: "M" },
            ],
          },
        },
      ])
    );
    expect(await screen.findByRole("button", { name: "Personalizar" })).toBeInTheDocument();
  });

  it("Painel: cartão de módulo desligado não aparece na edição e continua no layout ao salvar", async () => {
    const off = [{ key: "by_department", widgetId: "by_department", size: "M" }, { key: "attendance", widgetId: "attendance", size: "M", hidden: true }];
    const saved = [items("needs_you")[0], ...off, items("today_so_far")[0]];
    const { writes } = await editPanel(
      { account: REAL_ESTATE_12 },
      {
        reportsOn: true,
        over: {
          "dashboardLayouts:get": { surface: "painel", canSeeTeam: true, pages: [{ kind: "builtin", source: "member", updatedAt: 1, items: saved, templateItems: saved }] },
          "orgModules:getOrgModules": { units: false, departments: false, attribution: false, central: true, scheduling: false, memberScope: false },
        },
      }
    );
    expect(order()).toEqual(["needs_you", "today_so_far"]);
    click("Descer Precisa de você");
    click("Concluir");
    await waitFor(() => expect(writes).toHaveLength(1));
    expect((writes[0].args.items as unknown[])).toHaveLength(4);
    expect(writes[0].args.items).toEqual(expect.arrayContaining(off));
  });

  it("recusa do servidor aparece como veio e o rascunho fica", async () => {
    let refuse = true;
    const { writes } = await editPanel(
      { account: REAL_ESTATE_12 },
      { onWrite: () => (refuse ? new ConvexError("Cada página aceita até 30 cartões visíveis") : null) }
    );
    click("Descer Resumo do dia");
    screen.getByRole("button", { name: "Concluir" }).focus();
    click("Concluir");
    // Enquanto grava, a grade não aceita mudança que se perderia.
    expect(screen.getByRole("list", { name: "Cartões da página" }).closest("[inert]")).not.toBeNull();
    expect(await screen.findByRole("alert")).toHaveTextContent("Cada página aceita até 30 cartões visíveis");
    expect(screen.getByRole("button", { name: "Concluir" })).toHaveFocus();
    expect(screen.getByRole("list", { name: "Cartões da página" }).closest("[inert]")).toBeNull();
    expect(order()[1]).toBe("day_summary");
    refuse = false;
    click("Concluir");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Personalizar" })).not.toBeInTheDocument());
    expect(writes).toHaveLength(2);
  });
});

describe("padrão da conta", () => {
  it("quem atende: outra lista, sem cartão de equipe, com confirmação que diz quem muda", async () => {
    const { writes } = await editPanel({ account: REAL_ESTATE_12 });
    fireEvent.click(screen.getByRole("radio", { name: "Atendentes" }));
    await waitFor(() => expect(order()[0]).toBe("my_day_summary"));
    click("Adicionar cartão");
    const gallery = await dialog("Adicionar cartão");
    await within(gallery).findByRole("button", { name: "Meu mês: já na página" });
    expect(within(gallery).queryByRole("button", { name: /Equipe agora/ })).not.toBeInTheDocument();
    fireEvent.click(within(gallery).getByRole("button", { name: "Voltar" }));
    click("Descer Meu dia");
    click("Concluir");
    const ask = await dialog("Salvar como padrão da equipe?");
    expect(ask).toHaveTextContent(/quem atende e vê só os próprios números/);
    expect(writes).toEqual([]);
    fireEvent.click(within(ask).getByRole("button", { name: "Salvar padrão" }));
    await waitFor(() => expect(writes[0]).toMatchObject({ name: "dashboardLayouts:saveOrgDefault", args: { role: "atendente", expectedUpdatedAt: 0 } }));
  });

  it("o atendente não vê a escolha", async () => {
    await editPanel({ account: REAL_ESTATE_12, self: 0 });
    expect(screen.queryByRole("radiogroup", { name: "Para quem é esta página" })).not.toBeInTheDocument();
  });

  it("Relatórios: o que está na tela vira o padrão, sem papel", async () => {
    const { writes } = await editReports({ canSaveOrgDefault: true });
    fireEvent.click(screen.getByRole("radio", { name: "Padrão da equipe" }));
    click("Descer O que mudou");
    expect(order()[1]).toBe("what_changed");
    click("Concluir");
    const ask = await dialog("Salvar como padrão da equipe?");
    expect(ask).not.toHaveTextContent("Substitui o padrão atual");
    fireEvent.click(within(ask).getByRole("button", { name: "Salvar padrão" }));
    await waitFor(() => expect(writes[0].name).toBe("dashboardLayouts:saveOrgDefault"));
    expect(writes[0].args).not.toHaveProperty("role");
    expect(writes[0].args).not.toHaveProperty("pageKey");
  });
});

const custom = { key: "c1", widgetId: "custom_card", size: "M", config: { metric: "sales", splitBy: "day", period: "page", view: "columns", title: "Vendas por dia" } };
const future = { key: "z", widgetId: "from_the_future", size: "M" };
/** A conta tem um padrão com cartões que só existem nele, e quem edita tem a própria página. */
const both = [{ kind: "builtin", source: "member", updatedAt: 5, items: items("sales", "loss_reasons"), templateItems: items("sales"), orgItems: [...items("new_leads"), custom, future], orgUpdatedAt: 9 }];
const choose = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));

describe("cada destino parte do que está salvo nele", () => {
  it("mostra o padrão da equipe; com mudança, pergunta antes de trocar", async () => {
    const { writes } = await editReports({ pages: both, canSaveOrgDefault: true });
    expect(order()).toEqual(["sales", "loss_reasons"]);
    click(/^Descer Vendas/);
    choose("Padrão da equipe");
    const ask = await dialog("Descartar as mudanças desta página?");
    expect(order()).toEqual(["loss_reasons", "sales"]);
    fireEvent.click(within(ask).getByRole("button", { name: "Descartar" }));
    expect(order()[0]).toBe("new_leads");
    expect(order()).not.toContain("sales");
    fireEvent.click(screen.getByRole("switch", { name: "Mostrar Leads novos" }));
    click("Concluir");
    const confirm = await dialog("Salvar como padrão da equipe?");
    expect(confirm).toHaveTextContent("Substitui o padrão atual");
    fireEvent.click(within(confirm).getByRole("button", { name: "Salvar padrão" }));
    await waitFor(() => expect(writes[0]).toMatchObject({ name: "dashboardLayouts:saveOrgDefault", args: { expectedUpdatedAt: 9 } }));
    expect(writes[0].args.items).toEqual([{ ...items("new_leads")[0], hidden: true }, custom, future]);
  });

  it("copiar da minha página não apaga o cartão criado nem o desconhecido do padrão", async () => {
    const { writes } = await editReports({ pages: both, canSaveOrgDefault: true });
    choose("Padrão da equipe");
    click("Copiar da minha página");
    expect(order().slice(0, 2)).toEqual(["sales", "loss_reasons"]);
    click("Concluir");
    fireEvent.click(within(await dialog("Salvar como padrão da equipe?")).getByRole("button", { name: "Salvar padrão" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].args.items).toEqual([...items("sales", "loss_reasons"), { ...custom, hidden: true }, { ...future, hidden: true }]);
  });

  it("restaurar o padrão da equipe apaga o da conta", async () => {
    const { writes } = await editReports({ pages: both, canSaveOrgDefault: true });
    choose("Padrão da equipe");
    click("Restaurar padrão");
    const ask = await dialog("Restaurar o padrão?");
    expect(ask).toHaveTextContent("O padrão salvo pela conta é apagado");
    fireEvent.click(within(ask).getByRole("button", { name: "Restaurar" }));
    await waitFor(() => expect(writes).toEqual([{ name: "dashboardLayouts:resetOrgDefault", args: { organizationId: ORG, surface: "relatorios" } }]));
  });

  it("quem só pode salvar o dos atendentes não vê a opção da gestão, e os cartões deles vêm só com o nome", async () => {
    onDesktop();
    const base = dashboardAnswers({ account: REAL_ESTATE_12 })("dashboardLayouts:get", { role: "atendente" }) as object;
    await editPanel({ account: REAL_ESTATE_12 }, { over: { "dashboardLayouts:get": { ...base, canSaveOrgDefaultByRole: { gestor: false, atendente: true } } } });
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(expect.arrayContaining(["Só para mim", "Atendentes"]));
    expect(screen.queryByRole("radio", { name: "Gestão" })).not.toBeInTheDocument();
    choose("Atendentes");
    await waitFor(() => expect(order()[0]).toBe("my_day_summary"));
    expect(screen.getAllByText("Os números aparecem para quem usa este padrão.")).toHaveLength(order().length);
  });

  it.each([[false, true], [true, false]])("Carteira %s: cartão de Relatórios no padrão dos atendentes = %s", async (memberScope, offered) => {
    const modules = { units: false, departments: false, attribution: false, central: true, scheduling: false, memberScope };
    await editPanel({ account: REAL_ESTATE_12 }, { reportsOn: true, over: { "orgModules:getOrgModules": modules } });
    const has = async (present: string) => {
      click("Adicionar cartão");
      const gallery = await dialog("Adicionar cartão");
      await within(gallery).findByRole("button", { name: present });
      const found = within(gallery).queryByRole("button", { name: "Adicionar Leads novos" }) !== null;
      fireEvent.click(within(gallery).getByRole("button", { name: "Voltar" }));
      return found;
    };
    // Para si, quem é da gestão vê tudo com ou sem Carteira.
    expect(await has("Equipe agora: já na página")).toBe(true);
    choose("Atendentes");
    await waitFor(() => expect(order()[0]).toBe("my_day_summary"));
    expect(await has("Meu mês: já na página")).toBe(offered);
  });
});

describe("mover o cartão", () => {
  it("no celular só há as setas, sem alça de arrastar", async () => {
    await editPanel({ account: REAL_ESTATE_12 });
    expect(screen.queryByRole("button", { name: /^Arrastar / })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Descer Precisa de você" })).toBeInTheDocument();
  });

  it("no cartão P do computador fica a alça, sem as setas", async () => {
    onDesktop();
    await editPanel({ account: REAL_ESTATE_12 });
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Tamanho de Precisa de você" })).getByRole("radio", { name: "Pequeno" }));
    expect(screen.getByRole("button", { name: "Arrastar Precisa de você" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Descer Precisa de você" })).not.toBeInTheDocument();
  });
});

describe("concluir sem mudança", () => {
  it("só sai, sem gravar nada", async () => {
    const { writes } = await editPanel({ account: REAL_ESTATE_12 });
    click("Concluir");
    expect(await screen.findByRole("button", { name: "Personalizar" })).toBeInTheDocument();
    expect(writes).toEqual([]);
  });
});

describe("galeria: cartões que precisam de algo antes", () => {
  it("ficam numa seção recolhida, com o motivo, em vez de sumirem", async () => {
    await editPanel({ account: REAL_ESTATE_12 });
    click("Adicionar cartão");
    const gallery = await dialog("Adicionar cartão");
    const toggle = await within(gallery).findByRole("button", { name: "Precisam de algo antes" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(gallery).getAllByText("O módulo Relatórios está desligado nesta conta.")).not.toHaveLength(0);
    // A Agenda por horário aparece com o motivo; o catálogo, que depende de liberação, não é anunciado.
    expect(within(gallery).getByText("Agenda de hoje")).toBeInTheDocument();
    expect(within(gallery).queryByText(/pelo catálogo/)).not.toBeInTheDocument();
  });
});

describe("enquanto se edita", () => {
  const page = (updatedAt: number, ...ids: string[]) => ({
    surface: "painel", canSeeTeam: true, pages: [{ kind: "builtin", source: "member", updatedAt, items: items(...ids), templateItems: items("needs_you") }],
  });
  const start = () => editPanel({ account: REAL_ESTATE_12 }, { over: { "dashboardLayouts:get": page(1, "needs_you", "team_now", "today_so_far") } });

  it("mudou em outra aba: ver a versão nova troca o rascunho", async () => {
    const { push } = await start();
    click("Descer Precisa de você");
    act(() => push("dashboardLayouts:get", page(2, "today_so_far", "needs_you")));
    expect(screen.getByText("Esta página mudou em outra aba.")).toBeInTheDocument();
    expect(order()).toEqual(["team_now", "needs_you", "today_so_far"]);
    click("Ver a versão nova");
    expect(order()).toEqual(["today_so_far", "needs_you"]);
    expect(screen.queryByText("Esta página mudou em outra aba.")).not.toBeInTheDocument();
  });

  it("mudou em outra aba: manter a minha salva por cima da versão nova", async () => {
    const { push, writes } = await start();
    click("Descer Precisa de você");
    act(() => push("dashboardLayouts:get", page(2, "today_so_far", "needs_you")));
    click("Manter a minha");
    expect(order()).toEqual(["team_now", "needs_you", "today_so_far"]);
    click("Concluir");
    await waitFor(() => expect(writes[0]).toMatchObject({ name: "dashboardLayouts:saveMine", args: { expectedUpdatedAt: 2, items: items("team_now", "needs_you", "today_so_far") } }));
  });

  it("falha passageira da leitura não desmonta a edição", async () => {
    const { push } = await start();
    click("Descer Precisa de você");
    act(() => push("dashboardLayouts:get", new Error("caiu")));
    expect(order()).toEqual(["team_now", "needs_you", "today_so_far"]);
  });

  it("Descartar ao navegar para a própria rota sai da edição", async () => {
    const { router, writes } = await start();
    click("Descer Precisa de você");
    await act(() => router.navigate("/app/painel"));
    fireEvent.click(within(await dialog("Descartar as mudanças desta página?")).getByRole("button", { name: "Descartar" }));
    expect(await screen.findByRole("button", { name: "Personalizar" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Personalizar" })).not.toBeInTheDocument();
    expect(writes).toEqual([]);
  });
});

describe("restaurar", () => {
  const personal = [{ kind: "builtin", source: "member", updatedAt: 5, items: items("sales", "loss_reasons"), templateItems: items("sales") }];

  it("pergunta antes e apaga o ajuste pessoal", async () => {
    const { writes } = await editReports({ pages: personal });
    click("Restaurar padrão");
    const ask = await dialog("Restaurar o padrão?");
    expect(writes).toEqual([]);
    fireEvent.click(within(ask).getByRole("button", { name: "Restaurar" }));
    await waitFor(() => expect(writes).toEqual([{ name: "dashboardLayouts:resetMine", args: { organizationId: ORG, surface: "relatorios" } }]));
  });

  it("quem já está no padrão não restaura; com rascunho mudado, volta sem chamar o servidor", async () => {
    const { writes } = await editReports();
    expect(screen.getByRole("button", { name: "Restaurar padrão" })).toHaveAttribute("aria-disabled", "true");
    const start = order();
    click("Descer O que mudou");
    click("Restaurar padrão");
    fireEvent.click(within(await dialog("Restaurar o padrão?")).getByRole("button", { name: "Restaurar" }));
    expect(order()).toEqual(start);
    expect(writes).toEqual([]);
  });

  it("página só minha não tem padrão", async () => {
    await editReports({
      route: "/app/central?pagina=p1",
      canSaveOrgDefault: true,
      pages: [...pagesOf(REAL_ESTATE), { pageKey: "p1", kind: "member", title: "Minhas vendas", source: "member", updatedAt: 1, items: items("sales"), templateItems: [] }],
    });
    expect(screen.getByText("Minhas vendas")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Restaurar padrão" })).not.toBeInTheDocument();
    expect(screen.queryByRole("radio", { name: "Padrão da equipe" })).not.toBeInTheDocument();
  });
});

describe("galeria e modelos", () => {
  it("adiciona no fim sem ler o número novo, e marca como presente", async () => {
    onDesktop();
    const { client, writes } = await editReports({ pages: [{ kind: "builtin", source: "template", items: items("loss_reasons"), templateItems: items("loss_reasons") }] });
    await screen.findByRole("region", { name: "Por que não fechou" });
    const before = client.calls.length;
    fireEvent.click(screen.getAllByRole("button", { name: "Adicionar cartão" })[0]);
    const gallery = await dialog("Adicionar cartão");
    expect(within(gallery).getByRole("button", { name: "Por que não fechou: já na página" })).toHaveAttribute("aria-disabled", "true");
    expect(within(gallery).getByRole("button", { name: "Não achou? Crie um cartão" })).toBeInTheDocument();
    fireEvent.click(within(gallery).getByRole("button", { name: "Adicionar Vendas por corretor" }));
    expect(within(gallery).getByRole("button", { name: "Vendas por corretor: já na página" })).toBeInTheDocument();
    expect(order()).toEqual(["loss_reasons", "sales_by_member"]);
    expect(client.calls).toHaveLength(before);
    fireEvent.click(within(gallery).getByRole("button", { name: "Fechar" }));
    click("Concluir");
    await waitFor(() => expect((writes[0].args.items as unknown[]).at(-1)).toEqual({ key: "sales_by_member", widgetId: "sales_by_member", size: "M" }));
  });

  it("quem não vê a equipe não recebe cartão de equipe; busca sem acento", async () => {
    await editReports({ role: "atendente" });
    click("Adicionar cartão");
    const gallery = await dialog("Adicionar cartão");
    expect(within(gallery).queryByRole("button", { name: /corretor/ })).not.toBeInTheDocument();
    expect(within(gallery).queryByRole("region", { name: "Equipe" })).not.toBeInTheDocument();
    fireEvent.change(within(gallery).getByRole("searchbox"), { target: { value: "horario" } });
    await waitFor(() => expect(within(gallery).queryByRole("button", { name: /Por que não fechou/ })).not.toBeInTheDocument());
    expect(within(gallery).getByRole("button", { name: /Horário de pico/ })).toBeInTheDocument();
  });

  it("Painel sem Relatórios não oferece cartão que lê Relatórios", async () => {
    await editPanel({ account: REAL_ESTATE_12, self: 0 });
    click("Adicionar cartão");
    const gallery = await dialog("Adicionar cartão");
    await within(gallery).findByRole("button", { name: "Meu mês: já na página" });
    expect(within(gallery).queryByRole("button", { name: /Leads novos/ })).not.toBeInTheDocument();
    expect(within(gallery).queryByRole("button", { name: /Crie um cartão/ })).not.toBeInTheDocument();
    expect(within(gallery).queryByRole("button", { name: /Equipe agora/ })).not.toBeInTheDocument();
  });

  it("modelo troca o rascunho e só grava no Concluir", async () => {
    const { writes } = await editReports();
    click("Usar outro modelo");
    const picker = await dialog("Usar outro modelo");
    expect(within(picker).getByRole("button", { name: /Imobiliária \(em uso\)/ })).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole("button", { name: /^Loja/ }));
    expect(order()).toContain("peak_hours");
    expect(order()).not.toContain("funnel_now");
    expect(writes).toEqual([]);
    click("Concluir");
    await waitFor(() => expect(writes).toHaveLength(1));
  });

  it("página com tudo escondido continua nas abas", async () => {
    const pages = pagesOf(REAL_ESTATE).map((p) => (p.pageKey === "service" ? { ...p, items: p.items.map((i) => ({ ...i, hidden: true })) } : p));
    await editReports({ pages, route: "/app/central?pagina=service" });
    expect(screen.getByText("Atendimento")).toBeInTheDocument();
  });
});
