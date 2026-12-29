import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { ConvexProvider } from "convex/react";
import { ConvexError } from "convex/values";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CLINIC,
  dashboardAnswers,
  EMPTY_ACCOUNT,
  ORG,
  REAL_ESTATE_12,
  SOLO,
  type FakeViewer,
} from "@/test/dashboardFixtures";
import { fakeConvexClient } from "@/test/fakeConvexClient";
import { answers, REAL_ESTATE } from "@/test/reportsFixture";
import { renderWithRouter } from "@/test/render";
import type { Id } from "../../../../convex/_generated/dataModel";
import { DashboardV2 } from "./DashboardV2";

const media = window.matchMedia;
/** Celular: a tela mostra uma camada por vez. */
const onPhone = () => {
  window.matchMedia = ((query: string) => ({ ...media(query), matches: query.includes("max-width: 767px") })) as typeof window.matchMedia;
};
afterEach(() => {
  window.matchMedia = media;
  vi.restoreAllMocks();
});

function open(viewer: FakeViewer, { over = {}, route = "/app/painel", reportsOn = false }: { over?: Record<string, unknown>; route?: string; reportsOn?: boolean } = {}) {
  const fake = fakeConvexClient(dashboardAnswers(viewer, over));
  const { self } = viewer;
  const view = renderWithRouter(
    <ConvexProvider client={fake.client}>
      <DashboardV2 organizationId={ORG} memberId={(self === undefined ? "m50" : `m${self}`) as Id<"teamMembers">} canSeeTeam={self === undefined} reportsOn={reportsOn} />
    </ConvexProvider>,
    { route },
  );
  const names = () => fake.reads.map((r) => r.name);
  return { ...view, ...fake, names };
}
const region = (name: string | RegExp) => screen.findByRole("region", { name }, { timeout: 5000 });
const cards = () => screen.getAllByRole("region").map((r) => within(r).getAllByRole("heading")[0].textContent);
const settled = () => waitFor(() => expect(document.querySelector("[aria-busy=true], .skeleton-shimmer")).toBeNull(), { timeout: 5000 });

describe("cartões por papel", () => {
  it("gestão: a ordem é a de dashboardLayouts.get, sem os ocultos", async () => {
    const items = ["team_received_closed", "needs_you", "today_so_far", "day_summary", "team_response_time"].map((widgetId) => ({
      key: widgetId,
      widgetId,
      size: "M",
      hidden: widgetId === "today_so_far",
    }));
    open({ account: REAL_ESTATE_12 }, { over: { "dashboardLayouts:get": { surface: "painel", canSeeTeam: true, pages: [{ kind: "builtin", items }] } } });
    await region("Quanto tempo a equipe leva");
    await settled();
    expect(cards()).toEqual(["Leads recebidos e quantos fecharam", "Precisa de você", expect.any(String), "Quanto tempo a equipe leva"]);
  });

  it("gestão: Equipe agora vem do cartão da tela de Equipe, na mesma leitura da foto", async () => {
    const { names } = open({ account: REAL_ESTATE_12 });
    const card = await region("Equipe agora");
    expect((await within(card).findAllByText("Renata Falcão")).length).toBeGreaterThan(0);
    await settled();
    expect(names().filter((n) => n === "team:getTeamSnapshot")).toHaveLength(1);
    const titles = cards();
    expect(titles.indexOf("Equipe agora")).toBeLessThan(titles.indexOf("Quanto tempo a equipe leva"));
  });

  it("falha do layout: vale o modelo do papel", async () => {
    open({ account: REAL_ESTATE_12 }, { over: { "dashboardLayouts:get": new Error("x") } });
    expect(await region("Precisa de você")).toBeInTheDocument();
  });

  it("atendente: só os próprios cartões e nenhuma leitura de equipe", async () => {
    const { names } = open({ account: REAL_ESTATE_12, self: 0 });
    await region("Esperando sua resposta");
    await region("Meu mês");
    await settled();
    expect(names().filter((n) => n.startsWith("team:getTeam"))).toEqual([]);
    expect(names()).toContain("taskReports:getMine");
    expect(names()).not.toContain("taskReports:getTeam");
    expect(screen.getByRole("region", { name: "Minhas tarefas" })).toBeInTheDocument();
    expect(screen.queryByText("Otávio Brandão")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Precisa de você" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Responder: Jonas Freitas" })).toHaveAttribute("href", expect.stringContaining("conversation=c-0"));
  });

  it("fala as palavras da conta", async () => {
    open({ account: CLINIC });
    expect(await screen.findByText("Pacientes sem terapeuta", {}, { timeout: 5000 })).toBeInTheDocument();
  });

  it("os links da foto levam o mesmo now da leitura", async () => {
    const { reads } = open({ account: REAL_ESTATE_12 });
    const row = await within(await region("Precisa de você")).findByRole("link", { name: /Leads sem corretor/ }, { timeout: 5000 });
    const now = reads.find((r) => r.name === "team:getTeamSnapshot")?.args.now;
    expect(row).toHaveAttribute("href", `/app/equipe/none/lista?balde=open&em=${now}`);
  });
});

