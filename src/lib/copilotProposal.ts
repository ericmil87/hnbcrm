import { t } from "@lingui/core/macro";
import { defineCopy } from "@/i18n/defineCopy";

/**
 * Rules of the Copilot proposal cards (`pendingActions`) that depend on the tool, plus what to tell
 * the person when a card leaves the list or is confirmed.
 */

export interface ProposalAct {
  /** Name of the act on the confirm button. */
  confirm: string;
  /** Second button, when "Cancelar" would be read as the act itself. */
  dismiss: string;
  /** Deletes or cancels something. */
  danger: boolean;
}

/** One entry per tool that creates a proposal (the test compares with `PROPOSAL_LABELS` of the backend). */
export const PROPOSAL_ACTS: Readonly<Record<string, Partial<ProposalAct>>> = defineCopy(() => {
  const save = { confirm: t`Gravar` };
  const keepIt = t`Não cancelar`;
  return {
    deleteLead: { confirm: t`Excluir`, danger: true },
    moveLeadsBatch: { confirm: t`Mover` },
    cancelCampaign: { confirm: t`Cancelar campanha`, dismiss: keepIt, danger: true },
    sendGroupMessage: { confirm: t`Publicar` },
    activateGroupPost: { confirm: t`Ativar` },
    sendCustomerReply: { confirm: t({ message: "Enviar", context: "enviar mensagem ao cliente" }) },
    instructAttendant: { confirm: t`Instruir` },
    acceptHandoff: { confirm: t`Assumir` },
    regenerateAiReply: { confirm: t`Gerar de novo` },
    updateAttendantPersona: save,
    updateAttendantKnowledge: save,
    setAttendantMode: save,
    setAttendantHours: save,
    setHandoffRules: save,
    setFollowUpSettings: save,
    setAiFeatures: save,
    bookAppointment: { confirm: t`Marcar` },
    rescheduleAppointment: { confirm: t`Remarcar` },
    cancelAppointment: { confirm: t`Cancelar horário`, dismiss: keepIt, danger: true },
    approveAppointment: { confirm: t`Aprovar` },
    rejectAppointment: { confirm: t`Recusar`, danger: true },
    setAppointmentStatus: save,
    undoAppointmentChange: { confirm: t`Desfazer` },
    closeResourceDay: { confirm: t`Fechar agenda` },
    reopenResourceDay: { confirm: t`Reabrir agenda` },
    resolveAgendaConflict: { confirm: t`Resolver` },
  };
});

/** `resolveAgendaConflict` moves or cancels the appointment; only the server text tells which. */
// eslint-disable-next-line lingui/no-unlocalized-strings -- matched against the server text, never shown from here
export const CONFLICT_CANCEL_PREFIX = "Resolver o conflito cancelando ";

export function proposalActOf(tool: string, preview: string): ProposalAct {
  const key =
    tool === "resolveAgendaConflict" && preview.startsWith(CONFLICT_CANCEL_PREFIX) ? "cancelAppointment" : tool;
  const act = Object.prototype.hasOwnProperty.call(PROPOSAL_ACTS, key) ? PROPOSAL_ACTS[key] : undefined;
  return {
    confirm: act?.confirm ?? t`Confirmar`,
    dismiss: act?.dismiss ?? t`Cancelar`,
    danger: act?.danger ?? false,
  };
}

/** First line of the card: its accessible name and the title of its notice. */
export function proposalTitle(preview: string): string {
  return preview.split("\n", 1)[0].trim();
}

/** Slack for a device clock slightly behind the server. */
const CLOCK_SLACK_MS = 2_000;
/** The expiry job runs at `expiresAt`, so a live screen sees the card leave within seconds. */
const EXPIRY_SEEN_WITHIN_MS = 60_000;

/**
 * Why a card left the list without the person acting on it here. Before `expiresAt` it was resolved
 * elsewhere (Telegram, another tab, the Copilot): `null`, nothing to say. Long after it, the device
 * was asleep or offline and the action may well have been executed elsewhere: `"closed"`, because
 * "expired, ask again" could make the person repeat it.
 */
export function goneReason(expiresAt: number, now: number): "expired" | "closed" | null {
  if (now < expiresAt - CLOCK_SLACK_MS) return null;
  return now <= expiresAt + EXPIRY_SEEN_WITHIN_MS ? "expired" : "closed";
}

const TOAST_MAX_CHARS = 80;

/** A result too long for a toast, or of a batch (who was left out matters), stays on the screen. */
export function keepsResult(tool: string, message: string): boolean {
  return tool === "moveLeadsBatch" || message.includes("\n") || message.length > TOAST_MAX_CHARS;
}
