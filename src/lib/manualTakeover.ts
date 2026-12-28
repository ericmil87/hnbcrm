import { offBusinessRelation, type ContactRelation } from "@/lib/contactRelationUi";

/**
 * "Assumir conversa" where the native attendant controls are absent (org AI off,
 * channel without attendant, bridge without risk ack). An outside agent using an
 * API key may still be writing there, and the server only refuses it once the
 * conversation is paused AND the lead belongs to a person (`lib/restSendGuard`).
 * The client cannot know every such key (a person's key may act as an agent), so
 * the control shows on every 1:1 customer conversation with a lead.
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
  paused: boolean;
  /** Member the lead is assigned to. */
  assignee: { _id: string; name: string; type: string; status?: string; removedAt?: number } | null | undefined;
  currentMemberId: string | undefined;
}

export type ManualTakeoverState =
  | { kind: "assume" }
  | { kind: "taken"; mine: boolean; ownerName: string };

export function manualTakeoverState(input: ManualTakeoverInput): ManualTakeoverState | null {
  if (!input.aiStatusLoaded || input.nativeControls) return null;
  if (input.isGroup || !input.hasLead || !input.canReply || input.handoffPending) return null;
  if (offBusinessRelation(input.relation)) return null;
  const owner = input.assignee;
  const person =
    !!owner && owner.type === "human" && owner.status !== "inactive" && owner.removedAt === undefined;
  if (input.paused && person) {
    return { kind: "taken", mine: owner._id === input.currentMemberId, ownerName: owner.name };
  }
  return { kind: "assume" };
}