describe("cartões que vieram do Painel antigo", () => {
  const modules = (on: object) => ({ units: false, departments: false, attribution: false, scheduling: false, catalog: false, ...on });

  it("gestão: funil com valor na mesma leitura da foto, sem o módulo Relatórios", async () => {
    const { names } = open({ account: REAL_ESTATE_12 });
    const card = await region("Funil agora");
    expect(await within(card).findByRole("link", { name: /leads ativos/ })).toHaveAttribute("href", expect.stringContaining("/app/equipe/all/lista?balde=open"));
    expect(card).toHaveTextContent(/R\$.+em aberto/);
    expect(within(card).queryByRole("radio")).not.toBeInTheDocument();
    await settled();
    expect(names().filter((n) => n === "team:getTeamSnapshot")).toHaveLength(1);
    expect(names()).not.toContain("dashboard:getPipelineOverview");
  });

  it("atendente que põe o funil no Painel vê só a própria carteira", async () => {
    const items = [{ key: "funnel_now", widgetId: "funnel_now", size: "M" }];
    const { names } = open({ account: REAL_ESTATE_12, self: 0 }, { over: { "dashboardLayouts:get": { surface: "painel", canSeeTeam: false, pages: [{ kind: "builtin", items }] } } });
    const card = await region("Funil agora");
    expect(await within(card).findByRole("link", { name: /leads ativos/ })).toHaveAttribute("href", expect.stringContaining("/app/equipe/m0/lista?balde=open"));
    expect(names()).not.toContain("team:getTeamSnapshot");
  });

  it("agenda de hoje só com o módulo, nos dois papéis; sem ele nada é lido", async () => {
    for (const viewer of [{ account: CLINIC }, { account: CLINIC, self: 0 }]) {
      const on = open(viewer, { over: { "orgModules:getOrgModules": modules({ scheduling: true }) } });
      expect(await within(await region("Agenda de hoje")).findByText("Nenhum horário marcado para hoje")).toBeInTheDocument();
      expect(await region("Próximos compromissos")).toBeInTheDocument();
      on.unmount();
      const off = open(viewer);
      await region("Próximos compromissos");
      await settled();
      expect(screen.queryByRole("region", { name: "Agenda de hoje" })).not.toBeInTheDocument();
      expect(off.names().filter((n) => n.startsWith("scheduling:"))).toEqual([]);
      off.unmount();
    }
  });

  it("agenda de hoje: na virada da hora o dia lido fica na tela até a leitura nova chegar", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    try {
      vi.setSystemTime(Date.parse("2026-06-02T14:58:00Z"));
      const answer: Record<string, unknown> = {
        "orgModules:getOrgModules": modules({ scheduling: true }),
        "dashboardLayouts:get": { surface: "painel", canSeeTeam: true, pages: [{ kind: "builtin", items: [{ key: "agenda_today", widgetId: "agenda_today", size: "M" }] }] },
      };
      const { reads } = open({ account: CLINIC }, { over: answer });
      const days = () => new Set(reads.filter((r) => r.name === "scheduling:listTodayAppointments").map((r) => r.args.fromTime)).size;
      const empty = "Nenhum horário marcado para hoje";
      expect(await within(await region("Agenda de hoje")).findByText(empty)).toBeInTheDocument();
      // A leitura da hora nova não responde.
      answer["scheduling:listTodayAppointments"] = undefined;
      act(() => void vi.advanceTimersByTime(3 * 60_000));
      await waitFor(() => expect(days()).toBe(2));
      expect(screen.getByRole("region", { name: "Agenda de hoje" })).not.toHaveAttribute("aria-busy");
      expect(screen.getByText(empty)).toBeInTheDocument();
      // Se a da hora seguinte falha, o erro aparece.
      answer["scheduling:listTodayAppointments"] = new Error("x");
      act(() => void vi.advanceTimersByTime(60 * 60_000));
      expect(await screen.findByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
      expect(screen.queryByText(empty)).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("vendas do catálogo: só com o módulo, e a clínica lê as palavras dela", async () => {
    const summary = { currency: "BRL", soldCents: 50_000, soldCount: 2, partial: false };
    const on = open({ account: CLINIC }, { over: { "orgModules:getOrgModules": modules({ catalog: true }), "catalogOrders:getSalesSummary": summary } });
    const card = await region(/pelo catálogo$/);
    expect(await within(card).findByText("2 pedidos fechados")).toBeInTheDocument();
    expect(card.textContent).not.toMatch(/venda/i);
    on.unmount();
    const off = open({ account: CLINIC });
    await region("Precisa de você");
    await settled();
    expect(screen.queryByRole("region", { name: /pelo catálogo$/ })).not.toBeInTheDocument();
    expect(off.names()).not.toContain("catalogOrders:getSalesSummary");
  });

  it("período Hoje: só com o módulo Relatórios, e lê um dia", async () => {
    const { reads } = open({ account: REAL_ESTATE_12 }, { reportsOn: true });
    // O seletor muda de trecho quando chegam os cartões de equipe: antes disso o clique cairia no que já saiu.
    await region("Quanto tempo a equipe leva");
    await settled();
    fireEvent.click(screen.getByRole("radio", { name: "Hoje" }));
    expect(await screen.findByText(/^Só hoje, /)).toBeInTheDocument();
    await waitFor(() => expect(reads.some((r) => r.name === "team:getTeamPeriod" && r.args.fromDay === r.args.toDay)).toBe(true));
  });

  it("ações rápidas são links do cabeçalho", async () => {
    open({ account: REAL_ESTATE_12 });
    await region("Precisa de você");
    const links = within(await screen.findByRole("navigation", { name: "Ações rápidas", hidden: true })).getAllByRole("link", { hidden: true });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/app/pipeline", "/app/entrada", "/app/repasses", "/app/equipe"]);
  });
});

describe("aba escondida não lê", () => {
  it("gestão no celular: cada aba lê só o que é dela, e só ao abrir", async () => {
    onPhone();
    const { names } = open({ account: REAL_ESTATE_12 });
    await region("Precisa de você");
    await settled();
    // "Minhas tarefas" é da primeira aba; a equipe e o período de tarefas, das outras duas.
    expect(new Set(names())).toEqual(new Set(["team:getTeamSnapshot", "taskReports:getMine"]));

    fireEvent.click(screen.getByRole("tab", { name: "Tendências" }));
    await region("Quanto tempo a equipe leva");
    await settled();
    expect(names()).toContain("team:getTeamPeriod");
    expect(names()).toContain("taskReports:getPeriod");
    expect(names()).not.toContain("taskReports:getTeam");
    expect(names()).not.toContain("metrics:getToday");
    expect(screen.queryByRole("region", { name: "Precisa de você" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Hoje" }));
    await region("Hoje até agora");
    await waitFor(() => expect(names()).toContain("metrics:getToday"));
    await waitFor(() => expect(names()).toContain("taskReports:getTeam"));
  });

  it("a aba escondida também não relê no Atualizar; na volta, lê", async () => {
    onPhone();
    const start = Date.now();
    const { names } = open({ account: REAL_ESTATE_12 }, { route: "/app/painel?camada=trends" });
    await region("Quanto tempo a equipe leva");
    await settled();
    expect(names()).not.toContain("team:getTeamSnapshot");
    fireEvent.click(screen.getByRole("tab", { name: "Precisa de você" }));
    await region("Precisa de você");
    await settled();
    const period = names().filter((n) => n === "team:getTeamPeriod").length;

    vi.spyOn(Date, "now").mockReturnValue(start + 5 * 60_000);
    fireEvent.click(screen.getByRole("button", { name: "Atualizar o Painel" }));
    await waitFor(() => expect(names().filter((n) => n === "team:getTeamSnapshot")).toHaveLength(2));
    expect(names().filter((n) => n === "team:getTeamPeriod")).toHaveLength(period);
    fireEvent.click(screen.getByRole("tab", { name: "Tendências" }));
    await waitFor(() => expect(names().filter((n) => n === "team:getTeamPeriod")).toHaveLength(period + 1));
  });

  it("fechar o Painel encerra as assinaturas", async () => {
    const { unmount, watching } = open({ account: REAL_ESTATE_12, self: 0 });
    await region("Meu mês");
    unmount();
    expect(watching()).toEqual([]);
  });
});

describe("minhas tarefas", () => {
  it("concluir pela linha chama a porta de sempre, tira a linha e relê o cartão e o vizinho que conta tarefas atrasadas", async () => {
    const NOW = Date.now();
    const item = (id: string, title: string) => ({ taskId: id, title, dueDate: NOW - 3_600_000, priority: "medium", status: "pending", bucket: "overdue" });
    let left = [item("t1", "Ligar para a Marina"), item("t2", "Enviar a proposta")];
    const mine = () => ({
      view: "mine", access: "self", now: Math.floor(NOW / 60_000) * 60_000, today: "2026-06-02", memberId: "m0",
      counts: { open: left.length, overdue: left.length, dueToday: 0, noDueDate: 0 }, items: left, truncated: false,
    });
    const fake = fakeConvexClient(
      (name, args) => (name === "taskReports:getMine" ? mine() : dashboardAnswers({ account: REAL_ESTATE_12, self: 0 })(name, args)),
      (name, args) => {
        if (name === "tasks:completeTask") left = left.filter((i) => i.taskId !== args.taskId);
        return null;
      },
    );
    renderWithRouter(
      <ConvexProvider client={fake.client}>
        <DashboardV2 organizationId={ORG} memberId={"m0" as Id<"teamMembers">} canSeeTeam={false} reportsOn={false} />
      </ConvexProvider>,
      { route: "/app/painel" },
    );
    const card = await region("Minhas tarefas");
    const reads = () => fake.reads.filter((r) => r.name === "taskReports:getMine").length;
    const snapshots = (withMedian: boolean) =>
      fake.reads.filter((r) => r.name === "team:getMemberSnapshot" && (r.args.withMedian === true) === withMedian).length;
    await region("Também com você");
    fireEvent.click(await within(card).findByRole("button", { name: "Concluir: Ligar para a Marina" }, { timeout: 5000 }));
    await waitFor(() => expect(fake.writes).toEqual([{ name: "tasks:completeTask", args: { taskId: "t1" } }]));
    const before = [snapshots(true), snapshots(false)];
    expect(before[0]).toBe(1);
    await waitFor(() => expect(reads()).toBe(2));
    // "Também com você" (tarefas atrasadas) relê; as outras leituras da ficha, não.
    await waitFor(() => expect(snapshots(true)).toBe(2), { timeout: 4000 });
    await waitFor(() => expect(within(card).queryByText("Ligar para a Marina")).not.toBeInTheDocument());
    expect(within(card).getByText("Enviar a proposta")).toBeInTheDocument();
    expect(await within(card).findByRole("link", { name: /1\s*Atrasadas/ })).toHaveAttribute("href", "/app/tarefas?smart=overdue&assignee=m0");
    expect(snapshots(false)).toBe(before[1]);
  });

  const managerPanel = async (items: { taskId: string; title: string; bucket: "overdue" | "today" }[]) => {
    const NOW = Date.now();
    const mine = {
      view: "mine", access: "team", now: Math.floor(NOW / 60_000) * 60_000, today: "2026-06-02", memberId: "m0",
      counts: { open: items.length, overdue: items.filter((i) => i.bucket === "overdue").length, dueToday: 0, noDueDate: 0 },
      items: items.map((i) => ({ ...i, dueDate: i.bucket === "overdue" ? NOW - 3_600_000 : NOW + 3_600_000, priority: "medium", status: "pending" })),
      truncated: false,
    };
    const fake = fakeConvexClient(
      (name, args) => (name === "taskReports:getMine" ? mine : dashboardAnswers({ account: REAL_ESTATE_12 })(name, args)),
      () => null,
    );
    renderWithRouter(
      <ConvexProvider client={fake.client}>
        <DashboardV2 organizationId={ORG} memberId={"m0" as Id<"teamMembers">} canSeeTeam reportsOn={false} />
      </ConvexProvider>,
      { route: "/app/painel" },
    );
    const card = await region("Minhas tarefas");
    await region("Precisa de você");
    await region("Tarefas da equipe");
    const count = (name: string) => fake.reads.filter((r) => r.name === name).length;
    const complete = async (title: string) => fireEvent.click(await within(card).findByRole("button", { name: `Concluir: ${title}` }, { timeout: 5000 }));
    const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    return { fake, count, complete, pause };
  };

  it("gestor conclui 3 atrasadas seguidas: uma releitura só de Precisa de você e de Tarefas da equipe", async () => {
    const titles = ["Ligar para a Marina", "Enviar a proposta", "Confirmar a visita"];
    const { fake, count, complete, pause } = await managerPanel(titles.map((title, i) => ({ taskId: `t${i}`, title, bucket: "overdue" as const })));
    const before = { snapshot: count("team:getTeamSnapshot"), team: count("taskReports:getTeam") };
    for (const title of titles) await complete(title);
    await waitFor(() => expect(fake.writes).toHaveLength(3));
    // Antes da espera, nada dos vizinhos foi relido.
    expect(count("team:getTeamSnapshot")).toBe(before.snapshot);
    await waitFor(() => expect(count("taskReports:getTeam")).toBe(before.team + 1), { timeout: 4000 });
    await pause(400);
    expect(count("team:getTeamSnapshot")).toBe(before.snapshot + 1);
    expect(count("taskReports:getTeam")).toBe(before.team + 1);
  }, 15_000);

  it("tarefa que não estava atrasada: relê Tarefas da equipe, não a foto da equipe", async () => {
    const { fake, count, complete, pause } = await managerPanel([{ taskId: "t1", title: "Enviar a proposta", bucket: "today" }]);
    const before = { snapshot: count("team:getTeamSnapshot"), team: count("taskReports:getTeam") };
    await complete("Enviar a proposta");
    await waitFor(() => expect(fake.writes).toHaveLength(1));
    await waitFor(() => expect(count("taskReports:getTeam")).toBe(before.team + 1), { timeout: 4000 });
    await pause(400);
    expect(count("team:getTeamSnapshot")).toBe(before.snapshot);
  }, 15_000);
});

describe("estados da tela", () => {
  it("uma pessoa: sem equipe e sem nada de período", async () => {
    const { names } = open({ account: SOLO });
    await region("Precisa de você");
    await settled();
    expect(screen.queryByRole("region", { name: "Equipe agora" })).not.toBeInTheDocument();
    expect(screen.queryByText("Equipe no período")).not.toBeInTheDocument();
    expect(names()).not.toContain("team:getTeamPeriod");
    expect(screen.queryByText(/da equipe/)).not.toBeInTheDocument();
    // Tarefas: a pessoa vê as suas e o período, sem o cartão por pessoa.
    expect(names()).toContain("taskReports:getMine");
    expect(names()).not.toContain("taskReports:getTeam");
    expect(screen.getByText("No período")).toBeInTheDocument();
  });

  it("conta nova: atendente vê por onde começar, gestão vê textos que orientam", async () => {
    const mine = open({ account: EMPTY_ACCOUNT, self: 0 });
    expect(await region("Para começar")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Meus leads, por etapa" })).not.toBeInTheDocument());
    mine.unmount();
    open({ account: EMPTY_ACCOUNT });
    expect(await screen.findByText(/Nada em atendimento agora/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect((await screen.findAllByText("Não medido")).length).toBe(2);
  });

  it("erro num cartão: tentar de novo relê; recusa do servidor não é erro", async () => {
    const over: Record<string, unknown> = {
      "team:getTeamPeriod": new Error("x"),
      "team:getTeamSnapshot": new ConvexError("Só a gestão pode ver a equipe."),
    };
    const { names } = open({ account: REAL_ESTATE_12 }, { over });
    const card = await region("Quanto tempo a equipe leva");
    const retry = await within(card).findByRole("button", { name: "Tentar de novo" });
    delete over["team:getTeamPeriod"];
    fireEvent.click(retry);
    expect(await within(card).findByText("Renata Falcão")).toBeInTheDocument();
    expect(names().filter((n) => n === "team:getTeamPeriod")).toHaveLength(2);
    const needs = await region("Precisa de você");
    expect(within(needs).getByText(/não tem permissão/)).toBeInTheDocument();
    expect(within(needs).queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
  });

  it("avisos de conta no topo: IA desligada, só para quem configura", async () => {
    const over = { "aiSettings:getAiStatus": { active: false } };
    const boss = open({ account: REAL_ESTATE_12 }, { over });
    expect(await screen.findByRole("button", { name: /Ative o atendente IA/ })).toBeInTheDocument();
    expect(boss.watching()).toContain("onboarding:getOnboardingChecklist");
    boss.unmount();
    const agent = open({ account: REAL_ESTATE_12, self: 0 }, { over });
    await region("Meu mês");
    expect(screen.queryByRole("button", { name: /Ative o atendente IA/ })).not.toBeInTheDocument();
    expect(agent.watching()).not.toContain("aiSettings:getAiStatus");
    expect(agent.watching()).not.toContain("onboarding:getOnboardingChecklist");
  });

  it("Mês: do dia 1 até hoje, só com Relatórios ligado", async () => {
    const plain = open({ account: REAL_ESTATE_12 }, { route: "/app/painel?periodo=mes" });
    await region("Quanto tempo a equipe leva");
    expect(screen.queryByRole("radio", { name: "Este mês" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "30 dias" })).toBeChecked();
    plain.unmount();

    const boss = open({ account: REAL_ESTATE_12 }, { reportsOn: true });
    await region("Quanto tempo a equipe leva");
    fireEvent.click(screen.getByRole("radio", { name: "Este mês" }));
    await waitFor(() => expect(boss.reads.filter((r) => r.name === "team:getTeamPeriod").at(-1)?.args.fromDay).toMatch(/-01$/));
    boss.unmount();

    const agent = open({ account: REAL_ESTATE_12, self: 0 }, { route: "/app/painel?periodo=mes" });
    await region("Meu mês");
    expect(screen.queryByRole("radio", { name: "Este mês" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "30 dias" })).toBeChecked();
    const args = agent.reads.find((r) => r.name === "team:getMemberPeriod")?.args;
    expect((Date.parse(String(args?.toDay)) - Date.parse(String(args?.fromDay))) / 86_400_000).toBe(29);
    agent.unmount();

    open({ account: REAL_ESTATE_12, self: 0 }, { reportsOn: true });
    await region("Meu mês");
    expect(screen.getByRole("radio", { name: "Este mês" })).toBeInTheDocument();
  });

  it("o período escolhido vai para a URL e para a leitura", async () => {
    const { router, reads } = open({ account: REAL_ESTATE_12 });
    await region("Quanto tempo a equipe leva");
    fireEvent.click(screen.getByText("7 dias"));
    await waitFor(() => expect(router.state.location.search).toContain("periodo=7"));
    await waitFor(() => {
      const args = reads.filter((r) => r.name === "team:getTeamPeriod").at(-1)?.args;
      expect((Date.parse(String(args?.toDay)) - Date.parse(String(args?.fromDay))) / 86_400_000).toBe(6);
    });
  });

  it("o seletor não é remontado quando os cartões de equipe chegam: o clique dado antes vale", async () => {
    const base = dashboardAnswers({ account: REAL_ESTATE_12 });
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    // A foto da equipe demora: até lá não se sabe quantas pessoas há e só o cartão de tarefas ocupa o período.
    const fake = fakeConvexClient((name, args) => (name === "team:getTeamSnapshot" ? gate.then(() => base(name, args)) : base(name, args)));
    const { router } = renderWithRouter(
      <ConvexProvider client={fake.client}>
        <DashboardV2 organizationId={ORG} memberId={"m50" as Id<"teamMembers">} canSeeTeam reportsOn={false} />
      </ConvexProvider>,
      { route: "/app/painel" },
    );
    const selector = await screen.findByRole("radiogroup", { name: "Período" }, { timeout: 5000 });
    expect(screen.queryByRole("region", { name: "Quanto tempo a equipe leva" })).not.toBeInTheDocument();
    fireEvent.click(within(selector).getByText("7 dias"));
    release();
    await region("Quanto tempo a equipe leva");
    expect(selector.isConnected).toBe(true);
    expect(within(selector).getByRole("radio", { name: "7 dias" })).toBeChecked();
    expect(router.state.location.search).toContain("periodo=7");
    await waitFor(() => {
      const args = fake.reads.filter((r) => r.name === "team:getTeamPeriod").at(-1)?.args;
      expect((Date.parse(String(args?.toDay)) - Date.parse(String(args?.fromDay))) / 86_400_000).toBe(6);
    });
  });

  it("o nome da pessoa abre a ficha no período do Painel, com o now da leitura", async () => {
    const { reads } = open({ account: REAL_ESTATE_12 }, { route: "/app/painel?periodo=7" });
    const link = await within(await region("Quanto tempo a equipe leva")).findByRole("link", { name: /Renata Falcão/ });
    const now = reads.find((r) => r.name === "team:getTeamPeriod")?.args.now;
    expect(link).toHaveAttribute("href", `/app/equipe/m0?periodo=7&em=${now}`);
  });
});

describe("hoje até agora e a foto da equipe", () => {
  const today = () => region("Hoje até agora");
  const zeros = { "metrics:getToday": { rows: [] } };

  it("foto carregando: espera, sem mostrar zero nem ler o dia", async () => {
    const { names } = open({ account: REAL_ESTATE_12 }, { over: { ...zeros, "team:getTeamSnapshot": undefined } });
    const card = await today();
    await waitFor(() => expect(names()).toContain("team:getTeamSnapshot"));
    expect(card).toHaveAttribute("aria-busy", "true");
    expect(card).not.toHaveTextContent("0 conversas");
    expect(names()).not.toContain("metrics:getToday");
  });

  it.each([
    ["nunca medido", { rows: [], truncated: false, measuredSince: null }, "O movimento do dia ainda não é medido nesta conta."],
    ["medido", { rows: [], truncated: false, measuredSince: "2026-01-01" }, "As conversas de hoje aparecem aqui"],
    ["servidor antigo", { rows: [], truncated: false }, "As conversas de hoje aparecem aqui"],
  ])("foto com erro, série diz: %s", async (_, series, message) => {
    open({ account: REAL_ESTATE_12 }, { over: { ...zeros, "team:getTeamSnapshot": new Error("x"), "metrics:getSeries": series } });
    const card = await today();
    await waitFor(() => expect(card).toHaveTextContent(message));
  });

  it("foto e série com erro: tentar de novo", async () => {
    const over: Record<string, unknown> = { "team:getTeamSnapshot": new Error("x"), "metrics:getSeries": new Error("y") };
    open({ account: REAL_ESTATE_12 }, { over });
    const card = await today();
    const retry = await within(card).findByRole("button", { name: "Tentar de novo" });
    delete over["team:getTeamSnapshot"];
    delete over["metrics:getSeries"];
    fireEvent.click(retry);
    await waitFor(() => expect(card).toHaveTextContent(/conversas até|As conversas de hoje/));
  });
});

describe("cartões que a conta não comporta", () => {
  const layoutOf = (...ids: string[]) => ({
    "dashboardLayouts:get": { surface: "painel", canSeeTeam: true, pages: [{ kind: "builtin", items: ids.map((widgetId) => ({ key: widgetId, widgetId, size: "M" })) }] },
  });

  it("módulo e campo que faltam escondem o cartão, como em Relatórios", async () => {
    const { watching } = open(
      { account: REAL_ESTATE_12 },
      {
        over: {
          ...layoutOf("needs_you", "by_department", "by_custom_field"),
          "orgModules:getOrgModules": { units: false, departments: false, attribution: false, scheduling: false },
          "fieldDefinitions:getFieldDefinitions": [],
        },
        reportsOn: true,
      },
    );
    await region("Precisa de você");
    await settled();
    expect(cards()).toEqual(["Precisa de você"]);
    expect(watching()).toContain("fieldDefinitions:getFieldDefinitions");
    expect(watching()).not.toContain("leadSources:getLeadSources");
  });

  it("com o módulo ligado, aparece; sem Relatórios, só os de equipe no período", async () => {
    const over = {
      ...layoutOf("needs_you", "by_department", "team_response_time"),
      "orgModules:getOrgModules": { units: false, departments: true, attribution: false, scheduling: false },
    };
    const on = open({ account: REAL_ESTATE_12 }, { over, reportsOn: true });
    expect(await region("Por departamento")).toBeInTheDocument();
    on.unmount();
    open({ account: REAL_ESTATE_12 }, { over });
    await region("Quanto tempo a equipe leva");
    await settled();
    expect(cards()).toEqual(["Precisa de você", "Quanto tempo a equipe leva"]);
  });
});

describe("cartões por pessoa no Painel", () => {
  const args = { fromDay: "2026-11-28", toDay: "2026-12-27", fromDate: "2026-11-28", toDate: "2026-12-27" };
  const known = answers(REAL_ESTATE);
  const split = (metric: string) => {
    const data = known("reports:getLeadSplit", { ...args, metric, splitBy: "member" }) as { groups: { key: string; kind: string; label: string | null }[] };
    const like = data.groups[0];
    const extra = [{ ...like, key: "m90", kind: "removed", label: "Olga Prado" }, { ...like, key: "shared", kind: "shared", label: null }, { ...like, key: "none", kind: "none", label: null }];
    return { ...data, groups: [...data.groups.filter((g) => g.kind === "person"), ...extra] };
  };
  const central = known("centralAnalytics:getCentralDashboard", args) as { byResponder: object[] };
  const responders = [...central.byResponder, { memberId: "ia1", name: "Robô Lia", type: "ai", conversations: 9, converted: 1 }];

  it.each([
    ["sales_by_member", "sales_value", {}],
    ["lost_by_member", "lost_leads", {}],
    ["service_by_member", "", {}],
    ["custom_card", "sales", { metric: "sales", splitBy: "member", view: "table", period: "page", title: "Vendas" }],
  ])("%s: só pessoa da equipe tem link para a ficha", async (widgetId, metric, config) => {
    const items = [{ key: widgetId, widgetId, size: "M", ...(widgetId === "custom_card" ? { config } : {}) }];
    open(
      { account: REAL_ESTATE_12 },
      {
        reportsOn: true,
        over: {
          "dashboardLayouts:get": { surface: "painel", canSeeTeam: true, pages: [{ kind: "builtin", items }] },
          ...(metric ? { "reports:getLeadSplit": split(metric) } : {}),
          "centralAnalytics:getCentralDashboard": { ...central, byResponder: responders },
        },
      },
    );
    const links = await screen.findAllByRole("link", { name: "Ana Lima" }, { timeout: 5000 });
    expect(links[0].getAttribute("href")).toMatch(/^\/app\/equipe\/m0\?/);
    const text = screen.getByRole("region").textContent;
    for (const name of metric ? ["Olga Prado", "Número compartilhado", "Sem corretor"] : ["Robô Lia", "Sem corretor"]) expect(text).toContain(name);
    const ids = within(screen.getByRole("region")).getAllByRole("link").map((l) => /^\/app\/equipe\/([^?]+)/.exec(l.getAttribute("href") ?? "")?.[1]);
    expect(ids.length).toBeGreaterThan(1);
    for (const id of ids) expect(id).toMatch(/^m\d$/);
  });
});

describe("fila do atendente", () => {
  it("falha só nos novos para chamar: quem espera continua na tela", async () => {
    const answers = dashboardAnswers({ account: REAL_ESTATE_12, self: 0 });
    let broken = true;
    const fake = fakeConvexClient((name, args) => (broken && name === "team:getMemberLeads" && args.bucket === "no_first_reply" ? new Error("x") : answers(name, args)));
    renderWithRouter(
      <ConvexProvider client={fake.client}>
        <DashboardV2 organizationId={ORG} memberId={"m0" as Id<"teamMembers">} canSeeTeam={false} reportsOn={false} />
      </ConvexProvider>,
      { route: "/app/painel" },
    );
    const card = await region("Esperando sua resposta");
    expect(await within(card).findByRole("link", { name: "Responder: Jonas Freitas" })).toBeInTheDocument();
    const retry = await within(card).findByRole("button", { name: "Tentar de novo" });
    broken = false;
    fireEvent.click(retry);
    expect(await within(card).findByRole("link", { name: /^Chamar: Paulo Menezes/ })).toBeInTheDocument();
  });
});
