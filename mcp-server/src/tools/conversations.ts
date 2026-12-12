import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmApiError, HnbCrmClient } from "../client.js";
import { pageLimit } from "../utils.js";

export function registerConversationTools(
  server: McpServer,
  client: HnbCrmClient
) {
  server.tool(
    "crm_list_conversations",
    "USE IT AS A QUEUE: unread=true lists the conversations waiting for an answer, assignedTo=me|unassigned|<memberId> the ones of a person (or nobody's), ordered by the last message (newest first); then open one with crm_get_messages, answer with crm_send_message and mark it read with crm_mark_conversation_read. Rows come in a COMPACT view by default (ids, contact/lead names, unread count, last message preview and direction, AI pause, service window) — pass view=full for the full rows. List conversations, optionally filtered by lead ID or by channel account (channelConfigId); leadId cannot be combined with the queue filters (unread, assignedTo, archived). Each conversation includes its channel (whatsapp, instagram, messenger, ...), status, and associated lead. By default only 1:1 conversations are returned — WhatsApp group rooms have no lead or contact and only appear with kind=group or kind=all. To send into a group, use crm_send_group_message, not crm_send_message. A conversation with `botSuspicion` and no `clearedAt` (v0.65) is one where the built-in AI attendant stopped replying because the other side looks like a bot — check the pending bot_suspect handoff before messaging it. `contactRelation` mirrors the contact type (personal/team/supplier/partner/automated = not a customer: the AI attendant never replies there). Returns { conversations, hasMore, nextCursor }: 50 per page by default (max 200); when hasMore is true, call again with cursor=nextCursor.",
    {
      leadId: z.string().optional().describe("Filter by lead ID"),
      channelConfigId: z
        .string()
        .optional()
        .describe("Filter by account: a WhatsApp number, Facebook Page or Instagram account (id from crm_list_whatsapp_channels)"),
      kind: z
        .enum(["direct", "group", "all"])
        .optional()
        .describe("direct (default) = 1:1 only; group = WhatsApp group rooms; all = both"),
      unread: z.boolean().optional().describe("true = only conversations with unread customer messages (the answer queue)"),
      assignedTo: z
        .string()
        .optional()
        .describe('Conversation assignee: "me" (this API key\'s member), "unassigned" or a team member id'),
      archived: z.boolean().optional().describe("true = archived conversations instead of the active ones"),
      view: z
        .enum(["compact", "full"])
        .optional()
        .describe("compact (default here) = the fields a queue needs; full = complete rows with lead and contact"),
      limit: z.number().int().positive().optional().describe("Page size (default 50, max 200)"),
      cursor: z.string().optional().describe("nextCursor from the previous page"),
    },
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      const params: Record<string, string> = { limit: pageLimit(args.limit, 200), view: args.view ?? "compact" };
      if (args.cursor) params.cursor = args.cursor;
      if (args.leadId) params.leadId = args.leadId;
      if (args.kind) params.kind = args.kind;
      if (args.channelConfigId) params.channelConfigId = args.channelConfigId;
      if (args.unread !== undefined) params.unread = String(args.unread);
      if (args.assignedTo) params.assignedTo = args.assignedTo;
      if (args.archived !== undefined) params.archived = String(args.archived);
      if (args.unread !== undefined || args.assignedTo || args.archived !== undefined) params.order = "lastMessage";
      const result = await client.get("/api/v1/conversations", params);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_get_messages",
    "Retrieve the messages of a conversation thread, MOST RECENT first: a page holds the latest messages not read yet, in chronological order inside the page (default 50, max 200). Returns { messages, hasMore, nextCursor }; to read older messages call again with cursor=nextCursor. An unknown conversation (or one you cannot see) is an error with status 404. Includes both customer messages and internal notes. Also works for a WhatsApp group room's conversation (its id is group.conversationId from crm_get_group). On a group, metadata.mediaDeferred marks an attachment the media policy chose not to download (v0.62) and metadata.mediaPurged marks one later removed by storage cleanup — crm_list_groups/crm_get_group do not expose these. When the organization has the optional translation module on (v0.80), each message may carry translatedText (the version in the team's language) and metadata.translation ({ status, role, sourceLang, targetLang, engine, ... }); `content` is ALWAYS the text that travelled the channel, in the customer's language, so read translatedText for the team-language view.",
    {
      conversationId: z.string().describe("The conversation ID"),
      limit: z.number().int().positive().optional().describe("Messages per page (default 50, max 200)"),
      cursor: z.string().optional().describe("nextCursor from the previous page (older messages)"),
    },
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      const params: Record<string, string> = { conversationId: args.conversationId, limit: pageLimit(args.limit, 200) };
      if (args.cursor) params.cursor = args.cursor;
      const result = await client.get("/api/v1/conversations/messages", params);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_send_message",
    "Send a message in a conversation (text and/or attachments: upload first with crm_upload_file and pass the fileIds in attachments). Can be a customer-facing reply or an internal note visible only to team members. Use isInternal=true for notes between team members. On Instagram and Messenger conversations the Meta service window applies: replies are allowed for 24 hours after the contact's last message (7 days when the conversation came from an ad); outside it the message is stored as failed and nothing is sent. Those channels carry plain text only (no markdown) and there are no templates. With the optional translation module on (v0.80) you can write in the team's language and set `language` to \"auto\" (translate to the conversation's language), \"off\" (send exactly as written) or a language code such as \"es\" to force the outgoing language; omitted = the conversation's own behaviour. Internal notes are never translated.",
    {
      conversationId: z.string().describe("The conversation ID to send to"),
      content: z.string().describe("Message content"),
      isInternal: z
        .boolean()
        .optional()
        .describe("If true, message is an internal note (not visible to customer)"),
      contentType: z
        .string()
        .optional()
        .describe("Content type (default: text)"),
      language: z
        .string()
        .regex(/^(auto|off|[a-z]{2,3}(-[A-Za-z]{2,4})?)$/, 'Use "auto", "off" or a language code such as es, en, pt-BR')
        .optional()
        .describe('Translation of the outgoing text: "auto", "off" or a language code (es, en, pt-BR...). Default: the conversation\'s behaviour'),
      notOnWhatsappAck: z
        .boolean()
        .optional()
        .describe("Set to true ONLY after a human confirmed messaging a contact the WhatsApp gateway said is NOT on WhatsApp (audited as high severity). A human must confirm: the server REFUSES this flag when the API key belongs to an AI member"),
      attachments: z
        .array(z.string())
        .max(10)
        .optional()
        .describe("File ids already uploaded (crm_upload_file returns fileId). content may be empty when sending only attachments"),
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async (args) => {
      try {
        const result = await client.post("/api/v1/conversations/send", args);
        return {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
        };
      } catch (e) {
        if (e instanceof HnbCrmApiError && e.status === 409 && e.body?.notOnWhatsapp) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    notOnWhatsapp: true,
                    error: e.message,
                    nextStep:
                      "The WhatsApp gateway said this number is not on WhatsApp, so the message was NOT sent. Ask a human to confirm before retrying with notOnWhatsappAck: true — an API key of an AI member is refused when it sets it.",
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }
        throw e;
      }
    }
  );
  server.tool(
    "crm_list_whatsapp_channels",
    "List the organization's active channel accounts. Only WhatsApp entries (canStart=true) can start a conversation (use their id as channelConfigId in crm_start_conversation); Instagram and Messenger accounts are also listed with canStart=false because the person must write first, and their id is only useful to filter crm_list_conversations. Each item has id, channel, transport, accountLabel, handle, canStart, and for WhatsApp provider (\"bridge\" = unofficial gateway, accepts a free-text first message; \"meta\" = official Cloud API, no free-text first message), displayName, phoneDisplay, connected and, for bridge, sessionState. Prefer a channel with connected=true. Never returns tokens, gateway URLs or instance ids.",
    {},
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async () => {
      const result = await client.get("/api/v1/conversations/channels");
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_start_conversation",
    "Start (or reopen) a WhatsApp conversation with a phone number or an existing contact. Creates the contact and the lead when missing (the new lead is assigned to the API key's team member, never to the AI attendant) and reuses an existing contact/lead/conversation otherwise — calling it again for the same number just returns the same conversation. On a bridge channel the number is first verified with the WhatsApp gateway and the canonical spelling WhatsApp knows is adopted (e.g. a Brazilian mobile registered without the 9th digit); a number that is not on WhatsApp is rejected. Free-text `content` (first message) only works on bridge channels — on Meta channels start without content and send an approved template from the inbox. If the number opted out, the call fails with an opt-out error (HTTP 409). optOutAck=true is REFUSED by the server (HTTP 400) for an API key of an AI member: the human has to start the conversation in the app. With a human member's key, only retry with optOutAck=true AFTER that human explicitly confirms it is fine to message this person. Get channelConfigId from crm_list_whatsapp_channels.",
    {
      channelConfigId: z.string().describe("WhatsApp number to use (id from crm_list_whatsapp_channels)"),
      phone: z
        .string()
        .optional()
        .describe("Phone number, any format. Without a country code the organization's default country is assumed; use + or 00 for international. Required unless contactId is given"),
      contactId: z.string().optional().describe("Existing contact to talk to (its phone is used)"),
      firstName: z.string().optional().describe("First name, used only when a new contact is created"),
      lastName: z.string().optional().describe("Last name, used only when a new contact is created"),
      boardId: z.string().optional().describe("Pipeline for a NEW lead (default: the default pipeline)"),
      stageId: z.string().optional().describe("Stage for a NEW lead (default: first stage of the pipeline)"),
      content: z
        .string()
        .max(4096)
        .optional()
        .describe("First message. Bridge channels only — rejected on Meta channels"),
      optOutAck: z
        .boolean()
        .optional()
        .describe("Set to true ONLY after a human confirmed messaging a number that opted out (audited as high severity). Refused (HTTP 400) for an AI member's API key"),
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async (args) => {
      // Errors (opt-out 409 included) go through utils.errorResult: status + optOut + nextStep (E2E N3).
      const result = await client.post("/api/v1/conversations/start", args);
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_send_template_message",
    "Send an approved Meta (Cloud API) WhatsApp template into an existing conversation: the way to re-engage a customer outside the 24h window. SENDS A REAL MESSAGE to a customer and may be billed by Meta: only when a human wants it. `idempotencyKey` is REQUIRED (1-128 chars of A-Za-z0-9._:-): reuse the SAME key when retrying the same send; within 24h the same key and data returns the first message (created=false) without resending, the same key with different data fails with 409 code idempotency_key_reused. Meta channels only: bridge, Instagram and Messenger are rejected. If the number opted out the call fails with HTTP 409 optOut=true. optOutAck=true is REFUSED by the server (HTTP 400) for an API key of an AI member: the human has to send it from the app. With a human member's key, only retry with optOutAck=true AFTER that human explicitly confirms it is fine to message this person (audited as high severity). List templates with crm_list_whatsapp_templates (only APPROVED ones). Errors return the status and body (optOut, code). Requires inbox:reply.",
    {
      conversationId: z.string().describe("Conversation ID (WhatsApp, Meta channel)"),
      templateName: z.string().describe("Approved template name"),
      languageCode: z.string().describe("Template language code, e.g. pt_BR"),
      components: z
        .array(z.record(z.any()))
        .optional()
        .describe("Meta template components with the parameters (header/body/button), as in the Cloud API"),
      idempotencyKey: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9._:-]+$/)
        .describe("Required. Unique per intended send; reuse the same value to retry the same send safely"),
      optOutAck: z
        .boolean()
        .optional()
        .describe("Set to true ONLY after a human confirmed messaging a number that opted out (audited as high severity). Refused (HTTP 400) for an AI member's API key"),
    },
    { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async ({ idempotencyKey, ...body }) => {
      try {
        const result = await client.post("/api/v1/conversations/send-template", body, { idempotencyKey });
        return { content: [{ type: "text" as const, text: JSON.stringify(result, null, 2) }] };
      } catch (e) {
        if (e instanceof HnbCrmApiError) {
          return {
            isError: true as const,
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(
                  {
                    status: e.status,
                    error: e.message,
                    ...(e.status === 409 && e.body?.optOut
                      ? {
                          optOut: true,
                          nextStep:
                            "This number asked not to receive messages. Ask a human before doing anything else; never set optOutAck on your own. An AI member's API key cannot send optOutAck (the server refuses it with HTTP 400): the human has to do it in the app.",
                        }
                      : {}),
                    body: e.body,
                  },
                  null,
                  2
                ),
              },
            ],
          };
        }
        throw e;
      }
    }
  );
}
