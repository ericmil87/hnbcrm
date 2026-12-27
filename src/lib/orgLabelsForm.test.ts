import { describe, expect, it } from "vitest";
import { resolveLabels } from "../../convex/lib/orgLabels";
import { editsAfterSave, fieldError, labelsPatch, suggestPlural, suggestionsFor, withSingular } from "./orgLabelsForm";

describe("orgLabelsForm", () => {
  it("sugere o plural por idioma", () => {
    const pt = ["locação", "atendimento", "imóvel", "corretor", "viagem"].map((w) => suggestPlural(w, "pt-BR"));
    expect(pt).toEqual(["locações", "atendimentos", "imóveis", "corretores", "viagens"]);
    expect(suggestPlural("vez", "es")).toBe("veces");
    expect(suggestPlural("agency", "en")).toBe("agencies");
  });

  it("plural corrigido à mão não é sobrescrito", () => {
    const word = { one: "lead", many: "clientela", gender: "m" as const };
    expect(withSingular(word, "leads", "pt-BR").many).toBe("clientela");
  });

  it("o padrão do ramo está sempre entre as sugestões", () => {
    const { member } = resolveLabels({ locale: "pt-BR" });
    expect(suggestionsFor("member", "pt-BR", member)[0].word.one).toBe("responsável");
    const corretor = resolveLabels({ industry: "imobiliaria" }).member;
    expect(suggestionsFor("member", "pt-BR", corretor)).toHaveLength(4);
  });

  it("caracteres invisíveis não contam", () => {
    expect(fieldError("\u200B ")).toBe("empty");
    expect(fieldError("a".repeat(30))).toBeUndefined();
  });

  it("envia só o que mudou, já limpo", () => {
    const saved = { member: { one: "consultor", many: "consultores", gender: "m" as const } };
    const edits = { deal: { one: " locação ", many: "locações", gender: "f" as const }, member: saved.member };
    expect(labelsPatch(edits, saved, resolveLabels({}))).toEqual({ deal: { one: "locação", many: "locações", gender: "f" } });
  });

  it("depois de salvar, o que foi digitado durante o envio permanece", () => {
    const sent = { deal: null };
    const newer = { one: "x", many: "xs", gender: "m" as const };
    expect(editsAfterSave({ deal: null }, sent)).toEqual({});
    expect(editsAfterSave({ deal: newer }, sent)).toEqual({ deal: newer });
  });
});
