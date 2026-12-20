import { describe, expect, it } from "vitest";
import { aiProcessingNotice, aiProcessingNoticeCore } from "@/lib/onboardingChat";
import { heroHint } from "./S1HeroCopy";

describe("heroHint", () => {
  it("reutiliza o aviso único de IA da conversa", () => {
    expect(heroHint()).toContain(aiProcessingNoticeCore());
    expect(aiProcessingNotice()).toContain(aiProcessingNoticeCore());
    expect(aiProcessingNotice()).toMatch(/provedores parceiros, inclusive fora do Brasil/);
  });
});
