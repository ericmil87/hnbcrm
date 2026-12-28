import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { toCsv } from "@/lib/csv";
import { renderWithRouter } from "@/test/render";
import { MEASURED, memberPeriodResult, NO_PERIOD_CUT, NOW, periodPerson, previousPeriod, times } from "@/test/teamFixture";
import { resolveLabels } from "../../../convex/lib/orgLabels";
import { memberPeriodRows } from "./csvRows";
import { MemberPeriodSection, type MemberPeriodSectionProps } from "./MemberPeriodSection";

const labels = resolveLabels({});
const MIN = 60_000;
const reply = { count: 60, meanMs: 50 * MIN, buckets: [5, 15, 20, 10, 5, 5, 0], medianBucket: "lt15m" as const };
const ana = periodPerson("Ana Lima", {
  received: 24,
  firstReply: times(20, 19 * MIN),
  reply,
  messages: { app: 300, device: 40 },
  noReplyLeft: 2,
  closedNoReply: 1,
  stillWaiting: 3,
  answeredByOther: 4,
  answeredByDevice: 5,
  won: 3,
  lost: 7,
  wonValue: [{ currency: "BRL", total: 1_400_000 }, { currency: "USD", total: 2000 }],
  cohort: { total: 23, won: 2, lost: 5, open: 16 },
});
const old = periodPerson("Ana Lima", { ...ana, received: 18, firstReply: times(20, 22 * MIN), won: 1, wonListed: 1, messages: { app: 100, device: 0 } });
const median = { received: 14, messages: 210, won: 2, firstReplyMs: 8 * MIN, replyBucket: "lt5m" as const };

function show(result: MemberPeriodSectionProps["result"], over: Partial<MemberPeriodSectionProps> = {}) {
  const spies = { onChoiceChange: vi.fn(), onCompareChange: vi.fn(), onRetry: vi.fn() };
  const view = renderWithRouter(
    <MemberPeriodSection
      memberKey={ana.key}
      labels={labels}
      choice={{ preset: "30" }}
      range={{ fromDay: "2026-12-01", toDay: "2026-12-30" }}
      today="2026-12-30"
      result={result}
      status="ready"
      refusal={null}
      median={null}
      compare={false}
      freeOnly={false}
      {...spies}
      {...over}
    />
  );
  return { ...view, ...spies, text: () => view.container.textContent!.replace(/\s+/g, " ") };
}
const card = (name: string) => within(screen.getByRole("region", { name }));
const list = (bucket: string) => `/app/equipe/${ana.key}/lista?balde=${bucket}&de=2026-12-01&ate=2026-12-30&em=${NOW}`;

describe("números e links", () => {
  it("cada número com balde abre a lista dos mesmos dias e do mesmo instante; os outros não têm link", () => {
    show(memberPeriodResult(ana));
    const hrefs = screen.getAllByRole("link").map((a) => a.getAttribute("href"));
    expect(hrefs.sort()).toEqual(
      ["received", "cohort_won", "cohort_open", "cohort_lost", "still_waiting", "no_reply_left", "closed_no_reply", "won", "lost"].map(list).sort()
    );
  });

  it("a lista com outro tanto que o número é um link à parte, que diz quantos abre", () => {
    show(memberPeriodResult({ ...ana, wonListed: 2 }));
    expect(screen.getByRole("link", { name: "Ver 2 que seguem assim hoje" })).toHaveAttribute("href", list("won"));
    expect(screen.queryByRole("link", { name: "3" })).not.toBeInTheDocument();
  });

  it("com a lista cortada, o link não diz que os outros foram reabertos", () => {
    show(memberPeriodResult({ ...ana, wonListed: 2 }, { truncated: { ...NO_PERIOD_CUT, closures: true } }));
    expect(screen.getByRole("link", { name: "Ver lista com 2, só uma parte" })).toHaveAttribute("href", list("won"));
    expect(screen.queryByText(/seguem assim/)).not.toBeInTheDocument();
  });

  it("valor fica um por moeda, nunca somado", () => {
    show(memberPeriodResult(ana));
    const results = card("Resultado do período");
    expect(results.getByText(/1,4 milhão/)).toBeInTheDocument();
    expect(results.getByText(/US\$\s2 mil/)).toBeInTheDocument();
  });

  it("motivos de perda: rótulo da chave, texto livre, outros e sem motivo", () => {
    show(memberPeriodResult(ana, { loss: { reasons: [{ key: "price", text: null, count: 3 }, { key: null, text: "Mudou de cidade", count: 1 }], others: 2, noReason: 1 } }));
    const reasons = within(screen.getByRole("list", { name: "Por que se perderam" }));
    for (const label of ["Preço", "Mudou de cidade", "Outros motivos", "Sem motivo informado"]) expect(reasons.getByText(label)).toBeInTheDocument();
  });
});

