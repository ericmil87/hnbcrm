import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { createWriteOptions, errorResult, successResult } from "../utils.js";

const audienceFilters = z
  .object({
    boardId: z.string().optional(),
    stageIds: z.array(z.string()).optional(),
    tags: z.array(z.string()).optional(),
    assignedTo: z.string().optional(),
    temperature: z.enum(["cold", "warm", "hot"]).optional(),
    priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
    lastActivityBefore: z.number().optional().describe("Timestamp ms — only leads inactive since before this"),
    lastActivityAfter: z.number().optional().describe("Timestamp ms — only leads active after this"),
    noContactForDays: z
      .number()
      .int()
      .min(1)
      .max(365)
      .optional()
      .describe("Only leads with no contact for at least N days (1-365). Contact = the customer's last message or the team's last message, whichever is newer. Cutoff is fixed at launch (or the scheduled start, if later)."),
    onlyOpenWindow: z.boolean().optional().describe("Only recipients with an open 24h WhatsApp window (Meta)"),
    excludeCampaignedWithinDays: z.number().optional(),
    excludeRepliedToCampaigns: z.boolean().optional(),
  })
  .describe("Segment filters (for audience.source = 'segment')");

const memberFilters = z
  .object({
    excludeAdmins: z.boolean().optional(),
    excludeExistingContacts: z.boolean().optional().describe("Drop members who already are contacts"),
    excludeCampaignedWithinDays: z.number().optional(),
    activeInGroupWithinDays: z.number().optional().describe("Only members who spoke in the group in the last N days"),
    excludeGroupChatIds: z.array(z.string()).optional().describe("Drop members who also belong to these groups"),
    includeKeys: z
      .array(z.string())
      .optional()
      .describe(
        "Only these members (participant key = `lid ?? phone`, as returned by preview-audience `members[].key`). Empty = every eligible member."
      ),
  })
  .describe("Member filters (for audience.source = 'group_members')");

/** Sending limits. The server takes the WHOLE object (a partial one is refused), so the six numbers are required. */
const pacingSchema = z
  .object({
    minDelaySec: z.number(),
    maxDelaySec: z.number(),
    batchSize: z.number(),
    batchPauseMin: z.number(),
    maxPerHour: z.number(),
    maxPerDay: z.number(),
    maxNewContactsPerDay: z.number().optional(),
    respectWarmup: z.boolean().optional(),
  })
  .strict();

