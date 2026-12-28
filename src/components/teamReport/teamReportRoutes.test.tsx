import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexProvider, type ConvexReactClient } from "convex/react";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import { createMemoryRouter, matchRoutes, Outlet, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTES } from "@/appRoutes";
import { downloadCsv } from "@/lib/csv";
import { MemberListPage } from "./MemberListPage";
import { MemberSheetPage } from "./MemberSheetPage";
import { leadItem, memberFields, memberPeriodResult, memberSnapshot, MEASURED, NOW, periodLeadItem, periodPerson, person, STAGES, teamPeriodResult, teamSnapshot } from "@/test/teamFixture";
import { TeamNowPage } from "./TeamNowPage";

vi.mock("@/lib/csv", async (original) => ({ ...(await original<object>()), downloadCsv: vi.fn() }));

type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;
const server = { handlers: {} as Record<string, Handler>, calls: [] as { name: string; args: Args }[] };
const nameOf = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);

/** Cliente de mentira para o `ConvexProvider`: os hooks do app rodam de verdade sobre ele. */
function fakeClient(): ConvexReactClient {
  const answers = new Map<string, unknown>();
  return {
    // Leitura pontual (cartões e páginas).
    query: async (ref: unknown, args: Args) => {
      server.calls.push({ name: nameOf(ref), args });
      return server.handlers[nameOf(ref)]?.(args);
    },
    // Assinatura (acesso, conta, etapas): a resposta já está lá e não muda.
    watchQuery: (ref: unknown, args: Args = {}) => ({
      onUpdate: () => () => {},
      journal: () => undefined,
      localQueryResult: () => {
        const key = `${nameOf(ref)}:${JSON.stringify(args)}`;
        if (!answers.has(key)) answers.set(key, server.handlers[nameOf(ref)]?.(args));
        return answers.get(key);
      },
    }),
  } as unknown as ConvexReactClient;
}

const bia = person("Bia Souza", { open: 12, stalled: 12 });
const access = { enabled: true, access: "team", canSeeTeam: true, reports: "on", memberId: "gestora" };
const orgs = [{ _id: "org", name: "Imobiliária Aurora", settings: { timezone: "America/Sao_Paulo" } }];
const members = [{ _id: bia.key, name: "Bia Souza" }];
const base: Record<string, Handler> = {
  "reports:getAccess": () => access,
  "organizations:getUserOrganizations": () => orgs,
  "teamMembers:getTeamMembers": () => members,
  "boards:getStages": () => STAGES.map((s) => ({ _id: s.stageId, name: s.name })),
  "team:getTeamSnapshot": () => teamSnapshot([bia, person("Ana Lima")]),
  "team:getMemberSnapshot": () => memberSnapshot(bia),
  "team:getMemberPeriod": () => memberPeriodResult(periodPerson("Bia Souza", { received: 24 })),
  "team:getMemberFields": () => memberFields({ imovel: { "opt:Casa": 8, empty: 4 } }, {}, { imovel: "Tipo de imóvel" }),
  "team:getMyComparison": () => ({ enough: false, median: null, truncated: false }),
  "team:getTeamPeriod": () => teamPeriodResult([periodPerson("Bia Souza", { received: 24 })]),
  "team:getPeriodLeads": ({ cursor }) => {
    const from = Number(cursor ?? 0);
    // Cada página de 5 traz 4 itens e 1 oculto; o lead 1 se repete, recebido em outro momento.
    const page = Array.from({ length: 12 }, (_, i) => periodLeadItem(i === 3 ? 1 : i + 1, { since: NOW - i * 60_000 })).slice(from, from + 5);
    return { access: "team", items: page.slice(0, 4), total: 12, hidden: page.length > 4 ? 1 : 0, nextCursor: from + 5 < 12 ? String(from + 5) : null, truncated: false };
  },
  "team:getMemberLeads": ({ cursor }) => {
    const from = Number(cursor ?? 0);
    const items = Array.from({ length: 12 }, (_, i) => leadItem(i + 1)).slice(from, from + 5);
    return { access: "team", items, total: 12, nextCursor: from + 5 < 12 ? String(from + 5) : null, truncated: false, waitingMeasured: true };
  },
};
const teamCalls = () => server.calls.filter((c) => c.name.startsWith("team:"));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW + 30_000 });
  server.handlers = { ...base };
  server.calls = [];
  vi.mocked(downloadCsv).mockClear();
});
const lastFile = () => {
  const [name, csv] = vi.mocked(downloadCsv).mock.calls.at(-1)!;
  return { name, lines: csv.split("\r\n") };
};
afterEach(() => vi.useRealTimers());

