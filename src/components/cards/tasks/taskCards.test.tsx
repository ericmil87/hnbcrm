import { fireEvent, screen, within } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { describe, expect, it, vi } from "vitest";
import { renderWithRouter } from "@/test/render";
import type { Id } from "../../../../convex/_generated/dataModel";
import { resolveLabels } from "../../../../convex/lib/orgLabels";
import { TASK_REPORT_FORBIDDEN } from "../../../../convex/taskReports";
import { TEAM_FORBIDDEN } from "../../../../convex/team";
import { MyTasksView } from "./MyTasksCard";
import { TasksPeriodView, tasksPeriodSheet } from "./TasksPeriodCard";
import { TASK_FORBIDDEN_MESSAGES, taskStatusOf, type MyTasks, type TasksPeriod, type TeamTasks } from "./taskData";
import { TeamTasksView } from "./TeamTasksCard";

const NOW = Date.parse("2026-12-15T15:00:00Z");
const HOUR = 3_600_000;
const labels = resolveLabels({ industry: "servicos" });
const memberId = (id: string) => id as Id<"teamMembers">;
const taskId = (id: string) => id as Id<"tasks">;
const text = () => (document.body.textContent ?? "").replace(/\u00a0/g, " ");
const hrefOf = (name: string | RegExp) => screen.getByRole("link", { name }).getAttribute("href");

const mine = (patch: Partial<MyTasks> = {}): MyTasks => ({
  view: "mine",
  access: "self",
  now: NOW,
  today: "2026-12-15",
  memberId: memberId("m_bruno"),
  counts: { open: 6, overdue: 2, dueToday: 2, noDueDate: 1 },
  items: [
    { taskId: taskId("t1"), title: "Ligar para a Marina", dueDate: NOW - 24 * HOUR, priority: "urgent", status: "pending", bucket: "overdue" },
    { taskId: taskId("t2"), title: "Enviar a proposta", dueDate: NOW + HOUR, priority: "medium", status: "pending", bucket: "today" },
    { taskId: taskId("t3"), title: "Confirmar a visita", dueDate: NOW + 48 * HOUR, priority: "high", status: "in_progress", bucket: "upcoming" },
  ],
  truncated: false,
  ...patch,
});

describe("Minhas tarefas: hora e dia no fuso da conta", () => {
  it("navegador em Tóquio, conta em Pago Pago: a linha fala o dia e a hora da conta, como a seção", () => {
    const browser = process.env.TZ;
    process.env.TZ = "Asia/Tokyo";
    try {
      // Agora são 04:00 de 15/12 na conta (UTC-11) e 00:00 de 16/12 no navegador.
      const data = mine({
        timeZone: "Pacific/Pago_Pago",
        items: [
          // 18:00 de 15/12 na conta; 14:00 de 16/12 no navegador.
          { taskId: taskId("t2"), title: "Enviar a proposta", dueDate: Date.parse("2026-12-16T05:00:00Z"), priority: "medium", status: "pending", bucket: "today" },
          // 16:00 de 16/12 na conta (amanhã); 12:00 de 17/12 no navegador.
          { taskId: taskId("t3"), title: "Confirmar a visita", dueDate: Date.parse("2026-12-17T03:00:00Z"), priority: "medium", status: "pending", bucket: "upcoming" },
        ],
      });
      renderWithRouter(<MyTasksView status="ready" data={data} labels={labels} />);
      expect(screen.getByRole("link", { name: /Enviar a proposta/ })).toHaveTextContent("às 18:00");
      expect(screen.getByRole("link", { name: /Confirmar a visita/ })).toHaveTextContent("Amanhã, 16:00");
    } finally {
      if (browser === undefined) delete process.env.TZ;
      else process.env.TZ = browser;
    }
  });
});

