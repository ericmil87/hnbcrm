import { describe, expect, it } from "vitest";
import { CUSTOMER_NOTICE_EVENT_LABEL } from "../../convex/lib/schedCustomerNotice";
import {
  NOTICE_EVENT_PT,
  noticeBlocksConfirm,
  noticeHistoryText,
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
