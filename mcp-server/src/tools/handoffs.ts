import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { pageLimit } from "../utils.js";

export function registerHandoffTools(
  server: McpServer,
  client: HnbCrmClient
) {
  server.tool(
    "crm_request_handoff",
    "Request an AI-to-human handoff for a lead. Used when the AI agent determines a human team member should take over — for example, when a deal reaches negotiation stage or the customer asks for a human. Provide a reason and optional summary of the conversation so far. While the handoff waits for a person, agent keys cannot write to the customer (409 human_owns_conversation with handoffPending=true): tell the customer you are calling someone BEFORE this call, and use internal notes after it.",
    {
      leadId: z.string().describe("ID of the lead to hand off"),
      reason: z.string().describe("Why the handoff is needed"),
      toMemberId: z
        .string()
        .optional()
        .describe("Specific team member to hand off to (optional)"),
      summary: z
        .string()
        .optional()
        .describe("Summary of conversation and context for the human"),
      suggestedActions: z
        .array(z.string())
        .optional()
        .describe("Suggested next steps for the human"),
    },
    { title: "Request handoff", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async (args) => {
      const result = await client.post("/api/v1/leads/handoff", args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_list_handoffs",
    "List handoff requests, optionally filtered by status (pending, accepted, rejected or canceled). Useful for monitoring the AI-to-human handoff queue. Each item carries `origin`: human, ai_keyword, ai_tool, ai_failure or bot_suspect (v0.65 anti-bot guardrail — the built-in attendant stopped replying because the other side looks like a bot and wants a human to verify). Returns { handoffs, hasMore, nextCursor }: 50 per page by default (max 200); when hasMore is true, call again with cursor=nextCursor. Filter by conversationId or leadId for the handoffs of one record. Incremental sync: since (ms or ISO) returns handoffs created OR resolved from that instant, oldest change first; the answer has syncedUntil: once hasMore is false, use it as the next since (at-least-once: dedupe by _id). A malformed conversationId/leadId = 400.",
    {
      status: z
        .enum(["pending", "accepted", "rejected", "canceled"])
        .optional()
        .describe("Filter by handoff status"),
      conversationId: z.string().optional().describe("Only handoffs of this conversation"),
      leadId: z.string().optional().describe("Only handoffs of this lead"),
      since: z
        .union([z.number(), z.string()])
        .optional()
        .describe("Created or resolved from this instant (epoch ms or ISO 8601), ascending"),
      limit: z.number().int().positive().optional().describe("Page size (default 50, max 200)"),
      cursor: z.string().optional().describe("nextCursor from the previous page"),
    },
    { title: "List handoffs", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      const params: Record<string, string> = { limit: pageLimit(args.limit, 200) };
      if (args.cursor) params.cursor = args.cursor;
      if (args.status) params.status = args.status;
      if (args.conversationId) params.conversationId = args.conversationId;
      if (args.leadId) params.leadId = args.leadId;
      if (args.since !== undefined) params.since = String(args.since);
      const result = await client.get("/api/v1/handoffs", params);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_accept_handoff",
    "Accept a pending handoff request, taking ownership of the lead. An act of a person: an agent key (every AI member key, and human keys created as agent) gets HTTP 403 code human_ack_required. The one exception is an AI member resolving a handoff that ANOTHER member addressed to it (toMemberId = the AI member). Even then, accepting is refused (409 human_owns_conversation) while the lead belongs to a person other than the one who requested the handoff. Optionally add notes about the acceptance.",
    {
      handoffId: z.string().describe("ID of the handoff to accept"),
      notes: z.string().optional().describe("Notes about accepting the handoff"),
    },
    { title: "Accept handoff", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async (args) => {
      const result = await client.post("/api/v1/handoffs/accept", args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_reject_handoff",
    "Reject a pending handoff request with optional feedback. The lead stays with the current owner. On a handoff with origin bot_suspect, rejecting means \"the other side is a real person\": the bot suspicion is cleared, the bot tag is removed from the lead and the conversation goes back to the AI attendant — only a person does it. For any handoff this is an act of a person: an agent key (every AI member key, and human keys created as agent) gets HTTP 403 code human_ack_required, except an AI member declining a handoff that ANOTHER member addressed to it.",
    {
      handoffId: z.string().describe("ID of the handoff to reject"),
      notes: z.string().optional().describe("Reason for rejecting the handoff"),
    },
    { title: "Reject handoff", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async (args) => {
      const result = await client.post("/api/v1/handoffs/reject", args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );
}