const counts = (open: number, overdue = 0, dueToday = 0, noDueDate = 0) => ({ open, overdue, dueToday, noDueDate });
const team = (patch: Partial<TeamTasks> = {}): TeamTasks => ({
  view: "team",
  access: "team",
  now: NOW,
  today: "2026-12-15",
  rows: [
    { memberId: memberId("m_ana"), name: "Ana", type: "human", removed: false, ...counts(0) },
    { memberId: memberId("m_ia"), name: "Assistente", type: "ai", removed: false, ...counts(4, 1, 1) },
    { memberId: memberId("m_bruno"), name: "Bruno", type: "human", removed: false, ...counts(6, 3, 2, 1) },
    { memberId: memberId("m_zeca"), name: "Zeca", type: "human", removed: true, ...counts(1) },
  ],
  unassigned: counts(2, 1, 0, 1),
  totals: counts(13, 5, 3, 2),
  median: null,
  truncated: { due: false, open: false, people: false },
  ...patch,
});

const period = (patch: Partial<TasksPeriod> = {}): TasksPeriod => ({
  view: "period",
  access: "team",
  fromDay: "2026-12-13",
  toDay: "2026-12-15",
  days: [
    { day: "2026-12-13", created: 4, completed: 1 },
    { day: "2026-12-14", created: 0, completed: 3 },
    { day: "2026-12-15", created: 2, completed: 2 },
  ],
  created: 6,
  completed: 6,
  onTime: 3,
  late: 2,
  noDueDate: 1,
  medianMs: 5 * HOUR,
  byKind: { human: 4, ai: 1, unassigned: 1 },
  truncated: { created: false, completed: false },
  ...patch,
});

