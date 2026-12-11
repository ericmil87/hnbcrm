import { describe, expect, it } from "vitest";
import { CUSTOMER_NOTICE_EVENT_LABEL } from "../../convex/lib/schedCustomerNotice";
import {
  NOTICE_EVENT_PT,
  noticeBlocksConfirm,
  noticeHistoryText,
  noticeHistoryView,
  noticeNeedsConfirm,
  noticePlanState,
  notifyArgs,
  undoNoticeEvents,
  undoNoticeText,
  undoNoticeWarning,
} from "./customerNoticeUi";

describe("plano do aviso", () => {
  it("estados", () => {
    expect(noticePlanState(undefined)).toBe("loading");
    expect(noticePlanState(null)).toBe("hidden");
    expect(noticePlanState({ willNotify: false, reason: "org_disabled" })).toBe("hidden");
    expect(noticePlanState({ willNotify: false, reason: "event_disabled" })).toBe("hidden");
    expect(noticePlanState({ willNotify: false, reason: "no_conversation" })).toBe("unavailable");
    expect(noticePlanState({ willNotify: true })).toBe("will");
  });
  it("só carregando bloqueia o confirmar", () => {
    expect(noticeBlocksConfirm(undefined)).toBe(true);
    expect(noticeBlocksConfirm(null)).toBe(false);
    expect(noticeBlocksConfirm({ willNotify: false })).toBe(false);
  });
  it("só confirma antes quando o cliente seria avisado", () => {
    expect(noticeNeedsConfirm({ willNotify: true })).toBe(true);
    expect(noticeNeedsConfirm({ willNotify: false, reason: "org_disabled" })).toBe(false);
    expect(noticeNeedsConfirm({ willNotify: false, reason: "opted_out" })).toBe(false);
    expect(noticeNeedsConfirm(null)).toBe(false);
  });
  it("notifyCustomer:false só quando seria avisado e marcou", () => {
    expect(notifyArgs({ willNotify: true }, true)).toEqual({ notifyCustomer: false });
    expect(notifyArgs({ willNotify: true }, false)).toEqual({});
    expect(notifyArgs({ willNotify: false }, true)).toEqual({});
    expect(notifyArgs(undefined, true)).toEqual({});
  });
});

describe("desfazer depois do aviso", () => {
  const row = (over: Record<string, unknown>) => ({ event: "cancelled", status: "pending", createdAt: 10, ...over }) as never;
  const sent = { customerAlreadyNotified: { event: "cancelled", sentAt: 1, conversationId: "c1" } } as never;
  it("eventos por status", () => {
    expect(undoNoticeEvents("cancelled")).toEqual(["cancelled", "declined"]);
    expect(undoNoticeEvents("scheduled")).toEqual([]);
  });
  it("já avisado vem do servidor; 'Abrir conversa' só com conversationId", () => {
    expect(undoNoticeWarning(sent, [], [])).toEqual({ kind: "sent", event: "cancelled", conversationId: "c1" });
    expect(undoNoticeWarning({ customerAlreadyNotified: { event: "declined", sentAt: 1 } } as never, [], [])).toEqual({ kind: "sent", event: "declined" });
  });
  it("pendente vem da lista, no evento compatível; {} e null não mostram nada sem pendente", () => {
    expect(undoNoticeWarning({}, [row({})], ["cancelled"])).toEqual({ kind: "pending", event: "cancelled" });
    expect(undoNoticeWarning({}, [row({ event: "approved" })], ["cancelled"])).toBeNull();
    expect(undoNoticeWarning({}, [row({ status: "skipped" })], ["cancelled"])).toBeNull();
    expect(undoNoticeWarning({}, [row({ status: "sent" })], ["cancelled"])).toBeNull();
    expect(undoNoticeWarning(null, [row({})], ["cancelled"])).toBeNull();
    expect(undoNoticeWarning(undefined, undefined, ["cancelled"])).toBeNull();
  });
  it("textos", () => {
    expect(undoNoticeText({ kind: "sent", event: "cancelled" })).toBe("O cliente já recebeu o aviso de cancelamento. Combine com ele pela conversa (o desfazer não manda mensagem).");
    expect(undoNoticeText({ kind: "sent", event: "declined" })).toContain("recusa do pedido");
    expect(undoNoticeText({ kind: "pending", event: "approved" })).toBe("O aviso ao cliente ainda não saiu e será cancelado.");
  });
  it("rótulos dos eventos espelham o servidor", () => {
    expect(NOTICE_EVENT_PT).toEqual(CUSTOMER_NOTICE_EVENT_LABEL);
  });
});

describe("história", () => {
  it("campos ausentes viram 'não avisado' genérico", () => {
    expect(noticeHistoryText({ event: "cancelled", status: "skipped", createdAt: 1 }, "x")).toBe("Cliente não avisado (cancelamento)");
    expect(noticeHistoryText({ event: "cancelled", status: "skipped", createdAt: 1, reasonLabel: "o contato pediu para não receber mensagens" }, "x")).toBe(
      "Cliente não avisado (cancelamento): o contato pediu para não receber mensagens"
    );
    expect(noticeHistoryText({ event: "rescheduled", status: "sent", createdAt: 1 }, "12/06 10:00")).toBe("Cliente avisado pelo WhatsApp (remarcação) em 12/06 10:00");
  });
});

describe("entrega real e interruptor geral (acertos)", () => {
  it("'não entregue' vira tom de erro no lugar de 'Cliente avisado'; 'enviando…' é discreto; ausente é como antes", () => {
    const base = { event: "rescheduled", status: "sent", createdAt: 1 } as const;
    const failed = noticeHistoryView({ ...base, delivery: "failed" }, "12/06 10:00");
    expect(failed).toMatchObject({ tone: "error", failed: true });
    expect(failed.text).toBe("Aviso não entregue ao cliente (remarcação) em 12/06 10:00");
    expect(failed.text).not.toContain("Cliente avisado");
    expect(noticeHistoryView({ ...base, delivery: "pending" }, "x")).toEqual({ text: "Enviando aviso ao cliente (remarcação)…", tone: "muted", failed: false });
    expect(noticeHistoryView({ ...base, delivery: "sent" }, "x").text).toBe("Cliente avisado pelo WhatsApp (remarcação) em x");
    expect(noticeHistoryView(base, "x").text).toBe("Cliente avisado pelo WhatsApp (remarcação) em x");
  });
  it("`delivery` só vale em linha enviada (pulada nunca vira 'não entregue')", () => {
    expect(noticeHistoryView({ event: "cancelled", status: "skipped", createdAt: 1, delivery: "failed" }, "x").failed).toBe(false);
  });
  it("evento 'expired' tem rótulo e entra na história", () => {
    expect(noticeHistoryText({ event: "expired", status: "sent", createdAt: 1 }, "x")).toBe("Cliente avisado pelo WhatsApp (pedido vencido sem resposta) em x");
  });
  it("interruptor geral: o plano 'globally_disabled' não avisa e mostra o rótulo do servidor", () => {
    expect(noticePlanState({ willNotify: false, reason: "globally_disabled", reasonLabel: "avisos suspensos pela plataforma" })).toBe("unavailable");
  });
});
