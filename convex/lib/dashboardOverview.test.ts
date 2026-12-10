import { describe, expect, it } from "vitest";
import { countTaskWindow, sanitizeDayBounds, sortMyTasks, summarizeBoardStages } from "./dashboardOverview";

describe("summarizeBoardStages", () => {
  it("ativos e valor ignoram etapas de ganho e de perda; cada etapa mantém a contagem", () => {
    const stages = [
      { _id: "won", name: "Ganho", color: "#0f0", order: 3, isClosedWon: true, isClosedLost: false },
      { _id: "a", name: "Novo", color: "#00f", order: 1, isClosedWon: false, isClosedLost: false },
      { _id: "lost", name: "Perdido", color: "#f00", order: 4, isClosedWon: false, isClosedLost: true },
      { _id: "b", name: "Proposta", color: "#ff0", order: 2, isClosedWon: false, isClosedLost: false },
    ];
    const leads = [
      { stageId: "a", value: 10 },
      { stageId: "a", value: 5 },
      { stageId: "b", value: 100 },
      { stageId: "won", value: 1000 },
      { stageId: "lost", value: 7 },
    ];
    const s = summarizeBoardStages(stages, leads);
    expect(s.openLeads).toBe(3);
    expect(s.openValue).toBe(115);
    expect(s.stages.map((x) => [x.stageId, x.leadCount, x.totalValue])).toEqual([
      ["a", 2, 15],
      ["b", 1, 100],
      ["won", 1, 1000],
      ["lost", 1, 7],
    ]);
  });
});

describe("countTaskWindow", () => {
  it("atrasada = prazo antes de agora; de hoje = prazo dentro do dia (vencida hoje conta nas duas)", () => {
    const dayStart = 1000;
    const dayEnd = 2000;
    const now = 1500;
    const r = countTaskWindow(
      [{ dueDate: 500 }, { dueDate: 1200 }, { dueDate: 1800 }, { dueDate: undefined }, { dueDate: 2500 }],
      now,
      dayStart,
      dayEnd
    );
    expect(r).toEqual({ overdue: 2, dueToday: 2 });
  });
});

describe("sortMyTasks", () => {
  const t = (id: string, dueDate: number | undefined, priority: string) => ({ id, dueDate, priority, _creationTime: 0 });
  const tasks = [
    t("futura-urgente", 5000, "urgent"),
    t("sem-prazo-alta", undefined, "high"),
    t("hoje-baixa", 1800, "low"),
    t("atrasada-baixa", 100, "low"),
    t("atrasada-urgente", 900, "urgent"),
  ];

  it("com relógio: atrasadas, depois as de hoje, depois prioridade", () => {
    const out = sortMyTasks(tasks, { now: 1500, dayStart: 1000, dayEnd: 2000 }).map((x) => x.id);
    expect(out).toEqual(["atrasada-urgente", "atrasada-baixa", "hoje-baixa", "futura-urgente", "sem-prazo-alta"]);
  });

  it("sem relógio (PWA antigo): prazo crescente, sem prazo por último", () => {
    const out = sortMyTasks(tasks, null).map((x) => x.id);
    expect(out).toEqual(["atrasada-baixa", "atrasada-urgente", "hoje-baixa", "futura-urgente", "sem-prazo-alta"]);
  });
});

describe("sanitizeDayBounds", () => {
  it("aceita o dia do cliente e cai no dia UTC quando inválido", () => {
    expect(sanitizeDayBounds(5, 0, 86_399_999)).toEqual({ dayStart: 0, dayEnd: 86_399_999 });
    const now = Date.UTC(2026, 11, 10, 15);
    expect(sanitizeDayBounds(now, 10, 5)).toEqual({
      dayStart: Date.UTC(2026, 11, 10),
      dayEnd: Date.UTC(2026, 11, 11) - 1,
    });
  });
});
