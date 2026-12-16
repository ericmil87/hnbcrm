import { describe, expect, it } from "vitest";
import { newOnboardingMilestones, onboardingMilestoneState, ONBOARDING_MILESTONES } from "./onboardingMilestones";
import { ROADMAP_STEPS } from "../../../convex/lib/onboardingRoadmap";

const empty = onboardingMilestoneState({});

describe("onboardingMilestoneState", () => {
  it("nada feito = tudo falso", () => {
    expect(Object.values(empty).every((v) => v === false)).toBe(true);
  });

  it("lê cada fato do getChatState", () => {
    const s = onboardingMilestoneState({
      emailVerified: true,
      approvals: { funnel: "h1", knowledge: "h3" },
      aiActive: true,
      tested: false,
      connected: true,
    });
    expect(s).toEqual({
      email_verified: true,
      funnel_approved: true,
      persona_approved: false,
      knowledge_approved: true,
      ai_activated: true,
      tested: false,
      channel_step_done: true,
    });
  });

  it("aprovação com hash vazio não conta", () => {
    expect(onboardingMilestoneState({ approvals: { funnel: "" } }).funnel_approved).toBe(false);
  });
});

describe("newOnboardingMilestones", () => {
  it("primeiro estado da visita não conta (reabrir com passos feitos não dispara nada)", () => {
    const all = onboardingMilestoneState({
      emailVerified: true, approvals: { funnel: "a", persona: "b", knowledge: "c" }, aiActive: true, tested: true, connected: true,
    });
    expect(newOnboardingMilestones(null, all)).toEqual([]);
  });

  it("só a transição falso → verdadeiro conta", () => {
    const before = onboardingMilestoneState({ emailVerified: true });
    const after = onboardingMilestoneState({ emailVerified: true, approvals: { funnel: "a" } });
    expect(newOnboardingMilestones(before, after)).toEqual(["funnel_approved"]);
  });

  it("vários passos de uma vez saem na ordem do roteiro", () => {
    const after = onboardingMilestoneState({ approvals: { knowledge: "c", persona: "b" }, aiActive: true });
    expect(newOnboardingMilestones(empty, after)).toEqual(["persona_approved", "knowledge_approved", "ai_activated"]);
  });

  it("estado igual ou regressão não conta", () => {
    const s = onboardingMilestoneState({ aiActive: true });
    expect(newOnboardingMilestones(s, s)).toEqual([]);
    expect(newOnboardingMilestones(s, empty)).toEqual([]);
  });

  it("cobre os passos do roteiro depois do negócio (funil, atendente, ativar, testar, conectar)", () => {
    // Se o roteiro ganhar um passo, este teste lembra de medir o passo novo.
    expect(ROADMAP_STEPS.map((s) => s.id)).toEqual(["negocio", "funil", "atendente", "ativar", "testar", "conectar"]);
    expect(ONBOARDING_MILESTONES).toHaveLength(7);
  });
});
