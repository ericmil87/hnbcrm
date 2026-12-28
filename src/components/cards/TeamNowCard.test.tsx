import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NOW, NOTHING_CUT, person, row, teamSnapshot } from "@/test/teamFixture";
import type { TeamSnapshot } from "@/lib/teamSnapshotView";
import { renderWithRouter } from "@/test/render";
import { resolveLabels } from "../../../convex/lib/orgLabels";
import { CARD_COMPONENTS } from "./registry";
import { TeamNowView, type TeamNowViewProps } from "./TeamNowCard";

const labels = resolveLabels({});
const median = { people: 3, open: 23, stalled: 5, noContact: 3, noFirstReply: 0, waiting: 1, overdueTasks: 0 };

function show(snapshot: TeamSnapshot | undefined, over: Partial<TeamNowViewProps> = {}) {
  const spies = { onRefresh: vi.fn(), onRetry: vi.fn() };
  const view = renderWithRouter(
    <TeamNowView snapshot={snapshot} status="ready" labels={labels} size="G" isRefreshing={false} layout="table" {...spies} {...over} />
  );
  return { ...view, ...spies };
}
const before = (a: HTMLElement, b: HTMLElement) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

const ana = person("Ana Lima", { open: 41, waitsMin: [190, 20], stalled: 9, openValue: [{ currency: "BRL", total: 18_400 }] });
const bia = person("Bia Souza", { open: 12, waitsMin: [12], stalled: 12 });
const caio = person("Caio Reis");
const team = [caio, bia, ana];

it("está no registro de cartões", () => {
  expect(CARD_COMPONENTS.team_now).toBeDefined();
});

