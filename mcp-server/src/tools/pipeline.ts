import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HnbCrmClient } from "../client.js";

export function registerPipelineTools(
  server: McpServer,
  client: HnbCrmClient
) {
  server.tool(
    "crm_whoami",
    "Who am I? Call this FIRST. Returns the organization (id, name, slug, timezone, defaultCountryCode, enabled modules, agenda.aiBookingMode and agenda.aiChangesEnabled), the member that owns this API key (id, name, type human|ai, role), the key itself (name, actsAs agent|person, expiresAt, readOnly) and the EFFECTIVE permissions per category (key permissions intersected with the member's) plus rate limits and eventFeed.enabled (whether crm_poll_events works in this organization). Use member.id as your own id (assignedTo, \"my tasks\"). With actsAs=agent you never give person-only acknowledgements (optOutAck, notOnWhatsappAck, contact relation, agenda force/status/closures): leave the work ready and ask a human. No e-mail and no secrets are returned.",
    {},
    { title: "Who am I", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async () => {
      const result = await client.get("/api/v1/me");
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_list_boards",
    "List all pipeline boards and their stages. Each board represents a sales pipeline (e.g. 'Sales Pipeline', 'Support Queue'). Stages within each board define the workflow steps. Use stage IDs from this response when moving leads with crm_move_lead.",
    {},
    { title: "List boards", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async () => {
      const result = await client.get("/api/v1/boards");
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_list_field_definitions",
    "List the custom fields of this organization (name, key, type, options, entity). Read it before filling customFields in crm_create_lead, crm_update_lead, crm_create_contact or crm_update_contact, so you use existing keys and valid options. Same data as the resource hnbcrm://fields.",
    {},
    { title: "List field definitions", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async () => {
      const result = await client.get("/api/v1/field-definitions");
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_list_team",
    "List all team members in the organization, including both human members and AI agents. Use team member IDs from this response when assigning leads with crm_assign_lead or targeting handoffs with crm_request_handoff. Keys without team:view (the default for agent and AI members) get only {_id, name, type, role, status} — no e-mail nor permissions. For your own id use crm_whoami.",
    {},
    { title: "List team members", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async () => {
      const result = await client.get("/api/v1/team-members");
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  server.tool(
    "crm_get_dashboard",
    "Get pipeline analytics and summary statistics for the organization — total leads, leads by stage, leads by source, team performance, and recent activity.",
    {},
    { title: "Get dashboard metrics", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async () => {
      const result = await client.get("/api/v1/dashboard");
      return {
        content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      };
    }
  );
}
