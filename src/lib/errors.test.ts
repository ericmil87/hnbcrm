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
  it("mutationErrorMessage continua preferindo o texto do servidor", () => {
    expect(mutationErrorMessage(new ConvexError("Plano não inclui."), "x")).toBe("Plano não inclui.");
  });
});