function open(route: string, state?: unknown) {
  const router = createMemoryRouter(
    [
      {
        element: <Outlet context={{ organizationId: "org" }} />,
        children: [
          { path: "/app/equipe", element: <p>Tela Equipe</p> },
          { path: "/app/equipe/agora", element: <TeamNowPage /> },
          { path: "/app/equipe/:memberId", element: <MemberSheetPage /> },
          { path: "/app/equipe/:memberKey/lista", element: <MemberListPage /> },
          { path: "/app/painel", element: <p>Painel atual</p> },
        ],
      },
    ],
    { initialEntries: [state === undefined ? route : { pathname: route.split("?")[0], search: `?${route.split("?")[1] ?? ""}`, state }] }
  );
  render(
    <ConvexProvider client={fakeClient()}>
      <RouterProvider router={router} />
    </ConvexProvider>
  );
  return router;
}
const SHEET = `/app/equipe/${bia.key}`;
const LIST = `${SHEET}/lista?balde=stalled&em=${NOW}`;

describe("endereços novos", () => {
  it("estão na tabela de rotas, e agora não cai na ficha", () => {
    const last = (url: string) => matchRoutes(ROUTES, url)?.at(-1)?.route.path;
    expect(last("/app/equipe/agora")).toBe("equipe/agora");
    expect(last("/app/equipe/x1")).toBe("equipe/:memberId");
    expect(last("/app/equipe/x1/lista")).toBe("equipe/:memberKey/lista");
    expect(last("/app/equipe")).toBe("equipe");
  });

  it.each(["/app/equipe/agora", SHEET, LIST])("com os relatórios desligados, %s volta ao Painel sem ler a equipe", async (url) => {
    server.handlers["reports:getAccess"] = () => ({ ...access, enabled: false });
    const router = open(url);
    expect(await screen.findByText("Painel atual")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/app/painel");
    expect(teamCalls()).toEqual([]);
  });

  it("servidor sem a consulta de acesso vale como desligado", async () => {
    server.handlers["reports:getAccess"] = () => {
      throw new Error("Could not find public function");
    };
    open(SHEET);
    expect(await screen.findByText("Painel atual")).toBeInTheDocument();
    expect(teamCalls()).toEqual([]);
  });

  it("sem acesso nenhum, mostra a recusa e não lê a equipe", async () => {
    server.handlers["reports:getAccess"] = () => ({ ...access, access: "none", canSeeTeam: false });
    open(SHEET);
    expect(await screen.findByText("Sem acesso a esta tela")).toBeInTheDocument();
    expect(teamCalls()).toEqual([]);
  });

  it("endereço que não é de pessoa não chega ao servidor", async () => {
    open("/app/equipe/qualquer");
    expect(await screen.findByText("Este endereço não é de uma pessoa da equipe.")).toBeInTheDocument();
    expect(teamCalls()).toEqual([]);
  });
});

describe("ficha", () => {
  it("lê com o instante do endereço", async () => {
    open(`${SHEET}?em=${NOW}`);
    expect(await screen.findByRole("heading", { name: "Bia Souza" })).toBeInTheDocument();
    expect(teamCalls().map((c) => c.args.now)).toEqual(teamCalls().map(() => NOW));
  });

  // 23:30 de 15/01 em São Paulo já é dia 16 em UTC.
  const LATE = Date.UTC(2027, 0, 16, 2, 30);

  it("o arquivo e a data dele são do dia da conta, não de UTC", async () => {
    vi.setSystemTime(LATE + 1000);
    server.handlers["team:getMemberSnapshot"] = () => memberSnapshot(bia, { now: LATE });
    open(SHEET);
    const button = await screen.findByRole("button", { name: "Baixar planilha" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(lastFile().name).toBe("imobiliaria-aurora-bia-souza-2027-01-15.csv");
    expect(lastFile().lines).toContainEqual(expect.stringMatching(/^Números de;15\/01\/2027,? 23:30$/));
  });

  it("Baixar espera o período chegar; com erro nele, o arquivo diz o que faltou", async () => {
    let fail!: (error: Error) => void;
    server.handlers["team:getMemberPeriod"] = () => new Promise((_, reject) => (fail = reject));
    open(SHEET);
    const button = await screen.findByRole("button", { name: "Baixar planilha" });
    await waitFor(() => expect(fail).toBeDefined());
    expect(button).toBeDisabled();
    await act(async () => fail(new Error("Server Error")));
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(lastFile().lines).toContain("Faltam os números do período: não foi possível carregar.");
  });

  it("esperas em mais de uma página: o arquivo diz quantas levou", async () => {
    const busy = person("Bia Souza", { open: 12, waitsMin: Array.from({ length: 12 }, (_, i) => i + 1) });
    server.handlers["team:getMemberSnapshot"] = () => memberSnapshot(busy);
    open(SHEET);
    const button = await screen.findByRole("button", { name: "Baixar planilha" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(lastFile().lines).toContain('"Dos clientes esperando, o arquivo leva 5 de 12."');
  });

  it("mediana da equipe lida pela metade não aparece, e a ficha diz por quê", async () => {
    server.handlers["team:getMyComparison"] = () => ({
      enough: true,
      truncated: true,
      median: { received: 14, messages: 210, won: 2, firstReplyMs: 60_000, replyBucket: "lt5m" },
    });
    open(SHEET);
    expect(await screen.findByText("Não foi possível comparar com a equipe agora.")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("mediana da equipe: ");
  });

  const periodCalls = () => server.calls.filter((c) => c.name === "team:getMemberPeriod").map((c) => c.args);

  it("não lê a equipe inteira: a mediana vem da própria ficha", async () => {
    open(SHEET);
    expect(await screen.findByRole("heading", { name: "Bia Souza" })).toBeInTheDocument();
    await waitFor(() => expect(periodCalls()).toHaveLength(1));
    expect(server.calls.map((c) => c.name)).not.toContain("team:getTeamSnapshot");
  });

  it("o período vem do endereço, termina hoje no fuso da conta e a comparação só entra ligada", async () => {
    const router = open(`${SHEET}?periodo=7&em=${NOW}`);
    await waitFor(() => expect(periodCalls()).toHaveLength(1));
    expect(periodCalls()[0]).toMatchObject({ fromDay: "2027-01-09", toDay: "2027-01-15", now: NOW });
    expect(periodCalls()[0]).not.toHaveProperty("compare");
    fireEvent.click(await screen.findByRole("switch", { name: "Comparar com o período anterior" }));
    await waitFor(() => expect(periodCalls().at(-1)).toMatchObject({ compare: true, fromDay: "2027-01-09" }));
    expect(router.state.location.search).toContain("comparar=1");
  });

  it("sem o módulo Relatórios, período fora das janelas livres nem é pedido", async () => {
    server.handlers["reports:getAccess"] = () => ({ ...access, reports: "needs_plan" });
    open(`${SHEET}?periodo=mes&em=${NOW}`);
    await waitFor(() => expect(periodCalls()).toHaveLength(1));
    expect(periodCalls()[0]).toMatchObject({ fromDay: "2026-12-17", toDay: "2027-01-15" });
  });

  it("na própria ficha a comparação consigo já vem ligada", async () => {
    server.handlers["reports:getAccess"] = () => ({ ...access, access: "self", canSeeTeam: false, memberId: bia.key });
    open(SHEET);
    await waitFor(() => expect(periodCalls()[0]).toMatchObject({ compare: true }));
  });

  it("recusa do servidor vira sem acesso, sem o nome da pessoa", async () => {
    server.handlers["team:getMemberSnapshot"] = () => {
      throw new ConvexError("Você só pode ver a sua própria ficha.");
    };
    server.handlers["reports:getAccess"] = () => ({ ...access, access: "self", canSeeTeam: false });
    open(SHEET);
    expect(await screen.findByText("Sem acesso a esta tela")).toBeInTheDocument();
    expect(screen.getByText("Você só pode ver a sua própria ficha.")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Bia");
    expect(document.title).not.toContain("Bia");
  });
});

describe("pelos seus campos", () => {
  it("o número abre a lista com o mesmo campo, opção e instante, e o título diz qual é", async () => {
    const lead = base["team:getMemberLeads"];
    server.handlers["team:getMemberLeads"] = (args) => ({ ...(lead(args) as object), total: 8, fieldName: "Tipo de imóvel" });
    const router = open(`${SHEET}?em=${NOW}`);
    fireEvent.click(await screen.findByRole("link", { name: /^Casa/ }));
    expect(await screen.findByRole("heading", { name: "Tipo de imóvel: Casa, com Bia Souza · 8" })).toBeInTheDocument();
    expect(server.calls.filter((c) => c.name === "team:getMemberLeads").at(-1)!.args).toMatchObject({
      memberKey: bia.key, bucket: "field", fieldKey: "imovel", fieldGroup: "opt:Casa", now: NOW,
    });
    fireEvent.change(screen.getByRole("combobox", { name: "Qual lista ver" }), { target: { value: "stalled" } });
    await waitFor(() => expect(router.state.location.search).toBe(`?balde=stalled&em=${NOW}`));
  });

  it("endereço sem o campo cai em Em atendimento", async () => {
    open(`${SHEET}/lista?balde=field&em=${NOW}`);
    expect(await screen.findByRole("heading", { name: "Em atendimento com Bia Souza · 12" })).toBeInTheDocument();
  });

  it("a planilha da ficha leva os campos; se a leitura falhar, diz o que faltou", async () => {
    open(SHEET);
    let button = await screen.findByRole("button", { name: "Baixar planilha" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(lastFile().lines).toEqual(expect.arrayContaining(["Tipo de imóvel;Em atendimento", "Casa;8", "Não preenchido;4"]));
    cleanup();
    server.handlers["team:getMemberFields"] = () => {
      throw new Error("Server Error");
    };
    open(SHEET);
    button = await screen.findByRole("button", { name: "Baixar planilha" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    expect(lastFile().lines).toContain("Faltam os números pelos campos da conta: não foi possível carregar.");
  });
});

describe("lista atrás do número", () => {
  it("título com o total do servidor e o MESMO instante em todas as páginas", async () => {
    open(LIST);
    expect(await screen.findByRole("heading", { name: "Parados de Bia Souza · 12" })).toBeInTheDocument();
    expect(screen.getAllByText(/^Cliente \d+$/)).toHaveLength(5);
    expect(screen.getByText(/Mostrando 5 de 12/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    await waitFor(() => expect(screen.getAllByText(/^Cliente \d+$/)).toHaveLength(10));
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    await waitFor(() => expect(screen.getAllByText(/^Cliente \d+$/)).toHaveLength(12));
    expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Parados de Bia Souza · 12" })).toBeInTheDocument();

    const reads = server.calls.filter((c) => c.name === "team:getMemberLeads").map((c) => c.args);
    expect(reads.map((a) => a.cursor)).toEqual([undefined, "5", "10"]);
    for (const args of reads) expect(args).toMatchObject({ memberKey: bia.key, bucket: "stalled", now: NOW });
  });

  it("falha ao carregar mais mantém o que já apareceu e deixa tentar de novo", async () => {
    const pages = base["team:getMemberLeads"];
    let broken = true;
    server.handlers["team:getMemberLeads"] = (args) => {
      if (args.cursor && broken) throw new Error("Server Error");
      return pages(args);
    };
    open(LIST);
    fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
    expect(await screen.findByText("Não foi possível carregar mais.")).toBeInTheDocument();
    expect(screen.getAllByText(/^Cliente \d+$/)).toHaveLength(5);
    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    await waitFor(() => expect(screen.getAllByText(/^Cliente \d+$/)).toHaveLength(10));
  });

  it("Atualizar troca o instante no endereço e recomeça da primeira página", async () => {
    const router = open(LIST);
    fireEvent.click(await screen.findByRole("button", { name: "Carregar mais" }));
    await waitFor(() => expect(screen.getAllByText(/^Cliente \d+$/)).toHaveLength(10));
    vi.setSystemTime(NOW + 5 * 60_000 + 1);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Atualizar" })));
    await waitFor(() => expect(router.state.location.search).toContain(`em=${NOW + 5 * 60_000}`));
    await waitFor(() => expect(screen.getAllByText(/^Cliente \d+$/)).toHaveLength(5));
  });

  it("espera sem medição diz que não foi medida, sem total zero", async () => {
    server.handlers["team:getMemberLeads"] = () => ({ access: "team", items: [], total: 0, nextCursor: null, truncated: false, waitingMeasured: false });
    open(`${SHEET}/lista?balde=waiting&em=${NOW}`);
    expect(await screen.findByText("Tempo de espera não medido")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Esperando resposta de Bia Souza" })).toBeInTheDocument();
  });
});

describe("o que a lista não mede", () => {
  const FIRST = `${SHEET}/lista?balde=no_first_reply&em=${NOW}`;
  const empty = { access: "team", items: [], total: 0, nextCursor: null, truncated: false, waitingMeasured: true };
  const options = () => {
    fireEvent.click(screen.getByRole("combobox", { name: "Qual lista ver" }));
    return screen.getAllByRole("option").map((o) => o.textContent);
  };

  it("sem o campo do servidor nem aviso da ficha, vale o que veio", async () => {
    server.handlers["team:getMemberLeads"] = () => empty;
    open(FIRST);
    expect(await screen.findByRole("heading", { name: "Sem primeira mensagem de Bia Souza · 0" })).toBeInTheDocument();
  });

  it("o servidor diz que não mede: sem total e com a explicação", async () => {
    server.handlers["team:getMemberLeads"] = () => ({ ...empty, noFirstReplyMeasured: false });
    open(FIRST);
    expect(await screen.findByText("Primeira mensagem não medida")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Sem primeira mensagem de Bia Souza" })).toBeInTheDocument();
  });

  it("a ficha disse que não mede: o balde sai da escolha, mesmo depois de trocar de lista", async () => {
    server.handlers["team:getMemberSnapshot"] = () => memberSnapshot(bia, { noFirstReplyMeasured: false });
    const router = open(SHEET);
    fireEvent.click(await screen.findByRole("link", { name: "12 leads em atendimento" }));
    expect(await screen.findByRole("heading", { name: "Em atendimento com Bia Souza · 12" })).toBeInTheDocument();
    expect(router.state.location.state).toEqual({ noFirstReplyMeasured: false });
    const labels = options();
    expect(labels).toContain("Tarefas atrasadas");
    expect(labels).not.toContain("Sem primeira mensagem");
  });

  it("período inteiro antes da medição não vira zero; vendas vêm dos leads e continuam", async () => {
    const read = { access: "team", items: [], total: 0, hidden: 0, nextCursor: null, truncated: false, measuredSince: { ...MEASURED, assignments: "2027-01-02" } };
    server.handlers["team:getPeriodLeads"] = () => read;
    const url = (bucket: string) => `${SHEET}/lista?balde=${bucket}&de=2026-12-01&ate=2026-12-30&em=${NOW}`;
    open(url("received"));
    expect(await screen.findByText("Não medido nestas datas")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Recebidos, com Bia Souza" })).toBeInTheDocument();
    cleanup();
    open(url("won"));
    expect(await screen.findByRole("heading", { name: "Vendas, com Bia Souza · 0" })).toBeInTheDocument();
  });
});

it("os números da equipe têm título próprio e voltam à tela Equipe", async () => {
  const router = open("/app/equipe/agora");
  expect(await screen.findByRole("heading", { level: 1, name: "Números da equipe" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Voltar" }));
  expect(router.state.location.pathname).toBe("/app/equipe");
});

describe("não medido com itens na resposta", () => {
  const items = [leadItem(1), leadItem(2)];
  const page = { access: "team", items, total: 9, nextCursor: "2", truncated: false, waitingMeasured: true };
  it.each([
    ["no_first_reply", { noFirstReplyMeasured: false }, "Primeira mensagem não medida"],
    ["waiting", { waitingMeasured: false }, "Tempo de espera não medido"],
  ])("%s: sem arquivo, sem total e sem carregar mais", async (bucket, flag, title) => {
    server.handlers["team:getMemberLeads"] = () => ({ ...page, ...flag });
    open(`${SHEET}/lista?balde=${bucket}&em=${NOW}`);
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Baixar planilha" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Mostrando/)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Cliente 1|· 9/);
  });
});

describe("período medido em parte", () => {
  const url = (bucket: string) => `${SHEET}/lista?balde=${bucket}&de=2026-12-01&ate=2026-12-30&em=${NOW}`;
  const answer = (measuredSince: object) => {
    server.handlers["team:getPeriodLeads"] = () => ({
      access: "team", items: [periodLeadItem(1)], total: 5, hidden: 1, nextCursor: "2", truncated: true, measuredSince: { ...MEASURED, ...measuredSince },
    });
  };

  it("diz desde quando mede, e o arquivo leva os avisos da tela", async () => {
    answer({ assignments: "2026-12-10" });
    open(url("received"));
    expect(await screen.findByText("Medido desde 10/12/2026")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Baixar planilha" }));
    expect(lastFile().lines.slice(-4)).toEqual([
      "Medido desde 10/12/2026",
      "Há mais itens do que dá para mostrar: esta lista tem só uma parte.",
      "e mais 1 que já não existe na conta",
      "O arquivo leva 1 de 5: só o que já tinha aparecido na tela.",
    ]);
  });

  it("baldes de resposta usam a data das respostas; recebidos, a dos recebimentos", async () => {
    answer({ assignmentsLive: "2027-01-02" });
    open(url("no_reply_left"));
    expect(await screen.findByText("Não medido nestas datas")).toBeInTheDocument();
    cleanup();
    open(url("received"));
    expect(await screen.findByRole("heading", { name: "Recebidos, com Bia Souza · 5" })).toBeInTheDocument();
    expect(screen.queryByText(/Medido desde/)).not.toBeInTheDocument();
  });

  it("tarefas também levam o aviso de corte", async () => {
    const task = { taskId: "t1", title: "Ligar", dueDate: NOW - 60_000, assignedTo: null, assigneeName: null, leadId: null, leadTitle: null, contactId: null, contactName: null };
    server.handlers["team:getMemberTasks"] = () => ({ access: "team", items: [task], total: 50, nextCursor: null, truncated: true });
    open(`${SHEET}/lista?balde=tasks&em=${NOW}`);
    fireEvent.click(await screen.findByRole("button", { name: "Baixar planilha" }));
    expect(lastFile().lines.at(-1)).toBe("Há mais itens do que dá para mostrar: esta lista tem só uma parte.");
  });
});

describe("lista: nomes, arquivo e recusas", () => {
  it("o nome da etapa aparece na linha e no arquivo", async () => {
    open(LIST);
    expect(await screen.findByText("Apartamento 1 · Novo contato")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Baixar planilha" }));
    expect(lastFile().lines[0]).toBe("Contato;Título;Etapa;Valor;Moeda;Responsável;Desde");
    expect(lastFile().lines[1]).toMatch(/^Cliente 1;Apartamento 1;Novo contato;/);
  });

  it("para o atendente o arquivo não tem a coluna de responsável", async () => {
    server.handlers["reports:getAccess"] = () => ({ ...access, access: "self", canSeeTeam: false, memberId: bia.key });
    open(LIST);
    fireEvent.click(await screen.findByRole("button", { name: "Baixar planilha" }));
    expect(lastFile().lines[0]).toBe("Contato;Título;Etapa;Valor;Moeda;Desde");
  });

  it("enquanto atualiza, os tempos são os da lista na tela", async () => {
    open(`${SHEET}/lista?balde=waiting&em=${NOW}`);
    expect(await screen.findByText("há 5 min")).toBeInTheDocument();
    server.handlers["team:getMemberLeads"] = () => new Promise(() => {});
    vi.setSystemTime(NOW + 10 * 60_000 + 1);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Atualizar" })));
    expect(screen.getByText("há 5 min")).toBeInTheDocument();
    expect(screen.queryByText("há 15 min")).not.toBeInTheDocument();
  });

  it("recusa que não é de permissão mostra a frase do servidor, sem tentar de novo", async () => {
    server.handlers["team:getMemberLeads"] = () => {
      throw new ConvexError("Pessoa não encontrada nesta organização.");
    };
    open(LIST);
    expect(await screen.findByRole("alert")).toHaveTextContent("Pessoa não encontrada nesta organização.");
    expect(screen.queryByRole("button", { name: "Tentar de novo" })).not.toBeInTheDocument();
    expect(screen.queryByText("Sem acesso a esta tela")).not.toBeInTheDocument();
  });

  it("recusa de permissão continua sem dizer de quem era", async () => {
    server.handlers["team:getMemberLeads"] = () => {
      throw new ConvexError("Você só pode ver a sua própria ficha.");
    };
    open(LIST);
    expect(await screen.findByText("Sem acesso a esta tela")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Bia");
  });
});

describe("lista do período", () => {
  const PERIOD_LIST = `${SHEET}/lista?balde=received&de=2026-12-01&ate=2026-12-30&origem=equipe&em=${NOW}`;
  const reads = () => server.calls.filter((c) => c.name === "team:getPeriodLeads").map((c) => c.args);

  it("total do servidor, ocultos somados página a página e os mesmos argumentos até o fim", async () => {
    open(PERIOD_LIST);
    expect(await screen.findByRole("heading", { name: "Recebidos, com Bia Souza · 12" })).toBeInTheDocument();
    expect(screen.getByText("01/12/2026 a 30/12/2026")).toBeInTheDocument();
    // O lead recebido duas vezes tem duas linhas.
    expect(screen.getAllByText("Cliente 1")).toHaveLength(2);
    expect(screen.getByText("e mais 1 que já não existe na conta")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    expect(await screen.findByText("e mais 2 que já não existem na conta")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Carregar mais" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Carregar mais" })).not.toBeInTheDocument());
    expect(screen.getAllByText(/^Cliente \d+$/)).toHaveLength(10);
    expect(reads().map((a) => a.cursor)).toEqual([undefined, "5", "10"]);
    for (const args of reads()) {
      expect(args).toMatchObject({ memberKey: bia.key, bucket: "received", fromDay: "2026-12-01", toDay: "2026-12-30", from: "team", now: NOW });
    }
    expect(server.calls.map((c) => c.name)).not.toContain("team:getMemberLeads");
  });

  it("para o atendente, os ocultos são os que saíram da carteira, e a origem é a ficha", async () => {
    server.handlers["reports:getAccess"] = () => ({ ...access, access: "self", canSeeTeam: false, memberId: bia.key });
    open(PERIOD_LIST);
    expect(await screen.findByText("e mais 1 que não está na sua carteira")).toBeInTheDocument();
    expect(reads()[0]).toMatchObject({ from: "member" });
  });

  it("data absurda no endereço não chega ao servidor", async () => {
    open(`${SHEET}/lista?balde=received&de=0001-01-01&ate=0001-01-02&em=${NOW}`);
    expect(await screen.findByRole("heading", { name: /Em atendimento com Bia Souza/ })).toBeInTheDocument();
    expect(reads()).toEqual([]);
  });

  it("datas inválidas no endereço não viram consulta de período", async () => {
    open(`${SHEET}/lista?balde=received&de=2026-12-30&ate=2026-12-01&em=${NOW}`);
    expect(await screen.findByRole("heading", { name: /Em atendimento com Bia Souza/ })).toBeInTheDocument();
    expect(reads()).toEqual([]);
  });
});

describe("abas da tela da equipe", () => {
  it("recusa do período: a frase do servidor, ou sem permissão quando é disso que se trata", async () => {
    const refuse = (text: string) => {
      server.handlers["team:getTeamPeriod"] = () => {
        throw new ConvexError(text);
      };
      open("/app/equipe/agora?visao=periodo");
    };
    refuse("Período máximo de 92 dias.");
    expect(await screen.findByText("Período máximo de 92 dias.")).toBeInTheDocument();
    cleanup();
    refuse("Só a gestão pode ver a equipe.");
    expect(await screen.findByText("Você não tem permissão para ver este número.")).toBeInTheDocument();
  });


  it("No período lê a tabela do período; Agora, a foto", async () => {
    const router = open("/app/equipe/agora");
    fireEvent.click(await screen.findByRole("tab", { name: "No período" }));
    expect(await screen.findByRole("region", { name: "Equipe no período" })).toBeInTheDocument();
    expect(router.state.location.search).toContain("visao=periodo");
    await waitFor(() => expect(server.calls.map((c) => c.name)).toContain("team:getTeamPeriod"));
  });
});
