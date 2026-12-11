import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { errorResult, successResult } from "../utils.js";

const postSchedule = z
  .object({
    timezone: z.string().describe("IANA timezone, e.g. 'America/Sao_Paulo'"),
    times: z.array(z.string()).describe("Local times in HH:MM, e.g. ['12:00']"),
    days: z
      .array(z.number())
      .optional()
      .describe("ISO weekdays 1=Mon..7=Sun; omit or all seven for every day"),
    startAt: z.number().optional().describe("Timestamp ms — do not publish before this"),
    endAt: z.number().optional().describe("Timestamp ms — stop publishing after this"),
    jitterMinutes: z.number().optional().describe("Random spread around each slot"),
  })
  .describe("When the post fires");

const postContent = z
  .object({
    kind: z.enum(["library", "ai"]),
    library: z
      .object({
        items: z.array(
          z.object({
            text: z.string(),
            attachmentFileIds: z.array(z.string()).optional(),
          })
        ),
        order: z.enum(["sequential", "random"]).optional(),
        noRepeatWindow: z.number().optional().describe("Do not repeat the last N items (random)"),
      })
      .optional()
      .describe("Ready-made messages rotated by the worker (kind 'library')"),
    ai: z
      .object({
        prompt: z.string().describe("What the AI should write each time"),
        persona: z.enum(["attendant", "custom"]).optional(),
        customPersona: z.string().optional(),
        requiresApproval: z
          .boolean()
          .optional()
          .describe("Default true. Setting false lets the AI publish unreviewed — requires campaigns:full"),
        generateMinutesBefore: z.number().optional(),
        onMissedApproval: z.enum(["skip", "send"]).optional(),
      })
      .optional()
      .describe("AI-generated 'message of the day' (kind 'ai')"),
  })
  .describe("What gets published");

