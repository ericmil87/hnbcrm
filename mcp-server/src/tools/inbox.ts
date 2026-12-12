import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { successResult } from "../utils.js";

/** Inbox actions on one conversation: the same operations as the app's buttons. */
export function registerInboxTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_mark_conversation_read",
    "Mark a conversation as read (zeroes its unread counter, like opening it in the app). Call it after you handled the conversation so it leaves the unread queue (crm_list_conversations unread=true). Returns { success, cleared }. Another organization's or an invisible conversation is a 404.",
    { conversationId: z.string().describe("Conversation ID") },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => successResult(await client.post("/api/v1/conversations/read", args))
  );

  server.tool(
    "crm_archive_conversation",
    "Archive a conversation (it leaves the active inbox; a new customer message brings it back) or unarchive it with archived=false. Nothing is sent to the customer. Returns { success, archived, changed }. Requires inbox:reply.",
    {
      conversationId: z.string().describe("Conversation ID"),
      archived: z.boolean().optional().describe("true (default) = archive; false = unarchive"),
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => successResult(await client.post("/api/v1/conversations/archive", args))
  );

  server.tool(
    "crm_assume_conversation",
    "Take a conversation. With a HUMAN member's key it is the app's \"Assume\": the built-in AI attendant is paused on it and the lead is assigned to that person (mode \"assumed\"). With an AI agent's key it makes the agent the conversation's assignee (mode \"assigned\", needs the departments module) WITHOUT pausing the built-in attendant — to stop it from answering too, call crm_pause_conversation_ai; to hand the customer to a person use crm_request_handoff. Requires inbox:reply.",
    { conversationId: z.string().describe("Conversation ID") },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => successResult(await client.post("/api/v1/conversations/assume", args))
  );

  server.tool(
    "crm_get_conversation_ai_state",
    "Read whether the built-in AI attendant is acting on a conversation BEFORE you answer it, so you do not reply on top of it: mode (auto = answers alone, suggest = drafts for a human, classify = only tags, off), paused, who holds the lead and the conversation, the handoff status and the last AI run (status, reason, at). Returns 404 for an unknown or invisible conversation.",
    { conversationId: z.string().describe("Conversation ID") },
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => successResult(await client.get("/api/v1/conversations/ai-state", { conversationId: args.conversationId }))
  );

  server.tool(
    "crm_pause_conversation_ai",
    "Pause the built-in AI attendant on ONE conversation (it stops answering there until resumed) or resume it with paused=false. Use it when you or a human take over a conversation. Returns { success, paused, changed }. Requires inbox:reply.",
    {
      conversationId: z.string().describe("Conversation ID"),
      paused: z.boolean().optional().describe("true (default) = pause; false = resume"),
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => successResult(await client.post("/api/v1/conversations/ai-pause", args))
  );
}
