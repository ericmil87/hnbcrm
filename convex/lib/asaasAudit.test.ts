/**
 * Auditoria local × Asaas (P2.2) e teste com assinatura nunca paga (P2.3): regras puras.
 */
import { describe, expect, test } from "vitest";
import {
  auditSubscription,
  localOnlyFindings,
  repricedChargeCents,
  RESYNC_MAX_CHARGE_CENTS,
  resyncLocalRefusal,
  resyncMirrorPlan,
  resyncTargetValid,
  unpaidTrialSubscription,
  type AuditLocal, type AuditRemote, type AuditRemotePayment } from "./asaasAudit";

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
    const adjusting: AuditLocal = { ...okLocal, pendingAdjustment: { chargeCents: 99700, cycle: "monthly" } };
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

  test("open_charge_value_mismatch também para cobrança OVERDUE", () => {
    const local: AuditLocal = { ...okLocal, status: "past_due", paymentStatus: "overdue" };
    expect(auditSubscription(local, found({}, [{ status: "OVERDUE", dueDate: "2027-02-06", value: 734 }]))).toEqual([
      { code: "open_charge_value_mismatch", local: 49700, remote: 73400, dueDay: "2027-02-06" },
    ]);
  });

  test("repreço do fim da trava em vigor: aceita o valor de tabela na assinatura e nas abertas", () => {
    const repriced: AuditLocal = { ...okLocal, repricedChargeCents: 59700 };
    const remote = found({ value: 597 }, [{ status: "PENDING", dueDate: "2027-02-06", value: 597 }]);
    expect(codes(repriced, remote)).toEqual([]);
    // Cobrança já emitida no valor antigo (PUT com updatePendingPayments:false) também passa.
    expect(codes(repriced, found({ value: 597 }, [{ status: "PENDING", dueDate: "2027-02-06", value: 497 }]))).toEqual([]);
    // Sem o repreço em vigor, o mesmo Asaas é divergência.
    expect(codes(okLocal, remote)).toEqual(["value_mismatch", "open_charge_value_mismatch"]);
    // Terceiro valor continua divergente.
    expect(codes(repriced, found({ value: 647, nextDueDate: "2027-02-06" }))).toEqual(["value_mismatch"]);
    // A ASSINATURA ainda no valor antigo é divergência real (o carimbo só sai depois de o PUT dar certo),
    // mesmo com a cobrança aberta no valor antigo aceita.
    expect(
      auditSubscription(repriced, found({ value: 497 }, [{ status: "PENDING", dueDate: "2027-02-06", value: 497 }]))
    ).toEqual([{ code: "value_mismatch", local: 59700, remote: 49700, dueDay: null }]);
    // Cobrança OVERDUE gerada antes do repreço, no valor antigo: aceita.
    expect(
      codes({ ...repriced, status: "past_due", paymentStatus: "overdue" }, found({ value: 597 }, [{ status: "OVERDUE", dueDate: "2027-02-06", value: 497 }]))
    ).toEqual([]);
  });

  test("data: AWAITING_RISK_ANALYSIS conta como aberta; cobrança paga no dia do fim local não aponta", () => {
    expect(
      codes(
        okLocal,
        found({}, [
          { status: "AWAITING_RISK_ANALYSIS", dueDate: "2027-02-06", value: 497 },
          { status: "PENDING", dueDate: "2027-03-06", value: 497 },
        ])
      )
    ).toEqual([]);
    // Paga no Asaas e o webhook ainda não processou (a sentinela vigia): a PENDING seguinte não é divergência.
    for (const status of ["CONFIRMED", "RECEIVED"]) {
      expect(
        codes(
          okLocal,
          found({}, [
            { status, dueDate: "2027-02-06", value: 497 },
            { status: "PENDING", dueDate: "2027-03-06", value: 497 },
          ])
        )
      ).toEqual([]);
    }
    // Paga em OUTRO dia não dispensa a comparação.
    expect(
      codes(
        okLocal,
        found({}, [
          { status: "RECEIVED", dueDate: "2027-01-06", value: 497 },
          { status: "PENDING", dueDate: "2027-03-06", value: 497 },
        ])
      )
    ).toEqual(["next_due_mismatch"]);
  });

  test("pendingUpgrade: não compara a data (o fluxo antigo adia a antiga em 7 dias)", () => {
    const remote = found({}, [{ status: "PENDING", dueDate: "2027-02-13", value: 497 }]);
    expect(codes(okLocal, remote)).toEqual(["next_due_mismatch"]);
    expect(codes({ ...okLocal, pendingUpgrade: true }, remote)).toEqual([]);
  });

  test("ciclo local ausente = mensal", () => {
    const noCycle: AuditLocal = { ...okLocal, billingCycle: undefined };
    expect(codes(noCycle, found({ nextDueDate: "2027-02-06" }))).toEqual([]);
    expect(auditSubscription(noCycle, found({ cycle: "YEARLY", nextDueDate: "2027-02-06" }))).toEqual([
      { code: "cycle_mismatch", local: "MONTHLY", remote: "YEARLY", dueDay: null },
    ]);
  });

  test("pendingAdjustment com troca de ciclo: aceita os dois ciclos, como o valor", () => {
    const adjusting: AuditLocal = { ...okLocal, pendingAdjustment: { chargeCents: 497000, cycle: "yearly" } };
    expect(codes(adjusting, found({ nextDueDate: "2027-02-06" }))).toEqual([]);
    expect(codes(adjusting, found({ cycle: "YEARLY", value: 4970, nextDueDate: "2027-02-06" }))).toEqual([]);
    expect(codes(adjusting, found({ cycle: "QUARTERLY", nextDueDate: "2027-02-06" }))).toEqual(["cycle_mismatch"]);
  });

  test("localOnlyFindings: só o que depende do espelho", () => {
    expect(localOnlyFindings({ status: "active" }).map((f) => f.code)).toEqual(["charge_cents_missing", "period_end_missing"]);
    expect(localOnlyFindings(okLocal)).toEqual([]);
    expect(localOnlyFindings({ status: "trial" })).toEqual([]);
  });
});

