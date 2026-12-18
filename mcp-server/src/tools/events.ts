import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { errorResult, successResult } from "../utils.js";

/** Pull feed of the same events webhooks deliver (`GET /api/v1/events`) and the event catalog. */
export function registerEventTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_poll_events",
    "Pull CRM events (the same ones webhooks deliver: lead.created, message.received, contact.updated, task.completed, appointment.created …) without a public URL. Returns { events: [{ id, type, createdAt, data }], nextCursor, hasMore }, oldest first. The loop: first call with after=now (only what happens from now on) or without after (everything still kept, up to 7 days); SAVE nextCursor and pass it as after on the next call; when hasMore is true call again right away, otherwise wait 15–30 s before polling again. The cursor never skips or repeats an event; the id is the same one webhooks send in X-HNBCRM-Event-Id, so you can dedupe across both. Events show up about 5 s after they happen. You only receive the areas your API key can read (leads, inbox, contacts, tasks …); personal data is never in the feed (no message text, notes, comments, sender names, e-mails or typed reasons; phones only with the last 4 digits; edits carry only the changed field names in changedFields; lead events carry no title): fetch details with the ids in data (crm_get_lead, crm_get_contact …). If the answer is the error code event_feed_disabled, the feed is off for this organization: tell the user an admin can turn it on in Settings → Event feed (or use webhooks) and stop polling. message.status_updated and group.message.received are webhook-only (high volume) and never come through here. crm_whoami tells whether the feed is on (eventFeed.enabled). Use crm_list_event_types for the names.",
    {
      after: z
        .string()
        .optional()
        .describe("nextCursor from the previous call, or \"now\" to start from this moment. Omit to read from the oldest kept event"),
      types: z
        .array(z.string())
        .optional()
        .describe("Only these event names (from crm_list_event_types). Omit for every type your key can read"),
      limit: z.number().int().min(1).max(200).optional().describe("Events per call (default 50, max 200)"),
    },
    { title: "Poll events", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.after) params.after = args.after;
        if (args.types && args.types.length > 0) params.types = args.types.join(",");
        if (args.limit) params.limit = String(args.limit);
        return successResult(await client.get("/api/v1/events", params));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_list_event_types",
    "List every CRM event name (webhooks and the crm_poll_events feed) with its area, description, piiFields (fields carrying phone/e-mail, masked in the feed), feed (false = webhook only), optIn (true = a webhook only receives it when it lists the name; \"*\" does not include it) and readable (whether this API key can read it in the feed). Use it to pick the types for crm_poll_events or for a webhook subscription.",
    {},
    { title: "List event types", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async () => {
      try {
        return successResult(await client.get("/api/v1/events/types"));
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
