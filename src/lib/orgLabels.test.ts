import { afterEach, describe, expect, it } from "vitest";
import { i18n } from "@/i18n";
import { orgLabels } from "./orgLabels";
import { VOCAB } from "./vocab";

afterEach(() => i18n.loadAndActivate({ locale: "pt-BR", messages: {} }));

describe("orgLabels", () => {
  it("sem organização usa o padrão geral, com o mesmo `lead` do glossário", () => {
    const labels = orgLabels(undefined);
    expect(labels.contact.one).toBe(VOCAB.lead.one);
    expect(labels.contact.many).toBe(VOCAB.lead.many);
    expect(labels.deal.many).toBe("vendas");
    expect(labels.member.many).toBe("responsáveis");
  });

  it("segue o idioma ativo da tela", () => {
    i18n.loadAndActivate({ locale: "es", messages: {} });
    expect(orgLabels({ onboardingMeta: { industry: "saude" } }).contact.one).toBe("paciente");
    expect(orgLabels({ onboardingMeta: { industry: "saude" } }).deal.one).toBe("tratamiento");
  });

  it("lê o rótulo e o ramo da organização", () => {
    const org = {
      settings: { labels: { deal: { one: "locação", many: "locações", gender: "f" as const } } },
      onboardingMeta: { industry: "imobiliaria" },
    };
    const labels = orgLabels(org, "en");
    expect(labels.deal.one).toBe("locação");
    expect(labels.member.one).toBe("agent");
  });
});