describe("regras de número", () => {
  it("conversão em porcentagem com base de 20, com a fração ao lado", () => {
    show(memberPeriodResult(ana));
    expect(screen.getByText(/Conversão: 9% \(2 de 23\)/)).toBeInTheDocument();
  });
  it("base menor: só a fração", () => {
    const { text } = show(memberPeriodResult({ ...ana, cohort: { total: 6, won: 4, lost: 1, open: 1 } }));
    expect(text()).toContain("Fecharam: 4 de 6");
    expect(text()).not.toContain("%");
  });
  it("com a coorte cortada não há conversão nem partes, e o aviso aparece", () => {
    const { text } = show(memberPeriodResult(ana, { truncated: { ...NO_PERIOD_CUT, cohort: true } }));
    expect(text()).toContain("Conversão não calculada");
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(text()).not.toContain("2 de 23");
    expect(screen.queryByRole("link", { name: /Em andamento/ })).not.toBeInTheDocument();
  });
  it.each([
    ["assignments", /recebimentos demais/],
    ["metrics", /dias demais/],
    ["closures", /fechamentos demais/],
    ["waiting", /esperas demais/],
    ["people", /divisão por pessoa/],
  ] as const)("corte em %s tem um aviso só", (cut, message) => {
    show(memberPeriodResult(ana, { truncated: { ...NO_PERIOD_CUT, [cut]: true } }));
    const notes = within(screen.getByRole("note")).getAllByRole("listitem");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toHaveTextContent(message);
  });
  it("poucos casos: sem tempo e sem faixas", () => {
    show(memberPeriodResult({ ...ana, firstReply: times(3, 19 * MIN), reply: { ...reply, count: 0, medianBucket: null } }));
    const times_ = card("Quanto tempo leva");
    expect(times_.getAllByText("Poucos casos")).toHaveLength(2);
    expect(times_.getByText(/Só 3 respostas até agora/)).toBeInTheDocument();
    expect(times_.queryByText("19 min")).not.toBeInTheDocument();
    expect(times_.queryByRole("list")).not.toBeInTheDocument();
  });
  it("aproximado só nos blocos da fonte refeita, com a explicação no i", () => {
    show(memberPeriodResult(ana, { approx: { assignments: true, metrics: false } }));
    expect(card("Leads recebidos").getByText("aproximado")).toBeInTheDocument();
    expect(card("Resultado do período").queryByText("aproximado")).not.toBeInTheDocument();
    fireEvent.click(card("Leads recebidos").getByRole("button", { name: "O que este cartão conta" }));
    expect(screen.getByText(/refeita a partir do histórico/)).toBeInTheDocument();
  });
  it("fonte sem coleta: não medido, nunca zero", () => {
    show(memberPeriodResult(periodPerson("Ana Lima"), {}, { measuredSince: { assignments: null, metrics: null } }));
    expect(screen.getAllByText(/não medido/i).length).toBeGreaterThanOrEqual(5);
    expect(card("Leads recebidos").queryByText("0")).not.toBeInTheDocument();
    expect(screen.queryByText("Mensagens enviadas")).not.toBeInTheDocument();
  });
});

describe("período antes da medição", () => {
  it("não medido em todos os blocos da fonte, nunca zero", () => {
    show(memberPeriodResult(periodPerson("Ana Lima"), {}, { measuredSince: { assignments: "2027-01-02", metrics: "2027-01-02" } }));
    expect(card("Leads recebidos").getByText("Não medido nestas datas")).toBeInTheDocument();
    expect(card("Leads recebidos").getByText("Medido desde 02/01/2027")).toBeInTheDocument();
    expect(card("Resultado do período").getAllByText("Não medido")).toHaveLength(2);
  });
});

