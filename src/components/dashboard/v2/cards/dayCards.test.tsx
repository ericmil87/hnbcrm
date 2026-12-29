import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { TodayModel } from "@/lib/agendaToday";
import type { CalendarItem } from "@/lib/upcomingEvents";
import { renderWithRouter } from "@/test/render";
import { resolveLabels } from "../../../../../convex/lib/orgLabels";
import { AgendaTodayPanelView } from "./AgendaTodayPanelCard";
import { RecentActivityView, type ActivityLog } from "./RecentActivityCard";
import { UpcomingEventsView } from "./UpcomingEventsCard";

/** Cartões do dia que vieram do Painel antigo. Nomes inventados. */
const NOW = Date.parse("2026-06-02T14:12:00Z");
const HOUR = 3_600_000;
const labels = resolveLabels({ industry: "clinica" });
const upcoming = { truncated: false, limit: 5, now: NOW, timeZone: "America/Sao_Paulo", labels };

const day: TodayModel = {
  rows: [{ id: "a1", time: "14:00", service: "Avaliação", client: "Tânia Ribas", status: "confirmed", expired: false }],
  hidden: 0,
  upcoming: 1,
  total: 2,
  capped: false,
};
const event = (id: string, patch: Partial<CalendarItem> = {}): CalendarItem => ({
  _id: id,
  title: `Reunião ${id}`,
  startTime: NOW + HOUR,
  endTime: NOW + 2 * HOUR,
  allDay: false,
  status: "scheduled",
  eventType: "meeting",
  ...patch,
});

describe("todo cartão tem carregando, erro e sem permissão", () => {
  type Status = "loading" | "error" | "forbidden";
  const views: Record<string, (status: Status) => React.ReactElement> = {
    agenda_today: (status) => <AgendaTodayPanelView status={status} pending={null} canBook labels={labels} onRetry={() => {}} />,
    agenda_upcoming: (status) => <UpcomingEventsView {...upcoming} status={status} onRetry={() => {}} />,
    recent_activity: (status) => <RecentActivityView status={status} now={NOW} labels={labels} onRetry={() => {}} />,
  };
  it.each(Object.entries(views))("%s", (_, view) => {
    const loading = renderWithRouter(view("loading"));
    expect(screen.getByRole("region")).toHaveAttribute("aria-busy", "true");
    loading.unmount();
    const failed = renderWithRouter(view("error"));
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    failed.unmount();
    renderWithRouter(view("forbidden"));
    expect(screen.getByText("Você não tem permissão para ver este número.")).toBeInTheDocument();
  });
});

describe("agenda de hoje", () => {
  it("horário abre o agendamento, e marcar só com permissão", () => {
    const view = renderWithRouter(<AgendaTodayPanelView status="ready" day={day} pending={{ parts: ["3 para aprovar"], total: 3, more: false }} canBook labels={labels} />);
    expect(screen.getByRole("link", { name: /Tânia Ribas/ })).toHaveAttribute("href", "/app/calendario?appt=a1");
    expect(screen.getByRole("link", { name: /3 para aprovar/ })).toHaveAttribute("href", "/app/calendario?pendencias=1");
    expect(screen.getByRole("link", { name: "Marcar horário" })).toBeInTheDocument();
    view.unmount();
    renderWithRouter(<AgendaTodayPanelView status="ready" day={day} pending={null} canBook={false} labels={labels} />);
    expect(screen.queryByRole("link", { name: "Marcar horário" })).not.toBeInTheDocument();
  });

  it("dia vazio orienta; pendências que falharam não viram Sem pendências", () => {
    renderWithRouter(<AgendaTodayPanelView status="ready" day={{ ...day, rows: [], upcoming: 0, total: 0 }} pending={undefined} canBook labels={labels} />);
    expect(screen.getByText("Nenhum horário marcado para hoje")).toBeInTheDocument();
    expect(screen.queryByText("Sem pendências")).not.toBeInTheDocument();
  });
});

describe("próximos compromissos", () => {
  it("dia, hora no fuso da conta e link; o resto fica na Agenda", () => {
    const events = [event("um", { lead: { title: "Casa do lago" } }), event("dois", { startTime: NOW + 25 * HOUR }), ...["3", "4", "5", "6"].map((id) => event(id))];
    renderWithRouter(<UpcomingEventsView {...upcoming} status="ready" events={events} />);
    const first = screen.getByRole("link", { name: /Reunião um/ });
    expect(first).toHaveAttribute("href", "/app/calendario?date=2026-06-02&event=um");
    expect(first).toHaveTextContent(/Hoje.*12:12/);
    expect(first).toHaveTextContent("Casa do lago");
    expect(screen.getByRole("link", { name: /Reunião dois/ })).toHaveTextContent("03/06");
    expect(screen.queryByText("Reunião 6")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Abrir a agenda" })).toHaveAttribute("href", "/app/calendario");
  });

  it("vazio tem frase; com a leitura cortada, não afirma que está vazio", () => {
    const empty = renderWithRouter(<UpcomingEventsView {...upcoming} status="ready" events={[]} />);
    expect(screen.getByText(/Nenhum compromisso nos próximos 7 dias/)).toBeInTheDocument();
    empty.unmount();
    renderWithRouter(<UpcomingEventsView {...upcoming} truncated status="ready" events={[]} />);
    expect(screen.queryByText(/Nenhum compromisso/)).not.toBeInTheDocument();
    expect(screen.getByText("A agenda é longa e só parte dela cabe aqui.")).toBeInTheDocument();
  });
});

describe("atividade recente", () => {
  const log: ActivityLog = { _id: "l1", action: "move", entityType: "lead", description: "Moveu o lead 'Casa do lago'", actorName: "Renata Falcão", createdAt: NOW - 5 * 60_000 };
  it("o quê, quem e quando, com link para a auditoria", () => {
    renderWithRouter(<RecentActivityView status="ready" logs={[log]} now={NOW} labels={labels} />);
    expect(screen.getByText("Moveu o lead 'Casa do lago'")).toBeInTheDocument();
    expect(screen.getByText(/Renata Falcão · /)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ver lista" })).toHaveAttribute("href", "/app/auditoria");
  });

  it("vazio explica o que vai aparecer", () => {
    renderWithRouter(<RecentActivityView status="ready" logs={[]} now={NOW} labels={labels} />);
    expect(screen.getByText("O que a equipe e a IA mudarem na conta aparece aqui.")).toBeInTheDocument();
  });
});
