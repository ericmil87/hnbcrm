import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { toCsv } from "@/lib/csv";
import type { SnapshotRow, TaskItem } from "@/lib/teamSnapshotView";
import { renderWithRouter } from "@/test/render";
import { resolveLabels } from "../../../convex/lib/orgLabels";
import { leadListRows, memberSheetRows, taskListRows } from "./csvRows";
import { MemberSheetView, type MemberSheetViewProps } from "./MemberSheetView";
import { ago, leadItem, memberSnapshot, NOTHING_CUT, NOW, person, STAGES } from "@/test/teamFixture";

const labels = resolveLabels({});
const median = { people: 3, open: 23, stalled: 5, noContact: 3, noFirstReply: 0, waiting: 1, overdueTasks: 0 };
const ana = person("Ana Lima", {
  open: 41,
  waitsMin: [200, 20],
  stalled: 9,
  byStage: [{ stageId: STAGES[1].stageId, count: 41 }],
  openValue: [{ currency: "BRL", total: 18_400.5 }, { currency: "USD", total: 2000 }],
});

function show(member: SnapshotRow, over: Partial<MemberSheetViewProps> = {}) {
  const spies = { onBack: vi.fn(), onRefresh: vi.fn(), onRetry: vi.fn(), onDownload: vi.fn(), onPrint: vi.fn() };
  const view = renderWithRouter(
    <MemberSheetView
      snapshot={memberSnapshot(member)}
      status="ready"
      waitingItems={[]}
      labels={labels}
      orgName="Imobiliária Aurora"
      timeZone="America/Sao_Paulo"
      isRefreshing={false}
      {...spies}
      {...over}
    />
  );
  return { ...view, ...spies };
}
const text = (container: HTMLElement) => container.textContent!.replace(/\s+/g, " ");
const list = (bucket: string) => `/app/equipe/${ana.key}/lista?balde=${bucket}&em=${NOW}`;

describe("frase-resumo", () => {
  it("compara com a mediana, conta a espera e cada número é um link", () => {
    const { container } = show(ana, { snapshot: memberSnapshot(ana, { median }) });
    expect(text(container)).toContain(
      "41 leads em atendimento, quase o dobro da mediana da equipe. 2 clientes esperam resposta; a espera mais longa começou há 3 h 20 min."
    );
    expect(screen.getByRole("link", { name: "41 leads em atendimento" })).toHaveAttribute("href", list("open"));
    expect(screen.getByRole("link", { name: "2 clientes esperam resposta" })).toHaveAttribute("href", list("waiting"));
  });

  it("sem mediana não compara", () => {
    const { container } = show(ana);
    expect(text(container)).toContain("41 leads em atendimento. 2 clientes");
    expect(text(container)).not.toContain("mediana");
  });

  it("menos de 3 pessoas: sem comparação e sem aviso", () => {
    const { container } = show(ana, { snapshot: memberSnapshot(ana, { median: null, medianTruncated: false }) });
    expect(text(container)).toContain("41 leads em atendimento. 2 clientes");
    expect(text(container)).not.toMatch(/mediana|comparar com a equipe/);
  });

  it("mediana que não coube na leitura: diz que não comparou", () => {
    const { container } = show(ana, { snapshot: memberSnapshot(ana, { median: null, medianTruncated: true }) });
    expect(text(container)).toContain("Não foi possível comparar com a equipe agora.");
    expect(text(container)).not.toContain("mediana");
  });

  it("o atendente também vê a mediana, que vem sem o número de pessoas", () => {
    const { people: _hidden, ...own } = median;
    const { container } = show(ana, { snapshot: memberSnapshot(ana, { access: "self", isSelf: true, median: own }) });
    expect(text(container)).toContain("quase o dobro da mediana da equipe");
    expect(screen.getByRole("img", { name: /a mediana da equipe é 23/ })).toBeInTheDocument();
  });

  it("primeira mensagem sem medição diz não medido, sem 0 nem link", () => {
    const { container } = show(ana, { snapshot: memberSnapshot(ana, { noFirstReplyMeasured: false }) });
    const item = screen.getByText("Sem primeira mensagem").closest("li")!;
    expect(item).toHaveTextContent("Não medido");
    expect(item).not.toHaveTextContent("0");
    expect(item.querySelector("a")).toBeNull();
    expect(text(container)).not.toContain("0Sem primeira");
  });

  it("singular, zero e espera não medida", () => {
    const one = show(person("Bia", { open: 1, waitsMin: [12] }));
    expect(text(one.container)).toContain("1 lead em atendimento. 1 cliente espera resposta, há 12 min.");
    one.unmount();
    const zero = show(person("Bia"));
    expect(text(zero.container)).toContain("Nenhum lead em atendimento. Ninguém está esperando resposta.");
    zero.unmount();
    const member = person("Bia", { open: 3 });
    const blind = show(member, { snapshot: memberSnapshot(member, { waitingMeasured: false }) });
    expect(text(blind.container)).toContain("Tempo de espera: não medido.");
    expect(text(blind.container)).not.toMatch(/Ninguém (está )?esperando/);
  });

  describe("esperas de mais de 48 h", () => {
    const sheet = (over: Parameters<typeof person>[1], cut = {}) => {
      const member = person("Ana Lima", { open: 5, ...over });
      return show(member, { snapshot: memberSnapshot(member, { truncated: { ...NOTHING_CUT, ...cut } }) });
    };

    it("só antigas: ninguém diz que não há espera, e o número abre a lista delas", () => {
      const { container, unmount } = sheet({ olderThanWindow: 4 });
      expect(text(container)).toContain("5 leads em atendimento. 4 clientes esperam resposta há mais de 2 dias.");
      expect(text(container)).not.toMatch(/Ninguém/);
      expect(screen.getByRole("link", { name: "4 clientes esperam resposta há mais de 2 dias" })).toHaveAttribute("href", list("waiting_old"));
      unmount();
      expect(text(sheet({ olderThanWindow: 1 }).container)).toContain("1 cliente espera resposta há mais de 2 dias.");
    });

    it("recentes e antigas: as duas contagens, e a mais longa é só a das últimas 48 h", () => {
      const { container, unmount } = sheet({ waitsMin: [200, 20], olderThanWindow: 3 });
      expect(text(container)).toContain(
        "2 clientes esperam resposta. Mais 3 esperam há mais de 2 dias. Nas últimas 48 h, a espera mais longa começou há 3 h 20 min."
      );
      expect(screen.getByRole("link", { name: "Mais 3 esperam há mais de 2 dias" })).toHaveAttribute("href", list("waiting_old"));
      unmount();
      expect(text(sheet({ waitsMin: [12], olderThanWindow: 1 }).container)).toContain("1 cliente espera resposta, há 12 min. Mais 1 espera há mais de 2 dias.");
    });

    it.each(["waiting", "waitingOld"])("leitura cortada em %s: não afirma que não há ninguém nem qual é a mais longa", (cut) => {
      const none = sheet({}, { [cut]: true });
      expect(text(none.container)).not.toMatch(/Ninguém/);
      none.unmount();
      const { container } = sheet({ waitsMin: [200, 20] }, { [cut]: true });
      expect(text(container)).toContain(cut === "waiting" ? "2+ clientes esperam resposta." : "2 clientes esperam resposta.");
      expect(text(container)).not.toContain("a espera mais longa");
    });
  });
});

