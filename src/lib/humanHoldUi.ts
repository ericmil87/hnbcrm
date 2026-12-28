/**
 * Screen rules for "the AI waits when the team replies" (backend: `convex/lib/humanHold.ts`, `convex/humanHold.ts`).
 * No `aiPauseInfo` (option off) = `null` everywhere, so the UI stays as it was.
 */
import { t } from "@lingui/core/macro";
import {
  humanReplyHeldUntil,
  isHumanReplyHeld,
  isPauseOwnedByReply,
} from "../../convex/lib/conversationAiMode";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import { formatTime } from "@/lib/format";
import { aiStateReasonLabel } from "@/lib/aiStateReasons";

/** Conversation fields the hold is read from (`getConversationById` / `getConversations`). */
export interface HumanHoldFields {
  aiPausedUntil?: number | null;
  aiPausedByAgentId?: string | null;
  aiPauseInfo?: Doc<"conversations">["aiPauseInfo"] | null;
  /** Only `getConversationById`, and only for replies sent from the app. */
  aiPauseByName?: string | null;
}

export interface HumanHold {
  /** When the hold ends. `Number.MAX_SAFE_INTEGER` = until someone returns the conversation. */
  until: number;
  indefinite: boolean;
  via: "app" | "device";
  byName?: string;
  /** "Voltar agora" applies: the pause belongs to the reply alone (no agent pause underneath). */
  canResume: boolean;
}

/** The live hold of a conversation, or `null`. */
export function humanHoldOf(conversation: HumanHoldFields, now: number): HumanHold | null {
  const fields = {
    aiPausedUntil: conversation.aiPausedUntil ?? undefined,
    aiPauseInfo: conversation.aiPauseInfo ?? undefined,
  };
  if (!fields.aiPauseInfo || !isHumanReplyHeld(fields, now)) return null;
  const until = humanReplyHeldUntil(fields)!;
  return {
    until,
    indefinite: until >= Number.MAX_SAFE_INTEGER,
    via: fields.aiPauseInfo.via,
    byName: conversation.aiPauseByName?.trim() || undefined,
    canResume: isPauseOwnedByReply({
      aiPauseInfo: fields.aiPauseInfo,
      aiPausedByAgentId: (conversation.aiPausedByAgentId ?? undefined) as Id<"teamMembers"> | undefined,
    }),
  };
}

/** Full sentence: the bar under the header and the AI menu. */
export function holdSentence(hold: HumanHold): string {
  if (hold.indefinite) return t`IA pausada até alguém devolver`;
  const hora = formatTime(hold.until);
  if (hold.via === "device") return t`IA pausada até ${hora} porque alguém respondeu pelo celular`;
  const nome = hold.byName;
  return nome ? t`IA pausada até ${hora} porque ${nome} respondeu` : t`IA pausada até ${hora} porque alguém da equipe respondeu`;
}

/** Header button. The " · " is where the button breaks into two lines on phones. */
export function holdTriggerLabel(hold: HumanHold): string {
  if (hold.indefinite) return t`IA pausada · até devolver`;
  const hora = formatTime(hold.until);
  return t`IA pausada · até ${hora}`;
}

/** Label of the icon in the conversation list. */
export function holdListLabel(hold: HumanHold): string {
  if (hold.indefinite) return t`IA pausada até alguém devolver`;
  const hora = formatTime(hold.until);
  return t`IA pausada até ${hora}`;
}

export interface ResumeResult {
  pending: "queued" | "at_opening" | "none";
  leadHeldByPerson: boolean;
  willReply?: boolean;
  /** A customer is waiting and the AI will not answer: eligibility code (or `too_old`). */
  blockedReason?: string;
}

function blockedText(reason: string): string {
  if (reason === "opt_out") return t`Espera encerrada. A IA não vai responder porque o cliente pediu para não receber mensagens`;
  if (reason === "handoff_pendente") {
    return t`Espera encerrada. A IA não vai responder porque há um pedido de ajuda esperando alguém da equipe`;
  }
  if (reason === "janela_24h") return t`Espera encerrada. A IA não vai responder porque a janela de resposta do canal fechou`;
  if (reason === "too_old") return t`Espera encerrada. A IA não vai responder porque a mensagem é antiga`;
  const motivo = aiStateReasonLabel(reason);
  return t`Espera encerrada. A IA não vai responder: ${motivo}`;
}

/** Toast after "Voltar agora". A lead held by a person wins: the attendant will not answer it. */
export function resumeNotice(result: ResumeResult, aiMode?: string | null): { kind: "success" | "info"; text: string } {
  if (result.leadHeldByPerson) {
    return {
      kind: "info",
      text: t`Espera encerrada, mas o lead está com uma pessoa: o Atendente não responde enquanto for assim`,
    };
  }
  if (result.blockedReason) return { kind: "info", text: blockedText(result.blockedReason) };
  if (result.pending === "queued") {
    return {
      kind: "success",
      text:
        aiMode === "suggest"
          ? t`A IA vai sugerir uma resposta para a mensagem pendente`
          : t`A IA vai responder a mensagem pendente`,
    };
  }
  if (result.pending === "at_opening") {
    return { kind: "success", text: t`A IA vai responder quando o atendimento abrir` };
  }
  return { kind: "success", text: t`IA liberada nesta conversa` };
}
