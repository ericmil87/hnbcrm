import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  EMPTY_ACCOUNT,
  memberLeads,
  memberPeriod,
  memberSnapshot,
  REAL_ESTATE_12,
  SOLO,
  teamPeriod,
  teamSnapshot,
  type FakeAccount,
} from "@/test/dashboardFixtures";
import { renderWithRouter } from "@/test/render";
import { resolveLabels } from "../../../../../convex/lib/orgLabels";
import { DaySummaryView } from "./DaySummaryCard";
import { MyAlsoPendingView } from "./MyAlsoPendingCard";
import { MyDaySummaryView } from "./MyDaySummaryCard";
import { MyLeadsByStageView } from "./MyLeadsByStageCard";
import { MyMonthView } from "./MyMonthCard";
import { MyWaitingView } from "./MyWaitingCard";
import { NeedsYouView } from "./NeedsYouCard";
import { TeamReceivedClosedView } from "./TeamReceivedClosedCard";
import { TeamResponseTimeView } from "./TeamResponseTimeCard";
import { TodaySoFarView } from "./TodaySoFarCard";

const NOW = Date.parse("2026-06-02T14:12:00Z");
const labels = resolveLabels({ industry: "imobiliaria" });
const period = { from: "2026-05-04", to: "2026-06-02" };
const team = (patch: Parameters<typeof teamPeriod>[4] = {}, account = REAL_ESTATE_12) => teamPeriod(account, period.from, period.to, NOW, patch);
const mine = (patch: Parameters<typeof memberPeriod>[5] = {}) => memberPeriod(REAL_ESTATE_12, 0, period.from, period.to, NOW, patch);
const text = () => (document.body.textContent ?? "").replace(/\u00a0/g, " ");
/** Três pessoas, uma com seis recebidos. */
const SMALL: FakeAccount = {
  ...REAL_ESTATE_12,
  people: REAL_ESTATE_12.people.slice(0, 1).map((p) => ({ ...p, first: [2, 2, 2], won: 4 })),
};

