import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { successResult } from "../utils.js";

/** Inbox actions on one conversation: the same operations as the app's buttons. */
export function registerInboxTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_mark_conversation_read",
    "Mark a conversation as read (zeroes its unread counter, like opening it in the app). VISIBLE TO THE CUSTOMER: like opening it in the app, this sends READ RECEIPTS for the new messages (blue ticks on WhatsApp), so the customer sees their message was read; only mark it read when the conversation was really handled or a reply is coming. Call it after you handled the conversation so it leaves the unread queue (crm_list_conversations unread=true). Returns { success, cleared }. Another organization's or an invisible conversation is a 404.",
    { conversationId: z.string().describe("Conversation ID") },
    { title: "Mark conversation as read", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async (args) => successResult(await client.post("/api/v1/conversations/read", args))
  );

  server.tool(
    "crm_archive_conversation",
    "Archive a conversation (it leaves the active inbox; a new customer message brings it back) or unarchive it with archived=false. Nothing is sent to the customer. An agent key cannot archive or unarchive a conversation a person took over, nor unarchive one while a handoff waits for a person: HTTP 409 code human_owns_conversation (follow nextStep). Returns { success, archived, changed }. Requires inbox:reply.",
    {
      conversationId: z.string().describe("Conversation ID"),
      archived: z.boolean().optional().describe("true (default) = archive; false = unarchive"),
    },
    { title: "Archive conversation", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => successResult(await client.post("/api/v1/conversations/archive", args))
  );

  server.tool(
    "crm_assume_conversation",
    "Take a conversation. With a HUMAN member's key it is the app's \"Assume\": the built-in AI attendant is paused on it and the lead is assigned to that person (mode \"assumed\"). With an agent key (AI member, or a person's key created to act as an agent) it makes the agent the conversation's assignee (mode \"assigned\", needs the departments module) WITHOUT pausing the built-in attendant — to stop it from answering too, call crm_pause_conversation_ai; to hand the customer to a person use crm_request_handoff (tell the customer BEFORE it: while the handoff waits for a person, your messages to the customer are refused; internal notes still work). An agent key NEVER takes a conversation from a person: HTTP 409 code human_owns_conversation (with ownerMemberId and nextStep) when another person is the conversation's assignee, or the lead is with a person and the AI is paused — leave an internal note or ask for a handoff instead. Requires inbox:reply.",
    { conversationId: z.string().describe("Conversation ID") },
    { title: "Take over conversation", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => successResult(await client.post("/api/v1/conversations/assume", args))
  );

  server.tool(
    "crm_get_conversation_ai_state",
    "Read whether the built-in AI attendant is acting on a conversation BEFORE you answer it, so you do not reply on top of it: mode (auto = answers alone, suggest = drafts for a human, classify = only tags, off), paused, who holds the lead and the conversation, the handoff status and the last AI run (status, reason, at). pauseSource \"human_reply\" means a person on the team typed a reply and the AI is waiting: do not write to the customer. Returns 404 for an unknown or invisible conversation.",
    { conversationId: z.string().describe("Conversation ID") },
    { title: "Get conversation AI state", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => successResult(await client.get("/api/v1/conversations/ai-state", { conversationId: args.conversationId }))
  );

  server.tool(
    "crm_pause_conversation_ai",
    "Pause the built-in AI attendant on ONE conversation (it stops answering there until resumed) or resume it with paused=false. Use it when you or a human take over a conversation. An agent key may only RESUME a pause an agent made: when a person holds the lead or the conversation, or a person paused it, resuming is HTTP 409 code human_owns_conversation (ownerMemberId) — do not insist. While the AI is waiting after a team reply (pauseSource \"human_reply\"), an agent key can neither pause nor resume, even a pause it made itself: HTTP 409 with humanReplied true and heldUntil. Pausing and resuming by an agent key are audited. Returns { success, paused, changed }. Requires inbox:reply.",
    {
      conversationId: z.string().describe("Conversation ID"),
      paused: z.boolean().optional().describe("true (default) = pause; false = resume"),
    },
    { title: "Pause conversation AI", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => successResult(await client.post("/api/v1/conversations/ai-pause", args))
  );
}