describe("histórico refeito: recebidos sim, respostas não", () => {
  const silent = { ...ana, firstReply: times(0, 0), noReplyLeft: 0, closedNoReply: 0, stillWaiting: 0, answeredByOther: 0, answeredByDevice: 0 };
  const since = (assignmentsLive: string | null) => ({ measuredSince: { ...MEASURED, assignmentsLive } });
  const REPLY_ROWS = ["Ainda esperando a primeira resposta", "Saíram sem resposta", "Fechados sem resposta"];

  it.each([null, "2027-01-02"])("nenhuma resposta medida (%s): não medido, nunca 0", (live) => {
    show(memberPeriodResult(silent, {}, since(live)));
    const received = card("Leads recebidos");
    expect(received.getByText("24")).toBeInTheDocument();
    for (const title of REPLY_ROWS) {
      const item = received.getByText(title).closest("li")!;
      expect(item).toHaveTextContent("Não medido");
      expect(item).not.toHaveTextContent("0");
    }
    expect(card("Quanto tempo leva").getByText(live ? "Não medido nestas datas" : "Não medido")).toBeInTheDocument();
    expect(received.queryAllByText("Respostas medidas desde 02/01/2027")).toHaveLength(live ? 1 : 0);
  });

  it("medição no meio do período: os números com a data; o antes das respostas sai, o dos recebidos fica", () => {
    show(memberPeriodResult(ana, {}, { ...since("2026-12-10"), previous: previousPeriod(old) }), { compare: true });
    const received = card("Leads recebidos");
    expect(received.getByText("Respostas medidas desde 10/12/2026")).toBeInTheDocument();
    expect(received.getByText("antes: 18")).toBeInTheDocument();
    expect(received.getByText("Saíram sem resposta").closest("li")).not.toHaveTextContent("antes");
    expect(card("Quanto tempo leva").queryByText("antes: 22 min")).not.toBeInTheDocument();
  });

  it("a planilha segue a mesma regra", () => {
    const lines = toCsv(memberPeriodRows({ result: memberPeriodResult(silent, {}, since("2027-01-02")), median: null, labels }), "pt-BR").split("\r\n");
    for (const title of [...REPLY_ROWS, '"Até a primeira resposta, mediana (min)"', '"Até a primeira resposta, média (min)"']) expect(lines).toContain(`${title};Não medido`);
    expect(lines).toContain("Recebidos;24");
    expect(lines).toContain("Respostas medidas desde 02/01/2027");
  });
});

describe("semana inteira antes da medição", () => {
  const result = memberPeriodResult(
    ana,
    { weeks: [{ fromDay: "2026-12-01", toDay: "2026-12-06", received: 0 }, { fromDay: "2026-12-07", toDay: "2026-12-13", received: 15 }] },
    { measuredSince: { ...MEASURED, assignments: "2026-12-08" } }
  );
  it("não medido na tela e na planilha", () => {
    show(result);
    expect(screen.getByText("01/12: Não medido")).toBeInTheDocument();
    expect(screen.getByText("07/12: 15")).toBeInTheDocument();
    const lines = toCsv(memberPeriodRows({ result, median: null, labels }), "pt-BR").split("\r\n");
    expect(lines).toContain("01/12/2026 a 06/12/2026;Não medido");
    expect(lines).toContain("07/12/2026 a 13/12/2026;15");
  });
});

it("a ajuda de recebidos diz que aqui entram contatos que Relatórios deixa de fora", () => {
  show(memberPeriodResult(ana));
  fireEvent.click(card("Leads recebidos").getByRole("button", { name: "O que este cartão conta" }));
  expect(screen.getByText(/inclusive os marcados como fornecedor ou hóspede/)).toBeInTheDocument();
});

