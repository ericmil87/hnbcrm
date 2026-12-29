import { describe, expect, test } from "vitest";
import { DEFAULT_LOST_REASONS, LOST_REASONS_BY_SEGMENT } from "../../convex/lib/lostReasons";
import { closeReasonOptions } from "./closeReasonFormat";

const orgs = [null, { _id: "org1", onboardingMeta: { industry: "saude" } }];
const base = { isWon: false, organizationId: "org1", access: { enabled: true }, orgs };

describe("closeReasonOptions", () => {
  test("ganho, desligado e carregando = formulário de sempre", () => {
    expect(closeReasonOptions({ ...base, isWon: true })).toBeNull();
    expect(closeReasonOptions({ ...base, access: { enabled: false } })).toBeNull();
    expect(closeReasonOptions({ ...base, access: undefined })).toBeNull();
    expect(closeReasonOptions({ ...base, orgs: undefined })).toBeNull();
  });
  test("ligado = lista do ramo da conta", () => {
    expect(closeReasonOptions(base)).toBe(LOST_REASONS_BY_SEGMENT.saude);
    expect(closeReasonOptions({ ...base, organizationId: "outra" })).toBe(DEFAULT_LOST_REASONS);
  });
});
