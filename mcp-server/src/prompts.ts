import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/** Short MCP prompts for the common journeys (customer service and SDR). Text only: they call no tool by themselves. */
export function registerPrompts(server: McpServer) {
  const user = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });

  server.registerPrompt(
    "triage_inbox_queue",
    {
      title: "Triage the inbox queue",
      description: "Work through the conversations waiting for an answer, without stepping on the built-in AI or a colleague.",
      argsSchema: { assignedTo: z.string().optional().describe('"me", "unassigned" or a member id (default: all)') },
    },
    ({ assignedTo }) =>
      user(
        [
          `Triage the HNBCRM inbox queue${assignedTo ? ` (assignedTo=${assignedTo})` : ""}:`,
          `1. crm_list_conversations with unread=true${assignedTo ? ` and assignedTo=${assignedTo}` : ""} (compact view, newest first).`,
          "2. For each conversation: crm_get_conversation_ai_state. If the built-in AI is active (mode auto, not paused) or another person holds it, do not answer on top of it.",
          "3. Read the thread with crm_get_messages, then answer with crm_send_message, or leave an internal note (isInternal=true) when a person must act.",
          "4. NEVER pause, resume or assume a conversation a person holds (lead or conversation assigned to a human, or paused by a human: see crm_get_conversation_ai_state). If NO person holds it and one must take over, tell the customer first and then use crm_request_handoff (while it waits for a person, your messages to the customer are refused; internal notes still work); only when NO person holds it, take it with crm_assume_conversation (and crm_pause_conversation_ai if the built-in AI must stop). A 409 human_owns_conversation means stop and leave an internal note; never create another lead or contact for that customer to get around it.",
          "5. Mark handled conversations with crm_mark_conversation_read; archive the closed ones with crm_archive_conversation.",
          "Never message a contact who opted out, and stop to ask a human whenever the server refuses an action.",
        ].join("\n")
      )
  );

  server.registerPrompt(
    "qualify_and_advance_lead",
    {
      title: "Qualify and advance a lead",
      description: "SDR flow: find the person, qualify with BANT, record it and move the lead in the pipeline.",
      argsSchema: {
        phone: z.string().optional().describe("Phone of the person"),
        email: z.string().optional().describe("E-mail of the person"),
        leadId: z.string().optional().describe("Lead, when you already have it"),
      },
    },
    ({ phone, email, leadId }) =>
      user(
        [
          "Qualify and advance a lead in HNBCRM:",
          leadId
            ? `1. Read the lead with crm_get_lead (leadId=${leadId}).`
            : `1. Search before you create: crm_find_contact${phone ? ` phone=${phone}` : ""}${email ? ` email=${email}` : ""}. If found, crm_list_leads contactId=<id> to reuse an open lead; only otherwise crm_create_lead with contactId (it sends nothing to the customer).`,
          "2. Read the history (crm_get_activities, crm_get_messages) and the custom fields (crm_list_field_definitions).",
          "3. Record BANT with crm_update_lead qualification {budget, authority, need, timeline}; add facts as a note with crm_create_activity.",
          "4. Move the lead with crm_move_lead to the stage that matches (stage ids from crm_list_boards); assign with crm_assign_lead when a person should follow up.",
          "5. Create the next step as a task (crm_create_task) with a due date.",
        ].join("\n")
      )
  );

  server.registerPrompt(
    "book_appointment",
    {
      title: "Book an appointment",
      description: "Find a free slot for a service and book it for a customer, confirming with them first.",
      argsSchema: {
        contactId: z.string().optional().describe("Customer contact"),
        service: z.string().optional().describe("Service name or id"),
      },
    },
    ({ contactId, service }) =>
      user(
        [
          "Book an appointment in HNBCRM:",
          `1. crm_list_scheduling_services${service ? ` and pick "${service}"` : ""}; note the serviceId and duration.`,
          "2. crm_find_slots for that service in the window the customer wants; offer two or three options.",
          `3. After the customer chooses, crm_preview_appointment${contactId ? ` with contactId=${contactId}` : ""} and read the warnings.`,
          "4. crm_book_appointment with the same data; tell the customer the confirmed date and time in the organization's timezone.",
          "If the server reports a rule violation or a conflict, offer the alternatives it returns; never force a booking.",
        ].join("\n")
      )
  );
}
