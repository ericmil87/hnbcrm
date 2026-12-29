import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ConvexProvider } from "convex/react";
import { ConvexError } from "convex/values";
import { useState } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CardDataProvider } from "@/components/cards/CardDataProvider";
import { ReportsBody, type ReportsBodyProps } from "@/components/reports/ReportsPage";
import { fakeConvexClient, type FakeAnswers } from "@/test/fakeConvexClient";
import { renderWithRouter } from "@/test/render";
import { factsOf, fakeClient, fieldsOf, labelsOf, listsOf, NOW, ORG, pagesOf, REAL_ESTATE, ZONE } from "@/test/reportsFixture";
import type { Id } from "../../../convex/_generated/dataModel";

const media = window.matchMedia;
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  window.matchMedia = ((query: string) => ({ ...media(query), matches: query.includes("min-width") })) as typeof window.matchMedia;
});
afterEach(() => {
  window.matchMedia = media;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Page = Record<string, unknown> & { items: Record<string, unknown>[] };
const own = (over: Partial<Page> = {}): Page => ({ pageKey: "p1", kind: "member", title: "Minhas vendas", source: "member", updatedAt: 9, items: [], templateItems: [], ...over });
const saved = { key: "c1", widgetId: "custom_card", size: "M", config: { metric: "sales", splitBy: "day", period: "page", view: "line", title: "Fechados por dia" } };

function open({ pages = [], route = "/app/central?pagina=p1", role = "gestor", manages = false, onWrite }: { pages?: Page[]; route?: string; role?: "gestor" | "atendente"; manages?: boolean; onWrite?: FakeAnswers } = {}) {
  const fake = fakeConvexClient(() => undefined, onWrite);
  const client = fakeClient(REAL_ESTATE);
  const body = (list: Page[]) => (
    <ConvexProvider client={fake.client}>
      <CardDataProvider client={client}>
        <ReportsBody
          organizationId={ORG as Id<"organizations">}
          memberId="m1"
          cohortNote={false}
          canSeeTeam={role === "gestor"}
          labels={labelsOf(REAL_ESTATE)}
          orgName={REAL_ESTATE.name}
          timeZone={ZONE}
          layout={{ pages: [...pagesOf(REAL_ESTATE, role), ...list], canSaveOrgDefault: manages } as unknown as ReportsBodyProps["layout"]}
          facts={factsOf(REAL_ESTATE)}
          fields={fieldsOf(REAL_ESTATE)}
          lists={listsOf(REAL_ESTATE)}
        />
      </CardDataProvider>
    </ConvexProvider>
  );
  let setPages: (list: Page[]) => void = () => {};
  const Host = () => {
    const [list, setList] = useState(pages);
    setPages = setList;
    return body(list);
  };
  const view = renderWithRouter(<Host />, { route });
  return { ...fake, ...view, client, setPages: (list: Page[]) => act(() => setPages(list)), splits: () => client.calls.filter((c) => c.name === "reports:getLeadSplit") };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const step = (name: string) => screen.getByRole("button", { name: new RegExp(name), expanded: true });
/** Enter no elemento com foco: o jsdom não transforma a tecla em clique. */
const press = (el: HTMLElement) => {
  el.focus();
  expect(el).toHaveFocus();
  fireEvent.click(el);
};
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));

async function openBuilder(options: Parameters<typeof open>[0] = {}) {
  const view = open({ pages: [own()], ...options });
  fireEvent.click(await screen.findByRole("button", { name: "Adicionar cartão" }));
  const gallery = await screen.findByRole("dialog", { name: "Adicionar cartão" }, { timeout: 5000 });
  fireEvent.click(within(gallery).getByRole("button", { name: "Não achou? Crie um cartão" }));
  await screen.findByRole("region", { name: "Criar cartão" });
  return view;
}

describe("criar cartão em 3 passos", () => {
  it("de ponta a ponta pelo teclado: o foco segue os passos e o Concluir grava o layout", async () => {
    const { writes, splits } = await openBuilder();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByText(/Copiloto/)).not.toBeInTheDocument();
    expect(button(/Como dividir/)).toBeDisabled();
    press(button(/^Vendas\s*O que fechou/));
    expect(step("Como dividir")).toHaveFocus();
    await wait(450);
    // Sem a divisão ainda não há cartão, e nada é lido.
    expect(splits()).toEqual([]);
    press(button("Tipo de imóvel"));
    expect(step("Como mostrar")).toHaveFocus();
    expect(button(/^Barras/)).toHaveAttribute("aria-pressed", "true");
    expect(button(/^Barras\s*Sugestão$/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Partes do total/ })).not.toBeInTheDocument();
    press(button("Tabela"));
    expect(button(/Como mostrar/)).toHaveAttribute("aria-expanded", "false");
    expect(button(/O que medir/)).toHaveTextContent("Vendas");

    expect(screen.getByLabelText("Nome do cartão")).toHaveValue("Vendas por tipo de imóvel");
    const preview = screen.getByRole("region", { name: "Prévia" });
    expect(await within(preview).findByRole("region", { name: "Vendas por tipo de imóvel" })).toBeInTheDocument();
    click("Adicionar à página");
    await screen.findByRole("region", { name: "Personalizar" });
    expect(writes).toEqual([]);
    click("Concluir");
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      name: "dashboardLayouts:saveMine",
      args: {
        organizationId: ORG,
        surface: "relatorios",
        pageKey: "p1",
        expectedUpdatedAt: 9,
        items: [{ key: expect.stringMatching(/^c_/), widgetId: "custom_card", size: "M", config: { metric: "sales", splitBy: "custom_field", fieldKey: "campo", view: "table", period: "page" } }],
      },
    });
  });

  it("a prévia lê o que o cartão salvo vai ler, uma vez por escolha assentada", async () => {
    const { splits, unmount } = await openBuilder({ route: "/app/central?pagina=p1&periodo=7&funil=b1" });
    click(/^Leads novos/);
    click("Por origem");
    // Mudou de ideia antes de assentar: a primeira divisão não chega a ser lida.
    click(/Como dividir/);
    click("Por corretor");
    await waitFor(() => expect(splits()).toHaveLength(1));
    expect(splits()[0].args).toMatchObject({ metric: "new_leads", splitBy: "member", fromDay: "2026-12-21", boardId: "b1" });
    click("Tabela");
    fireEvent.change(screen.getByLabelText("Nome do cartão"), { target: { value: "Quem recebe mais" } });
    await wait(450);
    expect(await screen.findByRole("heading", { name: "Quem recebe mais" })).toBeInTheDocument();
    expect(splits()).toHaveLength(1);
    const preview = splits()[0].args;
    click("Adicionar à página");
    await screen.findByRole("region", { name: "Personalizar" });
    expect(await screen.findByRole("heading", { name: "Quem recebe mais" })).toBeInTheDocument();
    expect(splits()).toHaveLength(1);
    unmount();

    const config = { metric: "new_leads", splitBy: "member", view: "table", period: "page", title: "Quem recebe mais" };
    const page = open({ pages: [own({ items: [{ key: "c1", widgetId: "custom_card", size: "M", config }] })], route: "/app/central?pagina=p1&periodo=7&funil=b1" });
    await waitFor(() => expect(page.splits()).toHaveLength(1));
    expect(page.splits()[0].args).toEqual(preview);
  });

  it("quem não vê a equipe não recebe a divisão por pessoa", async () => {
    await openBuilder({ role: "atendente" });
    click(/^Vendas\s*O que fechou/);
    expect(button("Por origem")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Por corretor" })).not.toBeInTheDocument();
  });

  it("uma forma só de mostrar: o passo 3 já fica respondido; e diz quanto falta preencher", async () => {
    await openBuilder();
    click(/^Leads novos/);
    click("Só o total");
    expect(button(/Como mostrar/)).toHaveAttribute("aria-expanded", "false");
    expect(button(/Como mostrar/)).toHaveTextContent("Número");
    click(/Como dividir/);
    click("Tipo de imóvel");
    expect(await screen.findByText(/40 de 186 estão sem "Tipo de imóvel"/)).toBeInTheDocument();
  });

  it("nome apagado volta ao automático", async () => {
    await openBuilder();
    click(/^Vendas\s*O que fechou/);
    click("Por dia");
    const name = screen.getByLabelText("Nome do cartão");
    fireEvent.change(name, { target: { value: "" } });
    expect(name).toHaveValue("");
    fireEvent.blur(name);
    expect(name).toHaveValue("Vendas por dia");
  });

  it("outra página: abre o Personalizar dela com o cartão no rascunho", async () => {
    const { writes, router } = await openBuilder({ pages: [own(), own({ pageKey: "p2", title: "Resumo do mês", updatedAt: 4 })] });
    click(/^Vendas\s*O que fechou/);
    click("Só o total");
    fireEvent.change(screen.getByLabelText("Em qual página"), { target: { value: "p2" } });
    click("Adicionar à página");
    await waitFor(() => expect(router.state.location.search).toBe("?pagina=p2"));
    expect(await screen.findByText("Resumo do mês")).toBeInTheDocument();
    expect(writes).toEqual([]);
    await waitFor(() => expect(button("Concluir")).not.toHaveAttribute("aria-disabled"));
    click("Concluir");
    await waitFor(() => expect(writes[0]?.args).toMatchObject({ pageKey: "p2", expectedUpdatedAt: 4, items: [{ widgetId: "custom_card" }] }));
  });

  it("outra página com mudança por salvar nesta pergunta antes", async () => {
    const { router } = open({ pages: [own({ items: [saved] })] });
    fireEvent.click(await screen.findByRole("button", { name: "Personalizar" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Mostrar Fechados por dia" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Adicionar cartão" })[0]);
    click("Não achou? Crie um cartão");
    click(/^Vendas\s*O que fechou/);
    click("Só o total");
    fireEvent.change(screen.getByLabelText("Em qual página"), { target: { value: "overview" } });
    click("Adicionar à página");
    const ask = await screen.findByRole("dialog", { name: "Descartar as mudanças desta página?" });
    expect(router.state.location.search).toBe("?pagina=p1");
    fireEvent.click(within(ask).getByRole("button", { name: "Descartar" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    await waitFor(() => expect(document.querySelector('[data-card^="c_"]')).not.toBeNull());
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("cartão criado que já existe", () => {
  const edit = async (options: Parameters<typeof open>[0] = {}) => {
    const view = open({ pages: [own({ items: [{ key: "sales", widgetId: "sales", size: "P" }, saved] })], ...options });
    fireEvent.click(await screen.findByRole("button", { name: "Personalizar" }));
    await screen.findByRole("region", { name: "Personalizar" }, { timeout: 5000 });
    return view;
  };

  it("reabre com as escolhas e troca no lugar", async () => {
    const { writes } = await edit();
    click("Editar Fechados por dia");
    expect(screen.getByRole("heading", { level: 1, name: "Editar cartão" })).toBeInTheDocument();
    expect(button(/O que medir/)).toHaveTextContent("Vendas");
    expect(button(/Como mostrar/)).toHaveTextContent("Linha");
    expect(screen.getByLabelText("Nome do cartão")).toHaveValue("Fechados por dia");
    expect(screen.queryByLabelText("Em qual página")).not.toBeInTheDocument();
    click(/Como dividir/);
    click("Só o total");
    click("Atualizar cartão");
    click("Concluir");
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0].args.items).toEqual([
      { key: "sales", widgetId: "sales", size: "P" },
      { key: "c1", widgetId: "custom_card", size: "M", config: { metric: "sales", splitBy: "total", view: "number", period: "page", title: "Fechados por dia" } },
    ]);
  });

  it("excluir tira do layout; Desfazer devolve", async () => {
    const success = vi.spyOn(toast, "success");
    const { writes } = await edit();
    expect(screen.queryByRole("button", { name: /Excluir Vendas/ })).not.toBeInTheDocument();
    click("Excluir Fechados por dia");
    expect(document.querySelector('[data-card="c1"]')).toBeNull();
    const undo = success.mock.calls.at(-1)?.[1]?.action as unknown as { onClick: () => void };
    act(() => undo.onClick());
    expect(document.querySelector('[data-card="c1"]')).not.toBeNull();
    click("Excluir Fechados por dia");
    click("Concluir");
    await waitFor(() => expect(writes[0]?.args.items).toEqual([{ key: "sales", widgetId: "sales", size: "P" }]));
  });

  it("sair com mudança pergunta mesmo com Criar cartão aberto", async () => {
    const { router } = await edit();
    // Uma mudança qualquer: o cartão P do computador não tem setas.
    fireEvent.click(screen.getByRole("switch", { name: "Mostrar Vendas no período" }));
    click("Editar Fechados por dia");
    await act(() => router.navigate("/app/conversas"));
    const ask = await screen.findByRole("dialog", { name: "Descartar as mudanças desta página?" });
    fireEvent.click(within(ask).getByRole("button", { name: "Continuar editando" }));
    expect(router.state.location.pathname).toBe("/app/central");
  });
});

describe("cartão criado no padrão da equipe", () => {
  const theirs = { ...saved, key: "c9", config: { ...saved.config, title: "Do padrão" } };
  const future = { key: "z", widgetId: "from_the_future", size: "M" };
  const page = own({ kind: "org", source: "member", title: "Equipe toda", items: [saved], orgItems: [theirs, future], orgUpdatedAt: 3 });
  const toTeam = async () => {
    const view = open({ manages: true, pages: [page] });
    fireEvent.click(await screen.findByRole("button", { name: "Personalizar" }));
    fireEvent.click(await screen.findByRole("radio", { name: "Padrão da equipe" }));
    return view;
  };
  const saveDefault = async () => {
    click("Concluir");
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Salvar como padrão da equipe?" })).getByRole("button", { name: "Salvar padrão" }));
  };

  it("entra no rascunho do padrão, com o que já estava nele", async () => {
    const { writes } = await toTeam();
    fireEvent.click(screen.getAllByRole("button", { name: "Adicionar cartão" })[0]);
    click("Não achou? Crie um cartão");
    click(/^Vendas\s*O que fechou/);
    click("Só o total");
    click("Adicionar à página");
    expect(screen.getByRole("radio", { name: "Padrão da equipe", checked: true })).toBeInTheDocument();
    await saveDefault();
    await waitFor(() => expect(writes[0]).toMatchObject({ name: "dashboardLayouts:saveOrgDefault", args: { expectedUpdatedAt: 3 } }));
    expect(writes[0].args.items).toEqual([theirs, future, expect.objectContaining({ key: expect.stringMatching(/^c_/), widgetId: "custom_card" })]);
  });

  it("o excluído não volta escondido ao salvar", async () => {
    const { writes } = await toTeam();
    click("Excluir Do padrão");
    await saveDefault();
    await waitFor(() => expect(writes[0]?.args.items).toEqual([future]));
  });

  it("excluir e depois copiar da minha página guarda de novo o do padrão", async () => {
    const { writes } = await toTeam();
    click("Excluir Do padrão");
    click("Copiar da minha página");
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Descartar as mudanças desta página?" })).getByRole("button", { name: "Descartar" }));
    await saveDefault();
    await waitFor(() => expect(writes[0]?.args.items).toEqual([saved, { ...theirs, hidden: true }, { ...future, hidden: true }]));
  });

  it("página da conta aberta já no padrão parte dos cartões do padrão", async () => {
    open({ manages: true, pages: [{ ...page, source: "org", items: [theirs] }] });
    fireEvent.click(await screen.findByRole("button", { name: "Personalizar" }));
    expect(await screen.findByRole("radio", { name: "Padrão da equipe", checked: true })).toBeInTheDocument();
    expect(button("Concluir")).not.toHaveAttribute("aria-disabled");
  });
});

describe("páginas próprias", () => {
  const dialog = (name: string) => screen.findByRole("dialog", { name });

  it("cria só para mim e abre a página nova, vazia, com o convite", async () => {
    const { writes, router } = open({ route: "/app/central", pages: [own({ pageKey: "p_nova", title: "Lançamento" })], onWrite: () => ({ pageKey: "p_nova" }) });
    click("Nova página");
    const form = await dialog("Nova página");
    expect(within(form).queryByRole("radio")).not.toBeInTheDocument();
    expect(within(form).getByRole("button", { name: "Criar página" })).toBeDisabled();
    fireEvent.change(within(form).getByLabelText("Nome"), { target: { value: " Lançamento " } });
    fireEvent.submit(within(form).getByLabelText("Nome"));
    await waitFor(() => expect(router.state.location.search).toBe("?pagina=p_nova"));
    expect(writes).toEqual([{ name: "dashboardLayouts:createPage", args: { organizationId: ORG, title: "Lançamento", visibility: "member" } }]);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Esta página ainda não tem cartões" })).toBeInTheDocument();
  });

  it("quem administra escolhe quem vê; a cota aparece com a frase do servidor", async () => {
    const quota = "Cada conta pode ter até 10 páginas compartilhadas";
    const { writes, router } = open({ route: "/app/central", manages: true, onWrite: () => new ConvexError(quota) });
    click("Nova página");
    const form = await dialog("Nova página");
    fireEvent.change(within(form).getByLabelText("Nome"), { target: { value: "Equipe toda" } });
    fireEvent.click(within(form).getByRole("radio", { name: "Quem pode ver relatórios" }));
    fireEvent.click(within(form).getByRole("button", { name: "Criar página" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(quota);
    expect(writes[0].args).toMatchObject({ visibility: "org" });
    expect(router.state.location.search).toBe("");
  });

  it("renomeia", async () => {
    const { writes } = open({ pages: [own()] });
    click("Opções da página");
    fireEvent.click(screen.getByRole("menuitem", { name: "Renomear página" }));
    const form = await dialog("Renomear página");
    expect(within(form).getByLabelText("Nome")).toHaveValue("Minhas vendas");
    fireEvent.change(within(form).getByLabelText("Nome"), { target: { value: "Vendas do ano" } });
    fireEvent.click(within(form).getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(writes).toEqual([{ name: "dashboardLayouts:renamePage", args: { organizationId: ORG, pageKey: "p1", title: "Vendas do ano" } }]));
  });

  it("excluir diz o que some e para quem, e volta à Visão geral", async () => {
    const { writes, router } = open({ manages: true, pages: [own({ kind: "org", source: "org", title: "Equipe toda" })] });
    click("Opções da página");
    fireEvent.click(screen.getByRole("menuitem", { name: "Excluir página" }));
    const ask = await dialog("Excluir a página?");
    expect(ask).toHaveTextContent(/"Equipe toda" some para toda pessoa da conta que vê Relatórios, com os cartões e os ajustes/);
    expect(writes).toEqual([]);
    fireEvent.click(within(ask).getByRole("button", { name: "Excluir página" }));
    await waitFor(() => expect(writes).toEqual([{ name: "dashboardLayouts:deletePage", args: { organizationId: ORG, pageKey: "p1" } }]));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("página da conta: só quem administra renomeia ou exclui; página fixa, ninguém", async () => {
    const shared = own({ kind: "org", source: "org" });
    const first = open({ pages: [shared] });
    expect(await screen.findByRole("tab", { name: "Minhas vendas", selected: true })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Opções da página" })).not.toBeInTheDocument();
    first.unmount();
    open({ manages: true, pages: [shared], route: "/app/central" });
    expect(screen.queryByRole("button", { name: "Opções da página" })).not.toBeInTheDocument();
  });

  it("quem monta a página da conta salva para todos, com a confirmação de sempre", async () => {
    const { writes } = await openBuilder({ manages: true, pages: [own({ kind: "org", source: "org", updatedAt: undefined, orgUpdatedAt: 3, orgItems: [] })] });
    click(/^Vendas\s*O que fechou/);
    click("Só o total");
    click("Adicionar à página");
    expect(await screen.findByRole("radio", { name: "Padrão da equipe", checked: true })).toBeInTheDocument();
    click("Concluir");
    fireEvent.click(within(await dialog("Salvar como padrão da equipe?")).getByRole("button", { name: "Salvar padrão" }));
    await waitFor(() => expect(writes[0]).toMatchObject({ name: "dashboardLayouts:saveOrgDefault", args: { pageKey: "p1", expectedUpdatedAt: 3 } }));
  });

  it("página apagada por outra pessoa durante a edição: sai com aviso, sem passar para outra página", async () => {
    const warned = vi.spyOn(toast, "error");
    const { setPages, writes } = open({ pages: [own({ items: [{ key: "sales", widgetId: "sales", size: "P" }, saved] }), own({ pageKey: "p2", title: "Outra" })] });
    fireEvent.click(await screen.findByRole("button", { name: "Personalizar" }));
    fireEvent.click(await screen.findByRole("switch", { name: "Mostrar Fechados por dia" }));
    setPages([own({ pageKey: "p2", title: "Outra" })]);
    await waitFor(() => expect(warned).toHaveBeenCalledOnce());
    expect(warned.mock.calls[0][0]).toMatch(/não está mais disponível/);
    expect(screen.queryByRole("region", { name: "Personalizar" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Visão geral", selected: true })).toBeInTheDocument();
    expect(writes).toEqual([]);
  });

  it("endereço de página que não existe cai na Visão geral, sem erro", async () => {
    open({ route: "/app/central?pagina=p_apagada" });
    expect(await screen.findByRole("tab", { name: "Visão geral", selected: true })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