describe("cartões de tarefas: carregando, erro e sem permissão", () => {
  const views = {
    tasks_mine: (status: "loading" | "error" | "forbidden") => <MyTasksView status={status} labels={labels} onRetry={() => {}} />,
    tasks_team: (status) => <TeamTasksView status={status} labels={labels} onRetry={() => {}} />,
    tasks_period: (status) => <TasksPeriodView status={status} labels={labels} onRetry={() => {}} />,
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

  it("as recusas são as do servidor", () => {
    expect(TASK_FORBIDDEN_MESSAGES).toContain(TEAM_FORBIDDEN);
    expect(TASK_FORBIDDEN_MESSAGES).toContain(TASK_REPORT_FORBIDDEN);
    expect(taskStatusOf({ status: "error", error: new ConvexError(TASK_REPORT_FORBIDDEN) })).toBe("forbidden");
    expect(taskStatusOf({ status: "error", error: new Error("rede") })).toBe("error");
  });
});

describe("Minhas tarefas", () => {
  it("os números abrem a tela de Tarefas filtrada por mim", () => {
    renderWithRouter(<MyTasksView status="ready" data={mine()} labels={labels} />);
    expect(hrefOf(/2\s*Atrasadas/)).toBe("/app/tarefas?smart=overdue&assignee=m_bruno");
    expect(hrefOf(/2\s*Para hoje/)).toBe("/app/tarefas?smart=today&assignee=m_bruno");
    expect(hrefOf(/6\s*Abertas/)).toBe("/app/tarefas?assignee=m_bruno");
    expect(hrefOf("Ver todas as minhas tarefas")).toBe("/app/tarefas?assignee=m_bruno");
    expect(text()).toContain("Mais 1 tarefa sem prazo.");
  });

  it("mostra atrasadas, de hoje e próximas, e cada tarefa abre o detalhe", () => {
    renderWithRouter(<MyTasksView status="ready" data={mine()} labels={labels} />);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(["Atrasadas", "Ainda hoje", "Próximas"]);
    expect(hrefOf(/Ligar para a Marina/)).toBe("/app/tarefas?task=t1");
    expect(screen.getByText("Urgente")).toBeInTheDocument();
    expect(screen.getByText("Alta")).toBeInTheDocument();
  });

  it("conclui pela linha; sem permissão de escrita não há botão", () => {
    const onComplete = vi.fn();
    const first = renderWithRouter(<MyTasksView status="ready" data={mine()} onComplete={onComplete} labels={labels} />);
    const button = screen.getByRole("button", { name: "Concluir: Enviar a proposta" });
    expect(button.className).toContain("h-11 w-11");
    fireEvent.click(button);
    expect(onComplete).toHaveBeenCalledWith("t2");
    first.unmount();

    renderWithRouter(<MyTasksView status="ready" data={mine()} labels={labels} />);
    expect(screen.queryByRole("button", { name: /Concluir/ })).not.toBeInTheDocument();
  });

  it("a tarefa concluída some na hora; a que está sendo concluída fica desabilitada", () => {
    renderWithRouter(
      <MyTasksView status="ready" data={mine()} hidden={new Set(["t1"])} busy={new Set(["t2"])} onComplete={() => {}} labels={labels} />,
    );
    expect(text()).not.toContain("Ligar para a Marina");
    expect(screen.getByRole("button", { name: "Concluir: Enviar a proposta" })).toBeDisabled();
  });

  it("vazio com frase útil; corte vira 'pelo menos'", () => {
    const empty = renderWithRouter(<MyTasksView status="ready" data={mine({ counts: counts(0), items: [] })} labels={labels} />);
    expect(text()).toContain("Nenhuma tarefa aberta com você.");
    empty.unmount();
    renderWithRouter(<MyTasksView status="ready" data={mine({ truncated: true })} labels={labels} />);
    expect(screen.getByRole("link", { name: /6\+\s*Abertas/ })).toBeInTheDocument();
    expect(text()).toContain("Há mais tarefas do que dá para contar de uma vez");
  });
});

describe("Tarefas da equipe", () => {
  it("sem responsável primeiro, depois todos na ordem do servidor, com a IA e quem saiu marcados", () => {
    renderWithRouter(<TeamTasksView status="ready" data={team()} labels={labels} />);
    const rows = within(screen.getByRole("list", { name: "Tarefas da equipe" })).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent?.replace(/\d.*$/, ""))).toEqual(["Sem responsável", "Ana", "Assistenteagente de IA", "Bruno", "Zecasaiu da equipe"]);
  });

  it("cada número abre a tela de Tarefas com o mesmo filtro; zero não é link", () => {
    renderWithRouter(<TeamTasksView status="ready" data={team()} labels={labels} />);
    expect(hrefOf("Bruno: 6 abertas")).toBe("/app/tarefas?assignee=m_bruno");
    expect(hrefOf("Bruno: 3 atrasadas")).toBe("/app/tarefas?smart=overdue&assignee=m_bruno");
    expect(hrefOf("Bruno: 2 com prazo hoje")).toBe("/app/tarefas?smart=today&assignee=m_bruno");
    expect(hrefOf("Assistente: 4 abertas")).toBe("/app/tarefas?assignee=m_ia");
    expect(hrefOf("Sem responsável: 2 abertas")).toBe("/app/tarefas?smart=unassigned");
    // A tela de Tarefas não filtra "sem responsável e atrasada": sem lista igual, sem link.
    expect(screen.queryByRole("link", { name: "Sem responsável: 1 atrasadas" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Ana:/ })).not.toBeInTheDocument();
    expect(hrefOf("Total da conta: 13 abertas")).toBe("/app/tarefas");
    expect(hrefOf("Total da conta: 5 atrasadas")).toBe("/app/tarefas?smart=overdue");
  });

  it("os alvos têm 44 px", () => {
    renderWithRouter(<TeamTasksView status="ready" data={team()} labels={labels} />);
    expect(screen.getByRole("link", { name: "Bruno: 6 abertas" }).className).toContain("min-h-11");
  });

  it("mediana só quando o servidor a manda, dizendo que a IA fica fora", () => {
    const without = renderWithRouter(<TeamTasksView status="ready" data={team()} labels={labels} />);
    expect(text()).not.toContain("Na mediana");
    without.unmount();
    renderWithRouter(<TeamTasksView status="ready" data={team({ median: { people: 4, open: 2.5, overdue: 1 } })} labels={labels} />);
    expect(text()).toContain("Na mediana, cada pessoa tem 2,5 abertas e 1 atrasadas. Os agentes de IA não entram nessa conta.");
  });

  it("mais de 8 linhas: mostra 8 e abre o resto", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({
      memberId: memberId(`m_${i}`), name: `Pessoa ${String(i).padStart(2, "0")}`, type: "human" as const, removed: false, ...counts(1),
    }));
    renderWithRouter(<TeamTasksView status="ready" data={team({ rows, unassigned: counts(0) })} labels={labels} />);
    const list = screen.getByRole("list", { name: "Tarefas da equipe" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(8);
    fireEvent.click(screen.getByRole("button", { name: "Mostrar todos" }));
    expect(within(list).getAllByRole("listitem")).toHaveLength(12);
  });

  it("corte: o total vira 'pelo menos' e o cartão diz o que ficou de fora; conta sem tarefa aberta = vazio", () => {
    const cut = renderWithRouter(<TeamTasksView status="ready" data={team({ truncated: { due: true, open: false, people: false } })} labels={labels} />);
    expect(screen.getByRole("link", { name: "Total da conta: 5+ atrasadas" })).toBeInTheDocument();
    expect(text()).toContain("Há mais tarefas vencidas do que dá para contar de uma vez");
    cut.unmount();
    renderWithRouter(<TeamTasksView status="ready" data={team({ rows: [], unassigned: counts(0), totals: counts(0) })} labels={labels} />);
    expect(text()).toContain("Nenhuma tarefa aberta na conta.");
  });
});

