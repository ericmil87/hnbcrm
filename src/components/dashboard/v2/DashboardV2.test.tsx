import { fireEvent, screen, waitFor, within } from "@testing-library/react";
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

describe("aba escondida não lê", () => {
  it("gestão no celular: cada aba lê só o que é dela, e só ao abrir", async () => {
    onPhone();
    const { names } = open({ account: REAL_ESTATE_12 });
    await region("Precisa de você");
    await settled();
    expect(new Set(names())).toEqual(new Set(["team:getTeamSnapshot"]));

    fireEvent.click(screen.getByRole("tab", { name: "Tendências" }));
    await region("Quanto tempo a equipe leva");
    await settled();
    expect(names()).toContain("team:getTeamPeriod");
    expect(names()).not.toContain("metrics:getToday");
    expect(screen.queryByRole("region", { name: "Precisa de você" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Hoje" }));
    await region("Hoje até agora");
    await waitFor(() => expect(names()).toContain("metrics:getToday"));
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

describe("estados da tela", () => {
  it("uma pessoa: sem equipe e sem nada de período", async () => {
    const { names } = open({ account: SOLO });
    await region("Precisa de você");
    await settled();
    expect(screen.queryByRole("region", { name: "Equipe agora" })).not.toBeInTheDocument();
    expect(screen.queryByText("Equipe no período")).not.toBeInTheDocument();
    expect(names()).not.toContain("team:getTeamPeriod");
    expect(screen.queryByText(/da equipe/)).not.toBeInTheDocument();
  });

  it("conta nova: atendente vê por onde começar, gestão vê textos que orientam", async () => {
    const mine = open({ account: EMPTY_ACCOUNT, self: 0 });
    expect(await region("Para começar")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("region", { name: "Meus leads, por etapa" })).not.toBeInTheDocument());
    mine.unmount();
    open({ account: EMPTY_ACCOUNT });
    expect(await screen.findByText(/Nada em atendimento agora/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect((await screen.findAllByText("Ainda não medido nesta conta.")).length).toBe(2);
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

  it("Mês: do dia 1 até hoje; para o atendente, só com Relatórios ligado", async () => {
    const boss = open({ account: REAL_ESTATE_12 });
    await region("Quanto tempo a equipe leva");
    fireEvent.click(screen.getByRole("radio", { name: "Mês" }));
    await waitFor(() => expect(boss.reads.filter((r) => r.name === "team:getTeamPeriod").at(-1)?.args.fromDay).toMatch(/-01$/));
    boss.unmount();

    const agent = open({ account: REAL_ESTATE_12, self: 0 }, { route: "/app/painel?periodo=mes" });
    await region("Meu mês");
    expect(screen.queryByRole("radio", { name: "Mês" })).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "30 dias" })).toBeChecked();
    const args = agent.reads.find((r) => r.name === "team:getMemberPeriod")?.args;
    expect((Date.parse(String(args?.toDay)) - Date.parse(String(args?.fromDay))) / 86_400_000).toBe(29);
    agent.unmount();

    open({ account: REAL_ESTATE_12, self: 0 }, { reportsOn: true });
    await region("Meu mês");
    expect(screen.getByRole("radio", { name: "Mês" })).toBeInTheDocument();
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
});