describe("repricedChargeCents", () => {
  const until = Date.UTC(2026, 10, 1);
  const lock = { kind: "founder" as const, monthlyBrl: 297, until };
  const billing = { plan: "profissional" as const, priceLock: lock };
  const table = auditTable();
  function auditTable() {
    // Valor de tabela do Profissional mensal, pelo mesmo cálculo do repreço (trava vencida = tabela).
    const r = repricedChargeCents(billing, { priceLockedUntil: until, billingCycle: "monthly", chargeCents: 1 });
    if (r === null) throw new Error("esperava valor de tabela");
    return r;
  }

  test("em vigor só depois do repreço desta trava e enquanto chargeCents não acompanhou", () => {
    expect(table).toBeGreaterThan(29700);
    expect(repricedChargeCents(billing, { priceLockedUntil: until, billingCycle: "monthly", chargeCents: 29700 })).toBe(table);
    // Espelho já acompanhou (próximo pagamento): não está mais em vigor.
    expect(repricedChargeCents(billing, { priceLockedUntil: until, billingCycle: "monthly", chargeCents: table })).toBeNull();
    // Anual = 10 mensalidades.
    expect(repricedChargeCents(billing, { priceLockedUntil: until, billingCycle: "yearly", chargeCents: 297000 })).toBe(table * 10);
  });

  test("nada reprecificado, trava trocada, congelada, Empresa ou trimestral: null", () => {
    const sub = { billingCycle: "monthly" as const, chargeCents: 29700 };
    expect(repricedChargeCents(billing, sub)).toBeNull();
    expect(repricedChargeCents(billing, { ...sub, priceLockedUntil: until - DAY })).toBeNull();
    expect(repricedChargeCents({ ...billing, priceLock: { ...lock, kind: "frozen" } }, { ...sub, priceLockedUntil: until })).toBeNull();
    expect(repricedChargeCents({ ...billing, plan: "empresa" }, { ...sub, priceLockedUntil: until })).toBeNull();
    expect(repricedChargeCents(billing, { ...sub, billingCycle: "quarterly", priceLockedUntil: until })).toBeNull();
    expect(repricedChargeCents(undefined, { ...sub, priceLockedUntil: until })).toBeNull();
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

describe("resyncLocalRefusal (correção do espelho: recusas locais)", () => {
  const sub = { billingProvider: "asaas" as const, providerSubscriptionId: "sub_x", paymentStatus: "ok" };
  const active = { status: "active" };

  test("org active com assinatura Asaas e nada pendente passa", () => {
    expect(resyncLocalRefusal(active, sub)).toBeNull();
  });

  test("VIP (legacy, quiet) e sem billing ficam fora", () => {
    expect(resyncLocalRefusal({ status: "legacy" }, sub)).toBe("excluded");
    expect(resyncLocalRefusal({ status: "active", quiet: true }, sub)).toBe("excluded");
    expect(resyncLocalRefusal(undefined, sub)).toBe("excluded");
  });

  test("past_due e qualquer status fora de active recusam", () => {
    expect(resyncLocalRefusal({ status: "past_due" }, sub)).toBe("past_due");
    for (const status of ["trial", "read_only", "canceled"]) expect(resyncLocalRefusal({ status }, sub)).toBe("not_active");
  });

  test("sem assinatura Asaas vinculada recusa", () => {
    expect(resyncLocalRefusal(active, null)).toBe("no_subscription");
    expect(resyncLocalRefusal(active, { billingProvider: "manual", providerSubscriptionId: "sub_x" })).toBe("no_subscription");
    expect(resyncLocalRefusal(active, { billingProvider: "asaas" })).toBe("no_subscription");
  });

  test("cada pendente recusa", () => {
    for (const extra of [
      { cancelAt: FEB06 },
      { scheduledChange: {} },
      { pendingUpgrade: {} },
      { pendingAdjustment: {} },
      { pendingCheckout: {} },
    ]) {
      expect(resyncLocalRefusal(active, { ...sub, ...extra })).toBe("pending_change");
    }
  });
});

describe("resyncMirrorPlan (correção do espelho: alvo)", () => {
  /** 10/12/2026, meio da tarde: o dia em que o caso real foi visto. */
  const T0 = Date.UTC(2026, 11, 10, 15);
  const JAN07 = Date.UTC(2027, 0, 7);
  const local = { chargeCents: 49700, currentPeriodEnd: FEB06, billingCycle: "monthly" as const };
  const prodRemote = found({ value: 734, nextDueDate: "2027-02-07" }, [
    { status: "RECEIVED", dueDate: "2027-01-06", value: 497 },
    { status: "PENDING", dueDate: "2027-01-07", value: 734 },
  ]);

  test("caso real: valor da assinatura e vencimento da cobrança aberta mais cedo", () => {
    expect(resyncMirrorPlan(local, prodRemote, T0)).toEqual({
      ok: true,
      before: { chargeCents: 49700, currentPeriodEnd: FEB06 },
      after: { chargeCents: 73400, currentPeriodEnd: JAN07 },
      wouldChange: true,
      open: { cents: 73400, day: "2027-01-07" },
    });
  });

  test("idempotente: espelho já no alvo = wouldChange false", () => {
    const plan = resyncMirrorPlan({ ...local, chargeCents: 73400, currentPeriodEnd: JAN07 }, prodRemote, T0);
    expect(plan).toMatchObject({ ok: true, wouldChange: false });
  });

  test("mesmo arredondamento do webhook (Math.round de reais para centavos)", () => {
    const plan = resyncMirrorPlan(local, found({ value: 199.9 }, [{ status: "PENDING", dueDate: "2027-01-07", value: 199.9 }]), T0);
    expect(plan).toMatchObject({ ok: true, after: { chargeCents: 19990 } });
  });

  test("mais cedo por vencimento, nunca pela posição; análise de risco conta como aberta; apagada não conta", () => {
    const plan = resyncMirrorPlan(
      local,
      found({ value: 734 }, [
        { status: "PENDING", dueDate: "2027-02-07", value: 734 },
        { status: "PENDING", dueDate: "2026-12-20", value: 734, deleted: true },
        { status: "AWAITING_RISK_ANALYSIS", dueDate: "2027-01-07", value: 734 },
      ]),
      T0
    );
    expect(plan).toMatchObject({ ok: true, after: { currentPeriodEnd: JAN07 } });
  });

  test("sem cobrança aberta: nextDueDate da assinatura", () => {
    const plan = resyncMirrorPlan(local, found({ value: 497, nextDueDate: "2027-01-07" }, []), T0);
    expect(plan).toMatchObject({ ok: true, after: { chargeCents: 49700, currentPeriodEnd: JAN07 } });
  });

  test("assinatura apagada, inativa ou 404 recusa", () => {
    expect(resyncMirrorPlan(local, { kind: "not_found" }, T0)).toEqual({ ok: false, reason: "subscription_gone" });
    expect(resyncMirrorPlan(local, found({ deleted: true }), T0)).toEqual({ ok: false, reason: "subscription_gone" });
    expect(resyncMirrorPlan(local, found({ status: "INACTIVE" }), T0)).toEqual({ ok: false, reason: "subscription_gone" });
  });

  test("cobrança vencida recusa (atraso não é resync)", () => {
    const plan = resyncMirrorPlan(local, found({}, [{ status: "OVERDUE", dueDate: "2026-12-06", value: 497 }]), T0);
    expect(plan).toEqual({ ok: false, reason: "overdue_open" });
  });

  test("ciclo e forma de pagamento divergentes (ou ausentes) recusam", () => {
    expect(resyncMirrorPlan(local, found({ cycle: "YEARLY" }), T0)).toEqual({ ok: false, reason: "cycle_mismatch" });
    expect(resyncMirrorPlan(local, found({ cycle: undefined }), T0)).toEqual({ ok: false, reason: "cycle_mismatch" });
    expect(resyncMirrorPlan(local, found({ billingType: "CREDIT_CARD" }), T0)).toEqual({ ok: false, reason: "payment_method_mismatch" });
    expect(resyncMirrorPlan({ ...local, paymentMethod: "card" }, found({}), T0)).toEqual({ ok: false, reason: "payment_method_mismatch" });
    expect(resyncMirrorPlan(local, found({ billingType: undefined }), T0)).toEqual({ ok: false, reason: "payment_method_mismatch" });
    // Cartão nos dois lados passa.
    expect(resyncMirrorPlan({ ...local, paymentMethod: "card" }, found({ billingType: "CREDIT_CARD" }), T0)).toMatchObject({ ok: true });
  });

  test("alvo antes de hoje (dia de Brasília) recusa; hoje passa", () => {
    expect(resyncMirrorPlan(local, found({ nextDueDate: "2026-12-09" }), T0)).toMatchObject({ ok: false, reason: "target_in_past" });
    expect(resyncMirrorPlan(local, found({ nextDueDate: "2026-12-10" }), T0)).toMatchObject({ ok: true });
  });

  test("sem valor ou sem data recusa", () => {
    expect(resyncMirrorPlan(local, found({ value: undefined }), T0)).toMatchObject({ ok: false, reason: "no_target" });
    expect(resyncMirrorPlan(local, found({ nextDueDate: undefined }), T0)).toMatchObject({ ok: false, reason: "no_target" });
  });

  test("cobrança paga ainda não refletida (vence no alvo/fim local ou depois) recusa", () => {
    const paidAtEnd = found({ value: 734 }, [
      { status: "CONFIRMED", dueDate: "2027-02-06", value: 497 },
      { status: "PENDING", dueDate: "2027-03-06", value: 734 },
    ]);
    expect(resyncMirrorPlan(local, paidAtEnd, T0)).toMatchObject({ ok: false, reason: "paid_unprocessed" });
    const paidAfterOpen = found({ value: 734 }, [
      { status: "PENDING", dueDate: "2027-01-07", value: 734 },
      { status: "RECEIVED", dueDate: "2027-01-08", value: 734 },
    ]);
    expect(resyncMirrorPlan(local, paidAfterOpen, T0)).toMatchObject({ ok: false, reason: "paid_unprocessed" });
  });

  test("paga cujo vencimento + 1 ciclo passa do fim local recusa (o webhook ainda faria o ciclo andar)", () => {
    // Fim local 06/02; vencimento movido para 20/01 e pago; sem aberta; nextDueDate 20/02.
    const moved = found({ value: 497, nextDueDate: "2027-02-20" }, [{ status: "RECEIVED", dueDate: "2027-01-20", value: 497 }]);
    expect(resyncMirrorPlan(local, moved, T0)).toMatchObject({ ok: false, reason: "paid_unprocessed" });
    // Caso real: paga em 06/01 + 1 mês = 06/02, igual ao fim local (não maior): passa.
    expect(resyncMirrorPlan(local, prodRemote, T0)).toMatchObject({ ok: true });
  });

  test("cobrança aberta mais cedo com valor diferente da assinatura recusa e mostra a cobrança", () => {
    const stale = found({ value: 734 }, [
      { status: "PENDING", dueDate: "2027-02-07", value: 734 },
      { status: "PENDING", dueDate: "2027-01-07", value: 497 },
    ]);
    expect(resyncMirrorPlan(local, stale, T0)).toEqual({ ok: false, reason: "open_value_mismatch", open: { cents: 49700, day: "2027-01-07" } });
    const noValue = found({ value: 734 }, [{ status: "PENDING", dueDate: "2027-01-07" }]);
    expect(resyncMirrorPlan(local, noValue, T0)).toMatchObject({ ok: false, reason: "open_value_mismatch", open: { cents: null } });
  });
});

describe("resyncLocalRefusal: cartão recusado e paymentStatus", () => {
  const sub = { billingProvider: "asaas" as const, providerSubscriptionId: "sub_x", paymentStatus: "ok" };
  test("cardIssue presente recusa; paymentStatus diferente de ok (ou ausente) recusa", () => {
    expect(resyncLocalRefusal({ status: "active" }, sub)).toBeNull();
    expect(resyncLocalRefusal({ status: "active" }, { ...sub, cardIssue: { paymentId: "p", at: 1 } })).toBe("card_issue");
    expect(resyncLocalRefusal({ status: "active" }, { ...sub, paymentStatus: "pending" })).toBe("payment_status");
    expect(resyncLocalRefusal({ status: "active" }, { ...sub, paymentStatus: "overdue" })).toBe("payment_status");
    expect(resyncLocalRefusal({ status: "active" }, { ...sub, paymentStatus: undefined })).toBe("payment_status");
  });
});

describe("resyncTargetValid (validação do alvo dentro da mutation)", () => {
  const T0 = Date.UTC(2026, 11, 10, 15);
  const JAN07 = Date.UTC(2027, 0, 7);
  test("aceita centavos inteiros em faixa e meia-noite UTC de hoje em diante", () => {
    expect(resyncTargetValid({ chargeCents: 73400, currentPeriodEnd: JAN07 }, T0)).toBe(true);
    expect(resyncTargetValid({ chargeCents: 73400, currentPeriodEnd: Date.UTC(2026, 11, 10) }, T0)).toBe(true);
  });
  test("recusa valor não inteiro, zero, negativo, NaN ou acima do teto", () => {
    for (const chargeCents of [734.5, 0, -1, Number.NaN, RESYNC_MAX_CHARGE_CENTS + 1]) {
      expect(resyncTargetValid({ chargeCents, currentPeriodEnd: JAN07 }, T0)).toBe(false);
    }
  });
  test("recusa data fora da meia-noite UTC ou antes de hoje", () => {
    expect(resyncTargetValid({ chargeCents: 73400, currentPeriodEnd: JAN07 + 3_600_000 }, T0)).toBe(false);
    expect(resyncTargetValid({ chargeCents: 73400, currentPeriodEnd: Date.UTC(2026, 11, 9) }, T0)).toBe(false);
  });
});