describe("Equipe agora", () => {
  it("quem tem cliente esperando há mais tempo vem primeiro", () => {
    show(teamSnapshot(team));
    const names = screen.getAllByRole("rowheader").map((h) => h.textContent);
    expect(names).toEqual([expect.stringContaining("Ana Lima"), expect.stringContaining("Bia Souza"), expect.stringContaining("Caio Reis")]);
  });

  it("grupo Sem dono claro com sem responsável, compartilhado e quem saiu; a IA à parte, depois dele", () => {
    show(
      teamSnapshot([
        ...team,
        row("ai", { kind: "ai", open: 8 }),
        row("shared", { kind: "shared", open: 3 }),
        person("Wagner Pires", { kind: "removed", open: 14 }),
        row("none", { kind: "none", open: 6 }),
      ])
    );
    const group = screen.getByText("Sem dono claro");
    const inGroup = within(group.closest("tbody")!);
    expect(inGroup.getAllByRole("link", { name: /Sem responsável|Sem vendedor|Wagner Pires|Número compartilhado/ })).not.toHaveLength(0);
    expect(inGroup.getByText("Ninguém assumiu")).toBeInTheDocument();
    expect(inGroup.getByText("Wagner Pires")).toBeInTheDocument();
    expect(inGroup.getByText("Número compartilhado")).toBeInTheDocument();
    expect(inGroup.queryByText("Com a IA")).not.toBeInTheDocument();
    expect(before(group, screen.getByText("Com a IA"))).toBe(true);
  });

  it("sem linha sem dono, o grupo não aparece", () => {
    show(teamSnapshot(team));
    expect(screen.queryByText("Sem dono claro")).not.toBeInTheDocument();
  });

  it("mostra 6 pessoas e o botão que abre as demais", () => {
    show(teamSnapshot(["Ana", "Bia", "Caio", "Davi", "Eva", "Fabio", "Gil", "Hugo"].map((n) => person(n))));
    expect(screen.getAllByRole("rowheader")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: /Mostrar todos/ }));
    expect(screen.getAllByRole("rowheader")).toHaveLength(8);
    expect(screen.getByRole("button", { name: "Mostrar menos" })).toHaveAttribute("aria-expanded", "true");
  });

  it.each(["table", "list"] as const)("mediana só quando o servidor manda uma (%s)", (layout) => {
    const { unmount } = show(teamSnapshot(team), { layout });
    expect(screen.queryByText(/Mediana da equipe/)).not.toBeInTheDocument();
    unmount();
    show(teamSnapshot(team, { median }), { layout });
    expect(screen.getByText(/Mediana da equipe/)).toBeInTheDocument();
  });

  it.each(["table", "list"] as const)("espera sem medição diz não medido, nunca zero (%s)", (layout) => {
    show(teamSnapshot([person("Ana Lima", { open: 4 }), caio], { waitingMeasured: false, median }), { layout });
    expect(screen.getAllByText(/não medido/)).toHaveLength(2);
    expect(screen.queryByText(/Ninguém esperando/)).not.toBeInTheDocument();
    expect(screen.queryByText(/tempo de espera é corrido/)).not.toBeInTheDocument();
  });

  it.each(["table", "list"] as const)("primeira mensagem sem medição diz não medido, nunca zero (%s)", (layout) => {
    show(teamSnapshot([ana, caio], { noFirstReplyMeasured: false, median }), { layout });
    expect(screen.getAllByText(/não medido/)).toHaveLength(2);
  });

  it.each([
    ["leads", /mais de 41 .* só uma parte/],
    ["contacts", /não é cliente/],
    ["people", /divisão por pessoa pode estar incompleta/],
    ["waiting", /as esperas aqui são só uma parte/],
    ["waitingOld", /mais de 48 h passaram do limite/],
    ["tasks", /tarefas atrasadas demais/],
  ] as const)("corte de leitura em %s tem um aviso, e só o dele", (cut, text) => {
    show(teamSnapshot([ana, caio], { truncated: { ...NOTHING_CUT, [cut]: true } }));
    const notes = within(screen.getByRole("note")).getAllByRole("listitem");
    // O primeiro é sempre o do tempo corrido.
    expect(notes).toHaveLength(2);
    expect(notes[1]).toHaveTextContent(text);
  });

  it("no celular cada linha tem dois alvos: a ficha e quem está esperando", () => {
    show(teamSnapshot([bia, ana, caio]), { layout: "list" });
    const [first, , last] = screen.getAllByRole("listitem").filter((li) => /Lima|Souza|Reis/.test(li.textContent ?? ""));
    expect(within(first).getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual([
      `/app/equipe/${ana.key}?em=${NOW}`,
      `/app/equipe/${ana.key}/lista?balde=waiting&em=${NOW}`,
    ]);
    for (const link of within(first).getAllByRole("link")) expect(link).toHaveClass("min-h-11");
    // Sem ninguém esperando não há segunda lista para abrir.
    expect(within(last).getAllByRole("link")).toHaveLength(1);
  });

  it("todo número leva à lista com o instante do cartão, nunca ao Funil; zero não é link", () => {
    show(teamSnapshot([...team, row("none", { kind: "none", open: 6 })]));
    expect(screen.getByRole("link", { name: /Ana Lima, Parados: 9/ })).toHaveAttribute(
      "href",
      `/app/equipe/${ana.key}/lista?balde=stalled&em=${NOW}`
    );
    for (const link of screen.getAllByRole("link")) {
      expect(link.getAttribute("href")).toMatch(new RegExp(`^/app/equipe/.*em=${NOW}$`));
    }
    expect(screen.queryByRole("link", { name: /Caio Reis, Parados/ })).not.toBeInTheDocument();
  });

  it("a coluna de valor some quando ninguém anota valor", () => {
    const { unmount } = show(teamSnapshot([bia, caio]));
    expect(screen.queryByText("Valor em aberto")).not.toBeInTheDocument();
    unmount();
    show(teamSnapshot(team));
    expect(screen.getByText("Valor em aberto")).toBeInTheDocument();
  });

  it("carregando, erro com nova tentativa e sem permissão não mostram número", () => {
    const { container, unmount } = show(undefined, { status: "loading" });
    expect(container.querySelector("[aria-busy=true]")).not.toBeNull();
    unmount();
    const failed = show(undefined, { status: "error" });
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(failed.onRetry).toHaveBeenCalledOnce();
    failed.unmount();
    show(teamSnapshot(team), { status: "forbidden" });
    expect(screen.queryByText("Ana Lima")).not.toBeInTheDocument();
  });

  it("sem nenhuma linha, diz que não há atendimento em aberto", () => {
    show(teamSnapshot([]));
    expect(screen.getByText("Ninguém da equipe tem atendimento em aberto agora.")).toBeInTheDocument();
  });

  it("Atualizar pede uma foto nova", () => {
    const { onRefresh } = show(teamSnapshot(team));
    expect(screen.getByText(/^Atualizado /)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Atualizar" }));
    expect(onRefresh).toHaveBeenCalledOnce();
  });
});
