/**
 * Passos do onboarding em conversa (/comecar) que viram o evento `onboarding_milestone`.
 * Entre `onboarding_started` e `onboarding_completed` nada era medido, então não dava para ver
 * em que passo as pessoas paravam. Ordem = ordem do roteiro (`convex/lib/onboardingRoadmap.ts`).
 *
 * Regra: conta só a TRANSIÇÃO vista ao vivo (falso no estado anterior, verdadeiro no atual), como
 * `onboarding_completed`. Abrir a conversa com o passo já feito (primeiro estado conhecido) não conta.
 * `channel_step_done` = conectou um canal OU escolheu "conectar depois" (o `channel_connected`
 * separa quem conectou de fato). Sem texto, nome ou id: só o código do passo.
 */
export const ONBOARDING_MILESTONES = [
  "email_verified",
  "funnel_approved",
  "persona_approved",
  "knowledge_approved",
  "ai_activated",
  "tested",
  "channel_step_done",
] as const;
export type OnboardingMilestone = (typeof ONBOARDING_MILESTONES)[number];

/** O que o `getChatState` diz de cada passo (só os campos que a função lê). */
export interface OnboardingMilestoneFacts {
  emailVerified?: boolean | null;
  approvals?: Partial<Record<"funnel" | "persona" | "knowledge", string>> | null;
  aiActive?: boolean | null;
  tested?: boolean | null;
  connected?: boolean | null;
}

export type OnboardingMilestoneState = Record<OnboardingMilestone, boolean>;

/** Estado de cada passo (pura). */
export function onboardingMilestoneState(f: OnboardingMilestoneFacts): OnboardingMilestoneState {
  return {
    email_verified: f.emailVerified === true,
    funnel_approved: !!f.approvals?.funnel,
    persona_approved: !!f.approvals?.persona,
    knowledge_approved: !!f.approvals?.knowledge,
    ai_activated: f.aiActive === true,
    tested: f.tested === true,
    channel_step_done: f.connected === true,
  };
}

/**
 * Passos que acabaram de ser feitos: falsos em `prev` e verdadeiros em `next`, na ordem do roteiro.
 * Sem `prev` (primeiro estado da visita) devolve vazio. Pura.
 */
export function newOnboardingMilestones(
  prev: OnboardingMilestoneState | null,
  next: OnboardingMilestoneState,
): OnboardingMilestone[] {
  if (!prev) return [];
  return ONBOARDING_MILESTONES.filter((m) => !prev[m] && next[m]);
}