describe("ficha", () => {
  it("quem saiu tem ficha, com o aviso e o caminho para distribuir", () => {
    const { container } = show(person("Wagner Pires", { kind: "removed", open: 14 }), { redistributeHref: "/app/pipeline?owner=x" });
    expect(screen.getByRole("heading", { name: "Wagner Pires" })).toBeInTheDocument();
    expect(screen.getByText("Fora da equipe")).toBeInTheDocument();
    expect(text(container)).toContain("14 leads continuam neste nome.");
    expect(screen.getByRole("link", { name: "Distribuir os leads" })).toHaveAttribute("href", "/app/pipeline?owner=x");
  });

  it("Acesso e permissões só com o link; Baixar e Imprimir chamam a tela", () => {
    const { onDownload, onPrint, unmount } = show(ana);
    expect(screen.queryByRole("link", { name: "Acesso e permissões" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Baixar planilha" }));
    // No celular o botão de imprimir sai de cena.
    expect(screen.getByRole("button", { name: "Imprimir" })).toHaveClass("hidden", "md:inline-flex");
    fireEvent.click(screen.getByRole("button", { name: "Imprimir" }));
    expect(onDownload).toHaveBeenCalledOnce();
    expect(onPrint).toHaveBeenCalledOnce();
    unmount();
    show(ana, { permissionsHref: "/app/equipe?member=x" });
    expect(screen.getByRole("link", { name: "Acesso e permissões" })).toHaveAttribute("href", "/app/equipe?member=x");
  });

  it("espera de mais de 48 h só aparece com a espera medida", () => {
    const member = person("Bia", { open: 3, olderThanWindow: 4 });
    const { unmount } = show(member);
    expect(screen.getByText("Esperando há mais de 48 h")).toBeInTheDocument();
    unmount();
    show(member, { snapshot: memberSnapshot(member, { waitingMeasured: false }) });
    expect(screen.queryByText("Esperando há mais de 48 h")).not.toBeInTheDocument();
  });

  it("o valor em aberto não faz parte do link da lista", () => {
    const { container } = show(ana);
    expect(text(container)).toContain("em aberto");
    for (const link of screen.getAllByRole("link")) expect(link).not.toHaveTextContent("em aberto");
  });

  it("Baixar fica desligado enquanto falta dado", () => {
    show(ana, { downloadPending: true });
    expect(screen.getByRole("button", { name: "Baixar planilha" })).toBeDisabled();
  });

  it("mostra os 3 primeiros clientes esperando pelo nome e o link para todos", () => {
    const waitsMin = [50, 40, 30, 20];
    show(person("Ana Lima", { open: 4, waitsMin }), { waitingItems: waitsMin.map((m, i) => leadItem(i + 1, { since: ago(m) })) });
    expect(screen.getByText("Cliente 3")).toBeInTheDocument();
    expect(screen.queryByText("Cliente 4")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver todas as 4 conversas esperando" })).toHaveAttribute("href", list("waiting"));
  });
});

describe("planilhas", () => {
  const rows = (over: Partial<Parameters<typeof memberSheetRows>[0]> = {}) =>
    toCsv(
      memberSheetRows({
        snapshot: memberSnapshot(ana, { median }),
        waiting: [leadItem(1, { since: ago(200) })],
        name: "Ana Lima",
        orgName: "Imobiliária Aurora",
        labels,
        timeZone: "America/Sao_Paulo",
        ...over,
      }),
      "pt-BR"
    ).split("\r\n");

  it("ficha: conta, pessoa, números, mediana, um valor por moeda, etapas e quem espera", () => {
    const lines = rows();
    expect(lines).toEqual(
      expect.arrayContaining([
        "Conta;Imobiliária Aurora",
        "Pessoa;Ana Lima",
        "Indicador;Agora;Mediana da equipe",
        "Em atendimento;41;23",
        "Valor em aberto (BRL);18400,5",
        "Valor em aberto (USD);2000",
        "Esperando resposta;2;1",
        "Parados na etapa;9;5",
        "Visita agendada;41",
        "Novo contato;0",
        "Cliente 1;Apartamento 1;200",
      ])
    );
  });

  it("ficha: sem mediana não há a coluna; sem medição sai não medido", () => {
    const lines = rows({ waiting: [], snapshot: memberSnapshot(ana, { waitingMeasured: false }) });
    expect(lines).toContain("Indicador;Agora");
    expect(lines).toContain("Em atendimento;41");
    expect(lines).toContain("Esperando resposta;Não medido");
    expect(rows({ snapshot: memberSnapshot(ana, { noFirstReplyMeasured: false }) })).toContain("Sem primeira mensagem;Não medido");
  });

  it("ficha: horário no fuso da conta, + em tarefas cortadas e os avisos da tela no fim", () => {
    const busy = { ...ana, overdueTasks: 50, overdueTasksTruncated: true };
    const snapshot = memberSnapshot(busy, { medianTruncated: true, truncated: { ...NOTHING_CUT, leads: true, tasks: true } });
    const lines = rows({ snapshot, gaps: ["Faltou algo."] });
    // NOW = 15/01/2027 08:00 UTC.
    expect(lines).toContainEqual(expect.stringMatching(/^Números de;15\/01\/2027,? 05:00$/));
    expect(rows({ timeZone: "Asia/Tokyo" })).toContainEqual(expect.stringMatching(/^Números de;15\/01\/2027,? 17:00$/));
    expect(lines).toContain("Tarefas atrasadas;50+");
    const text = lines.join("\n");
    expect(text).toContain("Não foi possível comparar com a equipe agora.");
    expect(text).toContain("os totais aqui contam só uma parte");
    expect(text).toContain("o sinal de + marca onde há mais");
    expect(lines.at(-1)).toBe("Faltou algo.");
  });

  it("listas: datas no fuso da conta e responsável só para quem vê a equipe", () => {
    const task = { title: "Ligar", dueDate: NOW, assigneeName: "Ana Lima", leadTitle: null, contactName: null } as TaskItem;
    const options = { timeZone: "Asia/Tokyo", canSeeTeam: false };
    expect(taskListRows([task], options)[0]).toHaveLength(4);
    expect(taskListRows([task], options)[1][1]).toMatch(/17:00$/);
    expect(leadListRows([leadItem(1, { since: NOW })], new Map(), options)[1].at(-1)).toMatch(/17:00$/);
    expect(taskListRows([task], { ...options, canSeeTeam: true })[1]).toContain("Ana Lima");
  });

  it("lista: valor e moeda em colunas próprias", () => {
    const csv = toCsv(
      leadListRows([leadItem(1, { value: 1250.5, currency: "USD", assigneeName: "Ana Lima" })], new Map([[STAGES[0].stageId, "Novo contato"]]), { timeZone: "UTC", canSeeTeam: true }),
      "pt-BR"
    );
    expect(csv).toMatch(/^Contato;Título;Etapa;Valor;Moeda;Responsável;Desde\r\nCliente 1;Apartamento 1;Novo contato;1250,5;USD;Ana Lima;/);
  });
});
