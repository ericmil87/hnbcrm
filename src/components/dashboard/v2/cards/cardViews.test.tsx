import { fireEvent, screen, within } from "@testing-library/react";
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
    team_response_time: (status) => <TeamResponseTimeView status={status} labels={labels} onRetry={() => {}} />,
    team_received_closed: (status) => <TeamReceivedClosedView status={status} labels={labels} onRetry={() => {}} />,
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
    expect(screen.getByText("Não medido")).toBeInTheDocument();
    expect(text()).not.toContain("Esperando há mais de 2 h");
  });

  it("registro de atribuição desligado: não medido em vez de 0, sem link", () => {
    renderWithRouter(<NeedsYouView status="ready" data={teamSnapshot(EMPTY_ACCOUNT, NOW, { noFirstReplyMeasured: false })} requests={0} labels={labels} />);
    expect(screen.getByText("Não medido")).toBeInTheDocument();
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
    expect(screen.getAllByText(/dá para contar de uma vez/)).toHaveLength(1);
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

describe("quem espera há mais de 48 h", () => {
  const BUSY = REAL_ESTATE_12;
  type Waiting = ReturnType<typeof memberSnapshot>["member"]["waiting"];
  const old = (n: number): Partial<Waiting> => ({ count: 0, since: [], longestSince: null, olderThanWindow: n });
  const nothingCut = teamSnapshot(BUSY, NOW).truncated;
  const own = (patch: Partial<Waiting>, truncated = nothingCut) => {
    const data = memberSnapshot(BUSY, 0, NOW, { truncated });
    data.member = { ...data.member, noFirstReply: 0, waiting: { ...data.member.waiting, ...patch } };
    return data;
  };
  const boss = (patch: Partial<Waiting>, truncated = nothingCut) => {
    const data = teamSnapshot(BUSY, NOW, { truncated });
    data.totals = { ...data.totals, waiting: { ...data.totals.waiting, ...patch } };
    return data;
  };
  const show = (mineNow: ReturnType<typeof own>, team: ReturnType<typeof boss>) =>
    renderWithRouter(
      <>
        <DaySummaryView status="ready" data={team} labels={labels} />
        <MyDaySummaryView status="ready" data={mineNow} labels={labels} />
        <MyWaitingView status="ready" data={mineNow} canConnect={false} labels={labels} />
      </>,
    );

  it("não é 'ninguém': as frases citam as antigas e abrem a lista delas", () => {
    show(own(old(3)), boss(old(8)));
    expect(text()).not.toMatch(/Ninguém/);
    expect(text()).toContain("8 clientes esperam resposta há mais de 2 dias");
    expect(screen.getAllByRole("link", { name: "3 clientes esperam sua resposta há mais de 2 dias" })).toHaveLength(2);
    for (const link of screen.getAllByRole("link", { name: /há mais de 2 dias/ })) expect(link).toHaveAttribute("href", expect.stringContaining("balde=waiting_old"));
  });

  it("recentes e antigas ao mesmo tempo: a maior espera não ignora as antigas", () => {
    const both = { olderThanWindow: 2 };
    const seen = show(own(both), boss(both));
    expect(text()).not.toMatch(/espera mais longa/i);
    expect(screen.getAllByRole("link", { name: "Mais 2 esperam há mais de 2 dias" })).toHaveLength(2);
    for (const link of screen.getAllByRole("link", { name: /^Mais 2/ })) expect(link).toHaveAttribute("href", expect.stringContaining("balde=waiting_old"));
    seen.unmount();
    // Com as antigas cortadas não se sabe se há mais longa.
    const truncated = { ...nothingCut, waitingOld: true };
    const cut = show(own({}, truncated), boss({}, truncated));
    expect(text()).not.toMatch(/espera mais longa/i);
    cut.unmount();
    const data = teamSnapshot(SOLO, NOW);
    data.totals.waiting.olderThanWindow = 1;
    renderWithRouter(<NeedsYouView status="ready" data={data} requests={0} labels={labels} />);
    expect(text()).toContain("nas últimas 48 h, a espera mais longa é de 52 min");
  });

  it("sem ninguém mesmo, diz; com a leitura cortada, não afirma", () => {
    const none = show(own(old(0)), boss(old(0)));
    expect(screen.getAllByText(/Ninguém (está )?esperando/)).toHaveLength(3);
    none.unmount();
    const truncated = { ...nothingCut, waiting: true };
    show(own(old(0), truncated), boss(old(0), truncated));
    expect(text()).not.toMatch(/Ninguém/);
    expect(screen.getAllByText(/Há mais conversas esperando do que dá para contar/)).toHaveLength(3);
  });

  it("quem só tem espera antiga não está livre", () => {
    const free = (data: ReturnType<typeof boss>) => {
      const view = renderWithRouter(<DaySummaryView status="ready" data={data} labels={labels} />);
      const found = /(\d+) pessoas da equipe não têm/.exec(text())?.[1];
      view.unmount();
      return found;
    };
    const data = teamSnapshot(BUSY, NOW);
    expect(free(data)).toBe("5");
    const idle = data.rows.findIndex((r) => r.kind === "person" && r.waiting.count === 0);
    data.rows[idle] = { ...data.rows[idle], waiting: { ...data.rows[idle].waiting, olderThanWindow: 2 } };
    expect(free(data)).toBe("4");
    expect(free({ ...data, truncated: { ...nothingCut, waiting: true } })).toBeUndefined();
  });

  it("número na frase: alvo de 44 px no celular", () => {
    renderWithRouter(<DaySummaryView status="ready" data={teamSnapshot(BUSY, NOW)} labels={labels} />);
    for (const link of screen.getAllByRole("link")) expect(link).toHaveClass("py-3", "md:py-0");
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

  it("sem comparação por erro ou corte, diz o motivo certo", () => {
    const numbers = { conversations: 34, leads: 9, aiConversations: 0, closed: 1, hours: Array.from({ length: 24 }, (_, h) => (h === 9 ? 34 : 0)) };
    for (const [gap, message] of [["failed", /Não foi possível comparar com um dia normal/], ["cut", /dá para contar de uma vez/], ["loading", null]] as const) {
      const view = renderWithRouter(<TodaySoFarView {...props} measured numbers={numbers} gap={gap} />);
      expect(text()).not.toContain("algumas semanas");
      if (message) expect(text()).toMatch(message);
      view.unmount();
    }
  });
});

describe("números do período", () => {
  it("Hoje: o cartão não diz mês nem 30 dias", () => {
    renderWithRouter(<MyMonthView status="ready" data={mine()} period={{ from: "2026-06-02", to: "2026-06-02" }} labels={labels} />);
    expect(screen.getByRole("region", { name: "Meu dia até agora" })).toBeInTheDocument();
    expect(text()).toMatch(/Hoje até agora/);
    expect(text()).not.toContain("30 dias");
  });

  it("vale o atalho escolhido, não as datas: dias 1º, 7 e 30", () => {
    const cases = [
      ["2026-06-01", "today", "Meu dia até agora", "Hoje até agora"],
      ["2026-06-01", "month", "Meu mês", "Comparado com o dia anterior."],
      ["2026-06-07", "7", "Minha semana", "Últimos 7 dias"],
      ["2026-06-07", "month", "Meu mês", "Comparado com os 7 dias anteriores."],
      ["2026-06-30", "30", "Meu mês", "Últimos 30 dias"],
    ] as const;
    for (const [to, preset, name, phrase] of cases) {
      const view = renderWithRouter(<MyMonthView status="ready" data={mine()} period={{ from: "2026-06-01", to, preset }} labels={labels} />);
      expect(screen.getByRole("region", { name })).toBeInTheDocument();
      expect(text()).toContain(phrase);
      view.unmount();
    }
  });

  it("porcentagem só com base de 20", () => {
    const big = renderWithRouter(<TeamReceivedClosedView status="ready" data={team()} labels={labels} />);
    expect(text()).toMatch(/Da equipe toda: \d+ de \d+ \(\d+%\)\./);
    big.unmount();
    renderWithRouter(<TeamReceivedClosedView status="ready" data={team({}, SMALL)} labels={labels} />);
    expect(text()).toContain("Da equipe toda: 4 de 6.");
    expect(text()).not.toContain("%");
  });

  it("coorte cortada: só os recebidos, sem conversão", () => {
    const data = team();
    data.current.truncated = { ...data.current.truncated, cohort: true };
    renderWithRouter(<TeamReceivedClosedView status="ready" data={data} labels={labels} />);
    expect(text()).not.toMatch(/\d de \d|%/);
    expect(screen.queryByText("Vendas")).not.toBeInTheDocument();
    expect(screen.getByText(/por isso o resultado não aparece/)).toBeInTheDocument();
  });

  it("medição que começou no meio: diz desde quando e não compara", () => {
    const data = team({ measuredSince: { assignments: "2026-05-20", metrics: "2026-05-20" } });
    renderWithRouter(
      <>
        <TeamReceivedClosedView status="ready" data={data} labels={labels} />
        <TeamResponseTimeView status="ready" data={data} labels={labels} />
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
    const same = renderWithRouter(<MyMonthView status="ready" data={data} period={period} labels={labels} />);
    expect(screen.queryByText(/fim do dia/)).not.toBeInTheDocument();
    same.unmount();
    // Contadores do período anterior cortados: nada deles na tela, nada a avisar.
    const cut = mine();
    if (cut.previous) cut.previous.truncated = { ...cut.previous.truncated, metrics: true };
    renderWithRouter(<MyMonthView status="ready" data={cut} period={period} labels={labels} />);
    expect(text()).toContain("antes: ");
    expect(screen.queryByText(/fim do dia/)).not.toBeInTheDocument();
  });

  it("eu × mediana só com gente suficiente", () => {
    const { median } = team().current;
    const props = { status: "ready" as const, data: mine(), period, labels };
    const enough = renderWithRouter(<MyMonthView {...props} comparison={{ enough: true, median, truncated: false } as never} />);
    expect(screen.getAllByText(/mediana da equipe/)).toHaveLength(4);
    enough.unmount();
    // Contadores não medidos na mediana (`null`): nenhuma comparação neles, e não "0".
    const partial = { ...median, messages: null, won: null, replyBucket: null };
    const unmeasured = renderWithRouter(<MyMonthView {...props} comparison={{ enough: true, median: partial, truncated: false } as never} />);
    expect(screen.getAllByText(/mediana da equipe/)).toHaveLength(2);
    unmeasured.unmount();
    renderWithRouter(<MyMonthView {...props} comparison={{ enough: false, median: null, truncated: false } as never} />);
    expect(screen.queryByText(/mediana da equipe/)).not.toBeInTheDocument();
  });

  it("com filtro, os dois dizem que não vale", () => {
    const filtered = renderWithRouter(
      <>
        <TeamReceivedClosedView status="ready" blocked labels={labels} />
        <TeamResponseTimeView status="ready" blocked labels={labels} />
      </>,
    );
    expect(screen.getAllByText("Este número ainda não está disponível com este filtro.")).toHaveLength(2);
    filtered.unmount();
  });

  const linkTo = (id: string) => `/ficha/${id}`;
  it("linha sem link quando a leitura do número veio cortada", () => {
    const show = (cut: Partial<ReturnType<typeof team>["current"]["truncated"]>) => {
      const data = team();
      data.current.truncated = { ...data.current.truncated, ...cut };
      const view = renderWithRouter(
        <>
          <TeamReceivedClosedView status="ready" data={data} labels={labels} personHref={linkTo} />
          <TeamResponseTimeView status="ready" data={data} labels={labels} personHref={linkTo} />
        </>,
      );
      const links = () => screen.getAllByRole("region").map((r) => within(r).queryAllByRole("link").length > 0);
      const first = links();
      fireEvent.click(screen.getByRole("radio", { name: "Mensagens" }));
      const reply = links()[1];
      view.unmount();
      return [...first, reply];
    };
    expect(show({})).toEqual([true, true, true]);
    expect(show({ assignments: true })).toEqual([false, false, true]);
    expect(show({ cohort: true })).toEqual([false, true, true]);
    expect(show({ metrics: true })).toEqual([true, true, false]);
    expect(show({ people: true })).toEqual([false, false, false]);
  });

  it("tempo até a primeira mensagem segue o registro na hora; recebidos, o histórico", () => {
    const since = { assignments: "2026-01-05", metrics: "2026-01-05" };
    const show = (assignmentsLive?: string | null) => {
      const measuredSince = { ...since, ...(assignmentsLive !== undefined && { assignmentsLive }) };
      const view = renderWithRouter(
        <>
          <TeamReceivedClosedView status="ready" data={team({ measuredSince })} labels={labels} />
          <TeamResponseTimeView status="ready" data={team({ measuredSince })} labels={labels} />
          <MyMonthView status="ready" data={mine({ measuredSince })} period={period} labels={labels} />
        </>,
      );
      const seen = screen.getAllByRole("region").map((r) => (r.textContent ?? "").replace(/\u00a0/g, " "));
      view.unmount();
      return seen;
    };
    const [received, time, month] = show("2026-05-20");
    expect(received).toContain("Antes, no mesmo ponto do período");
    expect(received).not.toContain("Medido desde");
    expect(time).toContain("Medido desde 20/05/2026");
    expect(time).not.toContain("(antes,");
    expect(month.match(/medido desde 20\/05/g)).toHaveLength(1);
    expect(month.match(/antes: /g)).toHaveLength(3);

    const never = show(null);
    expect(never[1]).toContain("Não medido");
    expect(never[1]).not.toMatch(/Renata Falcão|Mediana/);
    expect(never[2].match(/Não medido/g)).toHaveLength(1);
    expect(show("2026-06-10")[1]).toContain("Não medido nestas datas");

    const old = show();
    expect(old[1]).toContain("(antes,");
    expect(old[2].match(/antes: /g)).toHaveLength(4);
  });

  it("a média só é 'puxada' quando passa da mediana", () => {
    const show = (meanMs: number) => {
      const data = team();
      data.current.totals.firstReply.meanMs = meanMs;
      const view = renderWithRouter(<TeamResponseTimeView status="ready" data={data} labels={labels} />);
      const seen = text();
      view.unmount();
      return seen;
    };
    expect(show(20 * 60_000)).toContain("Média: 20 min, puxada pelos casos mais demorados.");
    expect(show(5 * 60_000)).toContain("Média: 5 min.");
    expect(show(5 * 60_000)).not.toContain("puxada");
  });

  it("299 de 300 não é 100%", () => {
    const data = team();
    data.current.totals.cohort = { total: 300, won: 299, lost: 0, open: 1 };
    renderWithRouter(<TeamReceivedClosedView status="ready" data={data} labels={labels} />);
    expect(text()).toContain("299 de 300 (mais de 99%)");
  });

  it("mês: compara com os mesmos dias de antes", () => {
    const month = { from: "2026-06-01", to: "2026-06-02" };
    renderWithRouter(<MyMonthView status="ready" data={mine()} period={month} labels={labels} />);
    expect(screen.getByText("Comparado com os 2 dias anteriores.")).toBeInTheDocument();
  });

  it("com menos de 5 casos não dá tempo de pessoa", () => {
    const few = { ...REAL_ESTATE_12, people: REAL_ESTATE_12.people.slice(0, 1).map((p) => ({ ...p, first: [1, 2] })) };
    renderWithRouter(<TeamResponseTimeView status="ready" data={team({}, few)} labels={labels} />);
    expect(screen.getByText("só 3 leads")).toBeInTheDocument();
  });
});
