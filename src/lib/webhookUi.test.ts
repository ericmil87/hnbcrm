import { describe, expect, it } from "vitest";
import { canResend, deliveryDetail, formatDurationMs, parseEventsInput, webhookUrlError, type DeliveryRow } from "./webhookUi";

const row = (over: Partial<DeliveryRow> = {}): DeliveryRow => ({
  _id: "d1",
  event: "lead.created",
  eventId: "evt_1",
  status: "failed",
  attempt: 3,
  isTest: false,
  manual: false,
  createdAt: 0,
  ...over,
});

describe("webhookUi", () => {
  it("duração", () => {
    expect(formatDurationMs(undefined)).toBeNull();
    expect(formatDurationMs(820)).toBe("820 ms");
    expect(formatDurationMs(2400)).toBe("2,4 s");
  });

  it("detalhe da entrega", () => {
    expect(deliveryDetail(row({ httpStatus: 503, durationMs: 2400 }), 6)).toBe("HTTP 503 · 2,4 s · tentativa 3 de 6");
    expect(deliveryDetail(row({ error: "Sem resposta em 10 s." }), 6)).toBe("Sem resposta em 10 s. · tentativa 3 de 6");
    expect(deliveryDetail(row({ isTest: true, httpStatus: 200, attempt: 1 }), 6)).toBe("HTTP 200");
  });

  it("reenviar só falha/cancelada que não é teste", () => {
    expect(canResend(row())).toBe(true);
    expect(canResend(row({ status: "canceled" }))).toBe(true);
    expect(canResend(row({ status: "succeeded" }))).toBe(false);
    expect(canResend(row({ status: "pending" }))).toBe(false);
    expect(canResend(row({ isTest: true }))).toBe(false);
  });

  it("URL: https obrigatório para nova; sem mudança não revalida (como o servidor); rede interna nunca", () => {
    expect(webhookUrlError("")).toMatch(/Informe/);
    expect(webhookUrlError("http://a.exemplo.com/x")).toMatch(/https/);
    expect(webhookUrlError("http://a.exemplo.com/x", "http://a.exemplo.com/x")).toBeNull();
    expect(webhookUrlError("https://192.168.0.1/x")).toMatch(/rede interna/);
    expect(webhookUrlError("https://a.exemplo.com/x")).toBeNull();
  });

  it("eventos por vírgula", () => {
    expect(parseEventsInput(" lead.created, ,message.sent,lead.created ")).toEqual(["lead.created", "message.sent"]);
  });
});
