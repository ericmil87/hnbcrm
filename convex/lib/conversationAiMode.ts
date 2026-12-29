/**
 * Estado da IA por conversa para a LISTA e o cabeçalho do inbox (fonte única).
 *
 * Função pura, só com dados que `getConversations` já tem em mãos (conversa,
 * lead, contato) mais UMA leitura fixa por execução (doc da org e membros IA).
 * Espelha as condições ESTÁVEIS de `evaluateEligibility` (attendant.ts) e de
 * `findAttendantForConversation`; as transitórias (horário, tetos, janela de
 * 24 h, standby) ficam de fora de propósito: viram o chip "IA em espera" no
 * cabeçalho, não "IA desligada".
 *
 * Pausa: query não lê o relógio. Sem `now`, só a pausa INDEFINIDA
 * (`Number.MAX_SAFE_INTEGER`, a de "Assumir conversa"/repasse aceito 1 a 1)
 * conta; com `now` (o cliente), vale `aiPausedUntil > now` como no cabeçalho.
 */
import type { Doc, Id } from "../_generated/dataModel";
import { modulesOf } from "./orgModules";
import { effectiveRelation, isOffBusiness, type ContactRelation } from "./contactRelation";

/**
 * `classify` = atendente em "Só classificar": a IA acompanha e classifica, nunca
 * responde. Os portões "humanos" (pausa, lead de humano, repasse pendente) NÃO a
 * derrubam para `off`: o corretor está na conversa o tempo todo, e é por isso que
 * ela existe (`lib/attendantClassify.ts`, `evaluateEligibility({classifyOnly})`).
 */
export type ConversationAiMode = "auto" | "suggest" | "off" | "classify";

export type AiModeOrg = {
  settings?: {
    aiConfig?: {
      enabled?: boolean;
      lgpdAck?: unknown;
      attendantEnabled?: boolean;
      groupAgentEnabled?: boolean;
      bridgeAiAck?: unknown;
    };
  };
} | null;

type AiMember = Pick<Doc<"teamMembers">, "_id" | "status" | "agentProfile">;

/**
 * Campos de pausa da IA, sempre gravados JUNTOS: toda escrita de `aiPausedUntil` passa por aqui. `byAgentId` só na
 * pausa feita por agente pela REST (`setAiPausedCore`); qualquer outra escrita (pessoa pausou, assumiu, repasse,
 * devolver à IA, desfazer) limpa a marca, então o agente nunca retoma uma pausa que não é dele
 * (`lib/restAgentOwnership.assertAgentMayResumeAi`). `info` só na pausa por resposta humana (`lib/humanHold.ts`):
 * qualquer outra escrita limpa `aiPauseInfo`.
 */
export function aiPauseFields(
  until: number | undefined,
  byAgentId?: Id<"teamMembers">,
  info?: Doc<"conversations">["aiPauseInfo"]
): {
  aiPausedUntil: number | undefined;
  aiPausedByAgentId: Id<"teamMembers"> | undefined;
  aiPauseInfo: Doc<"conversations">["aiPauseInfo"];
  aiAutoReturnAt: undefined;
} {
  return {
    aiPausedUntil: until,
    aiPausedByAgentId: until !== undefined ? byAgentId : undefined,
    aiPauseInfo: until !== undefined ? info : undefined,
    // Pausa nova ou retirada: a promessa de volta anterior (`lib/assumeIdle.ts`) não vale mais.
    aiAutoReturnAt: undefined,
  };
}

type HoldFields = Pick<Doc<"conversations">, "aiPausedUntil" | "aiPauseInfo">;

/**
 * Até quando vale a espera por resposta humana: o prazo próprio (`aiPauseInfo.heldUntil`, quando há uma pausa de
 * agente por baixo) ou a própria pausa. `undefined` = não há marca.
 */
export function humanReplyHeldUntil(conversation: HoldFields): number | undefined {
  if (conversation.aiPauseInfo?.source !== "human_reply") return undefined;
  return conversation.aiPauseInfo.heldUntil ?? conversation.aiPausedUntil;
}

/** Espera VIVA por resposta humana (`lib/humanHold.ts`): a pausa vale e o prazo da resposta não venceu. */
export function isHumanReplyHeld(conversation: HoldFields, now: number): boolean {
  return isAiPaused(conversation.aiPausedUntil, now) && (humanReplyHeldUntil(conversation) ?? 0) > now;
}

/** A pausa indefinida é SÓ a da resposta humana (não há "assumir", repasse ou pausa de alguém por baixo)? */
export function isPauseOwnedByReply(
  conversation: Pick<Doc<"conversations">, "aiPauseInfo" | "aiPausedByAgentId">
): boolean {
  const info = conversation.aiPauseInfo;
  return info !== undefined && info.heldUntil === undefined && conversation.aiPausedByAgentId === undefined;
}

