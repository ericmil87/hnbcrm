import { describe, expect, it } from "vitest";
import { ConvexError } from "convex/values";
import { convexErrorOr, mutationErrorMessage } from "./errors";

describe("convexErrorOr", () => {
  it("mostra o texto de um ConvexError como veio", () => {
    expect(convexErrorOr(new ConvexError("Este número está fora do CRM neste WhatsApp."), "Não foi possível enviar.")).toBe(
      "Este número está fora do CRM neste WhatsApp."
    );
  });
  it("erro técnico vira a frase genérica", () => {
    expect(convexErrorOr(new Error("[Request ID: x] Server Error"), "Não foi possível enviar.")).toBe("Não foi possível enviar.");
    expect(convexErrorOr("falhou", "Não foi possível enviar.")).toBe("Não foi possível enviar.");
  });
  it("data com message string vale; outras formas viram o fallback (nunca JSON)", () => {
    expect(convexErrorOr(new ConvexError({ message: "Sem permissão." }), "x")).toBe("Sem permissão.");
    expect(convexErrorOr(new ConvexError({ code: 42 }), "x")).toBe("x");
    expect(convexErrorOr(new ConvexError({ message: 5 }), "x")).toBe("x");
    expect(convexErrorOr(new ConvexError(["a"]), "x")).toBe("x");
    expect(convexErrorOr(new ConvexError(7), "x")).toBe("x");
    expect(convexErrorOr(new ConvexError("  "), "x")).toBe("x");
  });
  it("mutationErrorMessage continua preferindo o texto do servidor", () => {
    expect(mutationErrorMessage(new ConvexError("Plano não inclui."), "x")).toBe("Plano não inclui.");
  });
});

describe("texto do servidor em outro idioma (tServer)", () => {
  it("traduz a mensagem do ConvexError quando há entrada no dicionário; sem entrada, mostra como veio", async () => {
    const { setServerDictionary } = await import("../i18n/serverText");
    const { ConvexError } = await import("convex/values");
    setServerDictionary({ "Lead não encontrado": "Lead no encontrado" });
    try {
      expect(mutationErrorMessage(new ConvexError("Lead não encontrado"), "x")).toBe("Lead no encontrado");
      expect(mutationErrorMessage(new ConvexError({ message: "Lead não encontrado" }), "x")).toBe("Lead no encontrado");
      expect(mutationErrorMessage(new ConvexError("Outro erro"), "x")).toBe("Outro erro");
      expect(mutationErrorMessage(new Error("Uncaught Error: Lead não encontrado\n at x"), "x")).toBe("Lead no encontrado");
      expect(mutationErrorMessage(null, "reserva")).toBe("reserva");
    } finally {
      setServerDictionary({});
    }
  });
});
