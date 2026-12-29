import { t } from "@lingui/core/macro";
import { isAiPaused } from "../../convex/lib/conversationAiMode";
import { offBusinessRelation, type ContactRelation } from "@/lib/contactRelationUi";

/**
 * "Assumir conversa" where the native attendant controls are absent (org AI off,
 * channel without attendant, bridge without risk ack). An outside agent using an
 * API key may still be writing there, and the server only refuses it once the
 * lead belongs to a person AND a conversation is paused without an end date: this
 * one, or any other non archived 1:1 of the same lead (`lib/restSendGuard`,
 * `assertLeadNotHeldByPerson`). The client cannot know every such key (a person's
 * key may act as an agent), so the control shows on every 1:1 customer
 * conversation with a lead.
 */
export interface ManualTakeoverInput {
  /** `getAiStatus` has answered: avoids flashing the control while loading. */
  aiStatusLoaded: boolean;
  /** The native AI menu is on screen; it already offers "Assumir conversa". */
  nativeControls: boolean;
  isGroup: boolean;
  hasLead: boolean;
  relation: ContactRelation | undefined;
  canReply: boolean;
  /** The pending handoff banner already offers "Assumir conversa". */
  handoffPending: boolean;
  aiPausedUntil: number | undefined;
  /** Member the lead is assigned to. */
  assignee: LeadAssignee | null | undefined;
  currentMemberId: string | undefined;
  /** `heldInOtherConversation`; `undefined` while the lead's conversations load. */
  heldElsewhere: boolean | undefined;
}

export interface LeadAssignee {
  _id: string;
  name: string;
  type: string;
  status?: string;
  removedAt?: number;
}

export type ManualTakeoverState =
  | { kind: "assume" }
  | { kind: "heldElsewhere"; mine: boolean; ownerName: string }
  | { kind: "taken"; mine: boolean; ownerName: string; heldElsewhere: boolean };

/** Without an active person on the lead the server refuses nothing. */
export function isActivePerson(member: LeadAssignee | null | undefined): member is LeadAssignee {
  return !!member && member.type === "human" && member.status !== "inactive" && member.removedAt === undefined;
}

/** Same rule as the server: another 1:1, not archived, paused without an end date. */
export function heldInOtherConversation(
  conversations: readonly { _id: string; kind?: string; archivedAt?: number; aiPausedUntil?: number }[],
  currentId: string
): boolean {
  return conversations.some(
    (c) => c._id !== currentId && c.kind !== "group" && c.archivedAt === undefined && isAiPaused(c.aiPausedUntil)
  );
}

export function manualTakeoverState(input: ManualTakeoverInput): ManualTakeoverState | null {
  if (!input.aiStatusLoaded || input.nativeControls) return null;
  if (input.isGroup || !input.hasLead || !input.canReply || input.handoffPending) return null;
  if (offBusinessRelation(input.relation)) return null;
  const owner = input.assignee;
  if (!isActivePerson(owner)) return { kind: "assume" };
  // Wait for the answer instead of showing a state that may be wrong.
  if (input.heldElsewhere === undefined) return null;
  const who = { mine: owner._id === input.currentMemberId, ownerName: owner.name };
  if (isAiPaused(input.aiPausedUntil)) return { kind: "taken", ...who, heldElsewhere: input.heldElsewhere };
  return input.heldElsewhere ? { kind: "heldElsewhere", ...who } : { kind: "assume" };
}

/** Toast after releasing this conversation: the agent may still be blocked by another one. */
export function releaseSuccessMessage(heldElsewhere: boolean): string {
  return heldElsewhere ? t`Outra conversa deste cliente continua assumida` : t`Conversa liberada para a IA`;
}
