import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmApiError, HnbCrmClient } from "../client.js";
import { errorResult, successResult } from "../utils.js";

/**
 * Agenda v2: appointments for services that use resources (people, rooms, equipment). Every tool calls
 * `/api/v1/scheduling/*`, which applies the SAME rules as the app screens. Dates are LOCAL
 * (`YYYY-MM-DDTHH:mm` in the organization's timezone); responses also carry ISO with offset and `timezone`.
 */

const LOCAL_DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

const day = (what: string) => z.string().regex(LOCAL_DAY, "Use YYYY-MM-DD").describe(what);
const localTime = (what: string) =>
  z
    .string()
    .regex(LOCAL_TIME, "Use YYYY-MM-DDTHH:mm (organization timezone)")
    .describe(`${what} Local time YYYY-MM-DDTHH:mm in the organization's timezone, e.g. 2026-11-27T14:30. Use a start returned by crm_find_slots (its startsAtLocal); never invent one.`);
const resourceIds = z
  .array(z.string())
  .max(10)
  .describe("Resource IDs of the plan (copy the resourceIds of the chosen crm_find_slots slot or 409 alternative)");
/** Item 8: aviso automático ao cliente. Pela API/MCP só avisa com `true` explícito (ausente = não avisa). */
const notifyCustomer = z
  .boolean()
  .describe(
    "Customer notice. Through the API/MCP the customer is NOT notified unless you send true (omit or false = no message). true = send the system's short message to the contact's 1:1 conversation, but only if the organization turned customer notices on for this event and the channel allows it (it never bypasses those blocks). Send true only when the user asks to notify the customer."
  );
const allowResourceFallback = z
  .boolean()
  .describe(
    "Default false when resourceIds is sent (and ALWAYS when rescheduling, which starts from the current resources): the requested room/professional is never swapped silently. A closed or blocked resource is a 409 with severity warn (only a human may force it); a full one is a 409 with alternatives. true = accept an alternative plan for the same start (the server may pick another equivalent room/equipment; never do this without telling the user)."
  );
const force = z
  .array(z.string())
  .max(10)
  .describe(
    'Warning codes (severity "warn", e.g. OUTSIDE_HOURS) that a HUMAN decided to accept. Prefer the pair form CODE:resourceId (e.g. RESOURCE_CLOSED:<resourceId>, the id comes from the violation detail/plan): it accepts the warning only for that resource, so a new warning of the same code on another resource is still refused. Only warnings can be forced: block codes such as CAPACITY_EXCEEDED are always refused. Never force on your own.'
  );

/** Shown to the agent on every 409 so it recovers instead of guessing. */
const CONFLICT_HELP =
  "The scheduling rules refused this. Do NOT retry the same time: offer the customer one of `alternatives` (or call crm_find_slots again) and book that one. `force` only accepts violations with severity warn, and only when a human decided.";

/**
 * 409 `sched_rules` and `idempotency_key_reused` come back as a readable result WITH the structured body
 * (`violations`, `alternatives`) so the agent can act on it; every other error is the plain message.
 */
export function schedulingError(error: unknown) {
  if (error instanceof HnbCrmApiError && error.status === 409 && (error.body?.code === "sched_rules" || error.body?.code === "idempotency_key_reused")) {
    const hint =
      error.body.code === "sched_rules"
        ? CONFLICT_HELP
        : "This idempotencyKey was already used with different data. Use a NEW key for a different booking; reuse the SAME key only to retry the identical request.";
    return {
      content: [{ type: "text" as const, text: JSON.stringify({ status: 409, hint, ...error.body }, null, 2) }],
      isError: true,
    };
  }
  return errorResult(error);
}

/** Shared wording: an appointment marked `expired` (proposal that ran out of time). */
const EXPIRED_HELP =
  "`expired: true` on a row = a proposal (status pending_approval) that ran out of time with no decision (its start already passed or its answer deadline ran out): its slot was released and it is not an active booking; the team should reject it or book again (crm_book_appointment with fromAppointmentId), never approve it as if the time were still held.";

