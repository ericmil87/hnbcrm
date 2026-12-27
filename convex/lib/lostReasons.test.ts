import { describe, expect, test } from "vitest";
import {
  DEFAULT_LOST_REASONS,
  LOST_REASONS_BY_SEGMENT,
  LOST_REASON_KEYS,
  isLostReasonKey,
  lostReasonsForSegment,
} from "./lostReasons";
import { SEGMENT_TEMPLATES } from "./onboardingTemplates";

describe("catálogo de motivos de perda", () => {
  const lists = [DEFAULT_LOST_REASONS, ...Object.values(LOST_REASONS_BY_SEGMENT)];

  test("chaves únicas, em inglês com underscore", () => {
    expect(new Set(LOST_REASON_KEYS).size).toBe(LOST_REASON_KEYS.length);
    for (const key of LOST_REASON_KEYS) expect(key).toMatch(/^[a-z]+(_[a-z]+)*$/);
  });

  test("toda lista tem de 5 a 7 chaves do catálogo, sem repetir, e termina em other", () => {
    for (const list of lists) {
      expect(list.length).toBeGreaterThanOrEqual(5);
      expect(list.length).toBeLessThanOrEqual(7);
      expect(new Set(list).size).toBe(list.length);
      expect(list.every(isLostReasonKey)).toBe(true);
      expect(list.at(-1)).toBe("other");
    }
  });

  test("toda chave aparece em alguma lista", () => {
    expect(new Set(lists.flat())).toEqual(new Set(LOST_REASON_KEYS));
  });

  test("ramos da configuração inicial e hotelaria; desconhecido cai no padrão", () => {
    for (const { key } of SEGMENT_TEMPLATES) {
      expect(lostReasonsForSegment(key)).toBe(LOST_REASONS_BY_SEGMENT[key] ?? DEFAULT_LOST_REASONS);
    }
    expect(lostReasonsForSegment("hotelaria")).toContain("no_vacancy");
    expect(lostReasonsForSegment("financeiro")).toBe(LOST_REASONS_BY_SEGMENT.servicos);
    for (const unknown of [undefined, null, "", "padaria", "outro", "toString"]) {
      expect(lostReasonsForSegment(unknown)).toBe(DEFAULT_LOST_REASONS);
    }
    expect(isLostReasonKey("caro")).toBe(false);
    expect(isLostReasonKey(1)).toBe(false);
  });
});