describe("Tarefas no período", () => {
  it("criadas e concluídas, prazo, tempo mediano e responsável", () => {
    renderWithRouter(<TasksPeriodView status="ready" data={period()} labels={labels} />);
    expect(text()).toContain("Criadas: 6. Concluídas: 6.");
    expect(text()).toContain("Entre as que tinham prazo, 3 de 5 no prazo.");
    expect(text()).toContain("Tempo mediano da criação à conclusão: 5 h.");
    expect(text()).toContain("Pelo responsável: 4 de pessoas, 1 de agentes de IA e 1 sem responsável.");
  });

  it("poucas conclusões: não inventa mediana; quem só vê o próprio é avisado", () => {
    renderWithRouter(<TasksPeriodView status="ready" data={period({ access: "self", medianMs: null, byKind: null })} labels={labels} />);
    expect(text()).toContain("Tempo até concluir: poucos casos para dizer.");
    expect(text()).toContain("Só as tarefas em que você é responsável");
    expect(text()).not.toContain("Pelo responsável");
  });

  it("vazio, filtro da página e corte", () => {
    const zero = period({ days: [], created: 0, completed: 0, onTime: 0, late: 0, noDueDate: 0, medianMs: null });
    const empty = renderWithRouter(<TasksPeriodView status="ready" data={zero} labels={labels} />);
    expect(text()).toContain("Nenhuma tarefa criada ou concluída neste período.");
    empty.unmount();
    const blocked = renderWithRouter(<TasksPeriodView status="ready" blocked labels={labels} />);
    expect(text()).toContain("Este número ainda não está disponível com este filtro.");
    blocked.unmount();
    renderWithRouter(<TasksPeriodView status="ready" data={period({ truncated: { created: true, completed: false } })} labels={labels} />);
    expect(text()).toContain("os primeiros dias estão incompletos");
  });

  it("a planilha leva o que está na tela", () => {
    const sheet = tasksPeriodSheet(period({ access: "self" }));
    expect(sheet.rows[0]).toEqual(["Dia", "Criadas", "Concluídas"]);
    expect(sheet.rows[1]).toEqual(["2026-12-13", 4, 1]);
    expect(sheet.rows).toContainEqual(["Concluídas no prazo", 3]);
    expect(sheet.rows).toContainEqual(["Tempo mediano até concluir", "5 h"]);
    expect(sheet.notes).toEqual(["Só as tarefas em que você é responsável."]);
  });
});
