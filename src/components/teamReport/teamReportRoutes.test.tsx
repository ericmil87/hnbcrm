import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { getFunctionName, type FunctionReference } from "convex/server";
import { createMemoryRouter, matchRoutes, Outlet, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ROUTES } from "@/appRoutes";
import { MemberListPage } from "./MemberListPage";
import { MemberSheetPage } from "./MemberSheetPage";
import { leadItem, memberSnapshot, NOW, person, teamSnapshot } from "@/test/teamFixture";
import { TeamNowPage } from "./TeamNowPage";

/** Servidor de mentira: aqui se testam as telas inteiras, então o Convex é trocado, não a leitura. */
type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;
const server = vi.hoisted(() => ({ handlers: {} as Record<string, (args: Record<string, unknown>) => unknown>, calls: [] as { name: string; args: Record<string, unknown> }[] }));
const nameOf = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);

vi.mock("convex/react", async (original) => {
  const client = {
    query: async (ref: unknown, args: Args) => {
      server.calls.push({ name: nameOf(ref), args });
      return server.handlers[nameOf(ref)]?.(args);
    },
  };
  const none = {};
  return {
    ...(await original<object>()),
    useConvex: () => client,
    useQuery: (ref: unknown, args: Args | "skip") => (args === "skip" ? undefined : server.handlers[nameOf(ref)]?.(args)),
    useQueries: () => none,
  };
});

const bia = person("Bia Souza", { open: 12, stalled: 12 });
const access = { enabled: true, access: "team", canSeeTeam: true, reports: "on", memberId: "gestora" };
const orgs = [{ _id: "org", name: "Imobiliária Aurora" }];
const members = [{ _id: bia.key, name: "Bia Souza" }];
const base: Record<string, Handler> = {
  "reports:getAccess": () => access,
  "organizations:getUserOrganizations": () => orgs,
  "teamMembers:getTeamMembers": () => members,
  "team:getTeamSnapshot": () => teamSnapshot([bia, person("Ana Lima")]),
  "team:getMemberSnapshot": () => memberSnapshot(bia),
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
});
afterEach(() => vi.useRealTimers());

function open(route: string) {
  const router = createMemoryRouter(
    [
      {
        element: <Outlet context={{ organizationId: "org" }} />,
        children: [
          { path: "/app/equipe/agora", element: <TeamNowPage /> },
          { path: "/app/equipe/:memberId", element: <MemberSheetPage /> },
          { path: "/app/equipe/:memberKey/lista", element: <MemberListPage /> },
          { path: "/app/painel", element: <p>Painel atual</p> },
        ],
      },
    ],
    { initialEntries: [route] }
  );
  render(<RouterProvider router={router} />);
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