describe("todo cartão tem carregando, erro e sem permissão", () => {
  const today = { measured: true, normal: null, clock: { day: "2026-06-02", hour: 11, minute: 12 } };
  const views = {
    day_summary: (status: "loading" | "error" | "forbidden") => <DaySummaryView status={status} labels={labels} onRetry={() => {}} />,
    needs_you: (status) => <NeedsYouView status={status} labels={labels} onRetry={() => {}} />,
    today_so_far: (status) => <TodaySoFarView {...today} status={status} labels={labels} onRetry={() => {}} />,
    team_response_time: (status) => <TeamResponseTimeView status={status} period={period} labels={labels} onRetry={() => {}} />,
    team_received_closed: (status) => <TeamReceivedClosedView status={status} period={period} labels={labels} onRetry={() => {}} />,
    my_day_summary: (status) => <MyDaySummaryView status={status} labels={labels} onRetry={() => {}} />,
    my_waiting: (status) => <MyWaitingView status={status} canConnect={false} labels={labels} onRetry={() => {}} />,
    my_also_pending: (status) => <MyAlsoPendingView status={status} labels={labels} onRetry={() => {}} />,
    my_leads_by_stage: (status) => <MyLeadsByStageView status={status} labels={labels} onRetry={() => {}} />,
    my_month: (status) => <MyMonthView status={status} period={period} labels={labels} onRetry={() => {}} />,
  } satisfies Record<string, (status: "loading" | "error" | "forbidden") => React.ReactElement>;

  it.each(Object.entries(views))("%s", (_, view) => {
    const loading = renderWithRouter(view("loading"));
    expect(screen.getByRole("region")).toHaveAttribute("aria-busy", "true");
    loading.unmount();
    const failed = renderWithRouter(view("error"));
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    failed.unmount();
    renderWithRouter(view("forbidden"));
    expect(screen.getByText(/não tem permissão/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
  });
});

describe("fotos de agora", () => {
  it("não medido não é zero", () => {
    renderWithRouter(<NeedsYouView status="ready" data={teamSnapshot(REAL_ESTATE_12, NOW, { waitingMeasured: false })} requests={0} labels={labels} />);
    expect(screen.getByText("ainda não medido nesta conta")).toBeInTheDocument();
    expect(text()).not.toContain("Esperando há mais de 2 h");
  });

  it("registro de atribuição desligado: não medido em vez de 0, sem link", () => {
    renderWithRouter(<NeedsYouView status="ready" data={teamSnapshot(EMPTY_ACCOUNT, NOW, { noFirstReplyMeasured: false })} requests={0} labels={labels} />);
    expect(screen.getByText("ainda não medido nesta conta")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /sem primeira mensagem/ })).not.toBeInTheDocument();
  });

  it("pendências × mediana: com gente suficiente, sem gente e sem leitura", () => {
    const show = (patch: Parameters<typeof memberSnapshot>[3]) =>
      renderWithRouter(<MyAlsoPendingView status="ready" data={memberSnapshot(REAL_ESTATE_12, 0, NOW, patch)} labels={labels} />);
    const enough = show({});
    expect(text()).toContain("há mais de 7 dias, mediana da equipe: 3");
    enough.unmount();
    const few = show({ median: null, medianTruncated: false });
    expect(text()).not.toMatch(/mediana|comparar/);
    few.unmount();
    show({ median: null, medianTruncated: true });
    expect(screen.getByText("Não foi possível comparar com a equipe agora.")).toBeInTheDocument();
  });

  it("tudo em zero vira um texto só; corte avisa e marca o número", () => {
    const zero = renderWithRouter(<NeedsYouView status="ready" data={teamSnapshot(EMPTY_ACCOUNT, NOW)} requests={0} labels={labels} />);
    expect(screen.getByText("Nada pendente agora.")).toBeInTheDocument();
    zero.unmount();
    const truncated = { leads: true, contacts: false, people: false, waiting: false, waitingOld: false, tasks: false };
    renderWithRouter(<NeedsYouView status="ready" data={teamSnapshot(REAL_ESTATE_12, NOW, { truncated })} labels={labels} />);
    expect(screen.getAllByText(/limite de leitura/)).toHaveLength(1);
    expect(text()).toContain("6+");
  });

  it("conta de uma pessoa não fala de equipe", () => {
    const data = teamSnapshot(SOLO, NOW);
    renderWithRouter(
      <>
        <DaySummaryView status="ready" data={data} labels={labels} />
        <NeedsYouView status="ready" data={data} requests={1} labels={labels} />
      </>,
    );
    expect(text()).toContain("A espera mais longa é de 52 min.");
    expect(text()).not.toMatch(/equipe|sem corretor/);
  });

  it("nunca soma moedas", () => {
    const data = memberSnapshot(REAL_ESTATE_12, 0, NOW);
    data.member.openValue = [
      { currency: "BRL", total: 18_400 },
      { currency: "USD", total: 2_000 },
    ];
    renderWithRouter(<MyLeadsByStageView status="ready" data={data} labels={labels} />);
    expect(text()).toMatch(/R\$ 18,4 mil \+ US\$ 2 mil em aberto/);
  });

  it("fila própria: quem espera há mais tempo primeiro, e os novos para chamar", () => {
    const data = memberSnapshot(REAL_ESTATE_12, 0, NOW);
    renderWithRouter(
      <MyWaitingView
        status="ready"
        data={data}
        waiting={memberLeads(REAL_ESTATE_12, 0, "waiting", NOW)}
        fresh={memberLeads(REAL_ESTATE_12, 0, "no_first_reply", NOW)}
        canConnect={false}
        labels={labels}
      />,
    );
    expect(screen.getAllByRole("link").map((l) => l.getAttribute("aria-label"))).toEqual([
      "Responder: Jonas Freitas",
      "Responder: Família Andrade",
      "Responder: Eliane Couto",
      "Chamar: Paulo Menezes",
      "Chamar: Tânia Ribas",
    ]);
  });
});

describe("hoje até agora", () => {
  const props = { status: "ready" as const, clock: { day: "2026-06-02", hour: 11, minute: 12 }, labels, normal: null };
  it("coleta desligada diz que não mede, sem zeros", () => {
    renderWithRouter(<TodaySoFarView {...props} measured={false} />);
    expect(screen.getByText("O movimento do dia ainda não é medido nesta conta.")).toBeInTheDocument();
  });

  it("sem dias suficientes não compara", () => {
    const hours = Array.from({ length: 24 }, (_, h) => (h === 9 ? 34 : 0));
    renderWithRouter(<TodaySoFarView {...props} measured numbers={{ conversations: 34, leads: 9, aiConversations: 0, closed: 1, hours }} />);
    expect(text()).toContain("34 conversas até 11h.");
    expect(text()).toContain("depois de algumas semanas de medição");
    expect(text()).not.toContain("resposta da IA");
  });
});

