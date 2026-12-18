import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { createWriteOptions, errorResult, successResult } from "../utils.js";

export function registerTaskTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_create_task",
    "Create a new task or reminder in the CRM. Tasks can be linked to leads or contacts, assigned to team members, and include checklists, recurrence, and due dates.",
    {
      title: z.string().describe("Task title"),
      description: z.string().optional().describe("Task description"),
      type: z
        .enum(["task", "reminder"])
        .optional()
        .describe("Type: 'task' or 'reminder'"),
      priority: z
        .enum(["low", "medium", "high", "urgent"])
        .optional()
        .describe("Task priority level"),
      activityType: z
        .string()
        .optional()
        .describe("Activity type (e.g. 'call', 'email', 'meeting', 'follow_up')"),
      dueDate: z
        .union([z.string(), z.number()])
        .optional()
        .describe("Due date: ISO 8601 or unix milliseconds. With Z or an offset (2026-12-14T15:00:00-03:00) it is that instant; WITHOUT an offset (2026-12-14T15:00) it is read in the ORGANIZATION's timezone; a date alone (2026-12-14) means 23:59 of that day in the organization's timezone (same as the app). Numbers are milliseconds (seconds are rejected). Impossible dates are rejected"),
      leadId: z.string().optional().describe("Link task to a lead"),
      contactId: z.string().optional().describe("Link task to a contact"),
      assignedTo: z
        .string()
        .optional()
        .describe("Team member ID to assign the task to"),
      recurrence: z
        .object({
          pattern: z.string().describe("Recurrence pattern (e.g. 'daily', 'weekly', 'monthly')"),
          endDate: z.union([z.string(), z.number()]).optional().describe("End date for recurrence: same date rules as dueDate"),
        })
        .optional()
        .describe("Recurrence settings for repeating tasks"),
      checklist: z
        .array(z.string())
        .optional()
        .describe("Checklist items as an array of strings"),
      tags: z.array(z.string()).optional().describe("Categorization tags"),
      idempotencyKey: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9._:-]+$/)
        .optional()
        .describe("Optional. Reuse the same value to retry the same create safely; omitted = one is generated per call"),
    },
    { title: "Create task", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ idempotencyKey, ...args }) => {
      try {
        // Dates go as received: the server converts them (organization timezone when there is no offset).
        const body: Record<string, any> = { ...args };
        if (args.checklist) {
          body.checklist = args.checklist.map((title: string, i: number) => ({
            id: `item-${i}`,
            title,
            completed: false,
          }));
        }
        const result = await client.post("/api/v1/tasks/create", body, createWriteOptions(idempotencyKey));
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_list_tasks",
    "List tasks in the CRM with optional filters by status, priority, assignee, linked lead/contact, type, activity type, and due date range. Paginated: the answer has hasMore and nextCursor; pass nextCursor as cursor to get the next page. For overdue tasks, combine status=pending with dueBefore=now (\"overdue\" is not a status). Incremental sync: updatedSince (epoch ms or ISO 8601) returns only records changed from that instant, oldest change first, as raw records (no embedded joins); it cannot be combined with the other filters. Follow nextCursor while hasMore is true, then keep the highest updatedAt you saw for the next sync (at-least-once: dedupe by _id).",
    {
      status: z
        .enum(["pending", "in_progress", "completed", "cancelled"])
        .optional()
        .describe("Filter by status"),
      priority: z
        .enum(["low", "medium", "high", "urgent"])
        .optional()
        .describe("Filter by priority"),
      assignedTo: z
        .string()
        .optional()
        .describe("Filter by assigned team member ID"),
      leadId: z.string().optional().describe("Filter by linked lead ID"),
      contactId: z.string().optional().describe("Filter by linked contact ID"),
      type: z
        .enum(["task", "reminder"])
        .optional()
        .describe("Filter by type"),
      activityType: z
        .string()
        .optional()
        .describe("Filter by activity type"),
      dueBefore: z
        .union([z.string(), z.number()])
        .optional()
        .describe("Only tasks due before this date: ISO 8601 or unix milliseconds. With Z or an offset (2026-12-14T15:00:00-03:00) it is that instant; WITHOUT an offset (2026-12-14T15:00) it is read in the ORGANIZATION's timezone; a date alone (2026-12-14) means 23:59 of that day in the organization's timezone (same as the app). Numbers are milliseconds (seconds are rejected). Impossible dates are rejected"),
      dueAfter: z
        .union([z.string(), z.number()])
        .optional()
        .describe("Only tasks due after this date: same date rules as dueBefore"),
      updatedSince: z
        .union([z.number(), z.string()])
        .optional()
        .describe("Incremental sync: only records changed from this instant (epoch ms or ISO 8601; a date alone = 00:00 of that day in the org timezone), ascending by updatedAt; not combinable with the other filters. The answer has syncedUntil: once hasMore is false, use it as the next updatedSince. At-least-once: dedupe by _id"),
      limit: z
        .number()
        .optional()
        .describe("Maximum number of results to return"),
      cursor: z
        .string()
        .optional()
        .describe("Pagination cursor from previous response"),
    },
    { title: "List tasks", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.status) params.status = args.status;
        if (args.priority) params.priority = args.priority;
        if (args.assignedTo) params.assignedTo = args.assignedTo;
        if (args.leadId) params.leadId = args.leadId;
        if (args.contactId) params.contactId = args.contactId;
        if (args.type) params.type = args.type;
        if (args.activityType) params.activityType = args.activityType;
        // Dates go as received: the server converts them (organization timezone when there is no offset).
        if (args.dueBefore !== undefined && args.dueBefore !== "") params.dueBefore = String(args.dueBefore);
        if (args.dueAfter !== undefined && args.dueAfter !== "") params.dueAfter = String(args.dueAfter);
        if (args.updatedSince !== undefined && args.updatedSince !== "") params.updatedSince = String(args.updatedSince);
        if (args.limit) params.limit = String(args.limit);
        if (args.cursor) params.cursor = args.cursor;
        const result = await client.get("/api/v1/tasks", params);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_get_task",
    "Get full details of a specific task by its ID, including checklist, comments, recurrence, and assignment info.",
    {
      id: z.string().describe("The task ID to retrieve"),
    },
    { title: "Get task", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.get("/api/v1/tasks/get", { id: args.id });
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_update_task",
    "Update properties of an existing task such as title, description, priority, activity type, due date, assignee, tags, or checklist. Only the fields you send change. assignedTo: if that member is already an assignee nothing changes (other assignees are kept); otherwise the task's assignees are replaced by that single member (must be an active member of the organization); null removes the assignee.",
    {
      taskId: z.string().describe("ID of the task to update"),
      title: z.string().optional().describe("New task title"),
      description: z.string().optional().describe("New task description"),
      priority: z
        .enum(["low", "medium", "high", "urgent"])
        .optional()
        .describe("New priority level"),
      activityType: z
        .string()
        .optional()
        .describe("New activity type"),
      dueDate: z
        .union([z.string(), z.number()])
        .optional()
        .describe("New due date: same date rules as crm_create_task.dueDate (no offset = organization timezone; date alone = 23:59 there)"),
      assignedTo: z
        .string()
        .nullable()
        .optional()
        .describe("Team member ID (crm_list_team). Already an assignee = no change; otherwise replaces all current assignees. null removes the assignee"),
      tags: z.array(z.string()).optional().describe("Replace tags"),
      checklist: z
        .array(
          z.object({
            id: z.string(),
            title: z.string(),
            completed: z.boolean(),
          })
        )
        .optional()
        .describe("Replace the whole checklist (send every item, including the unchanged ones)"),
    },
    { title: "Update task", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        // Dates go as received: the server converts them.
        const result = await client.post("/api/v1/tasks/update", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_complete_task",
    "Mark a task as completed.",
    {
      taskId: z.string().describe("ID of the task to complete"),
    },
    { title: "Complete task", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/tasks/complete", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_delete_task",
    "Permanently delete a task from the CRM. This action cannot be undone.",
    {
      taskId: z.string().describe("ID of the task to delete"),
    },
    { title: "Delete task", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/tasks/delete", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_list_my_tasks",
    "Get the current agent's task queue, sorted by urgency (overdue first, then by due date). Useful for AI agents to check their pending work.",
    {
      limit: z
        .number()
        .optional()
        .describe("Maximum number of tasks to return"),
    },
    { title: "List my tasks", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.limit) params.limit = String(args.limit);
        const result = await client.get("/api/v1/tasks/my", params);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_snooze_task",
    "Snooze/reschedule a reminder or task to a later time.",
    {
      taskId: z.string().describe("ID of the task to snooze"),
      snoozedUntil: z
        .number()
        .describe("New time to surface the task (unix milliseconds)"),
    },
    { title: "Snooze task", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/tasks/snooze", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_add_task_comment",
    "Add a comment to a task. Comments are visible to all team members with access to the task.",
    {
      taskId: z.string().describe("ID of the task to comment on"),
      content: z.string().describe("Comment text"),
    },
    { title: "Add task comment", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/tasks/comments/add", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_list_task_comments",
    "List all comments on a task in chronological order.",
    {
      taskId: z.string().describe("ID of the task to get comments for"),
    },
    { title: "List task comments", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.get("/api/v1/tasks/comments", {
          taskId: args.taskId,
        });
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_search_tasks",
    "Search tasks by title or description text. Returns matching tasks sorted by relevance.",
    {
      query: z.string().describe("Search text to match against task fields"),
      limit: z
        .number()
        .optional()
        .describe("Maximum number of results to return"),
    },
    { title: "Search tasks", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        // The API reads `q` (not `query`).
        const params: Record<string, string> = { q: args.query };
        if (args.limit) params.limit = String(args.limit);
        const result = await client.get("/api/v1/tasks/search", params);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_bulk_complete_tasks",
    "Complete multiple tasks at once. Useful for batch-closing finished work items.",
    {
      taskIds: z
        .array(z.string())
        .describe("Array of task IDs to complete"),
      action: z
        .string()
        .optional()
        .describe("Bulk action to perform (default: 'complete')"),
    },
    { title: "Bulk complete tasks", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/tasks/bulk", {
          taskIds: args.taskIds,
          action: args.action ?? "complete",
        });
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_assign_task",
    "Assign a task to a team member, or unassign it by omitting assignedTo. Fails with 'Task not found' for tasks outside the caller's scope. NOTE: the API does not distinguish your own tasks from other people's: any key with task access can reassign any task its member can see, so only reassign someone else's task when a human asked you to. Requires tasks:edit_own. With edit_own only on your own tasks, unless the key member role is agent or ai.",
    {
      taskId: z.string().describe("ID of the task"),
      assignedTo: z
        .string()
        .optional()
        .describe("Team member ID (human or AI) to assign to; omit to clear the assignee"),
    },
    { title: "Assign task", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/tasks/assign", args));
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_list_overdue_tasks",
    "List open tasks whose due date has already passed, ordered by due date (most recently overdue first). Members restricted to their own portfolio only see their own overdue tasks; for them a page can come back EMPTY with hasMore: true (the server scanned a window of other members' tasks) — keep paging with nextCursor until hasMore is false. The cursor is opaque: pass nextCursor back unchanged. Requires tasks:view_own.",
    {
      limit: z.number().int().min(1).max(500).optional().describe("Maximum results (default 200, max 500)"),
      cursor: z.string().optional().describe("Opaque nextCursor from the previous response (do not build or edit it)"),
    },
    { title: "List overdue tasks", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.limit) params.limit = String(args.limit);
        if (args.cursor) params.cursor = args.cursor;
        return successResult(await client.get("/api/v1/tasks/overdue", params));
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
