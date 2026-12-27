import { describe, expect, test } from "vitest";
import { DEFAULT_LOST_REASONS, LOST_REASONS_BY_SEGMENT } from "../../convex/lib/lostReasons";
import { closeReasonFormat } from "./closeReasonFormat";

const orgs = [null, { _id: "org1", onboardingMeta: { industry: "saude" } }];
const base = { isWon: false, organizationId: "org1", access: { enabled: true }, orgs };

describe("closeReasonFormat", () => {
  test("ganho não espera nada", () => {
    expect(closeReasonFormat({ ...base, isWon: true, access: undefined })).toEqual({ kind: "ready", reasonOptions: null });
  });
  test("carregando até saber o acesso e, ligado, o ramo", () => {
    expect(closeReasonFormat({ ...base, access: undefined })).toEqual({ kind: "loading" });
    expect(closeReasonFormat({ ...base, orgs: undefined })).toEqual({ kind: "loading" });
  });
  test("desligado = formulário de sempre; ligado = lista do ramo", () => {
    expect(closeReasonFormat({ ...base, access: { enabled: false }, orgs: undefined })).toEqual({
      kind: "ready", reasonOptions: null,
    });
    expect(closeReasonFormat(base)).toEqual({ kind: "ready", reasonOptions: LOST_REASONS_BY_SEGMENT.saude });
    expect(closeReasonFormat({ ...base, organizationId: "outra" })).toEqual({
      kind: "ready", reasonOptions: DEFAULT_LOST_REASONS,
    });
  });
});
