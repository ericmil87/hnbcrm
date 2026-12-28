import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmApiError, HnbCrmClient } from "../client.js";
import { errorResult, successResult } from "../utils.js";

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

  server.tool(
    "crm_get_team_report",
    "Team numbers as on the app's Team screens: open leads, stalled, waiting replies, overdue tasks (view=now), or received leads, reply times, won and lost in a period (view=period, up to 92 days). Tasks: view=tasks gives open, overdue and due-today tasks per person and per AI agent plus the unassigned ones (non-managers get their own tasks; no memberId; for the overdue tasks themselves use crm_list_overdue_tasks), and view=tasks_period gives tasks created and completed per day, completed on time vs late and the median time to complete; both also need tasks: view_own. Use memberId for one person. Managers see the whole team; anyone else only their own numbers (pass your own memberId, see crm_whoami), and a key that acts as an agent (every AI member key, and human keys created as agent) needs reports: full on the key to see the team or anyone else. Times are in milliseconds. notMeasured lists the fields that were not measured: ignore their value even when it is 0 and say 'not measured', never zero. With view=period, measuring starts on measuredSince (assignments: received and conversion; assignmentsLive: time to first reply, left without reply, still waiting; metrics: messages, reply time, won, lost): before that day, or when it is null, the number is not measured, and a period that starts earlier only counts from that day on. Returns no phone, e-mail or message content, with one exception: a hand-written loss reason (loss.reasons[].text, up to 120 characters) comes in full to managers whose key also reads leads, and may contain whatever the team typed.",
    {
      view: z.enum(["now", "period", "tasks", "tasks_period"]).optional().describe("now (default): this moment; period: between from and to; tasks: open tasks by person right now; tasks_period: tasks created and completed between from and to"),
      from: z.string().optional().describe("First day, YYYY-MM-DD in the organization's timezone (required with view=period and view=tasks_period)"),
      to: z.string().optional().describe("Last day, YYYY-MM-DD, inclusive (required with view=period and view=tasks_period)"),
      memberId: z.string().optional().describe("One person instead of the team (view=now and view=period only)"),
    },
    { title: "Get team report", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.view) params.view = args.view;
        if (args.from) params.from = args.from;
        if (args.to) params.to = args.to;
        if (args.memberId) params.memberId = args.memberId;
        return successResult(await client.get("/api/v1/reports/team", params));
      } catch (error) {
        const status = error instanceof HnbCrmApiError ? error.status : undefined;
        const nextStep =
          status === 403
            ? "Do not retry. If you asked for the team or for someone else, ask again with your own memberId (crm_whoami). A key that acts as an agent needs reports: full to see more than that. The tasks views also need tasks: view_own on the key. Otherwise these numbers are not available to this key or organization (or a person's period other than the last 7 or 30 days needs the Reports module): ask a manager to check in the app."
            : status === 404
              ? "That memberId is not a person of this organization (AI agents have no sheet): take a human member from crm_list_team."
              : undefined;
        return errorResult(error, nextStep ? { nextStep } : undefined);
      }
    }
  );
}
