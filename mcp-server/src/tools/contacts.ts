import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { createWriteOptions, errorResult, successResult } from "../utils.js";

// Extended fields shared by create and update
const extendedContactFields = {
  firstName: z.string().optional().describe("First name"),
  lastName: z.string().optional().describe("Last name"),
  email: z.string().optional().describe("Email address"),
  phone: z.string().optional().describe("Phone number"),
  company: z.string().optional().describe("Company name"),
  title: z.string().optional().describe("Job title"),
  tags: z.array(z.string()).optional().describe("Categorization tags"),
  whatsappNumber: z.string().optional().describe("WhatsApp number"),
  telegramUsername: z.string().optional().describe("Telegram username"),
  bio: z.string().optional().describe("Short biography"),
  linkedinUrl: z.string().optional().describe("LinkedIn profile URL"),
  instagramUrl: z.string().optional().describe("Instagram profile URL"),
  facebookUrl: z.string().optional().describe("Facebook profile URL"),
  twitterUrl: z.string().optional().describe("Twitter/X profile URL"),
  preferredLanguage: z
    .string()
    .regex(/^([a-z]{2,3}(-[A-Za-z]{2,4})?)?$/, "Use a language code such as es, en, pt-BR (empty string clears)")
    .optional()
    .describe('Language the contact writes and reads (translation module, v0.80): es, en, pt-BR... Pass "" on update to clear'),
  city: z.string().optional().describe("City"),
  state: z.string().optional().describe("State or province"),
  country: z.string().optional().describe("Country"),
  industry: z.string().optional().describe("Industry sector"),
  companySize: z.string().optional().describe("Company size range (e.g. '11-50', '51-200')"),
  cnpj: z.string().optional().describe("Brazilian company registration (CNPJ)"),
  companyWebsite: z.string().optional().describe("Company website URL"),
  acquisitionChannel: z.string().optional().describe("How this contact was acquired"),
  customFields: z.record(z.any()).optional().describe("Custom field key-value pairs"),
};

const CONTACT_RELATIONS = ["customer", "personal", "team", "supplier", "partner", "automated"] as const;

