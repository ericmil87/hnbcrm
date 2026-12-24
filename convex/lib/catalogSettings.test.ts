import { describe, expect, test } from "vitest";
import { catalogSettingsOf, DEFAULT_CATALOG_LABELS } from "./catalogSettings";

const OFF = {
  released: false,
  labels: { singular: "Item", plural: "Itens" },
  customLabels: false,
  template: null,
  memberItems: { enabled: false, allowAdmins: false, allowTeam: false, defaultVisibility: "team", teamUpdatesAvailability: false },
  extensions: { shop: false },
  aiSharesQuantity: false,
};

describe("catalogSettingsOf", () => {
  test("organização sem configuração: tudo desligado e completo", () => {
    for (const org of [null, undefined, {}, { settings: {} }, { settings: { catalog: {} } }]) expect(catalogSettingsOf(org)).toEqual(OFF);
  });

  test("o que foi gravado vale; o resto continua no padrão", () => {
    const s = catalogSettingsOf({
      settings: {
        catalog: {
          released: true,
          labels: { singular: " Imóvel ", plural: "Imóveis" },
          template: "imobiliaria",
          memberItems: { enabled: true, defaultVisibility: "admins" },
        },
      },
    });
    expect(s).toEqual({
      ...OFF,
      released: true,
      labels: { singular: "Imóvel", plural: "Imóveis" },
      customLabels: true,
      template: "imobiliaria",
      memberItems: { ...OFF.memberItems, enabled: true, defaultVisibility: "admins" },
    });
  });

  test("nome pela metade não vale, e o padrão não é compartilhado entre chamadas", () => {
    const s = catalogSettingsOf({ settings: { catalog: { labels: { singular: "Imóvel", plural: " " } } } });
    expect(s).toEqual(OFF);
    s.labels.singular = "x";
    expect(DEFAULT_CATALOG_LABELS.singular).toBe("Item");
  });
});