describe("comparação", () => {
  it("mostra o antes de cada número", () => {
    show(memberPeriodResult(ana, {}, { previous: previousPeriod(old) }), { compare: true });
    expect(card("Quanto tempo leva").getByText("antes: 22 min")).toBeInTheDocument();
    expect(card("Leads recebidos").getByText("antes: 18")).toBeInTheDocument();
    expect(screen.queryByText(/dias inteiros/)).not.toBeInTheDocument();
  });
  it("período anterior com dias inteiros avisa nos blocos de contador", () => {
    show(memberPeriodResult(ana, {}, { previous: previousPeriod(old, { wholeDays: true }) }), { compare: true });
    expect(card("Resultado do período").getByText(/conta os dias inteiros/)).toBeInTheDocument();
    expect(card("Leads recebidos").queryByText(/conta os dias inteiros/)).not.toBeInTheDocument();
  });
  it("anterior à medição: medido desde, no lugar da comparação, só naquela fonte", () => {
    show(
      memberPeriodResult(ana, {}, { previous: previousPeriod(old), measuredSince: { ...MEASURED, metrics: "2026-11-13" } }),
      { compare: true }
    );
    const results = card("Resultado do período");
    expect(results.getByText("Medido desde 13/11/2026")).toBeInTheDocument();
    expect(results.queryByText(/antes:/)).not.toBeInTheDocument();
    expect(card("Leads recebidos").getByText("antes: 18")).toBeInTheDocument();
  });
  it.each([["assignments", "Leads recebidos", "Resultado do período"], ["metrics", "Resultado do período", "Leads recebidos"]] as const)(
    "período anterior cortado em %s: sem o antes daquela fonte, com aviso",
    (cut, without, withBefore) => {
      const previous = previousPeriod(old, { truncated: { ...NO_PERIOD_CUT, [cut]: true } });
      show(memberPeriodResult(ana, {}, { previous }), { compare: true });
      expect(card(without).queryByText(/antes:/)).not.toBeInTheDocument();
      expect(card(withBefore).getAllByText(/antes:/)).not.toHaveLength(0);
      expect(screen.getByRole("note")).toHaveTextContent("O período anterior tem mais registros do que dá para contar de uma vez");
    }
  );
  it("mediana da equipe só quando há; sem tempo dela, poucos casos", () => {
    const { text, unmount } = show(memberPeriodResult(ana));
    expect(text()).not.toContain("mediana da equipe");
    unmount();
    show(memberPeriodResult(ana), { median: { ...median, replyBucket: null } });
    const clocks = card("Quanto tempo leva");
    expect(clocks.getByText("mediana da equipe: 8 min")).toBeInTheDocument();
    expect(clocks.getByText("mediana da equipe: poucos casos")).toBeInTheDocument();
  });
});

