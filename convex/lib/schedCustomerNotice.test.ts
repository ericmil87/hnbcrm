import { describe, expect, it } from "vitest";
import {
  buildCustomerNoticeText,
  classifyAiAct,
  classifyStaffAct,
  CUSTOMER_NOTICE_REASON_LABEL,
  CUSTOMER_NOTICE_SKIP_REASONS,
  customerNoticeDedupeKey,
  knownBeforeAct,
  noticeStatusOf,
  reconcileCustomerNotice,
  resolveCustomerNotices,
} from "./schedCustomerNotice";

const TZ = "America/Sao_Paulo";
// qua, 10/06/2026 12:00 (São Paulo = UTC-3)
const NOW = Date.UTC(2026, 5, 10, 15, 0);
// qui, 11/06/2026 10:00 e sex, 12/06/2026 14:30 locais
const THU_10 = Date.UTC(2026, 5, 11, 13, 0);
const FRI_1430 = Date.UTC(2026, 5, 12, 17, 30);
const base = { serviceName: "Corte", now: NOW, tz: TZ };

describe("textos do aviso ao cliente (montados pelo servidor)", () => {
  it("remarcado: de → para, dia da semana, data e hora no fuso da org", () => {
    expect(buildCustomerNoticeText({ ...base, event: "rescheduled", startTime: FRI_1430, previousStartTime: THU_10 })).toBe(
      "Olá! Seu horário de Corte foi remarcado: de quinta-feira, 11/06, às 10:00 para sexta-feira, 12/06, às 14:30. Se esse horário não for bom, é só responder por aqui."
    );
  });
  it("remarcar um pedido pendente = confirmado em outro horário", () => {
    expect(buildCustomerNoticeText({ ...base, event: "rescheduled", startTime: FRI_1430, previousStartTime: THU_10, fromPending: true })).toBe(
      "Olá! Seu pedido de Corte para quinta-feira, 11/06, às 10:00 foi confirmado em outro horário: sexta-feira, 12/06, às 14:30. Se esse horário não for bom, é só responder por aqui."
    );
  });
  it("cancelado", () => {
    expect(buildCustomerNoticeText({ ...base, event: "cancelled", startTime: THU_10 })).toBe(
      "Olá! Seu horário de Corte de quinta-feira, 11/06, às 10:00 foi cancelado. Se quiser marcar outro horário, é só responder por aqui."
    );
  });
  it("aprovado", () => {
    expect(buildCustomerNoticeText({ ...base, event: "approved", startTime: THU_10 })).toBe("Olá! Seu pedido de Corte foi aprovado: está marcado para quinta-feira, 11/06, às 10:00.");
  });
  it("proposta de remarcação aprovada", () => {
    expect(buildCustomerNoticeText({ ...base, event: "approved", proposal: true, startTime: FRI_1430, previousStartTime: THU_10 })).toBe(
      "Olá! A remarcação foi aprovada: seu horário de Corte passou de quinta-feira, 11/06, às 10:00 para sexta-feira, 12/06, às 14:30."
    );
  });
  it("recusado", () => {
    expect(buildCustomerNoticeText({ ...base, event: "declined", startTime: THU_10 })).toBe(
      "Olá! Não foi possível confirmar seu pedido de Corte para quinta-feira, 11/06, às 10:00. Se quiser, responda por aqui que vemos outro horário."
    );
  });
  it("proposta de remarcação recusada: o antigo continua valendo (marcado, pendente ou nenhum)", () => {
    const p = { ...base, event: "declined" as const, proposal: true, startTime: FRI_1430, previousStartTime: THU_10 };
    expect(buildCustomerNoticeText({ ...p, previousState: "scheduled" })).toBe(
      "Olá! Não foi possível remarcar seu horário de Corte para sexta-feira, 12/06, às 14:30. O horário de quinta-feira, 11/06, às 10:00 continua marcado."
    );
    expect(buildCustomerNoticeText({ ...p, previousState: "pending" })).toBe(
      "Olá! Não foi possível remarcar seu pedido de Corte para sexta-feira, 12/06, às 14:30. O pedido de quinta-feira, 11/06, às 10:00 continua aguardando a confirmação da equipe."
    );
    expect(buildCustomerNoticeText({ ...p, previousState: "gone" })).toBe(
      "Olá! Não foi possível remarcar seu horário de Corte para sexta-feira, 12/06, às 14:30. Se quiser, responda por aqui que vemos outro horário."
    );
  });
  it("grupo: UMA mensagem cobrindo as pessoas", () => {
    expect(buildCustomerNoticeText({ ...base, event: "approved", startTime: THU_10, partySize: 3 })).toBe(
      "Olá! O pedido de Corte para 3 pessoas foi aprovado: está marcado para quinta-feira, 11/06, às 10:00."
    );
    expect(buildCustomerNoticeText({ ...base, event: "cancelled", startTime: THU_10, partySize: 2 })).toContain("O horário de Corte para 2 pessoas de quinta-feira");
  });
  it("outro ano mostra o ano; nome do serviço sai limpo (sem marcação nem quebra)", () => {
    const nextYear = Date.UTC(2027, 0, 5, 13, 0);
    expect(buildCustomerNoticeText({ ...base, event: "approved", startTime: nextYear })).toContain("terça-feira, 05/01/2027, às 10:00");
    expect(buildCustomerNoticeText({ ...base, serviceName: "*Corte*\n_vip_", event: "approved", startTime: THU_10 })).toContain("pedido de Corte vip foi");
  });
  it("nunca leva motivo, sala, profissional nem preço (não recebe esses dados)", () => {
    const txt = buildCustomerNoticeText({ ...base, event: "cancelled", startTime: THU_10 });
    expect(txt).not.toMatch(/R\$|sala|motivo|profissional/i);
  });
});

