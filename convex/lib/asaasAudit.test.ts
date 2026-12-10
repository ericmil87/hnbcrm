/**
 * Auditoria local × Asaas (P2.2) e teste com assinatura nunca paga (P2.3): regras puras.
 */
import { describe, expect, test } from "vitest";
import { auditSubscription, unpaidTrialSubscription, type AuditLocal, type AuditRemote, type AuditRemotePayment } from "./asaasAudit";

const DAY = 86_400_000;
const FEB06 = Date.UTC(2027, 1, 6);

/** Org paga por fatura, em dia, espelho completo. */
const okLocal: AuditLocal = {
  status: "active",
  chargeCents: 49700,
  billingCycle: "monthly",
  currentPeriodEnd: FEB06,
  paymentStatus: "ok",
};
const okSub = { status: "ACTIVE", value: 497, cycle: "MONTHLY", billingType: "UNDEFINED", nextDueDate: "2027-03-06" };
const found = (sub: Record<string, unknown>, payments: AuditRemotePayment[] = []): AuditRemote => ({
  kind: "found",
  subscription: { ...okSub, ...sub },
  payments,
});
const codes = (local: AuditLocal, remote: AuditRemote) => auditSubscription(local, remote).map((f) => f.code);

describe("auditSubscription", () => {
  test("tudo batendo: nenhuma divergência", () => {
    expect(auditSubscription(okLocal, found({}, [{ status: "PENDING", dueDate: "2027-02-06", value: 497 }]))).toEqual([]);
    // Sem cobrança aberta: compara com o `nextDueDate` da assinatura.
    expect(auditSubscription(okLocal, found({ nextDueDate: "2027-02-06" }))).toEqual([]);
  });

  test("caso real de PROD (10/12): fatura paga adiantada e próxima PENDING de outro valor e outro dia", () => {
    const remote = found({}, [
      { status: "RECEIVED", dueDate: "2027-01-06", value: 497 },
      { status: "PENDING", dueDate: "2027-01-07", value: 734 },
    ]);
    const findings = auditSubscription(okLocal, remote);
    expect(findings).toContainEqual({ code: "open_charge_value_mismatch", local: 49700, remote: 73400, dueDay: "2027-01-07" });
    expect(findings).toContainEqual({ code: "next_due_mismatch", local: "2027-02-06", remote: "2027-01-07", dueDay: null });
  });

  test("subscription_missing: 404, deleted ou INACTIVE com a org pagando e sem cancelAt; nada mais é comparado", () => {
    expect(codes(okLocal, { kind: "not_found" })).toEqual(["subscription_missing"]);
    expect(auditSubscription(okLocal, found({ deleted: true }))).toEqual([
      { code: "subscription_missing", local: "active", remote: "deleted", dueDay: null },
    ]);
    expect(codes({ ...okLocal, status: "past_due" }, found({ status: "INACTIVE", value: 1 }))).toEqual(["subscription_missing"]);
    // Cancelamento agendado ou org que não paga: sumir é esperado.
    expect(codes({ ...okLocal, cancelAt: FEB06 }, { kind: "not_found" })).toEqual([]);
    expect(codes({ status: "trial" }, { kind: "not_found" })).toEqual([]);
  });

  test("value_mismatch em centavos; troca agendada (PUT já feito) e ajuste em andamento", () => {
    expect(auditSubscription(okLocal, found({ value: 547 }))).toContainEqual({
      code: "value_mismatch",
      local: 49700,
      remote: 54700,
      dueDay: null,
    });
    // 497,00 vindo como 496.99999 (float) não é divergência.
    expect(codes(okLocal, found({ value: 496.999999, nextDueDate: "2027-02-06" }))).toEqual([]);
    const scheduled: AuditLocal = { ...okLocal, scheduledChange: { cycle: "monthly", chargeCents: 29700, effectiveAt: FEB06 } };
    expect(codes(scheduled, found({ value: 297, nextDueDate: "2027-02-06" }))).toEqual([]);
    expect(codes(scheduled, found({ value: 497, nextDueDate: "2027-02-06" }))).toEqual(["value_mismatch"]);
    const adjusting: AuditLocal = { ...okLocal, pendingAdjustment: { chargeCents: 99700 } };
    expect(codes(adjusting, found({ value: 497, nextDueDate: "2027-02-06" }))).toEqual([]);
    expect(codes(adjusting, found({ value: 997, nextDueDate: "2027-02-06" }))).toEqual([]);
  });

  test("open_charge_value_mismatch respeita a troca agendada pelo vencimento", () => {
    const scheduled: AuditLocal = { ...okLocal, scheduledChange: { cycle: "monthly", chargeCents: 29700, effectiveAt: FEB06 } };
    const sub = { value: 297 };
    // Cobrança do próximo ciclo (vence em effectiveAt) já no valor novo: ok; no antigo: divergência.
    expect(codes(scheduled, found(sub, [{ status: "PENDING", dueDate: "2027-02-06", value: 297 }]))).toEqual([]);
    expect(auditSubscription(scheduled, found(sub, [{ status: "PENDING", dueDate: "2027-02-06", value: 497 }]))).toContainEqual({
      code: "open_charge_value_mismatch",
      local: 29700,
      remote: 49700,
      dueDay: "2027-02-06",
    });
    // Cobrança apagada não conta.
    expect(codes(okLocal, found({ nextDueDate: "2027-02-06" }, [{ status: "PENDING", dueDate: "2027-02-06", value: 1, deleted: true }]))).toEqual(
      []
    );
  });

  test("charge_cents_missing e period_end_missing só em org pagante; sem chargeCents não compara valor", () => {
    const local: AuditLocal = { status: "active", billingCycle: "monthly", paymentStatus: "ok" };
    expect(codes(local, found({ value: 1 }, [{ status: "PENDING", dueDate: "2027-02-06", value: 2 }]))).toEqual([
      "charge_cents_missing",
      "period_end_missing",
    ]);
    // Teste que assinou por fatura e não pagou: espelho sem chargeCents é normal.
    expect(codes({ status: "trial", billingCycle: "monthly" }, found({}))).toEqual([]);
  });

  test("cycle_mismatch (troca de ciclo agendada vale) e payment_method_mismatch (ausente = fatura)", () => {
    expect(auditSubscription(okLocal, found({ cycle: "YEARLY", nextDueDate: "2027-02-06" }))).toEqual([
      { code: "cycle_mismatch", local: "MONTHLY", remote: "YEARLY", dueDay: null },
    ]);
    const toYearly: AuditLocal = { ...okLocal, scheduledChange: { cycle: "yearly", chargeCents: 497000, effectiveAt: FEB06 } };
    expect(codes(toYearly, found({ cycle: "YEARLY", value: 4970, nextDueDate: "2027-02-06" }))).toEqual([]);
    expect(auditSubscription(okLocal, found({ billingType: "CREDIT_CARD", nextDueDate: "2027-02-06" }))).toEqual([
      { code: "payment_method_mismatch", local: "invoice", remote: "card", dueDay: null },
    ]);
    expect(codes({ ...okLocal, paymentMethod: "card" }, found({ billingType: "CREDIT_CARD", nextDueDate: "2027-02-06" }))).toEqual([]);
    expect(codes({ ...okLocal, paymentMethod: "card" }, found({ billingType: "BOLETO", nextDueDate: "2027-02-06" }))).toEqual([
      "payment_method_mismatch",
    ]);
  });

  test("next_due_mismatch usa a aberta de vencimento mais cedo (nunca a posição) e o dia UTC do fim do ciclo", () => {
    const remote = found({}, [
      { status: "PENDING", dueDate: "2027-03-06", value: 497 },
      { status: "PENDING", dueDate: "2027-02-06", value: 497 },
    ]);
    expect(codes(okLocal, remote)).toEqual([]);
    // Fim gravado em meia-noite UTC: o fuso de Brasília não recua o dia.
    expect(codes({ ...okLocal, currentPeriodEnd: FEB06 }, remote)).toEqual([]);
    expect(codes({ ...okLocal, currentPeriodEnd: FEB06 + DAY }, remote)).toEqual(["next_due_mismatch"]);
  });

  test("overdue_open: OVERDUE no Asaas com a org active e paymentStatus que não diz atraso", () => {
    const remote = found({}, [
      { status: "OVERDUE", dueDate: "2027-02-06", value: 497 },
      { status: "PENDING", dueDate: "2027-03-06", value: 497 },
    ]);
    expect(auditSubscription(okLocal, remote)).toContainEqual({ code: "overdue_open", local: "ok", remote: 49700, dueDay: "2027-02-06" });
    expect(codes({ ...okLocal, paymentStatus: "overdue" }, remote)).not.toContain("overdue_open");
    expect(codes({ ...okLocal, status: "past_due", paymentStatus: "overdue" }, remote)).not.toContain("overdue_open");
  });
});

