import { describe, expect, it } from "vitest";
import {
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
  const row = (over: Record<string, unknown>) => ({ event: "cancelled", status: "sent", createdAt: 10, ...over }) as never;
  it("eventos por status", () => {
    expect(undoNoticeEvents("cancelled")).toEqual(["cancelled", "declined"]);
    expect(undoNoticeEvents("scheduled")).toEqual([]);
    expect(undoNoticeEvents("confirmed")).toEqual([]);
  });
  it("pega o aviso mais recente do evento; ignora outros eventos e não enviados", () => {
    expect(undoNoticeWarning([row({ event: "approved" })], ["cancelled"])).toBeNull();
    expect(undoNoticeWarning([row({ status: "skipped" })], ["cancelled"])).toBeNull();
    expect(undoNoticeWarning([], ["cancelled"])).toBeNull();
    expect(undoNoticeWarning(undefined, ["cancelled"])).toBeNull();
    expect(undoNoticeWarning([row({ createdAt: 5, status: "pending" }), row({ createdAt: 9, conversationId: "c1" })], ["cancelled"])).toEqual({
      kind: "sent",
      event: "cancelled",
      conversationId: "c1",
    });
  });
  it("textos", () => {
    expect(undoNoticeText({ kind: "sent", event: "cancelled" })).toBe("O cliente já recebeu o aviso de cancelamento. Desfazer não avisa de novo: combine com ele pela conversa.");
    expect(undoNoticeText({ kind: "sent", event: "declined" })).toContain("recusa");
    expect(undoNoticeText({ kind: "pending", event: "approved" })).toBe("O aviso ao cliente ainda não saiu e será cancelado.");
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