describe("números do período", () => {
  it("porcentagem só com base de 20", () => {
    const big = renderWithRouter(<TeamReceivedClosedView status="ready" data={team()} period={period} labels={labels} />);
    expect(text()).toMatch(/Da equipe toda: \d+ de \d+ \(\d+%\)\./);
    big.unmount();
    renderWithRouter(<TeamReceivedClosedView status="ready" data={team({}, SMALL)} period={period} labels={labels} />);
    expect(text()).toContain("Da equipe toda: 4 de 6.");
    expect(text()).not.toContain("%");
  });

  it("coorte cortada: só os recebidos, sem conversão", () => {
    const data = team();
    data.current.truncated = { ...data.current.truncated, cohort: true };
    renderWithRouter(<TeamReceivedClosedView status="ready" data={data} period={period} labels={labels} />);
    expect(text()).not.toMatch(/\d de \d|%/);
    expect(screen.queryByText("Vendas")).not.toBeInTheDocument();
    expect(screen.getByText(/por isso o resultado não aparece/)).toBeInTheDocument();
  });

  it("medição que começou no meio: diz desde quando e não compara", () => {
    const data = team({ measuredSince: { assignments: "2026-05-20", metrics: "2026-05-20" } });
    renderWithRouter(
      <>
        <TeamReceivedClosedView status="ready" data={data} period={period} labels={labels} />
        <TeamResponseTimeView status="ready" data={data} period={period} labels={labels} />
        <MyMonthView status="ready" data={mine({ measuredSince: data.measuredSince })} period={period} labels={labels} />
      </>,
    );
    expect(screen.getAllByText("Medido desde 20/05/2026")).toHaveLength(2);
    expect(screen.getAllByText("medido desde 20/05")).toHaveLength(4);
    expect(text()).not.toMatch(/antes|comparad/i);
  });

  it("período anterior em dias inteiros: avisa", () => {
    const full = renderWithRouter(<MyMonthView status="ready" data={mine()} period={period} labels={labels} />);
    expect(screen.getByText(/o período anterior vai até o fim do dia/)).toBeInTheDocument();
    full.unmount();
    const data = mine();
    if (data.previous) data.previous.wholeDays = false;
    renderWithRouter(<MyMonthView status="ready" data={data} period={period} labels={labels} />);
    expect(screen.queryByText(/fim do dia/)).not.toBeInTheDocument();
  });

  it("eu × mediana só com gente suficiente", () => {
    const { median } = team().current;
    const props = { status: "ready" as const, data: mine(), period, labels };
    const enough = renderWithRouter(<MyMonthView {...props} comparison={{ enough: true, median, truncated: false } as never} />);
    expect(screen.getAllByText(/mediana da equipe/)).toHaveLength(4);
    enough.unmount();
    renderWithRouter(<MyMonthView {...props} comparison={{ enough: false, median: null, truncated: false } as never} />);
    expect(screen.queryByText(/mediana da equipe/)).not.toBeInTheDocument();
  });

  it("em Relatórios: com filtro diz que não vale, e o link leva os dias da página", () => {
    const quarter = { from: "2026-03-05", to: "2026-06-02" };
    const filtered = renderWithRouter(
      <>
        <TeamReceivedClosedView status="ready" blocked period={period} labels={labels} />
        <TeamResponseTimeView status="ready" blocked period={period} labels={labels} />
      </>,
    );
    expect(screen.getAllByText("Este número ainda não está disponível com este filtro.")).toHaveLength(2);
    filtered.unmount();
    renderWithRouter(<TeamReceivedClosedView status="ready" data={team()} period={quarter} labels={labels} />);
    expect(screen.getByRole("link", { name: /Renata Falcão/ })).toHaveAttribute("href", expect.stringContaining("periodo=datas&de=2026-03-05&ate=2026-06-02"));
  });

  it("mês: compara com os mesmos dias de antes", () => {
    const month = { from: "2026-06-01", to: "2026-06-02" };
    renderWithRouter(<MyMonthView status="ready" data={mine()} period={month} labels={labels} />);
    expect(screen.getByText("Comparado com os 2 dias anteriores.")).toBeInTheDocument();
  });

  it("com menos de 5 casos não dá tempo de pessoa", () => {
    const few = { ...REAL_ESTATE_12, people: REAL_ESTATE_12.people.slice(0, 1).map((p) => ({ ...p, first: [1, 2] })) };
    renderWithRouter(<TeamResponseTimeView status="ready" data={team({}, few)} period={period} labels={labels} />);
    expect(screen.getByText("só 3 leads")).toBeInTheDocument();
  });
});
