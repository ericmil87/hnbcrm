/**
 * Resultado de "Montar minha operação" em linguagem simples (P3.3). PURO.
 * Entrada: o `ApplyResult` de `onboardingSessions.applyOnboardingDraft`.
 */
import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";
import type { ApplyResult } from "../../convex/lib/onboardingApply";

export type ApplyFeatureKey = keyof ApplyResult["features"];

export const FEATURE_LABEL: Record<ApplyFeatureKey, string> = defineCopy(() => ({
  vision: t`leitura de imagens`,
  transcription: t`transcrição de áudio`,
  dateTime: t`data e hora na conversa`,
  translation: t`tradução de mensagens`,
  voice: t`respostas em voz`,
}));

export interface ApplyResultView {
  /** O que foi criado ou atualizado. */
  created: string[];
  /** Recursos ligados agora. */
  featuresOn: string[];
  /** Recursos que esperam o aceite de IA (ou o WhatsApp). */
  waitingConsent: string[];
  waitingChannel: string[];
  /** Itens que ficaram de fora (marcados e não liberados). */
  leftOut: string[];
  /** O atendente depende do aceite de IA para existir/ligar. */
  needsConsent: boolean;
  /** Existia um atendente e ele foi mantido: dá para oferecer sobrescrever. */
  keptExistingAttendant: boolean;
  alreadyApplied: boolean;
  /** Uma frase sobre o jeito de atender (sempre "sugerir" no nascimento). */
  attendantNote: string | null;
}

/** O que o atendente faz DE FATO, conforme o modo final (nunca promete o que não ligou). */
export function attendantModeNote(mode: FinalAttendantMode): string {
  switch (mode) {
    case "autopilot":
      return t`Sua IA responde sozinha, 24h. Ela chama você quando não souber ou quando o cliente pedir uma pessoa. Dá para mudar em Configurações.`;
    case "classify":
      return t`Seu atendente está em Só classificar: a IA acompanha a conversa, classifica o lead e move de etapa. Quem responde é a equipe.`;
    case "autopilot_failed":
      return t`A operação ficou montada em Sugerir respostas: a IA escreve e você aprova cada resposta. Não consegui ligar o modo Responder sozinha; tente de novo.`;
    default:
      return t`Seu atendente começa em Sugerir respostas: ele escreve e a sua equipe revisa. Nada sai sozinho para um cliente.`;
  }
}

/**
 * Modo FINAL do atendente depois do clique (para dizer a verdade na tela):
 * `suggest` (escolhido ou padrão), `autopilot` (ligado com sucesso) ou
 * `autopilot_failed` (a pessoa pediu Responder sozinha, a operação ficou em
 * Sugerir respostas porque ligar o modo falhou) ou `classify` (atendente que já
 * existia em Só classificar e foi mantido; o onboarding nunca escolhe esse modo).
 */
export type FinalAttendantMode = "suggest" | "autopilot" | "autopilot_failed" | "classify";

export function describeApplyResult(r: ApplyResult, finalMode: FinalAttendantMode = "suggest"): ApplyResultView {
  const created: string[] = [];
  if (r.funnelMode === "created") created.push(t`Funil criado`);
  if (r.funnelMode === "replaced") created.push(t`Funil montado no lugar do anterior`);
  if (r.fieldsCreated + r.fieldsUpdated > 0) {
    const campos = r.fieldsCreated + r.fieldsUpdated;
    created.push(campos === 1 ? t`${campos} campo do lead` : t`${campos} campos do lead`);
  }
  if (r.quickRepliesCreated > 0) {
    const respostas = r.quickRepliesCreated;
    created.push(respostas === 1 ? t`${respostas} resposta rápida` : t`${respostas} respostas rápidas`);
  }
  switch (r.attendant) {
    case "created":
      created.push(t`Atendente IA criado`);
      break;
    case "updated":
      created.push(t`Atendente IA atualizado`);
      break;
    case "overwritten":
      created.push(t`Atendente IA que já existia foi sobrescrito`);
      break;
    default:
      break;
  }

  const featuresOn: string[] = [];
  const waitingConsent: string[] = [];
  const waitingChannel: string[] = [];
  for (const key of Object.keys(FEATURE_LABEL) as ApplyFeatureKey[]) {
    const outcome = r.features[key];
    if (outcome === "applied" || outcome === "already_on") featuresOn.push(FEATURE_LABEL[key]);
    if (outcome === "pending_consent") waitingConsent.push(FEATURE_LABEL[key]);
    if (outcome === "no_channel") waitingChannel.push(FEATURE_LABEL[key]);
  }
  for (const key of r.pendingConsent) {
    if (!waitingConsent.includes(FEATURE_LABEL[key])) waitingConsent.push(FEATURE_LABEL[key]);
  }

  const s = r.skippedSuspicious;
  const leftOut: string[] = [];
  if (s.knowledge > 0) {
    const fatos = s.knowledge;
    leftOut.push(fatos === 1 ? t`${fatos} fato do conhecimento` : t`${fatos} fatos do conhecimento`);
  }
  if (s.quickReplies > 0) {
    const respostas = s.quickReplies;
    leftOut.push(respostas === 1 ? t`${respostas} resposta rápida` : t`${respostas} respostas rápidas`);
  }
  if (s.handoffRules > 0) {
    const regras = s.handoffRules;
    leftOut.push(regras === 1 ? t`${regras} regra de pedido de ajuda` : t`${regras} regras de pedido de ajuda`);
  }
  if (s.greeting) leftOut.push(t`a saudação`);
  if (s.business) leftOut.push(t`a descrição do negócio`);

  const needsConsent = r.attendant === "pending_consent";
  const born = r.attendant === "created" || r.attendant === "updated" || r.attendant === "overwritten";
  const attendantNote = !born ? null : attendantModeNote(finalMode);

  return {
    created,
    featuresOn,
    waitingConsent,
    waitingChannel,
    leftOut,
    needsConsent,
    keptExistingAttendant: r.attendant === "skipped_existing",
    alreadyApplied: r.alreadyApplied,
    attendantNote,
  };
}

/** Mesma regra do servidor (`buildBlock` "simulador"): sem IA ativa ou sem operação montada, o teste fica indisponível. */
export function simulatorReason(state: { aiActive: boolean; applied: boolean }): "ai_inactive" | "not_applied" | undefined {
  if (!state.aiActive) return "ai_inactive";
  if (!state.applied) return "not_applied";
  return undefined;
}

/** Por que o botão "Montar minha operação" não pode ser clicado (null = pode). */
export function applyBlockedReason(state: { canApply: boolean; blockedCount: number; alreadyApplied: boolean }): string | null {
  if (state.blockedCount > 0) {
    const quantos = state.blockedCount;
    return quantos === 1
      ? t`Um nome do rascunho precisa ser editado antes de montar a operação.`
      : t`${quantos} nomes do rascunho precisam ser editados antes de montar a operação.`;
  }
  if (!state.canApply) return t`O rascunho ainda não está pronto para montar a operação.`;
  return null;
}
