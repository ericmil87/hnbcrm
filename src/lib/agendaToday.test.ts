import { describe, expect, it } from "vitest";
import { showAgendaTodayCard, todayModel, todayPendingModel, TODAY_CARD_LIMIT, type TodayAppointment } from "./agendaToday";

const TZ = "America/Sao_Paulo";
const at = (h: number, m = 0) => Date.UTC(2026, 11, 7, h + 3, m); // 07/12/2026 em Brasília (UTC-3)
const appt = (id: string, h: number, over: Partial<TodayAppointment> = {}): TodayAppointment => ({
  _id: id, startTime: at(h), endTime: at(h, 50), serviceName: "Consulta", status: "scheduled", contactName: "Maria", ...over,
});

const LEVELS = ["view_own", "view_all", "edit", "manage"];
const canAt = (level: string) => (_c: "agenda", l: string) => LEVELS.indexOf(l) <= LEVELS.indexOf(level);

describe("showAgendaTodayCard", () => {
  it("só com o módulo ligado e agenda >= view_own", () => {
    expect(showAgendaTodayCard({ scheduling: true }, canAt("view_own"))).toBe(true);
    expect(showAgendaTodayCard({ scheduling: false }, canAt("manage"))).toBe(false);
    expect(showAgendaTodayCard({ scheduling: true }, () => false)).toBe(false);
  });
});

describe("todayModel: grupo", () => {
  it("mesmo horário: mantém a ordem do servidor (titular primeiro), sem reordenar por id", () => {
    const m = todayModel([appt("z-titular", 9), appt("a-acomp", 9, { contactName: undefined, guestName: "Acompanhante 2" })], at(8), TZ);
    expect(m.rows.map((r) => r.id)).toEqual(["z-titular", "a-acomp"]);
  });
});

describe("todayModel", () => {
  it("ordena por início e mostra só o que ainda não terminou", () => {
    const m = todayModel([appt("c", 15), appt("a", 9), appt("b", 11)], at(10), TZ);
    expect(m.rows.map((r) => r.id)).toEqual(["b", "c"]);
    expect(m).toMatchObject({ total: 3, upcoming: 2, hidden: 0 });
    expect(m.rows[0]).toMatchObject({ time: "11:00", service: "Consulta", client: "Maria" });
  });
  it("em andamento ainda aparece", () => {
    expect(todayModel([appt("a", 9)], at(9, 30), TZ).rows.map((r) => r.id)).toEqual(["a"]);
  });
  it("respeita o limite e conta o que ficou de fora", () => {
    const many = Array.from({ length: 8 }, (_, i) => appt(`x${i}`, 8 + i));
    const m = todayModel(many, at(0), TZ);
    expect(m.rows).toHaveLength(TODAY_CARD_LIMIT);
    expect(m).toMatchObject({ upcoming: 8, hidden: 3 });
  });
  it("sem cliente (o servidor não entregou) a linha fica sem nome", () => {
    const m = todayModel([appt("a", 9, { contactName: undefined, guestName: "  " })], at(8), TZ);
    expect(m.rows[0].client).toBeNull();
    expect(todayModel([appt("a", 9, { contactName: undefined, guestName: "João" })], at(8), TZ).rows[0].client).toBe("João");
  });
  it("proposta que já passou do início vira vencida", () => {
    const m = todayModel([appt("a", 9, { status: "pending_approval", endTime: at(11) })], at(10), TZ);
    expect(m.rows[0].expired).toBe(true);
    expect(todayModel([appt("a", 12, { status: "pending_approval" })], at(10), TZ).rows[0].expired).toBe(false);
  });
  it("cancelado, remarcado e faltou não aparecem nem contam; atendido conta no dia mas não é próximo; chegou fica", () => {
    const m = todayModel(
      [
        appt("a", 9, { status: "cancelled" }),
        appt("b", 10, { status: "rescheduled" }),
        appt("c", 11, { status: "no_show" }),
        appt("d", 12, { status: "completed" }),
        appt("e", 13, { status: "checked_in" }),
      ],
      at(8),
      TZ
    );
    expect(m.rows.map((r) => r.id)).toEqual(["e"]);
    expect(m).toMatchObject({ total: 2, upcoming: 1, hidden: 0 });
    expect(todayModel([appt("a", 9, { status: "cancelled" })], at(8), TZ)).toMatchObject({ total: 0, upcoming: 0 });
  });
  it("dia sem nada e dia que já acabou são casos diferentes", () => {
    expect(todayModel([], at(10), TZ)).toMatchObject({ total: 0, upcoming: 0 });
    expect(todayModel([appt("a", 8)], at(20), TZ)).toMatchObject({ total: 1, upcoming: 0, rows: [] });
  });
});

describe("todayModel: leitura cortada", () => {
  it("carrega `capped` para a tela nunca tratar lista cortada como vazia", () => {
    expect(todayModel([], at(10), TZ, undefined, true)).toMatchObject({ total: 0, capped: true });
    expect(todayModel([], at(10), TZ)).toMatchObject({ capped: false });
  });
});

describe("todayPendingModel", () => {
  const free = { approvals: false, conflicts: false, noOutcome: false };
  it("só as seções com algo", () => {
    const m = todayPendingModel({ approvals: 3, conflicts: 0, noOutcome: 1 }, free);
    expect(m.parts).toEqual(["3 para aprovar", "1 sem desfecho"]);
    expect(m).toMatchObject({ total: 4, more: false });
  });
  it("zero em tudo", () => {
    expect(todayPendingModel({ approvals: 0, conflicts: 0, noOutcome: 0 }, free)).toMatchObject({ parts: [], total: 0 });
  });
  it("teto cortado vira 'N+'", () => {
    const m = todayPendingModel({ approvals: 0, conflicts: 50, noOutcome: 0 }, { ...free, conflicts: true });
    expect(m.parts).toEqual(["50+ sem lugar"]);
    expect(m.more).toBe(true);
  });
});