export function registerContactTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_list_contacts",
    "List contacts in the CRM (newest first, paginated by cursor). Each contact has name, email, phone, company, enrichment data and `relation` (contact type: customer = confirmed lead; personal/team/supplier/partner/automated = not a customer — the AI never replies to them and their leads are out of the funnel; absent = not classified, treated as a customer). Filter with `relation`: a type, `none` (not classified) or `non_customer` (any non-customer type). With a filter a page can come back short with hasMore=true — keep following nextCursor. Incremental sync: updatedSince (epoch ms or ISO 8601) returns only records changed from that instant, oldest change first, as raw records (no embedded joins); it cannot be combined with the other filters. Follow nextCursor while hasMore is true, then keep the highest updatedAt you saw for the next sync (at-least-once: dedupe by _id).",
    {
      relation: z
        .enum(["customer", "personal", "team", "supplier", "partner", "automated", "none", "non_customer"])
        .optional()
        .describe("Filter by contact type: customer, personal, team, supplier, partner, automated, none (not classified) or non_customer (any non-customer type)"),
      updatedSince: z
        .union([z.number(), z.string()])
        .optional()
        .describe("Incremental sync: only records changed from this instant (epoch ms or ISO 8601; a date alone = 00:00 of that day in the org timezone), ascending by updatedAt; not combinable with the other filters. The answer has syncedUntil: once hasMore is false, use it as the next updatedSince. At-least-once: dedupe by _id"),
      limit: z.number().int().min(1).max(500).optional().describe("Page size (max 500)"),
      cursor: z.string().optional().describe("nextCursor from the previous page"),
    },
    { title: "List contacts", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.relation) params.relation = args.relation;
        if (args.updatedSince !== undefined && args.updatedSince !== "") params.updatedSince = String(args.updatedSince);
        if (args.limit) params.limit = String(args.limit);
        if (args.cursor) params.cursor = args.cursor;
        const result = await client.get("/api/v1/contacts", params);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_get_contact",
    "Get full details of a specific contact by ID, including all enrichment fields, social profiles, and custom data.",
    {
      contactId: z.string().describe("The contact ID to retrieve"),
    },
    { title: "Get contact", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.get("/api/v1/contacts/get", { id: args.contactId });
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_find_contact",
    "Find a contact by EXACT phone and/or e-mail. SEARCH BEFORE YOU CREATE: call this before crm_create_contact, crm_create_lead or crm_start_conversation so you reuse the existing person instead of creating a duplicate. The phone is normalized the same way WhatsApp messages are stored (any format works: \"+55 (11) 98888-7777\", \"11988887777\"; Brazilian numbers match with or without the 9th digit). Returns { found, contacts: [{ _id, name, phone, email, matchedBy, ... }], normalizedPhone }, oldest first. For fuzzy text (name, company) use crm_search_contacts.",
    {
      phone: z.string().optional().describe("Phone number in any format"),
      email: z.string().optional().describe("E-mail address (case-insensitive)"),
    },
    { title: "Find contact", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      if (!args.phone && !args.email) {
        return errorResult(new Error("Pass phone, email or both"));
      }
      const params: Record<string, string> = {};
      if (args.phone) params.phone = args.phone;
      if (args.email) params.email = args.email;
      const result = await client.get("/api/v1/contacts/lookup", params);
      return successResult(result);
    }
  );

  server.tool(
    "crm_create_contact",
    "Create a new contact in the CRM with personal details, company info, social profiles, location, and custom fields. Search first with crm_find_contact: when a contact with the same phone or e-mail already exists the call fails with status 409 code \"duplicate\" and the existing contactId — use that contact. Only pass allowDuplicate=true when a human confirmed it is really a different person. The phone is stored normalized (digits with country code). Each call carries an Idempotency-Key (generated, or yours) so a retry never creates twice.",
    {
      ...extendedContactFields,
      allowDuplicate: z
        .boolean()
        .optional()
        .describe("Create even when a contact with the same phone/e-mail exists (only after a human confirmed it is a different person)"),
      idempotencyKey: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9._:-]+$/)
        .optional()
        .describe("Optional. Reuse the same value to retry the same create safely; omitted = one is generated per call"),
    },
    { title: "Create contact", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async ({ idempotencyKey, ...args }) => {
      try {
        const result = await client.post("/api/v1/contacts/create", args, createWriteOptions(idempotencyKey));
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_update_contact",
    "Update an existing contact's information. Only provided fields are changed; omitted fields remain unchanged. `relation` sets the contact type: personal/team/supplier/partner/automated mark the contact as NOT a customer (the AI attendant stops replying and processing, follow-ups/campaigns stop, open leads are archived); customer brings it back as a lead (restores the most recent lead or creates one); null clears it — and clearing a non-customer type ALSO brings the contact back as a lead (restores the most recent one or CREATES a new lead), because an unclassified contact is treated as a customer. Changing `relation` needs contacts:edit and a key that acts as a PERSON (agent keys, including every AI member key, get 403). With an agent key, changing phone/whatsappNumber of a customer a person is serving, or writing that number onto another contact, fails with 409 human_owns_conversation.",
    {
      contactId: z.string().describe("ID of the contact to update"),
      ...extendedContactFields,
      relation: z
        .enum(CONTACT_RELATIONS)
        .nullable()
        .optional()
        .describe("Contact type: customer (lead), personal, team, supplier, partner, automated; null clears (not classified = treated as customer: on a non-customer contact this restores or CREATES a lead)"),
    },
    { title: "Update contact", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/contacts/update", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_enrich_contact",
    "Write enrichment data to a contact after AI research (e.g. from web scraping, LinkedIn lookup). Tracks data source and confidence for each enriched field. With an agent key, phone/whatsappNumber of a customer a person is serving cannot be changed (409 human_owns_conversation).",
    {
      contactId: z.string().describe("ID of the contact to enrich"),
      fields: z.record(z.any()).describe("Key-value pairs of fields to update (e.g. { linkedinUrl: '...', industry: '...' })"),
      source: z.string().describe("Source of the enrichment data (e.g. 'linkedin', 'web_research', 'manual')"),
      confidence: z.number().min(0).max(1).optional().describe("Confidence score from 0 to 1"),
    },
    { title: "Enrich contact", readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/contacts/enrich", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_get_contact_gaps",
    "Get which contact fields are empty/missing. Essential for knowing what data to research before calling crm_enrich_contact.",
    {
      contactId: z.string().describe("The contact ID to check for gaps"),
    },
    { title: "Get missing contact fields", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.get("/api/v1/contacts/gaps", { id: args.contactId });
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );

  server.tool(
    "crm_search_contacts",
    "Search contacts by name, email, company, or other text fields. More efficient than listing all contacts when looking for a specific person.",
    {
      query: z.string().describe("Search text to match against contact fields"),
      limit: z.number().optional().describe("Maximum results to return (default 20, max 100)"),
    },
    { title: "Search contacts", readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = { q: args.query };
        if (args.limit) params.limit = String(args.limit);
        const result = await client.get("/api/v1/contacts/search", params);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    }
  );
}
