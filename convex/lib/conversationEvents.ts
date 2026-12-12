/**
 * Eventos de conversa (frente M): criada, responsável mudou, arquivada/desarquivada. Payloads só com ids.
 *
 * `conversation.created` sai dos três inserts de conversa que existem fora de seed/demo: `getOrCreateConversation`
 * (`conversations.ts`, toda conversa 1:1 do produto), a sala de grupo acompanhada (`groupChats.ts`) e a conversa 1:1
 * de um membro de grupo virado lead (`lib/groupMemberLead.ts`). Guard: `contactEventsPort.test.ts`.
 */
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { scheduleWebhookEvent } from "./webhookDispatch";

export async function emitConversationCreated(
  ctx: MutationCtx,
  args: {
    organizationId: Id<"organizations">;
    conversationId: Id<"conversations">;
    kind: "direct" | "group";
    channel: string;
    leadId?: Id<"leads">;
    channelConfigId?: Id<"channelConfigs">;
  }
): Promise<void> {
  await scheduleWebhookEvent(ctx, {
    organizationId: args.organizationId,
    event: "conversation.created",
    payload: {
      conversationId: args.conversationId,
      kind: args.kind,
      channel: args.channel,
      ...(args.leadId ? { leadId: args.leadId } : {}),
      ...(args.channelConfigId ? { channelConfigId: args.channelConfigId } : {}),
    },
  });
}

export async function emitConversationAssigned(
  ctx: MutationCtx,
  args: {
    conversation: Doc<"conversations">;
    newAssignedTo: Id<"teamMembers"> | null;
    byMemberId: Id<"teamMembers">;
  }
): Promise<void> {
  const c = args.conversation;
  await scheduleWebhookEvent(ctx, {
    organizationId: c.organizationId,
    event: "conversation.assigned",
    payload: {
      conversationId: c._id,
      ...(c.leadId ? { leadId: c.leadId } : {}),
      oldAssignedTo: c.assignedTo ?? null,
      newAssignedTo: args.newAssignedTo,
      byMemberId: args.byMemberId,
    },
  });
}

export async function emitConversationArchived(
  ctx: MutationCtx,
  args: { conversation: Doc<"conversations">; archived: boolean; byMemberId: Id<"teamMembers"> }
): Promise<void> {
  const c = args.conversation;
  await scheduleWebhookEvent(ctx, {
    organizationId: c.organizationId,
    event: args.archived ? "conversation.archived" : "conversation.unarchived",
    payload: { conversationId: c._id, ...(c.leadId ? { leadId: c.leadId } : {}), byMemberId: args.byMemberId },
  });
}
