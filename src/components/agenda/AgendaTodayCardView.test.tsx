import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithRouter } from "@/test/render";
import { todayModel, todayPendingModel, type TodayAppointment } from "@/lib/agendaToday";
import { AgendaTodayCardView, type AgendaTodayCardViewProps } from "./AgendaTodayCardView";

const TZ = "America/Sao_Paulo";
const at = (h: number, m = 0) => Date.UTC(2026, 11, 7, h + 3, m);
const appt = (id: string, h: number, over: Partial<TodayAppointment> = {}): TodayAppointment => ({
  _id: id, startTime: at(h), endTime: at(h, 50), serviceName: "Consulta", status: "scheduled", contactName: "Maria", ...over,
});
const free = { approvals: false, conflicts: false, noOutcome: false };

function setup(over: Partial<AgendaTodayCardViewProps> = {}) {
  const props: AgendaTodayCardViewProps = {
    day: todayModel([appt("a", 9), appt("b", 11, { contactName: "João", serviceName: "Retorno", status: "confirmed" })], at(8), TZ),
    pending: todayPendingModel({ approvals: 2, conflicts: 1, noOutcome: 0 }, free),
    canBook: true,
    ...over,
  };
  return renderWithRouter(<AgendaTodayCardView {...props} />);
}

describe("AgendaTodayCardView", () => {
  it("cheio: hora, cliente, serviço e status de cada horário, e o link de cada um", () => {
    setup();
    expect(screen.getByRole("region", { name: "Agenda de hoje" })).toBeInTheDocument();
    expect(screen.getByText("09:00")).toBeInTheDocument();
    expect(screen.getByText("Maria")).toBeInTheDocument();
    expect(screen.getByText("Retorno")).toBeInTheDocument();
    expect(screen.getByText("Marcado")).toBeInTheDocument();
    expect(screen.getByText("Confirmado")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Maria/ })).toHaveAttribute("href", "/app/calendario?appt=a");
  });

  it("sem nome do cliente (o servidor não entregou): a linha mostra o serviço", () => {
    setup({ day: todayModel([appt("a", 9, { contactName: undefined })], at(8), TZ) });
    expect(screen.getAllByText("Consulta")).toHaveLength(1);
  });

  it("pendências: contagem por seção com link para a fila", () => {
    setup();
    const link = screen.getByRole("link", { name: /Pendências da agenda: 2 para aprovar · 1 sem lugar Ver pendências/ });
    expect(link).toHaveAttribute("href", "/app/calendario?pendencias=1");
    expect(link).toHaveTextContent("2 para aprovar · 1 sem lugar");
  });

  it("sem pendências diz isso e não oferece link", () => {
    setup({ pending: todayPendingModel({ approvals: 0, conflicts: 0, noOutcome: 0 }, free) });
    expect(screen.getByText("Sem pendências")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Pendências da agenda/ })).toBeNull();
  });

  it("atalho 'Marcar horário' só para quem pode marcar", () => {
    setup();
    expect(screen.getByRole("link", { name: "Marcar horário" })).toHaveAttribute("href", "/app/calendario?nova=1");
  });
  it("sem agenda:edit não há 'Marcar horário'", () => {
    setup({ canBook: false });
    expect(screen.queryByRole("link", { name: "Marcar horário" })).toBeNull();
  });

  it("vazio", () => {
    setup({ day: todayModel([], at(8), TZ) });
    expect(screen.getByText("Nenhum horário marcado para hoje")).toBeInTheDocument();
  });

  it("dia que já acabou não diz que está vazio", () => {
    setup({ day: todayModel([appt("a", 8)], at(20), TZ) });
    expect(screen.getByText("Nada mais por hoje")).toBeInTheDocument();
    expect(screen.queryByText("Nenhum horário marcado para hoje")).toBeNull();
  });

  it("carregando: esqueleto e nenhuma conclusão falsa", () => {
    setup({ day: null, pending: null });
    expect(screen.getByRole("status", { name: "Carregando a agenda de hoje…" })).toBeInTheDocument();
    expect(screen.queryByText("Nenhum horário marcado para hoje")).toBeNull();
    expect(screen.queryByText("Sem pendências")).toBeNull();
  });

  it("limite de linhas com 'Ver todos'", () => {
    const many = Array.from({ length: 8 }, (_, i) => appt(`x${i}`, 8 + i, { contactName: `Cliente ${i}` }));
    setup({ day: todayModel(many, at(0), TZ) });
    expect(screen.getAllByText(/^Cliente \d$/)).toHaveLength(5);
    expect(screen.getByRole("link", { name: "Ver todos (8)" })).toHaveAttribute("href", "/app/calendario?visao=dia");
  });

  it("leitura cortada nunca vira vazio nem 'Nada mais por hoje': avisa e leva à agenda", () => {
    setup({ day: todayModel([], at(8), TZ, undefined, true) });
    expect(screen.getByText("Há mais horários hoje")).toBeInTheDocument();
    expect(screen.queryByText("Nenhum horário marcado para hoje")).toBeNull();
    expect(screen.getByRole("link", { name: "Abrir a agenda" })).toHaveAttribute("href", "/app/calendario");
  });
  it("cortada, com horários que já passaram, também não diz 'Nada mais por hoje'", () => {
    setup({ day: todayModel([appt("a", 8, { status: "completed" })], at(20), TZ, undefined, true) });
    expect(screen.getByText("Há mais horários hoje")).toBeInTheDocument();
    expect(screen.queryByText("Nada mais por hoje")).toBeNull();
  });
  it("cortada, com linhas: mostra as linhas e o aviso", () => {
    setup({ day: todayModel([appt("a", 9)], at(8), TZ, undefined, true) });
    expect(screen.getByText("Maria")).toBeInTheDocument();
    expect(screen.getByText("Há mais horários hoje")).toBeInTheDocument();
  });

  it("proposta vencida aparece como Vencida", () => {
    setup({ day: todayModel([appt("a", 9, { status: "pending_approval", endTime: at(12) })], at(10), TZ) });
    expect(screen.getByText("Vencida")).toBeInTheDocument();
  });
});