export function isAiPaused(aiPausedUntil: number | undefined, now?: number): boolean {
  if (aiPausedUntil === undefined) return false;
  if (now === undefined) return aiPausedUntil >= Number.MAX_SAFE_INTEGER;
  return aiPausedUntil > now;
}

/** Primeiro atendente ativo que cobre canal (config) e funil do lead (mesma regra de `findAttendantForConversation`). */
export function pickAttendantFor(
  members: AiMember[],
  conversation: { channelConfigId?: Doc<"conversations">["channelConfigId"] },
  lead: { boardId?: Doc<"leads">["boardId"] } | null
): AiMember | null {
  for (const member of members) {
    const profile = member.agentProfile;
    if (member.status !== "active" || profile?.kind !== "attendant") continue;
    if (
      profile.channelConfigIds &&
      profile.channelConfigIds.length > 0 &&
      (!conversation.channelConfigId || !profile.channelConfigIds.includes(conversation.channelConfigId))
    ) {
      continue;
    }
    if (lead && profile.boardIds && profile.boardIds.length > 0 && !profile.boardIds.includes(lead.boardId as any)) {
      continue;
    }
    return member;
  }
  return null;
}

export function conversationAiMode(input: {
  org: AiModeOrg;
  aiMembers: AiMember[];
  conversation: Pick<
    Doc<"conversations">,
    "kind" | "channel" | "channelConfigId" | "channelProvider" | "aiPausedUntil" | "botSuspicion"
  > & { contactRelation?: ContactRelation };
  lead: Pick<Doc<"leads">, "boardId" | "assignedTo" | "handoffState"> | null;
  contact: { aiOptOut?: boolean; relation?: ContactRelation } | null;
  now?: number;
}): ConversationAiMode {
  const { org, conversation, lead, contact } = input;
  const cfg = org?.settings?.aiConfig;
  // orgAiActive: enabled + aceite LGPD.
  if (!cfg || cfg.enabled !== true || cfg.lgpdAck === undefined) return "off";
  const paused = isAiPaused(conversation.aiPausedUntil, input.now);

  // Sala de grupo: aqui só se sabe o "desligado" (flag da org, undefined = OFF).
  // Com a flag ligada o agente de grupo ainda depende do doc do grupo
  // (monitorado, modo menção, aceites) e só responde quando é mencionado: isso
  // a lista não lê. Por isso a linha da lista usa `listAiMode`, que devolve
  // `null` para grupo (sem indicador e fora do filtro de IA).
  if (conversation.kind === "group") return !paused && cfg.groupAgentEnabled === true ? "auto" : "off";

  if (cfg.attendantEnabled === false) return "off";
  // PR1: contato fora do comercial (mesma condição 0b de `evaluateEligibility`).
  if (isOffBusiness(effectiveRelation(contact, conversation))) return "off";
  if (
    conversation.channel !== "whatsapp" &&
    conversation.channel !== "instagram" &&
    conversation.channel !== "messenger"
  ) {
    return "off";
  }
  // Instagram/Messenger só com o módulo da org ligado (a saúde da conexão da
  // Página e o `status` do número não são lidos aqui: leitura por conta).
  if (
    (conversation.channel === "instagram" || conversation.channel === "messenger") &&
    !modulesOf(org as Parameters<typeof modulesOf>[0]).metaMessaging
  ) {
    return "off";
  }
  if (conversation.channelProvider === "bridge" && cfg.bridgeAiAck === undefined) return "off";

  const agent = pickAttendantFor(input.aiMembers, conversation, lead);
  if (!agent || agent.agentProfile?.kind !== "attendant") return "off";

  // "Só classificar": pausa, repasse pendente e lead de humano não derrubam (o humano
  // está na conversa); suspeita de robô aberta e opt-out (LGPD) continuam valendo.
  const classify = agent.agentProfile.mode === "classify";
  if (!classify) {
    if (paused) return "off";
    if (lead?.handoffState && lead.handoffState.status !== "completed") return "off";
  }
  if (conversation.botSuspicion && conversation.botSuspicion.clearedAt === undefined) return "off";
  if (!classify && lead?.assignedTo !== undefined && lead.assignedTo !== agent._id) return "off";
  if (contact?.aiOptOut === true) return "off";

  if (classify) return "classify";
  return agent.agentProfile.mode === "autopilot" ? "auto" : "suggest";
}

/**
 * Estado da IA para a LINHA da lista e para o filtro `ai`: igual a
 * `conversationAiMode` em conversa 1 a 1 e `null` em grupo (o agente de grupo
 * depende do doc do grupo, que a lista não lê; dizer "IA respondendo" em todo
 * grupo da org seria falso). `null` = sem indicador e fora dos dois lados do filtro.
 */
export function listAiMode(input: Parameters<typeof conversationAiMode>[0]): ConversationAiMode | null {
  if (input.conversation.kind === "group") return null;
  return conversationAiMode(input);
}
