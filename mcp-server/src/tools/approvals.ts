import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { successResult } from "../utils.js";

export function registerApprovalTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_request_human_approval",
    "USE WHEN THE SERVER REFUSES AN ACTION THAT ONLY A PERSON MAY DO (e.g. 403 on launching a campaign, activating a group post or removing an opt-out), or when you need a human decision: notifies the team members who hold the required level, with a link to the item in the app. It does NOT perform the action and creates no new approval flow — the human decides in the app. Kinds: campaign_launch (entityId = campaign), group_post_activate (entityId = group post), opt_out_remove (entityId = contact), custom (any decision; entityId optional: a lead, conversation, contact, task, campaign or group post). Explain in `note` what should be decided and why (plain text: links are removed; the note shows only in the app's bell, push and Telegram get a fixed title). Only members who can see the item are notified. One request per item per hour and at most 10 per hour in total (429 approval_throttled after that) — do not repeat it, wait for the human. Requires inbox:reply. Returns { notified, path, warning? }.",
    {
      kind: z.enum(["campaign_launch", "group_post_activate", "opt_out_remove", "custom"]).describe("What the human should decide"),
      entityId: z.string().optional().describe("ID of the item (required except for custom)"),
      note: z.string().min(1).max(1000).describe("What to decide and why (shown to the human in the app; URLs are stripped)"),
    },
    { title: "Request human approval", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async (args) => successResult(await client.post("/api/v1/approvals/request", args))
  );
}