describe("classificação do ato (só a equipe avisa)", () => {
  const appt = (status: string, extra: Record<string, string> = {}) => ({ status, ...extra });
  it("aprovar pendente = approved; proposta = proposal", () => {
    expect(classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("scheduled"), beforeStatus: "pending_approval", metadata: { statusChange: true } })?.event).toBe("approved");
    const p = classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("scheduled", { rescheduleOfId: "old" }), beforeStatus: "pending_approval", metadata: { statusChange: true } });
    expect(p).toMatchObject({ event: "approved", proposal: true, previousAppointmentId: "old" });
  });
  it("cancelar pela equipe: pendente = declined, marcado = cancelled; 'o cliente cancelou' não avisa", () => {
    expect(classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("cancelled", { cancelledFromStatus: "pending_approval" }), metadata: { statusChange: true, byClass: "staff" } })?.event).toBe("declined");
    expect(classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("cancelled", { cancelledFromStatus: "scheduled" }), metadata: { statusChange: true, byClass: "staff" } })?.event).toBe("cancelled");
    expect(classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("cancelled"), metadata: { statusChange: true, byClass: "client" } })).toBeNull();
  });
  it("remarcar = auditoria do NOVO com rescheduledFromId", () => {
    expect(
      classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("scheduled"), beforeStatus: "scheduled", beforeStart: 1, metadata: { statusChange: false, rescheduledFromId: "old" } })
    ).toMatchObject({ event: "rescheduled", previousAppointmentId: "old", previousStartTime: 1, fromPending: false });
  });
  it("IA, sistema (job, contato excluído) e desfazer nunca avisam; marcar novo, presença e trocar sala também não", () => {
    const cancel = { action: "update" as const, appointment: appt("cancelled"), metadata: { statusChange: true, byClass: "system", systemReason: "contact_deleted" } };
    expect(classifyStaffAct({ actorClass: "system", ...cancel })).toBeNull();
    expect(classifyStaffAct({ actorClass: "ai", action: "update", appointment: appt("scheduled"), beforeStatus: "pending_approval", metadata: { statusChange: true } })).toBeNull();
    expect(classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("cancelled"), metadata: { statusChange: true, undo: true, byClass: "staff" } })).toBeNull();
    expect(classifyStaffAct({ actorClass: "staff", action: "create", appointment: appt("scheduled"), metadata: { statusChange: false } })).toBeNull();
    expect(classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("confirmed"), beforeStatus: "scheduled", metadata: { statusChange: true } })).toBeNull();
    expect(classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("scheduled"), metadata: { statusChange: false, changeResource: true } })).toBeNull();
    expect(classifyStaffAct({ actorClass: "staff", action: "update", appointment: appt("rescheduled"), beforeStatus: "scheduled", metadata: { statusChange: true, rescheduledToId: "n" } })).toBeNull();
  });
});

describe("interruptor e idempotência", () => {
  it("sem aceite NADA liga, mesmo com eventos marcados; eventos ausentes = pré-marcados", () => {
    expect(resolveCustomerNotices(undefined)).toEqual({ enabled: false, ack: undefined, events: { rescheduled: true, cancelled: true, approved: true, declined: true, expired: false, deposit_reminder: true } });
    // `expired` é o caso OPCIONAL: ausente = desligado, mesmo com o aviso ligado.
    expect(resolveCustomerNotices({ ack: { by: "m", at: 1 } }).events.expired).toBe(false);
    expect(resolveCustomerNotices({ ack: { by: "m", at: 1 }, expired: true }).events.expired).toBe(true);
    expect(resolveCustomerNotices({ enabled: true }).enabled).toBe(false);
    expect(resolveCustomerNotices({ ack: { by: "m", at: 1 } }).enabled).toBe(true);
    expect(resolveCustomerNotices({ ack: { by: "m", at: 1 }, enabled: false }).enabled).toBe(false);
    expect(resolveCustomerNotices({ ack: { by: "m", at: 1 }, cancelled: false }).events.cancelled).toBe(false);
  });
  it("chave: grupo = uma por ato; agendamento isolado por id", () => {
    expect(customerNoticeDedupeKey({ appointmentId: "a1", partyKey: "party:x", event: "approved", actAt: 5 })).toBe(customerNoticeDedupeKey({ appointmentId: "a2", partyKey: "party:x", event: "approved", actAt: 5 }));
    expect(customerNoticeDedupeKey({ appointmentId: "a1", event: "approved", actAt: 5 })).not.toBe(customerNoticeDedupeKey({ appointmentId: "a2", event: "approved", actAt: 5 }));
  });
  it("todo motivo tem rótulo PT-BR", () => {
    for (const r of CUSTOMER_NOTICE_SKIP_REASONS) expect(CUSTOMER_NOTICE_REASON_LABEL[r].length).toBeGreaterThan(5);
  });
});