export function registerCampaignTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_list_campaigns",
    "List WhatsApp bulk-messaging campaigns with status, channel and counters (sent, delivered, read, replied, failed, opted out). Requires campaigns:view.",
    {
      status: z
        .enum(["draft", "scheduled", "running", "paused", "completed", "canceled", "failed"])
        .optional()
        .describe("Filter by status"),
    },
    { title: "List campaigns", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.status) params.status = args.status;
        return successResult(await client.get("/api/v1/campaigns", params));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_get_campaign",
    "Get a campaign (content, audience, schedule, pacing limits, safety settings, stats, timeline).",
    { campaignId: z.string().describe("Campaign ID") },
    { title: "Get campaign", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.get("/api/v1/campaigns/get", { campaignId: args.campaignId }));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_campaign_report",
    "Campaign report: counters, delivery/read/reply/failure/opt-out rates, error breakdown, estimated cost, progress and timeline.",
    { campaignId: z.string().describe("Campaign ID") },
    { title: "Get campaign report", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.get("/api/v1/campaigns/report", { campaignId: args.campaignId }));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_create_campaign",
    "Create a DRAFT WhatsApp campaign. Never launches: launching requires human acknowledgements (LGPD consent, bridge ban risk) via crm_launch_campaign or the app. Text campaigns: give 2+ variants (rotated) and use {{nome}} placeholders; Meta channels reaching new numbers need an approved template (content.kind = 'template'). Requires campaigns:manage.",
    {
      name: z.string().describe("Campaign name"),
      channelConfigId: z.string().describe("WhatsApp channel (Meta or bridge) — see the app's Channels settings"),
      description: z.string().optional(),
      content: z
        .object({
          kind: z.enum(["text", "template"]),
          variants: z
            .array(z.object({ text: z.string(), attachmentFileIds: z.array(z.string()).optional() }))
            .describe("Message variants (text; spintax {a|b}; {{nome}} vars)"),
          contentType: z.enum(["text", "image", "file", "audio"]).optional(),
          template: z
            .object({
              name: z.string(),
              language: z.string(),
              category: z.string().optional(),
              headerFileId: z.string().optional(),
              headerFormat: z.string().optional(),
              bodyParams: z.array(z.object({ source: z.enum(["field", "const"]), value: z.string() })).optional(),
              bodyText: z.string().optional(),
            })
            .optional(),
        })
        .describe("Message content"),
      audience: z
        .object({
          source: z
            .enum(["segment", "import", "manual", "groups", "group_members"])
            .describe(
              "'groups' posts in the WhatsApp GROUPS themselves (one recipient per room); 'group_members' direct-messages the members of those rooms one by one (bridge channels only)"
            ),
          filters: audienceFilters.optional(),
          groupChatIds: z
            .array(z.string())
            .optional()
            .describe("Monitored groups of the SAME channel (source 'groups' or 'group_members')"),
          memberFilters: memberFilters.optional(),
          targetBoardId: z.string().optional().describe("Board where NEW numbers become leads"),
          targetStageId: z.string().optional(),
          targetTags: z.array(z.string()).optional(),
        })
        .describe("Audience definition; manual/import recipients are added with crm_add_campaign_recipients"),
      schedule: z
        .object({
          startAt: z.number().optional(),
          timezone: z.string(),
          windowStartHour: z.number(),
          windowEndHour: z.number(),
          days: z.array(z.number()),
        })
        .optional()
        .describe("Sending window (default 09–20h Mon–Fri in the org timezone)"),
      pacing: pacingSchema
        .optional()
        .describe("Sending limits (omit to use the safe defaults for the channel; hard caps are always enforced)"),
      safety: z
        .object({
          checkNumbersFirst: z.boolean().optional(),
          allowLinks: z.boolean().optional(),
          stopOnReplyRateBelow: z.number().nullable().optional(),
          stopOnDeliveryRateBelow: z.number().nullable().optional(),
          maxConsecutiveFailures: z.number().optional(),
        })
        .optional(),
      idempotencyKey: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9._:-]+$/)
        .optional()
        .describe("Optional. Reuse the same value to retry the same create safely; omitted = one is generated per call"),
    },
    { title: "Create campaign", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ idempotencyKey, ...args }) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/create", args, createWriteOptions(idempotencyKey)));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_add_campaign_recipients",
    "Add recipients to a DRAFT campaign: either `entries` (up to 500 phone numbers with optional name/vars) or a `csv` text (≤5 MB) with a column `mapping`. With csv, set dryRun=true first to validate (returns valid/invalid/duplicates/suppressed counts). Phones are normalized to E.164 (default country 55). Suppressed (opted-out) numbers are never added.",
    {
      campaignId: z.string(),
      sourceGroupChatId: z
        .string()
        .optional()
        .describe("Group these numbers came from (kept for the per-group report)"),
      entries: z
        .array(
          z.object({
            phone: z.string(),
            name: z.string().optional(),
            vars: z.record(z.string()).optional().describe("Values for {{placeholders}}"),
          }),
        )
        .max(500)
        .optional(),
      csv: z.string().optional().describe("CSV text with a header row"),
      fileId: z.string().optional().describe("Uploaded file id (fileType import_file) instead of csv text"),
      mapping: z
        .object({
          phone: z.string().describe("Header of the phone column"),
          name: z.string().optional(),
          email: z.string().optional(),
          company: z.string().optional(),
          varsColumns: z.array(z.string()).optional().describe("Extra columns exposed as {{column}} vars"),
        })
        .optional(),
      dryRun: z.boolean().optional(),
    },
    { title: "Add campaign recipients", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/recipients", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_launch_campaign",
    "Launch a draft campaign. REQUIRES explicit acknowledgements from the human operator you act for: consentAck=true (the organization has consent / legal basis to contact the list — LGPD) and, on bridge (unofficial) channels, bridgeRiskAck=true (the number can be permanently banned). If the bridge number was connected less than 3 days ago (safe-defaults returns newNumberRisk), newNumberRiskAck=true is also required — the most-banned pattern; warned, not blocked. Campaigns whose audience is 'group_members' also require groupMembersDmAck=true. Limits above the safe defaults additionally require overrideAck=true and overrideWord='ENTENDO'. Requires campaigns:full. Never set these flags without the human's explicit confirmation. Launching is an act of a PERSON: with an agent key (every AI member key, and human keys created as agent) the server refuses it with HTTP 403 code human_ack_required even with campaigns:full; leave the draft ready (crm_create_campaign, crm_add_campaign_recipients) and ask a human to launch it in the app.",
    {
      campaignId: z.string(),
      consentAck: z.boolean().describe("Human confirmed consent/legal basis for the list"),
      bridgeRiskAck: z.boolean().optional().describe("Human accepted the ban risk (bridge channels)"),
      newNumberRiskAck: z.boolean().optional().describe("Human accepted launching from a bridge number connected less than 3 days ago"),
      groupMembersDmAck: z
        .boolean()
        .optional()
        .describe(
          "REQUIRED for audience.source = 'group_members': the human accepted direct-messaging people who never started a conversation with the business — the most blocked pattern on WhatsApp"
        ),
      overrideAck: z.boolean().optional(),
      overrideWord: z.string().optional().describe("Type ENTENDO to launch above safe limits"),
      tierAtLaunch: z.string().optional().describe("Meta portfolio tier (from crm_get_whatsapp_tier)"),
    },
    { title: "Launch campaign", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/launch", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_pause_campaign",
    "Pause a running campaign (sending stops immediately; it can be resumed).",
    { campaignId: z.string(), reason: z.string().optional() },
    { title: "Pause campaign", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/pause", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_resume_campaign",
    "Resume a paused campaign (sending starts again). A campaign paused before its recipient list finished building (pauseCode 'snapshot_failed', or any pause while still 'scheduled') goes back to 'scheduled' and finishes the list before sending. Resuming is an act of a PERSON: with an agent key (every AI member key, and human keys created as agent) the server refuses it with HTTP 403 code human_ack_required; ask a human to resume it in the app. Requires campaigns:manage.",
    { campaignId: z.string() },
    { title: "Resume campaign", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/resume", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_cancel_campaign",
    "Cancel a running/paused campaign. Pending recipients are skipped; cannot be undone. Requires campaigns:full.",
    { campaignId: z.string() },
    { title: "Cancel campaign", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/cancel", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_list_opt_outs",
    "List the organization's suppression list (numbers that must never receive campaigns: inbound STOP keywords, Meta 131050, manual). Requires campaigns:view.",
    {
      search: z.string().optional().describe("Digits to search in the phone"),
      limit: z.number().optional(),
      cursor: z.string().optional(),
    },
    { title: "List opt-outs", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.search) params.search = args.search;
        if (args.limit) params.limit = String(args.limit);
        if (args.cursor) params.cursor = args.cursor;
        return successResult(await client.get("/api/v1/opt-outs", params));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_add_opt_out",
    "Add a phone (or a contact's phone) to the suppression list — the number will never receive campaigns again. Use when a customer asks not to be contacted. Requires campaigns:manage.",
    {
      phone: z.string().optional(),
      contactId: z.string().optional(),
      reason: z.string().optional(),
    },
    { title: "Add opt-out", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/opt-outs", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_list_whatsapp_templates",
    "List the Meta (Cloud API) message templates cached for a channel (name, language, category, status, quality, body text, buttons). Only APPROVED templates can be used in campaigns to new numbers. Requires campaigns:view.",
    { channelConfigId: z.string(), onlyApproved: z.boolean().optional() },
    { title: "List WhatsApp templates", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = { channelConfigId: args.channelConfigId };
        if (args.onlyApproved) params.onlyApproved = "true";
        return successResult(await client.get("/api/v1/whatsapp/templates", params));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_update_campaign",
    "Update a campaign. DRAFT campaigns accept any field in `patch`; PAUSED or SCHEDULED ones accept only description, schedule, pacing, safeMode and safety (content, audience, name and channel are rejected). WARNING: with campaigns:manage this can loosen the safety limits (pacing, caps, stop rules) of a paused campaign; only do that when a human operator asked for it. Running/finished campaigns cannot be edited. Fields use the same shapes as crm_create_campaign. Never launches or resumes. Requires campaigns:manage.",
    {
      campaignId: z.string().describe("Campaign ID"),
      patch: z
        .object({
          name: z.string().optional(),
          description: z.string().nullable().optional().describe("null clears it"),
          channelConfigId: z.string().optional(),
          content: z.record(z.any()).optional().describe("Same shape as crm_create_campaign `content`"),
          audience: z.record(z.any()).optional().describe("Same shape as crm_create_campaign `audience`"),
          schedule: z.record(z.any()).optional().describe("Same shape as crm_create_campaign `schedule`"),
          pacing: pacingSchema
            .optional()
            .describe(
              "The COMPLETE pacing object (minDelaySec, maxDelaySec, batchSize, batchPauseMin, maxPerHour, maxPerDay required): a partial one is refused. Read the current values with crm_get_campaign and change only what you need"
            ),
          safeMode: z.boolean().optional(),
          safety: z.record(z.any()).optional().describe("Same shape as crm_create_campaign `safety`"),
        })
        .strict()
        .describe("Only the fields to change; unknown fields are refused"),
    },
    { title: "Update campaign", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/update", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_delete_campaign",
    "PERMANENTLY delete a campaign and all its recipients. IRREVERSIBLE (the campaign is canceled at once and its data is purged in the background). Draft, canceled, completed and failed campaigns can be deleted (so a draft can be removed directly); a running, scheduled or paused one must be canceled first (crm_cancel_campaign). Do NOT call without explicit confirmation from a human operator; pass confirm=true only after they said yes. Requires campaigns:full.",
    {
      campaignId: z.string().describe("Campaign ID"),
      confirm: z.literal(true).describe("Must be true: a human explicitly confirmed this irreversible deletion"),
    },
    { title: "Delete campaign", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/delete", { campaignId: args.campaignId }));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_preview_campaign_audience",
    "Dry-run an audience: how many recipients a segment (filters) or group audience would reach, with a sample, before creating or editing a campaign. Sends nothing. Opted-out numbers are excluded by the preview rules. For group audiences give source 'groups' or 'group_members' plus groupChatIds (and memberFilters for members). Requires campaigns:manage.",
    {
      filters: audienceFilters.optional().describe("Segment filters (source 'segment')"),
      source: z.enum(["segment", "import", "manual", "groups", "group_members"]).optional(),
      groupChatIds: z.array(z.string()).optional(),
      memberFilters: memberFilters.optional(),
      channelConfigId: z.string().optional().describe("Channel the campaign will use"),
      scheduleStartAt: z.number().int().nonnegative().optional().describe("Timestamp ms of the draft's scheduled start; with filters.noContactForDays the cutoff reference becomes max(now, this)"),
    },
    { title: "Preview campaign audience", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/preview-audience", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_retry_failed_campaign_recipients",
    "Re-queue the failed recipients of a campaign so they are sent again. SENDS WHATSAPP MESSAGES to real customers and costs money on Meta channels: ask the human operator first and check crm_campaign_report for the error breakdown. Three cases by campaign status: (1) CANCELED is refused (duplicate the campaign instead); (2) PAUSED re-queues WITHOUT resuming: with resumeRequired=true nothing is sent until the campaign is resumed (a human in the app, or crm_resume_campaign when you were asked to); a pause with pauseCode 'plan_quota' answers resumeRequired=false because the campaign comes back by itself when the plan quota renews — do NOT call crm_resume_campaign for it; (3) COMPLETED first checks that the channel is active and the organization is not in read-only mode (refused right away otherwise, nothing re-queued), then goes back to running, so retrying a completed campaign sends messages to customers AGAIN right away. Because it sends again, retrying a COMPLETED campaign is an act of a PERSON: with an agent key (every AI member key, and human keys created as agent) the server refuses it with HTTP 403 code human_ack_required; the same applies to a campaign PAUSED with pauseCode 'plan_quota' (it resumes by itself, so re-queuing there also decides a send). Other PAUSED campaigns are allowed. When no failure is eligible it returns requeued=0 and changes nothing. Permanent Meta errors (e.g. 131026, 131047, 131050) and opted-out numbers are never re-queued. At most 500 failed recipients per call. No idempotency key: re-running only re-queues what is still failed. Returns { success, requeued, resumeRequired, pauseCode? }. Errors keep the HTTP status and body. Requires campaigns:manage.",
    { campaignId: z.string().describe("Campaign ID") },
    { title: "Retry failed campaign recipients", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/campaigns/retry-failed", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_get_campaign_safe_defaults",
    "Safe sending limits for a channel (pacing, daily caps, warm-up, bridge new-number risk): use them as the baseline when creating a campaign and read `newNumberRisk` before launching. Pass audienceSource 'groups' for the group-specific table. For Meta channels pass the portfolio tier from crm_get_whatsapp_tier. Requires campaigns:view.",
    {
      channelConfigId: z.string().describe("WhatsApp channel (id from crm_list_whatsapp_channels)"),
      tier: z.string().optional().describe("Meta portfolio tier, from crm_get_whatsapp_tier"),
      audienceSource: z.enum(["segment", "import", "manual", "groups", "group_members"]).optional(),
    },
    { title: "Get campaign safe defaults", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = { channelConfigId: args.channelConfigId };
        if (args.tier) params.tier = args.tier;
        if (args.audienceSource) params.audienceSource = args.audienceSource;
        return successResult(await client.get("/api/v1/campaigns/safe-defaults", params));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_sync_whatsapp_templates",
    "Refresh the cached Meta (Cloud API) message templates of a channel from Meta, so crm_list_whatsapp_templates shows current approval status. Calls Meta's API; does not message anyone. Meta channels only. Requires campaigns:manage.",
    { channelConfigId: z.string().describe("Meta WhatsApp channel") },
    { title: "Sync WhatsApp templates", readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/whatsapp/templates/sync", args));
      } catch (e) {
        return errorResult(e);
      }
    },
  );

  server.tool(
    "crm_get_whatsapp_tier",
    "Read the Meta portfolio messaging limit tier of a Meta channel (how many new conversations per day). Pass the result as `tier` to crm_get_campaign_safe_defaults and as `tierAtLaunch` to crm_launch_campaign. Read-only. Requires campaigns:manage or settings:manage (the handler is stricter than the route's campaigns:view).",
    { channelConfigId: z.string().describe("Meta WhatsApp channel") },
    { title: "Get WhatsApp tier", readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.get("/api/v1/whatsapp/tier", { channelConfigId: args.channelConfigId }));
      } catch (e) {
        return errorResult(e);
      }
    },
  );
}
