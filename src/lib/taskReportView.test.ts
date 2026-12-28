import { describe, expect, it } from "vitest";
import { completionSpan, taskPath, tasksListPath } from "./taskReportView";

describe("tasksListPath", () => {
  it("usa os parâmetros que a tela de Tarefas lê", () => {
    expect(tasksListPath()).toBe("/app/tarefas");
    expect(tasksListPath({ smart: "overdue" })).toBe("/app/tarefas?smart=overdue");
    expect(tasksListPath({ assigneeId: "m1" })).toBe("/app/tarefas?assignee=m1");
    expect(tasksListPath({ smart: "today", assigneeId: "m1" })).toBe("/app/tarefas?smart=today&assignee=m1");
    expect(tasksListPath({ smart: "unassigned" })).toBe("/app/tarefas?smart=unassigned");
  });
  it("abre uma tarefa pelo mesmo parâmetro do sino", () => {
    expect(taskPath("t1")).toBe("/app/tarefas?task=t1");
  });
});

describe("completionSpan", () => {
  it("minutos, horas e, de 2 dias em diante, dias", () => {
    expect(completionSpan(20_000)).toEqual({ unit: "minutes", value: 1 });
    expect(completionSpan(45 * 60_000)).toEqual({ unit: "minutes", value: 45 });
    expect(completionSpan(3 * 3_600_000)).toEqual({ unit: "hours", value: 3 });
    expect(completionSpan(47 * 3_600_000)).toEqual({ unit: "hours", value: 47 });
    expect(completionSpan(48 * 3_600_000)).toEqual({ unit: "days", value: 2 });
    expect(completionSpan(9 * 86_400_000)).toEqual({ unit: "days", value: 9 });
  });
});