function compact(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined && v !== ""));
}

export function registerSchedulingTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_list_scheduling_services",
    "List the active services that can be booked (name, duration, variants, buffers, required resources, price). Use the returned `_id` as serviceId. Needs agenda: view_own and the Scheduling module on.",
    {},
    { title: "List scheduling services", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async () => {
      try {
        return successResult(await client.get("/api/v1/scheduling/services"));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_list_scheduling_resources",
    "List the active resources (people, rooms, equipment) with their weekly hours and capacity. Use the returned `_id` values as resourceIds.",
    {},
    { title: "List scheduling resources", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async () => {
      try {
        return successResult(await client.get("/api/v1/scheduling/resources"));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_find_slots",
    "Find free times for a service in a window of up to 7 days. This is the ONLY valid source of times: never invent, round or guess a time; offer and book only times returned here (use the slot's startsAtLocal and resourceIds). A slot is a hint, not a lock: it can be taken before you book, so handle the 409. `reason` other than `ok` explains an empty list (service_unavailable, no_matching_resource, unverifiable = could not be checked safely, so nothing is offered). Keys with agenda: edit or higher also get resourceNames and reasonCodes.",
    {
      serviceId: z.string().describe("Service ID (from crm_list_scheduling_services)"),
      from: day("First day to search"),
      to: day("Last day to search (at most 7 days after `from`; defaults to `from`)").optional(),
      period: z.enum(["manha", "tarde", "noite", "qualquer"]).optional().describe("Part of the day: manha (morning), tarde (afternoon), noite (evening), qualquer (any)"),
      resourceIds: z.array(z.string()).max(10).optional().describe("Restrict the search to these resources (e.g. a preferred professional)"),
      partySize: z.number().int().min(1).max(4).optional().describe("People at the same time (1-4)"),
      rescheduleAppointmentId: z.string().optional().describe("When rescheduling: the appointment being moved (its own slot does not count as taken)"),
      variantKey: z.string().optional().describe("Service variant key, when the service has variants"),
      limit: z.number().int().min(1).max(50).optional().describe("Maximum number of slots (default 3)"),
    },
    { title: "Find free slots", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.get(
          "/api/v1/scheduling/slots",
          compact({
            serviceId: args.serviceId,
            from: args.from,
            to: args.to,
            period: args.period,
            resourceIds: args.resourceIds?.join(","),
            partySize: args.partySize === undefined ? undefined : String(args.partySize),
            rescheduleAppointmentId: args.rescheduleAppointmentId,
            variantKey: args.variantKey,
            limit: args.limit === undefined ? undefined : String(args.limit),
          }) as Record<string, string>
        );
        return successResult(result);
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_list_agenda",
    "List appointments of a day or a date range, in chronological order, with a stable cursor. A key with agenda: view_own only sees the appointments where its member is the professional or the creator. " +
      EXPIRED_HELP +
      " Rows that share a `partyKey` are one group (e.g. a couple); each member is its own appointment. Rows do NOT carry the customer-notice delivery state: call crm_get_appointment for `customerNotices`/`reminders`.",
    {
      from: day("First day"),
      to: day("Last day (defaults to `from`)").optional(),
      status: z
        .enum(["pending_approval", "scheduled", "confirmed", "checked_in", "completed", "no_show", "cancelled", "rescheduled"])
        .optional()
        .describe("Filter by status"),
      limit: z.number().int().min(1).max(100).optional().describe("Page size (default 50)"),
      cursor: z.string().optional().describe("nextCursor from the previous page"),
    },
    { title: "List agenda", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(
          await client.get(
            "/api/v1/scheduling/appointments",
            compact({ from: args.from, to: args.to, status: args.status, limit: args.limit === undefined ? undefined : String(args.limit), cursor: args.cursor }) as Record<string, string>
          )
        );
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_get_appointment",
    "Get one appointment with its open conflicts, who booked it and its status history. 404 means it does not exist or the key cannot see it. " +
      "`customerNotices` (change notices) and `reminders` (up to 5 each, newest first) carry `delivery`: sent = the channel accepted the message; failed = the channel REFUSED it, the customer did NOT get it; pending = no confirmation from the channel yet. A row with status skipped was never sent (`reasonLabel` says why). Only say the customer was notified when delivery is sent; with failed or pending (or skipped) do not claim it: tell the user and suggest contacting the customer in the conversation. " +
      "`party` (only for groups): `size` = active members of the group (including ones this key cannot see), `siblings` = the OTHER members this key can see (first name or companion name, time, status, isTitular). Rescheduling or cancelling one member changes ONLY that appointment: the siblings keep their time and status, so say so and act on each one the user asked about. `partyNeedsResolve: true` = approving this pending group is refused until a sibling without room/professional is resolved. " +
      EXPIRED_HELP,
    { appointmentId: z.string().describe("Appointment ID") },
    { title: "Get appointment", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.get("/api/v1/scheduling/appointments/get", { id: args.appointmentId }));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_list_scheduling_pending",
    "List what needs a human decision: proposals waiting for approval, open conflicts (e.g. after closing a resource), appointments without an outcome and one-tap suggestions. Up to 50 each; `capped` says there are more. `approvals` come by start time with the most urgent first; expired proposals (`expired: true`) come last. " +
      EXPIRED_HELP,
    {
      limit: z.number().int().min(1).max(50).optional().describe("Items per list (default and max 50); a small value keeps the answer short"),
    },
    { title: "List pending scheduling items", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.limit !== undefined) params.limit = String(args.limit);
        return successResult(await client.get("/api/v1/scheduling/pending", params));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  const bookFields = {
    serviceId: z.string().describe("Service ID"),
    startsAtLocal: localTime("Start of the appointment."),
    contactId: z.string().optional().describe("Customer contact ID"),
    leadId: z.string().optional().describe("Customer lead ID (adds the booking to the lead timeline)"),
    conversationId: z.string().optional().describe("Conversation the booking came from"),
    fromAppointmentId: z
      .string()
      .optional()
      .describe(
        "Book AGAIN from an existing appointment of the same customer (after a cancellation, a no-show, an expired proposal or a completed visit): the new booking is linked to that appointment's conversation, so notices go to the right chat. Without contactId it inherits the conversation and that conversation's customer; with a contactId different from the original's it does NOT inherit. Ignored (the id is not even checked) when conversationId is sent or with rescheduleAppointmentId. It is NOT a reschedule (use crm_reschedule_appointment to move an active appointment). An appointment that does not exist or the key cannot see is a 404."
      ),
    resourceIds: resourceIds.optional(),
    allowResourceFallback: allowResourceFallback.optional(),
    variantKey: z.string().optional().describe("Service variant key"),
    force: force.optional(),
    notes: z.string().max(500).optional().describe("Internal note (never shown to the customer)"),
  };

  server.tool(
    "crm_preview_appointment",
    "Dry run of a booking: returns the resource plan and warnings WITHOUT writing anything. ALWAYS call this before crm_book_appointment, and again after any change of time or resources. A 409 here carries `violations` and up to 3 `alternatives` (Slot format): offer one of them. With rescheduleAppointmentId it simulates moving that appointment (fromAppointmentId is then ignored). Use fromAppointmentId to preview a booking again from an old appointment. AGENT KEYS (crm_whoami key.actsAs = agent): follow the organization's AI booking policy (organization.agenda.aiBookingMode): off = 403; propose = created as pending_approval for the team to approve (tell the customer it is a request); auto = booked. Always send the customer's conversationId (contact and lead come from it; a contactId/leadId that is not the conversation's = 409 agent_policy reason outro_contato/outro_lead, so omit them); force, fromAppointmentId and companions are refused.",
    { ...bookFields, rescheduleAppointmentId: z.string().optional().describe("Simulate rescheduling this appointment instead of a new booking") },
    { title: "Preview appointment", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/scheduling/appointments/preview", compact(args)));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_book_appointment",
    "Book an appointment (same rules as the app). Only after crm_preview_appointment succeeded and the customer agreed to that exact time. `idempotencyKey` is REQUIRED: generate a unique key per booking intent and reuse the SAME key only when retrying the identical request (the same key + same data returns the same appointment; the key also covers variantKey and, when sent, the resourceIds set; for a group (companions) the result lists every appointmentId; the same key with other data is a 409 idempotency_key_reused). Caveat: with allowResourceFallback: true the first call may land on an alternative plan; retrying with the same key and the SAME resourceIds then returns 409 idempotency_key_reused, so retry without resourceIds (or read the appointment first). On a 409 sched_rules the result has `violations` and `alternatives`: offer one of them, never retry the same time and never force a block code. To book again for a customer from a past/cancelled/expired appointment send fromAppointmentId (keeps the booking in that appointment's conversation). AGENT KEYS (crm_whoami key.actsAs = agent): follow the organization's AI booking policy (organization.agenda.aiBookingMode): off = 403; propose = created as pending_approval for the team to approve (tell the customer it is a request); auto = booked. Always send the customer's conversationId (contact and lead come from it; a contactId/leadId that is not the conversation's = 409 agent_policy reason outro_contato/outro_lead, so omit them); force, fromAppointmentId and companions are refused.",
    {
      ...bookFields,
      companions: z
        .array(z.object({ guestName: z.string().min(1).max(80), resourceIds: z.array(z.string()).max(10).optional() }))
        .min(1)
        .max(3)
        .optional()
        .describe("Group booking (e.g. a couple): 1 to 3 companions booked together with the main person, all or nothing; idempotent per group"),
      idempotencyKey: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9._:-]+$/, "Letters, digits and . _ : - only")
        .describe("Required. Unique per booking intent (e.g. a UUID); reuse only to retry the identical request"),
    },
    { title: "Book appointment", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async ({ idempotencyKey, ...rest }) => {
      try {
        return successResult(await client.post("/api/v1/scheduling/appointments/book", compact({ ...rest, requestId: idempotencyKey })));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_reschedule_appointment",
    "Move an appointment to a new time: creates the new appointment and closes the old one (rescheduled) atomically. Get the new time from crm_find_slots (with rescheduleAppointmentId) and preview it first (crm_preview_appointment with rescheduleAppointmentId). Without resourceIds it keeps the CURRENT resources and never swaps them: if the current room/professional is closed or blocked at the new time the result is a 409 (severity warn, only a human may force it) and if it is full a 409 with alternatives; to move to another room pass the resourceIds of a crm_find_slots slot. A 409 carries alternatives. Send an idempotencyKey to make a retry safe. AGENT KEYS: same policy as the built-in AI (needs organization.agenda.aiChangesEnabled; off = 409 agent_policy reason mudancas_desligadas): reschedule auto = moved, propose = a change request (pending_approval) while the original stays valid; blocked by policy = 409 code agent_policy with a reason (leave it to a human); force is refused.",
    {
      appointmentId: z.string().describe("Appointment to move"),
      conversationId: z.string().optional().describe("Agent keys: the appointment's 1:1 conversation (default; a different one = 409 agent_policy)"),
      startsAtLocal: localTime("New start."),
      resourceIds: resourceIds.optional(),
      allowResourceFallback: allowResourceFallback.optional(),
      force: force.optional(),
      idempotencyKey: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/).optional().describe("Recommended: makes a retry return the same result"),
      notifyCustomer: notifyCustomer.optional(),
    },
    { title: "Reschedule appointment", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async ({ idempotencyKey, ...rest }) => {
      try {
        return successResult(await client.post("/api/v1/scheduling/appointments/reschedule", compact({ ...rest, requestId: idempotencyKey })));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_cancel_appointment",
    "Cancel an appointment (frees the resources and fires the appointment.cancelled webhook). `lateCancel` in the result says it was inside the late-cancellation window. Confirm with the user first. AGENT KEYS: same policy as the built-in AI (needs organization.agenda.aiChangesEnabled; off = 409 agent_policy reason mudancas_desligadas): a pending request can be withdrawn; a scheduled appointment only when the organization lets the AI cancel (else 409 code agent_policy with a reason: leave it to a human). Confirm with the customer in the conversation before cancelling.",
    {
      appointmentId: z.string().describe("Appointment to cancel"),
      conversationId: z.string().optional().describe("Agent keys: the appointment's 1:1 conversation (default; a different one = 409 agent_policy)"),
      reason: z.string().max(200).optional().describe("Why it was cancelled"),
      cancelledBy: z.enum(["staff", "client"]).optional().describe("Who asked for the cancellation (default staff; client = only records it, never notifies the customer)"),
      notifyCustomer: notifyCustomer.optional(),
    },
    { title: "Cancel appointment", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/scheduling/appointments/cancel", compact(args)));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  const ACTIONS: Record<string, Record<string, string>> = {
    approve: { action: "approve" },
    reject: { action: "reject" },
    confirm: { to: "confirmed" },
    check_in: { to: "checked_in" },
    complete: { to: "completed" },
    no_show: { to: "no_show" },
  };
  server.tool(
    "crm_set_appointment_status",
    "Change an appointment's status: approve (accept a proposal waiting for approval), reject (refuse a PENDING proposal = cancel; on any other status it fails with a 400 and nothing changes: use crm_cancel_appointment to cancel an active appointment), confirm, check_in (customer arrived), complete (attended), no_show. An invalid transition is a 400 with the reason. Use crm_undo_appointment_status to revert the last change. PERSON-ONLY: agent keys get 403; leave it ready and ask a human.",
    {
      appointmentId: z.string().describe("Appointment ID"),
      action: z.enum(["approve", "reject", "confirm", "check_in", "complete", "no_show"]).describe("What happened"),
      reason: z.string().max(200).optional().describe("Reason (used with reject; never sent to the customer)"),
      notifyCustomer: notifyCustomer.optional().describe("approve/reject only: see crm_cancel_appointment"),
    },
    { title: "Set appointment status", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(
          await client.post("/api/v1/scheduling/appointments/status", compact({ appointmentId: args.appointmentId, ...ACTIONS[args.action], reason: args.reason, notifyCustomer: args.notifyCustomer }))
        );
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_undo_appointment_status",
    "Undo the last status change of an appointment (e.g. a wrong check-in). Returns `restoredTo`. A 409 means the slot was taken in the meantime. PERSON-ONLY: agent keys get 403; leave it ready and ask a human.",
    { appointmentId: z.string().describe("Appointment ID") },
    { title: "Undo appointment status", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/scheduling/appointments/undo-status", args));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_change_appointment_resources",
    "Change the room, professional or equipment of an appointment without changing its time. Same capacity rules as booking: a 409 carries alternatives. PERSON-ONLY: agent keys get 403; leave it ready and ask a human.",
    {
      appointmentId: z.string().describe("Appointment ID"),
      resourceIds: resourceIds.describe("The full new set of resources"),
      force: force.optional(),
    },
    { title: "Change appointment resources", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/scheduling/appointments/resources", compact(args)));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  const scope = {
    resourceId: z.string().optional().describe("The resource to act on. Omit to act on the WHOLE agenda or, with resourceKind, on every resource of that kind (needs agenda: manage)"),
    resourceKind: z.enum(["person", "room", "equipment"]).optional().describe("With no resourceId: every resource of this kind"),
    fromLocalDate: day("First day"),
    toLocalDate: day("Last day (up to 60 days; defaults to the first day)").optional(),
    mode: z.enum(["preview", "commit"]).optional().describe("preview (default) writes nothing; commit applies"),
    acceptAffected: z.boolean().optional().describe("Required on commit when appointments are affected: a human accepted the impact"),
    expectedAffected: z.number().optional().describe("On commit: the `affected` count the preview showed; a different count is refused"),
  };

  server.tool(
    "crm_close_resource",
    "Close a resource on a date range (or set special hours / extra hours / a block). SAFE FLOW: call with mode preview (the default) and read `affected` and `items` (each appointment is reallocated or becomes a conflict); show the impact to a human; only then call again with mode commit, acceptAffected true and expectedAffected equal to the preview's `affected`. Rooms and equipment are reallocated; people become conflicts to resolve (crm_list_scheduling_pending, crm_resolve_conflict). Above 40 affected the work continues in batches: poll crm_get_closure_run with the returned runId. Closing the whole agenda needs agenda: manage. PERSON-ONLY: agent keys get 403; leave it ready and ask a human.",
    {
      ...scope,
      kind: z.enum(["closed", "custom", "extra", "block"]).optional().describe("closed (whole day, default), custom (special hours), extra (extra hours), block (block an interval)"),
      intervals: z
        .array(z.object({ startMin: z.number().int(), endMin: z.number().int() }))
        .max(6)
        .optional()
        .describe("Minutes since midnight; required for custom, extra and block"),
      reasonCode: z.enum(["no_staff", "maintenance", "day_off", "holiday", "other"]).optional().describe("Reason category"),
      reason: z.string().max(120).optional().describe("Free-text reason"),
    },
    { title: "Close scheduling resource", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/scheduling/resources/day", compact(args)));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_reopen_resource",
    "Reopen a resource: removes the MANUAL exceptions of the chosen kind (default closed) on the date range; it does not undo reallocations already made. Same preview then commit flow as crm_close_resource (mode preview is the default). PERSON-ONLY: agent keys get 403; leave it ready and ask a human.",
    {
      ...scope,
      kind: z.enum(["closed", "custom", "extra", "block"]).optional().describe("Which kind of exception to remove (default closed)"),
    },
    { title: "Reopen scheduling resource", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.post("/api/v1/scheduling/resources/reopen", compact(args)));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_get_closure_run",
    "Progress and result of a closure that runs in batches (the runId comes from crm_close_resource). Needs agenda: view_all.",
    { runId: z.string().describe("Closure run ID") },
    { title: "Get resource closure run", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        return successResult(await client.get("/api/v1/scheduling/closures/get", { runId: args.runId }));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );

  server.tool(
    "crm_resolve_conflict",
    "Resolve an open scheduling conflict (from crm_list_scheduling_pending) by one of four ways: resource (use other resources), reschedule (a new time from crm_find_slots), cancel, or manual (mark as handled, with a note). A 409 carries alternatives. PERSON-ONLY: agent keys get 403; leave it ready and ask a human.",
    {
      conflictId: z.string().describe("Conflict ID"),
      action: z.enum(["resource", "reschedule", "cancel", "manual"]).describe("How to resolve"),
      resourceIds: z.array(z.string()).max(10).optional().describe("For resource (required) and reschedule (optional): the resources to use"),
      allowResourceFallback: allowResourceFallback.optional().describe("For reschedule only: see the rule above (default false: resources are never swapped silently)"),
      startsAtLocal: z
        .string()
        .regex(LOCAL_TIME, "Use YYYY-MM-DDTHH:mm")
        .optional()
        .describe("For reschedule (required): new start, local time YYYY-MM-DDTHH:mm, taken from crm_find_slots"),
      reason: z.string().max(200).optional().describe("For cancel"),
      note: z.string().max(200).optional().describe("For manual"),
      force: force.optional(),
      notifyCustomer: notifyCustomer.optional().describe("For reschedule/cancel: see crm_cancel_appointment"),
    },
    { title: "Resolve scheduling conflict", readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    async ({ conflictId, action, notifyCustomer: notify, ...rest }) => {
      try {
        return successResult(await client.post("/api/v1/scheduling/conflicts/resolve", compact({ conflictId, action: compact({ type: action, ...rest }), notifyCustomer: notify })));
      } catch (error) {
        return schedulingError(error);
      }
    }
  );
}