export function registerGroupTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_list_groups",
    "List the WhatsApp groups known to the organization's bridge channels (subject, JID, member count, whether the CRM is following the room, admin flags, last activity). Following a room is opt-in per group, so a listed group is not necessarily being ingested. Each group includes mediaPolicy (its own override per media type, or 'inherit') and effectiveMedia (the resolved all/mentions/off per image, audio, video and document) — the media download policy introduced in v0.62. Requires inbox:view_own.",
    {
      channelConfigId: z.string().optional().describe("Only groups of this WhatsApp number"),
      includeRemoved: z
        .boolean()
        .optional()
        .describe("Also list groups the number has left or been removed from"),
    },
    { readOnlyHint: true, destructiveHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.channelConfigId) params.channelConfigId = args.channelConfigId;
        if (args.includeRemoved) params.includeRemoved = "true";
        return successResult(await client.get("/api/v1/groups", params));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_get_group",
    "Get one WhatsApp group with its full participant list (name from PushName, phone, LID, admin flags, linked contact when the phone is already a contact), the AI policy for the room, the group settings and the media download policy (mediaPolicy/effectiveMedia, v0.62 — per media type: all, mentions-only, or off). Requires inbox:view_own.",
    { groupChatId: z.string().describe("Group ID (from crm_list_groups)") },
    { readOnlyHint: true, destructiveHint: false },
    async (args) => {
      try {
        return successResult(
          await client.get("/api/v1/groups/get", { groupChatId: args.groupChatId })
        );
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_send_group_message",
    "Send a message to a WhatsApp GROUP the CRM is following. This writes to a room with people from outside the company and cannot be unsent — be sure before calling. To mention members, put '@FirstName' in the text AND pass their JIDs in mentions. Requires inbox:view_own.",
    {
      groupChatId: z.string(),
      content: z.string().describe("Message text"),
      mentions: z
        .array(z.string())
        .optional()
        .describe("JIDs of mentioned members (LID or phone JID, from crm_get_group participants)"),
      replyToMessageId: z.string().optional().describe("Quote this message in the room"),
    },
    { destructiveHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/groups/send", args));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_list_group_posts",
    "List the scheduled group posts ('every day at noon the assistant posts in group X'): status, schedule in words, target rooms, next run and counters. Requires campaigns:view.",
    {
      status: z.enum(["draft", "active", "paused", "ended"]).optional(),
      channelConfigId: z.string().optional(),
    },
    { readOnlyHint: true, destructiveHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.status) params.status = args.status;
        if (args.channelConfigId) params.channelConfigId = args.channelConfigId;
        return successResult(await client.get("/api/v1/group-posts", params));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_get_group_post",
    "Get a scheduled group post: targets, schedule, content (message library or AI prompt), stats and any text waiting for approval. Requires campaigns:view.",
    { groupPostId: z.string() },
    { readOnlyHint: true, destructiveHint: false },
    async (args) => {
      try {
        return successResult(
          await client.get("/api/v1/group-posts/get", { groupPostId: args.groupPostId })
        );
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_create_group_post",
    "Create a scheduled group post as a DRAFT. It NEVER publishes on its own and this tool cannot activate it: turning it on makes the CRM write by itself in real WhatsApp groups, so it is a human decision taken in the app (campaigns:full). All target groups must be followed rooms of the SAME WhatsApp number. Requires campaigns:manage.",
    {
      name: z.string().describe("Name of the routine, e.g. 'Bom dia da manhã'"),
      groupChatIds: z.array(z.string()).describe("Target groups (same channel, all followed)"),
      schedule: postSchedule,
      content: postContent,
    },
    { destructiveHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/group-posts/create", args));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_pause_group_post",
    "Pause an active scheduled group post — publishing stops immediately and it can be activated again later. Requires campaigns:manage.",
    { groupPostId: z.string(), reason: z.string().optional() },
    { destructiveHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/group-posts/pause", args));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_approve_group_post",
    "Approve the AI-generated text waiting for review on a scheduled group post, optionally replacing it with an edited version. Once approved it is published at the slot it was generated for. Requires campaigns:manage.",
    {
      groupPostId: z.string(),
      editedText: z.string().optional().describe("Publish this text instead of the generated one"),
    },
    { destructiveHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/group-posts/approve", args));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_get_group_messages",
    "Read the most recent messages of a WhatsApp group the CRM follows (read-only). Returns at most `limit` messages (default 50, max 200). Requires inbox:view_own.",
    {
      groupChatId: z.string().describe("Group ID (from crm_list_groups)"),
      limit: z.number().int().min(1).max(200).optional().describe("Maximum messages (default 50, max 200)"),
    },
    { readOnlyHint: true, destructiveHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = { groupChatId: args.groupChatId };
        if (args.limit) params.limit = String(args.limit);
        return successResult(await client.get("/api/v1/groups/messages", params));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_set_group_monitored",
    "Turn FOLLOWING on or off for a WhatsApp group. While a group is followed the CRM ingests and stores its messages (and media, per the group's media policy); unfollowing stops ingestion and the AI stops seeing the room. This changes what data the CRM keeps about people in the group, so only do it when asked. Requires settings:manage.",
    {
      groupChatId: z.string().describe("Group ID (from crm_list_groups)"),
      monitored: z.boolean().describe("true = follow (ingest messages), false = stop following"),
    },
    { destructiveHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/groups/monitor", args));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_sync_groups",
    "Refresh the list of WhatsApp groups of one bridge channel from the phone (new groups appear, left groups are flagged). It does not start following any group. Requires settings:manage.",
    { channelConfigId: z.string().describe("WhatsApp channel (number) to sync") },
    { destructiveHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/groups/sync", args));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_update_group_post",
    "Edit a scheduled group post (name, target groups, schedule and/or content). It never changes the status: a draft or paused post stays that way until a human activates it in the app (campaigns:full), and an already active post keeps running with the new settings. Changing content discards any text waiting for approval. Ended posts cannot be edited. AI content with requiresApproval=false needs campaigns:full. Requires campaigns:manage.",
    {
      groupPostId: z.string(),
      name: z.string().optional(),
      groupChatIds: z.array(z.string()).optional().describe("Replace target groups (same channel, all followed)"),
      schedule: postSchedule.optional(),
      content: postContent.optional(),
    },
    { destructiveHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/group-posts/update", args));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );

  server.tool(
    "crm_reject_group_post",
    "Reject (discard) the AI-generated text waiting for review on a scheduled group post, so that slot is not published. The discarded text cannot be recovered. Requires confirm=true. Requires campaigns:manage.",
    {
      groupPostId: z.string(),
      reason: z.string().optional().describe("Why it was rejected"),
      confirm: z.literal(true).describe("Must be true: confirms discarding the pending text"),
    },
    { destructiveHint: true },
    async (args) => {
      try {
        const { confirm: _confirm, ...body } = args;
        return successResult(await client.post("/api/v1/group-posts/reject", body));
      } catch (e: any) {
        return errorResult(e.message);
      }
    }
  );
}
