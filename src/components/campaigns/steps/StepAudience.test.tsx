import { describe, expect, it } from "vitest";
import { EXCLUSION_LABELS } from "./StepAudience";

describe("EXCLUSION_LABELS", () => {
  it("lead sem contato vinculado não se confunde com o filtro \"sem contato há N dias\"", () => {
    expect(EXCLUSION_LABELS.no_contact).toBe("sem contato vinculado");
  });
});