describe("unpaidTrialSubscription", () => {
  const now = Date.UTC(2026, 11, 10);
  test("read_only vinda do teste e trial vencido = expired; trial em vigor = valid", () => {
    expect(unpaidTrialSubscription({ status: "read_only", trialEndsAt: now - DAY }, true, now)).toBe("expired");
    expect(unpaidTrialSubscription({ status: "trial", trialEndsAt: now - 1 }, true, now)).toBe("expired");
    expect(unpaidTrialSubscription({ status: "trial", trialEndsAt: now + DAY }, true, now)).toBe("valid");
    // Carência legada do cartão estende o teste (mesma regra do resolve e do cron).
    expect(unpaidTrialSubscription({ status: "trial", trialEndsAt: now - DAY, cardGraceUntil: now + DAY }, true, now)).toBe("valid");
  });

  test("sem assinatura, sem teste, outros status, legacy e quiet: nunca", () => {
    expect(unpaidTrialSubscription({ status: "trial", trialEndsAt: now - DAY }, false, now)).toBeNull();
    expect(unpaidTrialSubscription({ status: "read_only" }, true, now)).toBeNull();
    expect(unpaidTrialSubscription({ status: "active", trialEndsAt: now - DAY }, true, now)).toBeNull();
    expect(unpaidTrialSubscription({ status: "canceled", trialEndsAt: now - DAY }, true, now)).toBeNull();
    expect(unpaidTrialSubscription({ status: "legacy", trialEndsAt: now - DAY }, true, now)).toBeNull();
    expect(unpaidTrialSubscription({ status: "trial", quiet: true, trialEndsAt: now - DAY }, true, now)).toBeNull();
    expect(unpaidTrialSubscription({ status: "read_only", quiet: true, trialEndsAt: now - DAY }, true, now)).toBeNull();
    expect(unpaidTrialSubscription(undefined, true, now)).toBeNull();
  });
});
