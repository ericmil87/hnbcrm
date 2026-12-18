import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { createWriteOptions, errorResult, pageLimit, successResult } from "../utils.js";

export function registerActivityTools(
  server: McpServer,
  client: HnbCrmClient
) {
  server.tool(
    "crm_get_activities",
    "Get the activity timeline for a lead — notes, calls, emails, stage changes, assignments, and other events in reverse chronological order. Returns { activities, hasMore, nextCursor }; when hasMore is true, call again with cursor=nextCursor for older activities.",
    {
      leadId: z.string().describe("ID of the lead to get activities for"),
      limit: z
        .number()
        .optional()
        .describe("Activities per page (default 50, max 200)"),
      cursor: z.string().optional().describe("nextCursor from the previous page"),
    },
    { title: "Get activities", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = { leadId: args.leadId, limit: pageLimit(args.limit, 200) };
        if (args.cursor) params.cursor = args.cursor;
        const result = await client.get("/api/v1/activities", params);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_create_activity",
    "Log an activity on a lead — a note, phone call record, or email sent. Use this to track AI agent actions and observations on the lead timeline.",
    {
      leadId: z.string().describe("ID of the lead to log the activity on"),
      type: z
        .enum(["note", "call", "email_sent"])
        .describe("Type of activity: 'note' for observations, 'call' for phone calls, 'email_sent' for outbound emails"),
      content: z
        .string()
        .optional()
        .describe("Activity description or note content"),
      metadata: z
        .record(z.any())
        .optional()
        .describe("Additional structured data (e.g. { duration: '5min', outcome: 'voicemail' })"),
      idempotencyKey: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9._:-]+$/)
        .optional()
        .describe("Optional. Reuse the same value to retry the same create safely; omitted = one is generated per call"),
    },
    { title: "Create activity", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ idempotencyKey, ...args }) => {
      try {
        const result = await client.post("/api/v1/activities", args, createWriteOptions(idempotencyKey));
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