describe("dois atos antes do envio (reconcileCustomerNotice: o que o cliente conhece x o estado atual)", () => {
  const booked = (startTime: number) => ({ status: "booked" as const, startTime });
  const pending = (startTime: number) => ({ status: "pending" as const, startTime });
  const cancelled = (startTime: number) => ({ status: "cancelled" as const, startTime });
  it("T0→T1→T2: herda T0; T0→T1→T0: nada; remarcar e cancelar: cita T0", () => {
    expect(reconcileCustomerNotice(booked(0), booked(2))).toEqual({ event: "rescheduled", startTime: 2, previousStartTime: 0, fromPending: false });
    expect(reconcileCustomerNotice(booked(0), booked(0))).toBeNull();
    expect(reconcileCustomerNotice(booked(0), cancelled(1))).toEqual({ event: "cancelled", startTime: 0, fromPending: false });
  });
  it("aprovar e logo cancelar = recusa; aprovar e logo remarcar = confirmado em outro horário; aprovar = aprovado", () => {
    expect(reconcileCustomerNotice(pending(5), cancelled(5))).toMatchObject({ event: "declined", startTime: 5 });
    expect(reconcileCustomerNotice(pending(5), booked(7))).toEqual({ event: "rescheduled", startTime: 7, previousStartTime: 5, fromPending: true });
    expect(reconcileCustomerNotice(pending(5), booked(5))).toEqual({ event: "approved", startTime: 5, fromPending: false });
    expect(reconcileCustomerNotice(pending(5), pending(5))).toBeNull();
  });
  it("cancelado conhecido: continua cancelado = nada; reativado no MESMO horário (só por desfazer depois do aviso) = nada; noutro horário = remarcação", () => {
    expect(reconcileCustomerNotice(cancelled(5), cancelled(5))).toBeNull();
    expect(reconcileCustomerNotice(cancelled(5), booked(5))).toBeNull();
    expect(reconcileCustomerNotice(cancelled(5), booked(9))).toMatchObject({ event: "rescheduled", previousStartTime: 5, startTime: 9 });
  });
  it("estado anterior ao ato (sem aviso anterior para herdar) e status do agendamento", () => {
    expect(knownBeforeAct({ event: "rescheduled", proposal: false, fromPending: true, previousStartTime: 3 }, 9)).toEqual(pending(3));
    expect(knownBeforeAct({ event: "cancelled", proposal: false, fromPending: false }, 9)).toEqual(booked(9));
    expect(knownBeforeAct({ event: "approved", proposal: false, fromPending: false }, 9)).toEqual(pending(9));
    expect([noticeStatusOf("confirmed"), noticeStatusOf("pending_approval"), noticeStatusOf("rescheduled"), noticeStatusOf("completed")]).toEqual(["booked", "pending", null, null]);
  });
});

describe("classifyAiAct (ato da IA que entra na fila se a resposta dela não sair)", () => {
  it("remarcação direta e cancelamento do marcado entram; desistência, pedido de troca e desfazer não", () => {
    expect(classifyAiAct({ action: "update", appointment: { status: "scheduled" }, beforeStatus: "scheduled", beforeStart: 5, metadata: { rescheduledFromId: "x" } })).toMatchObject({ event: "rescheduled", previousStartTime: 5 });
    expect(classifyAiAct({ action: "update", appointment: { status: "cancelled", cancelledFromStatus: "confirmed" }, metadata: { statusChange: true, byClass: "client" } })).toMatchObject({ event: "cancelled", proposal: false });
    // Proposta aprovada e cancelada pela IA: é o horário marcado do cliente.
    expect(classifyAiAct({ action: "update", appointment: { status: "cancelled", cancelledFromStatus: "scheduled", rescheduleOfId: "o" }, metadata: { statusChange: true, byClass: "client" } })).toMatchObject({ event: "cancelled" });
    expect(classifyAiAct({ action: "update", appointment: { status: "cancelled", cancelledFromStatus: "pending_approval" }, metadata: { statusChange: true, byClass: "client" } })).toBeNull();
    expect(classifyAiAct({ action: "create", appointment: { status: "pending_approval", rescheduleOfId: "o" }, metadata: { statusChange: false } })).toBeNull();
    expect(classifyAiAct({ action: "update", appointment: { status: "cancelled", cancelledFromStatus: "scheduled" }, metadata: { statusChange: true, undo: true } })).toBeNull();
    expect(classifyAiAct({ action: "update", appointment: { status: "rescheduled" }, beforeStatus: "scheduled", metadata: { statusChange: true, rescheduledToId: "n" } })).toBeNull();
  });
});
