import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { errorResult, sendIdempotencyKey, successResult } from "../utils.js";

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
            attachmentFileIds: z.array(z.string()).optional().describe("At most 1 attachment"),
            contentType: z.enum(["text", "image", "file", "audio"]).optional(),
          })
        ),
        order: z.enum(["sequential", "random"]).describe("Required"),
        noRepeatWindow: z.number().optional().describe("Do not repeat the last N items (random)"),
      })
      .optional()
      .describe("Ready-made messages rotated by the worker (kind 'library')"),
    ai: z
      .object({
        prompt: z.string().describe("What the AI should write each time"),
        persona: z.enum(["attendant", "custom"]).optional(),
        customPersona: z.string().optional(),
        useKnowledge: z.boolean().describe("Required. Inject the attendant's knowledge into the prompt"),
        maxChars: z.number().optional(),
        requiresApproval: z
          .boolean()
          .describe(
            "Required. true = a human approves each generated text before it is published. false lets the AI publish unreviewed and requires campaigns:full"
          ),
        generateMinutesBefore: z
          .number()
          .describe("Required. Minutes before the slot to generate the text (5..1440, product default 60)"),
        onMissedApproval: z
          .enum(["skip"])
          .describe(
            "Required. 'skip' = if nobody approves in time, nothing is published. ('send' is a human decision taken in the app)"
          ),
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
    { title: "List groups", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.channelConfigId) params.channelConfigId = args.channelConfigId;
        if (args.includeRemoved) params.includeRemoved = "true";
        return successResult(await client.get("/api/v1/groups", params));
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );

  server.tool(
    "crm_get_group",
    "Get one WhatsApp group with its full participant list (name from PushName, phone, LID, admin flags, linked contact when the phone is already a contact), the AI policy for the room, the group settings and the media download policy (mediaPolicy/effectiveMedia, v0.62 — per media type: all, mentions-only, or off). Requires inbox:view_own.",
    { groupChatId: z.string().describe("Group ID (from crm_list_groups)") },
    { title: "Get group", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(
          await client.get("/api/v1/groups/get", { groupChatId: args.groupChatId })
        );
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );

  server.tool(
    "crm_send_group_message",
    "Send a message to a WhatsApp GROUP the CRM is following. This writes to a room with people from outside the company and cannot be unsent — be sure before calling. To mention members, put '@FirstName' in the text AND pass their JIDs in mentions. " +
      "With an agent key (every AI member key, and human keys created as agent) the server applies the AI send cap: HTTP 429 code send_cap with Retry-After after 5 AI messages in a row in the room without anyone else writing, or 30 per minute / 600 per hour per member (all its agent keys combined); follow nextStep, never loop. " +
      "Every call carries an idempotencyKey (generated per call when you omit it, and returned in the result or the error): to repeat the SAME send after a timeout, call again with that same idempotencyKey; within 24h it returns the first message (created=false) instead of posting twice. Requires inbox:reply.",
    {
      groupChatId: z.string(),
      content: z.string().describe("Message text"),
      mentions: z
        .array(z.string())
        .optional()
        .describe("JIDs of mentioned members (LID or phone JID, from crm_get_group participants)"),
      replyToMessageId: z.string().optional().describe("Quote this message in the room"),
      idempotencyKey: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9._:-]+$/)
        .optional()
        .describe("Optional. Reuse the key a previous call reported to repeat the SAME send safely; omitted = a new key per call"),
    },
    { title: "Send group message", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async ({ idempotencyKey: givenKey, ...body }) => {
      const idempotencyKey = sendIdempotencyKey(givenKey);
      try {
        return successResult({ ...(await client.post("/api/v1/groups/send", body, { idempotencyKey })), idempotencyKey });
      } catch (e: any) {
        return errorResult(e, { idempotencyKey });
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
    { title: "List group posts", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.status) params.status = args.status;
        if (args.channelConfigId) params.channelConfigId = args.channelConfigId;
        return successResult(await client.get("/api/v1/group-posts", params));
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );

  server.tool(
    "crm_get_group_post",
    "Get a scheduled group post: targets, schedule, content (message library or AI prompt), stats and any text waiting for approval. Requires campaigns:view.",
    { groupPostId: z.string() },
    { title: "Get group post", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(
          await client.get("/api/v1/group-posts/get", { groupPostId: args.groupPostId })
        );
      } catch (e: any) {
        return errorResult(e);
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
    { title: "Create group post", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/group-posts/create", args));
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );

  server.tool(
    "crm_pause_group_post",
    "Pause an active scheduled group post — publishing stops immediately and it can be activated again later. Requires campaigns:manage.",
    { groupPostId: z.string(), reason: z.string().optional() },
    { title: "Pause group post", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/group-posts/pause", args));
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );

  server.tool(
    "crm_approve_group_post",
    "Approve the AI-generated text waiting for review on a scheduled group post, optionally replacing it with an edited version. Once approved it is published at the slot it was generated for. Requires campaigns:manage. Approval is the human check on that text: with an agent key (every AI member key, and human keys created as agent) the server REFUSES it (HTTP 403 code human_ack_required), with or without editedText. An agent may reject the text (crm_reject_group_post) and ask a person to approve it in the app.",
    {
      groupPostId: z.string(),
      editedText: z.string().optional().describe("Publish this text instead of the generated one"),
    },
    { title: "Approve group post", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/group-posts/approve", args));
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );

  server.tool(
    "crm_get_group_messages",
    "Read the most recent messages of a WhatsApp group the CRM follows (read-only). Returns { messages, monitored } with at most `limit` messages (default 50, max 200). monitored=false comes with a `warning`: the CRM does not ingest that room, so an empty list does NOT mean nobody wrote — ask an admin to monitor it. Requires inbox:view_own.",
    {
      groupChatId: z.string().describe("Group ID (from crm_list_groups)"),
      limit: z.number().int().min(1).max(200).optional().describe("Maximum messages (default 50, max 200)"),
    },
    { title: "Get group messages", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = { groupChatId: args.groupChatId };
        if (args.limit) params.limit = String(args.limit);
        return successResult(await client.get("/api/v1/groups/messages", params));
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );

  server.tool(
    "crm_set_group_monitored",
    "Turn FOLLOWING on or off for a WhatsApp group. While followed, the CRM ingests and stores the group's messages (and media, per its media policy). monitored=false is DESTRUCTIVE: it DELETES the stored participant list (names and phones of third parties; re-following repopulates it), archives the group's conversation and the AI stops seeing the room; it requires confirm=true. Only do it when a human asked. Requires settings:manage.",
    {
      groupChatId: z.string().describe("Group ID (from crm_list_groups)"),
      monitored: z.boolean().describe("true = follow (ingest messages), false = stop following (deletes participant list)"),
      confirm: z.literal(true).optional().describe("Required (true) when monitored is false"),
    },
    { title: "Set group monitoring", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async (args) => {
      try {
        if (!args.monitored && args.confirm !== true) {
          return errorResult(
            "confirm=true is required to stop following a group (it deletes the participant list and archives the conversation)"
          );
        }
        const body = { groupChatId: args.groupChatId, monitored: args.monitored };
        return successResult(await client.post("/api/v1/groups/monitor", body));
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );

  server.tool(
    "crm_sync_groups",
    "Refresh the list of WhatsApp groups of one bridge channel from the phone (new groups appear, left groups are flagged). It does not start following any group. Requires settings:manage.",
    { channelConfigId: z.string().describe("WhatsApp channel (number) to sync") },
    { title: "Sync groups", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/groups/sync", args));
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );

  server.tool(
    "crm_update_group_post",
    "Edit a scheduled group post (name, target groups, schedule and/or content). It never changes the status: it does not activate or resume a post — a human does that in the app. A draft needs campaigns:full to be activated the first time; a paused post that has already run can be resumed with campaigns:manage, EXCEPT when its targets, schedule or content were edited by someone without campaigns:full (the member or the API key) — then only campaigns:full can reactivate it. Editing targets, content or schedule of an ACTIVE post requires campaigns:full — pause it first (crm_pause_group_post) or ask a human; with an agent key (every AI member key, and human keys created as agent) it is REFUSED even with campaigns:full (HTTP 403 code human_ack_required): pause it and leave the change ready for a person to reactivate. Changing content discards any text waiting for approval. Ended posts cannot be edited. AI content with requiresApproval=false also needs campaigns:full, and onMissedApproval 'send' is not accepted here. Requires campaigns:manage.",
    {
      groupPostId: z.string(),
      name: z.string().optional(),
      groupChatIds: z.array(z.string()).optional().describe("Replace target groups (same channel, all followed)"),
      schedule: postSchedule.optional(),
      content: postContent.optional(),
    },
    { title: "Update group post", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/group-posts/update", args));
      } catch (e: any) {
        return errorResult(e);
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
    { title: "Reject group post", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async (args) => {
      try {
        const { confirm: _confirm, ...body } = args;
        return successResult(await client.post("/api/v1/group-posts/reject", body));
      } catch (e: any) {
        return errorResult(e);
      }
    }
  );
}