describe("seletor de período", () => {
  const radio = (name: string) => screen.getByRole("radio", { name });
  it("troca a janela e liga a comparação", () => {
    const { onChoiceChange, onCompareChange } = show(memberPeriodResult(ana));
    expect(radio("30 dias")).toBeChecked();
    fireEvent.click(radio("7 dias"));
    fireEvent.click(radio("Este mês"));
    expect(onChoiceChange.mock.calls).toEqual([[{ preset: "7" }], [{ preset: "month" }]]);
    fireEvent.click(screen.getByRole("switch", { name: "Comparar com o período anterior" }));
    expect(onCompareChange).toHaveBeenCalledWith(true);
  });
  it("datas: começa no período da tela, avisa o que não vale e só aplica o que vale", () => {
    const { onChoiceChange } = show(memberPeriodResult(ana));
    fireEvent.click(radio("Datas"));
    expect(onChoiceChange).toHaveBeenLastCalledWith({ preset: "custom", fromDay: "2026-12-01", toDay: "2026-12-30" });
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-01-01" } });
    expect(screen.getByRole("alert")).toHaveTextContent("Escolha no máximo 92 dias.");
    expect(onChoiceChange).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("De"), { target: { value: "2026-12-10" } });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(onChoiceChange).toHaveBeenLastCalledWith({ preset: "custom", fromDay: "2026-12-10", toDay: "2026-12-30" });
  });
  it("sem o módulo Relatórios só há 7 e 30 dias, e a tela diz por quê", () => {
    show(memberPeriodResult(ana), { freeOnly: true });
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(["7 dias", "30 dias"]);
    expect(screen.getByText(/módulo Relatórios/)).toBeInTheDocument();
  });
  it("recusa do servidor mostra a frase, sem tentar de novo; erro oferece tentar", () => {
    const refused = show(undefined, { status: "error", refusal: "Período máximo de 92 dias." });
    expect(screen.getByRole("alert")).toHaveTextContent("Período máximo de 92 dias.");
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
    refused.unmount();
    const { onRetry } = show(undefined, { status: "error" });
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe("planilha do período", () => {
  const rows = (result: Parameters<typeof memberPeriodRows>[0]["result"], team: typeof median | null = null) =>
    toCsv(memberPeriodRows({ result, median: team, labels }), "pt-BR").split("\r\n");

  it("números, comparação, mediana, uma linha por moeda, semanas e motivos", () => {
    const lines = rows(
      memberPeriodResult(
        ana,
        {
          weeks: [{ fromDay: "2026-12-01", toDay: "2026-12-06", received: 9 }, { fromDay: "2026-12-07", toDay: "2026-12-13", received: 15 }],
          loss: { reasons: [{ key: "price", text: null, count: 3 }], others: 0, noReason: 4 },
        },
        { previous: previousPeriod(old, { wholeDays: true }) }
      ),
      median
    );
    expect(lines).toEqual(
      expect.arrayContaining([
        "No período;01/12/2026 a 30/12/2026",
        "Indicador;Neste período;Período anterior;Mediana da equipe",
        '"Até a primeira resposta, mediana (min)";19;22;8',
        "Recebidos;24;18;14",
        "Conversão;9% (2 de 23);9% (2 de 23);",
        "Valor fechado (BRL);1400000;1400000;",
        "Valor fechado (USD);2000;2000;",
        "01/12/2026 a 06/12/2026;9",
        "Preço;3",
        "Sem motivo informado;4",
      ])
    );
    expect(lines.join()).toContain("dias inteiros");
  });

  it("não medido, poucos casos e coorte cortada seguem as regras da tela", () => {
    const lines = rows(
      memberPeriodResult({ ...ana, firstReply: times(2, MIN) }, { truncated: { ...NO_PERIOD_CUT, cohort: true } }, { measuredSince: { ...MEASURED, metrics: null } })
    );
    expect(lines).toContain('"Até a primeira resposta, mediana (min)";poucos casos');
    expect(lines.join()).not.toContain("Mensagens");
    expect(lines.join()).not.toContain("Conversão;");
    expect(lines.join()).toContain("não mostramos quantos fecharam");
  });

  it("o que a tela esconde não sai na planilha: média de poucos casos e período anterior cortado", () => {
    const few = { ...ana, firstReply: times(2, MIN), reply: { ...reply, count: 3 } };
    const lines = rows(memberPeriodResult(few));
    for (const title of ['"Até a primeira resposta, média (min)"', '"Resposta a mensagens, média (min)"', '"Resposta a mensagens, faixa da mediana"']) {
      expect(lines).toContain(`${title};poucos casos`);
    }
    const cut = (key: "assignments" | "metrics" | "cohort") =>
      rows(memberPeriodResult(ana, {}, { previous: previousPeriod(old, { truncated: { ...NO_PERIOD_CUT, [key]: true } }) }));
    expect(cut("cohort")).toContain("Conversão;9% (2 de 23);");
    expect(cut("cohort")).toContain("Recebidos;24;18");
    expect(cut("assignments")).toContain("Recebidos;24;");
    expect(cut("assignments").join()).toContain("O período anterior tem mais registros do que dá para contar de uma vez");
    expect(cut("metrics")).toContain("Vendas;3;");
  });

  it("moeda só do período anterior: linha apenas quando ele é comparado", () => {
    const now = { ...ana, wonValue: [{ currency: "BRL", total: 10 }] };
    const file = (metrics: string) => rows(memberPeriodResult(now, {}, { previous: previousPeriod(old), measuredSince: { ...MEASURED, metrics } }));
    expect(file("2026-01-01")).toContain("Valor fechado (USD);0;2000");
    expect(file("2026-11-15").join()).not.toContain("USD");
  });

  it("mediana cortada tem o aviso no arquivo", () => {
    const lines = toCsv(memberPeriodRows({ result: memberPeriodResult(ana), median: null, medianTruncated: true, labels }), "pt-BR");
    expect(lines).toContain("Não foi possível comparar com a equipe agora.");
  });
});

describe("módulo Relatórios desligado", () => {
  const note = "Este mês e datas à escolha fazem parte do módulo Relatórios.";
  it("só quem pode ligar vê onde se liga", () => {
    const { unmount } = show(memberPeriodResult(ana), { freeOnly: true });
    expect(screen.getByText(note, { exact: false })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Ligar o módulo em Configurações" })).not.toBeInTheDocument();
    unmount();
    show(memberPeriodResult(ana), { freeOnly: true, enableReportsHref: "/app/configuracoes?secao=central" });
    expect(screen.getByRole("link", { name: "Ligar o módulo em Configurações" })).toHaveAttribute("href", "/app/configuracoes?secao=central");
  });
});
