import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { createWriteOptions, errorResult, pageLimit, successResult } from "../utils.js";

export function registerLeadTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_create_lead",
    "Create a lead for INTERNAL work (an agent or integration registering an opportunity). Never sends anything to the customer: no welcome message, no conversation, no outbound. SEARCH BEFORE YOU CREATE: find the person with crm_find_contact and pass contactId; otherwise pass `contact` and the server reuses an existing contact with the same phone (any format, normalized like WhatsApp) or e-mail before creating one (contactCreated tells which). Creating or completing a contact needs contacts:edit; without it an existing contact is reused unchanged and a new one is refused (403 contact_edit_required). `note` becomes an internal note on the lead timeline, never a message. Without boardId the lead goes to the pipeline chosen by the organization's tag routing or the default pipeline (first stage) and is NOT auto-assigned to the AI attendant; pass assignedTo to assign. Each call carries an Idempotency-Key (generated, or yours): a retry with the same key returns the first lead (replayed=true) instead of creating another. Returns { leadId, contactId?, contactCreated?, boardId, stageId?, noteActivityId?, phoneNotSaved? } (phoneNotSaved: the phone was not stored on the contact; it is in a note on the lead). To start talking to the person use crm_start_conversation. Never create a lead to get around a refusal for a customer a person is serving (409 human_owns_conversation).",
    {
      title: z.string().min(1).describe("Lead title or deal name"),
      contactId: z.string().optional().describe("Existing contact (from crm_find_contact). Do not combine with contact"),
      contact: z
        .object({
          firstName: z.string().optional(),
          lastName: z.string().optional(),
          email: z.string().optional(),
          phone: z.string().optional(),
          company: z.string().optional(),
        })
        .optional()
        .describe("Contact data when you have no contactId — an existing contact with the same phone/e-mail is reused"),
      boardId: z.string().optional().describe("Pipeline (from crm_list_boards). Default: tag routing or the default pipeline"),
      stageId: z.string().optional().describe("Stage of boardId (requires boardId). Default: first stage"),
      assignedTo: z.string().optional().describe("Team member to assign (from crm_list_team)"),
      value: z.number().optional().describe("Monetary value of the deal"),
      currency: z.string().optional().describe("Currency code of the value (e.g. BRL, USD). Default: the organization's currency"),
      priority: z
        .enum(["low", "medium", "high", "urgent"])
        .optional()
        .describe("Lead priority level"),
      temperature: z
        .enum(["cold", "warm", "hot"])
        .optional()
        .describe("How engaged the lead is"),
      tags: z.array(z.string()).optional().describe("Categorization tags"),
      customFields: z
        .record(z.any())
        .optional()
        .describe("Custom field key-value pairs (see crm_list_field_definitions)"),
      sourceId: z.string().optional().describe("Lead source ID (resource hnbcrm://lead-sources)"),
      note: z.string().max(4000).optional().describe("Internal note saved on the lead timeline (never sent to the customer)"),
      idempotencyKey: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9._:-]+$/)
        .optional()
        .describe("Optional. Reuse the same value to retry the same create safely; omitted = one is generated per call"),
      message: z
        .unknown()
        .optional()
        .describe("REMOVED: crm_create_lead no longer sends or records a first message. Passing it is an error: use note (internal) or crm_start_conversation"),
      channel: z
        .unknown()
        .optional()
        .describe("REMOVED together with message. Passing it is an error: use crm_start_conversation to talk to the customer"),
    },
    { title: "Create lead", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async ({ idempotencyKey, message, channel, ...args }) => {
      // Mudança incompatível (frente N): antes `message`/`channel` criavam conversa e boas-vindas. Descartar em
      // silêncio faria o agente achar que o cliente recebeu algo.
      if (message !== undefined || channel !== undefined) {
        return errorResult(
          new Error(
            "crm_create_lead no longer accepts message/channel: it never creates a conversation nor sends anything to the customer. Nothing was created. Call again without them (put internal context in note), then use crm_start_conversation if a human/the flow wants to message the customer."
          )
        );
      }
      const result = await client.post("/api/v1/leads/create", args, createWriteOptions(idempotencyKey));
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_list_leads",
    "List leads in the CRM, optionally filtered by board, stage, assignee or contact (contactId = the leads of one person: check it before creating a new lead for someone who already has one). Returns { leads, hasMore, nextCursor }: each lead with its current status, value, assigned team member and embedded contact (~2 KB each). Paginated: 50 per page by default (max 200); when hasMore is true, call again with cursor=nextCursor for the next page. Incremental sync: updatedSince (epoch ms or ISO 8601) returns only records changed from that instant, oldest change first, as raw records (no embedded joins); it cannot be combined with the other filters. Follow nextCursor while hasMore is true, then keep the highest updatedAt you saw for the next sync (at-least-once: dedupe by _id).",
    {
      boardId: z.string().optional().describe("Filter by board ID"),
      stageId: z.string().optional().describe("Filter by pipeline stage ID"),
      assignedTo: z
        .string()
        .optional()
        .describe("Filter by assigned team member ID"),
      contactId: z.string().optional().describe("Only the leads of this contact"),
      updatedSince: z
        .union([z.number(), z.string()])
        .optional()
        .describe("Incremental sync: only records changed from this instant (epoch ms or ISO 8601; a date alone = 00:00 of that day in the org timezone), ascending by updatedAt; not combinable with the other filters. The answer has syncedUntil: once hasMore is false, use it as the next updatedSince. At-least-once: dedupe by _id"),
      noTeamContactForDays: z
        .number()
        .int()
        .min(1)
        .max(365)
        .optional()
        .describe("Only leads with no message from the team (human or AI) for at least N days, including customers who wrote and never got an answer; requires boardId or stageId; leads with no messages at all are excluded. Open stages only; a single capped page (no cursor; the answer has truncated: true when more exist, and readCapped: true when the read itself did not cover every lead, so the list may be incomplete); not combinable with cursor, updatedSince, assignedTo or contactId"),
      limit: z.number().int().positive().optional().describe("Page size (default 50, max 200)"),
      cursor: z.string().optional().describe("nextCursor from the previous page"),
    },
    { title: "List leads", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      const params: Record<string, string> = { limit: pageLimit(args.limit, 200) };
      if (args.cursor) params.cursor = args.cursor;
      if (args.contactId) params.contactId = args.contactId;
      if (args.boardId) params.boardId = args.boardId;
      if (args.stageId) params.stageId = args.stageId;
      if (args.assignedTo) params.assignedTo = args.assignedTo;
      if (args.updatedSince !== undefined && args.updatedSince !== "") params.updatedSince = String(args.updatedSince);
      if (args.noTeamContactForDays !== undefined) params.noTeamContactForDays = String(args.noTeamContactForDays);
      const result = await client.get("/api/v1/leads", params);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_get_lead",
    "Get full details of a specific lead by its ID, including contact info, current stage, custom fields, and assignment.",
    {
      leadId: z.string().describe("The lead ID to retrieve"),
    },
    { title: "Get lead", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      const result = await client.get("/api/v1/leads/get", { id: args.leadId });
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_update_lead",
    "Update properties of an existing lead such as title, value, priority, temperature, tags, custom fields or BANT qualification. Only the fields you send change; a qualification is logged on the lead timeline and its score is recomputed from the four booleans.",
    {
      leadId: z.string().describe("ID of the lead to update"),
      title: z.string().optional().describe("New lead title"),
      value: z.number().optional().describe("New monetary value"),
      priority: z
        .enum(["low", "medium", "high", "urgent"])
        .optional()
        .describe("New priority level"),
      temperature: z
        .enum(["cold", "warm", "hot"])
        .optional()
        .describe("New temperature"),
      tags: z.array(z.string()).optional().describe("Replace tags"),
      customFields: z
        .record(z.any())
        .optional()
        .describe("Custom field key-value pairs"),
      sourceId: z.string().optional().describe("New source ID"),
      qualification: z
        .object({
          budget: z.boolean().optional().describe("Can afford the solution"),
          authority: z.boolean().optional().describe("Is the decision-maker"),
          need: z.boolean().optional().describe("Has a clear pain point"),
          timeline: z.boolean().optional().describe("Has urgency to buy"),
          score: z.number().optional().describe("Ignored: recomputed as the count of true values (0-4)"),
        })
        .nullable()
        .optional()
        .describe("BANT qualification scoring (replaces the previous one); null clears it; omitted = unchanged"),
    },
    { title: "Update lead", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async (args) => {
      const result = await client.post("/api/v1/leads/update", args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_delete_lead",
    "Permanently delete a lead from the CRM. This action cannot be undone. With an agent key, a lead a person is serving (or with a handoff waiting for a person) cannot be deleted (409 human_owns_conversation).",
    {
      leadId: z.string().describe("ID of the lead to delete"),
    },
    { title: "Delete lead", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async (args) => {
      const result = await client.post("/api/v1/leads/delete", args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_move_lead",
    "Move a lead to a different stage in the pipeline (e.g. from 'Qualification' to 'Proposal'). Use crm_list_boards to find available stage IDs. With an agent key, a lead a person is serving cannot be moved to a won/lost stage (409 human_owns_conversation).",
    {
      leadId: z.string().describe("ID of the lead to move"),
      stageId: z.string().describe("Target stage ID"),
      closedReason: z
        .string()
        .optional()
        .describe("Short reason when the target is a won/lost stage (strongly recommended for lost — feeds the loss report)"),
      lossReasonKey: z
        .enum(["price", "no_response", "chose_competitor", "timing", "not_qualified", "financing_denied", "no_matching_option", "insurance_not_accepted", "no_available_slot", "no_vacancy", "plans_changed", "shipping", "out_of_stock", "payment_method", "schedule_mismatch", "missing_feature", "out_of_area", "other"])
        .optional()
        .describe(
          "Loss reason key, stored only when the target is a lost stage (send it on every loss: it groups the loss report; add closedReason for the detail). One of: price, no_response, chose_competitor, timing, not_qualified, financing_denied, no_matching_option, insurance_not_accepted, no_available_slot, no_vacancy, plans_changed, shipping, out_of_stock, payment_method, schedule_mismatch, missing_feature, out_of_area, other"
        ),
      finalValue: z
        .number()
        .optional()
        .describe("Final deal value when closing as won/lost (overwrites the lead value)"),
    },
    { title: "Move lead", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async (args) => {
      const result = await client.post("/api/v1/leads/move-stage", args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_assign_lead",
    "Assign a lead to a team member (human or AI agent). Omit assignedTo to unassign. Use crm_list_team to find team member IDs. An agent key (every AI member key, and human keys created as agent) cannot change or clear the owner of a lead that belongs to another person: HTTP 409 code human_owns_conversation with ownerMemberId and nextStep. Leads without an owner, owned by an AI member or by the key's own member can be assigned.",
    {
      leadId: z.string().describe("ID of the lead to assign"),
      assignedTo: z
        .string()
        .optional()
        .describe("Team member ID to assign to (omit to unassign)"),
    },
    { title: "Assign lead", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async (args) => {
      const result = await client.post("/api/v1/leads/assign", args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_list_lead_sources",
    "List the lead sources configured for the organization (the valid values for a lead's source). Requires leads:view_own.",
    {},
    { title: "List lead sources", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async () => {
      try {
        return successResult(await client.get("/api/v1/lead-sources"));
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
