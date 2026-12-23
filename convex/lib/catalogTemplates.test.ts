import { describe, expect, test } from "vitest";
import { cleanLabel, cleanOptions, cleanUnit } from "./catalogFieldOps";
import { CATALOG_TEMPLATES, TEMPLATE_BY_SEGMENT } from "./catalogTemplates";
import { CATALOG_FIELD_KEY, MAX_FIELD_DEFS } from "./catalogTypes";
import { isSecretKey } from "./exportSanitize";

describe("modelos por ramo", () => {
  test("cada campo passa pelas mesmas regras do campo criado à mão", () => {
    for (const model of Object.values(CATALOG_TEMPLATES)) {
      for (const field of model.fields) {
        expect(field.key).toMatch(CATALOG_FIELD_KEY);
        expect(isSecretKey(field.key), field.key).toBe(false);
        expect(cleanLabel(field.label)).toBe(field.label);
        expect(cleanOptions(field.type, field.options)).toEqual(field.options);
        expect(cleanUnit(field.type, field.unit)).toBe(field.unit);
      }
    }
  });

  test("mesma chave em ramos diferentes tem o mesmo tipo; todos juntos cabem no teto", () => {
    const types = new Map<string, string>();
    const labels = new Set<string>();
    for (const field of Object.values(CATALOG_TEMPLATES).flatMap((m) => m.fields)) {
      expect(types.get(field.key) ?? field.type).toBe(field.type);
      types.set(field.key, field.type);
      labels.add(field.label);
    }
    expect(labels.size).toBe(types.size);
    expect(types.size).toBeLessThanOrEqual(MAX_FIELD_DEFS);
  });

  test("só a loja liga a extensão e toda sugestão por ramo aponta para um modelo", () => {
    expect(Object.values(CATALOG_TEMPLATES).filter((m) => m.enablesShop).map((m) => m.template)).toEqual(["loja"]);
    for (const template of Object.values(TEMPLATE_BY_SEGMENT)) expect(CATALOG_TEMPLATES[template]).toBeDefined();
  });
});
