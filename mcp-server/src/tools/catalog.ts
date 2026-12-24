import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { HnbCrmClient } from "../client.js";
import { createWriteOptions, errorResult, pageLimit, successResult } from "../utils.js";

// Tools over /api/v1/catalog/* (contract: the OpenAPI spec of the backend). With the Catalog module off, every one of
// them answers 403. The API refuses unknown fields, so the nested objects here are strict too: a misspelled name must
// fail instead of being dropped silently.

const availability = z.enum(["available", "unavailable", "reserved", "on_request"]);
const visibility = z.enum(["team", "admins"]);
const itemType = z.enum(["product", "service"]);
const priceMode = z.enum(["fixed", "from", "on_quote"]);
const cents = z.number().int().min(0);
const quantity = z.number().int().min(0).max(999999);

const attribute = z.object({ name: z.string(), value: z.string() }).strict();
const variant = z
  .object({
    name: z.string(),
    code: z.string().optional(),
    priceCents: z.number().int().optional(),
    quantity: z.number().int().optional(),
    availability: availability.optional(),
  })
  .strict();

const REF_HINT = "Identify the item by EXACTLY ONE of id, code or externalCode.";
const FIELDS_HINT = "Call crm_catalog_list_fields first to learn the business field keys, types and options.";
const NOT_FOUND_HINT = "An item this key cannot see answers the same 404 as one that does not exist.";

const itemRef = {
  id: z.string().optional().describe("Item id (use exactly one of id, code, externalCode)"),
  code: z.string().optional().describe("Item code (use exactly one of id, code, externalCode)"),
  externalCode: z.string().optional().describe("Item code in the external system (use exactly one of id, code, externalCode)"),
};

const idempotencyKey = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/)
  .optional()
  .describe("Optional. Reuse the same value to retry the same write safely; omitted = one is generated per call");

/** Writable fields shared by create, update and upsert lines. */
const writableFields = {
  name: z.string().max(200).optional().describe("Item name"),
  description: z.string().max(4000).nullable().optional().describe("Description (null clears, on update/upsert)"),
  brand: z.string().max(80).nullable().optional().describe("Brand (null clears, on update/upsert)"),
  category: z.string().max(80).nullable().optional().describe("Category (null clears, on update/upsert)"),
  aliases: z.array(z.string()).max(20).nullable().optional().describe("Other names customers use for the item (null clears)"),
  tags: z.array(z.string()).max(20).nullable().optional().describe("Tags (null clears)"),
  itemType: itemType.optional().describe("product (default) or service"),
  priceMode: priceMode.optional().describe("fixed (default); from = starting at; on_quote = price on request, no value"),
  priceCents: cents.optional().describe("Price in CENTS of the organization currency (R$ 49,90 = 4990); not needed for on_quote"),
  compareAtPriceCents: cents.nullable().optional().describe("Original ('was') price in cents, greater than priceCents (null clears)"),
  availability: availability.optional().describe("Availability; with quantity 0, available becomes unavailable"),
  quantity: quantity.nullable().optional().describe("Stock quantity; null removes quantity control"),
  visible: z.boolean().optional().describe("false = archived: the built-in AI and product sending do not use it"),
  fields: z
    .record(z.any())
    .optional()
    .describe("Business fields by key (see crm_catalog_list_fields): number, boolean, YYYY-MM-DD, text or list of options; null as a value clears that field"),
  attributes: z.array(attribute).max(30).nullable().optional().describe("Free name/value attributes (null clears)"),
  variants: z.array(variant).max(100).nullable().optional().describe("Variants such as color or size (null clears)"),
  visibility: visibility.optional().describe("team = the whole team; admins = only the owner and managers"),
};

/** Only on single-item create and update. */
const singleOnlyFields = {
  availabilityNote: z.string().nullable().optional().describe("Internal note about availability"),
  link: z.string().nullable().optional().describe("https address of the item"),
  ownerMemberId: z
    .string()
    .nullable()
    .optional()
    .describe("Owner (crm_list_team); null = company item. Default on create: company for catalog edit_all, the key's member for edit_own"),
  imageUrls: z
    .array(z.string())
    .max(10)
    .nullable()
    .optional()
    .describe("The WHOLE ordered photo list. Each new https URL is downloaded (JPG, PNG or WebP, up to 5 MB) and stored; a photo that fails goes to photoWarnings and the item is still saved"),
};

const upsertLine = z
  .object({
    code: z.string().optional().describe("Item code"),
    externalCode: z.string().optional().describe("Item code in the external system"),
    ...writableFields,
    imageUrls: z.array(z.string()).max(10).optional().describe("https addresses of the photos, stored as links (not downloaded)"),
  })
  .strict();

export function registerCatalogTools(server: McpServer, client: HnbCrmClient) {
  server.tool(
    "crm_catalog_search",
    `Search or list the organization's catalog items (products, services, properties, vehicles...). With q: up to 50 results by relevance (name, code, brand, aliases, typo-tolerant), no cursor. Without q: by name, paginated; a page may be short or EMPTY with hasMore=true, so keep following nextCursor with the same filters. Archived items are included unless visible=true. Prices are in cents; currentPriceCents is the price in force now (scheduled prices applied): quote that one. ${FIELDS_HINT}`,
    {
      q: z.string().optional().describe("Search text (cannot be combined with cursor)"),
      view: z
        .enum(["all", "company", "mine", "management"])
        .optional()
        .describe("all (default), company (no owner), mine (the key's member) or management (admins visibility)"),
      category: z.string().optional().describe("Exact category"),
      brand: z.string().optional().describe("Exact brand"),
      tag: z.string().optional().describe("Tag (case and accent insensitive)"),
      missing: z.enum(["foto", "categoria", "marca", "perfil"]).optional().describe("Incomplete records: what is missing (photo, category, brand, profile)"),
      availability: availability.optional().describe("Availability"),
      visible: z.boolean().optional().describe("true = in use; false = archived"),
      itemType: itemType.optional().describe("product or service"),
      minPriceCents: cents.optional().describe("Minimum current price in cents (items without a fixed price are left out)"),
      maxPriceCents: cents.optional().describe("Maximum current price in cents"),
      fieldFilters: z
        .array(
          z
            .object({
              key: z.string(),
              op: z.enum(["eq", "in", "gte", "lte", "between", "is_true", "is_false"]),
              value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]).optional(),
            })
            .strict(),
        )
        .optional()
        .describe('Filters on filterable business fields, all must match, e.g. [{"key":"quartos","op":"gte","value":2}]. between = [min, max]; in = list; is_true/is_false take no value'),
      limit: z.number().int().min(1).max(200).optional().describe("Page size (default 50, max 200; search returns at most 50)"),
      cursor: z.string().optional().describe("nextCursor from the previous page"),
    },
    { title: "Search catalog", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = { limit: pageLimit(args.limit, 200) };
        for (const key of ["q", "view", "category", "brand", "tag", "missing", "availability", "itemType", "cursor"] as const) {
          const value = args[key];
          if (value) params[key] = value;
        }
        if (args.visible !== undefined) params.visible = String(args.visible);
        if (args.minPriceCents !== undefined) params.minPriceCents = String(args.minPriceCents);
        if (args.maxPriceCents !== undefined) params.maxPriceCents = String(args.maxPriceCents);
        if (args.fieldFilters?.length) params.fieldFilters = JSON.stringify(args.fieldFilters);
        const result = await client.get("/api/v1/catalog/items", params);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "crm_catalog_get_item",
    `Get the full record of one catalog item: description, photos, variants, scheduled prices, business fields, attachments and open flags. ${REF_HINT} currentPriceCents (cents) is the price in force now. ${NOT_FOUND_HINT}`,
    { ...itemRef },
    { title: "Get catalog item", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      try {
        const params: Record<string, string> = {};
        if (args.id) params.id = args.id;
        if (args.code) params.code = args.code;
        if (args.externalCode) params.externalCode = args.externalCode;
        const result = await client.get("/api/v1/catalog/items/get", params);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "crm_catalog_list_fields",
    "List the business fields of the catalog (key, label, type, options, unit, required, filterable), how the organization names an item (itemLabels) and what THIS key may do (access). Call it before filtering by or writing business fields.",
    {},
    { title: "List catalog fields", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async () => {
      try {
        const result = await client.get("/api/v1/catalog/fields");
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "crm_catalog_create_item",
    `Create ONE catalog item. ${FIELDS_HINT} Required business fields are enforced. priceCents (cents) is optional only with priceMode on_quote. Without code, it is derived from name and brand, and repeating the same name is refused: to synchronize use crm_catalog_upsert_items. AI members can never create items (403). Each call carries an Idempotency-Key (generated, or yours) so a retry never creates twice.`,
    {
      code: z.string().max(80).optional().describe("Code, unique in the organization"),
      externalCode: z.string().max(80).optional().describe("Code in the external system, unique in the organization"),
      ...writableFields,
      ...singleOnlyFields,
      name: z.string().max(200).describe("Item name"),
      idempotencyKey,
    },
    { title: "Create catalog item", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async ({ idempotencyKey, ...args }) => {
      try {
        const result = await client.post("/api/v1/catalog/items/create", args, createWriteOptions(idempotencyKey));
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "crm_catalog_update_item",
    `Update ONE catalog item. ${REF_HINT} Those three only identify it: to change the codes use newCode / newExternalCode. Only the fields sent change; null clears (not allowed in name, priceCents, itemType, priceMode, availability, visible, visibility, fields). fields is merged with the stored values. imageUrls replaces the whole photo list. ${FIELDS_HINT} Prices are in cents. ${NOT_FOUND_HINT}`,
    {
      ...itemRef,
      newCode: z.string().max(80).optional().describe("New code"),
      newExternalCode: z.string().max(80).nullable().optional().describe("New external code; null clears"),
      ...writableFields,
      ...singleOnlyFields,
    },
    { title: "Update catalog item", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/catalog/items/update", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "crm_catalog_set_availability",
    `Change the availability, stock quantity or availability note of ONE item. ${REF_HINT} Send at least one of availability, quantity, note, reopen, confirm. quantity 0 makes it unavailable; a quantity above 0 on a sold-out item does NOT reopen it by itself (needsReopenConfirm=true: ask a human, then repeat with reopen=true). The key must be able to edit the item. ${NOT_FOUND_HINT}`,
    {
      ...itemRef,
      availability: availability.optional().describe("New availability"),
      quantity: quantity.nullable().optional().describe("Stock quantity; null removes quantity control"),
      note: z.string().nullable().optional().describe("Internal note; null or empty clears"),
      reopen: z.boolean().optional().describe("Set a sold-out item back to available"),
      confirm: z.boolean().optional().describe("Confirm the current situation still holds, without changing it"),
    },
    { title: "Set catalog availability", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/catalog/items/availability", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "crm_catalog_upsert_items",
    `Create or update up to 100 catalog items at once (stock and price sync). ALWAYS call it with dryRun=true first, check created/updated/unchanged and errors, and only then repeat with dryRun=false. Each line is matched by externalCode, otherwise by code (one of the two is required): found = only the fields sent change; not found = created (name and priceCents required; without code, the code equals externalCode). A refused line goes to errors (index = position in items) and does not stop the others. ${FIELDS_HINT} Required business fields are not enforced here; prices are in cents; imageUrls stores the links without downloading.`,
    {
      items: z.array(upsertLine).min(1).max(100).describe("Lines to create or update (1-100)"),
      dryRun: z.boolean().describe("true = only check and count, writes nothing (do this first); false = write"),
      ownerMemberId: z.string().nullable().optional().describe("Owner of the CREATED items; null = company item"),
      visibility: visibility.optional().describe("Visibility of the CREATED items whose line does not say"),
      idempotencyKey,
    },
    { title: "Upsert catalog items", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async ({ idempotencyKey, ...args }) => {
      try {
        const result = await client.post("/api/v1/catalog/items/upsert", args, createWriteOptions(idempotencyKey));
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "crm_catalog_archive_item",
    `Archive (hide) or restore ONE item. Archiving sets visible=false: the built-in AI and product sending stop using it, it stays in the list and comes back with archived=false. It is reversible and nothing is deleted. ${REF_HINT} ${NOT_FOUND_HINT}`,
    {
      ...itemRef,
      archived: z.boolean().optional().describe("Default true; false restores"),
    },
    { title: "Archive catalog item", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/catalog/items/archive", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.tool(
    "crm_catalog_flag_item",
    `Tell the item's owner (or the managers) that something is wrong, without changing the item. Use it when you can see a problem but cannot or should not edit (AI members can flag). Repeating the same reason while it is open returns the existing flag (created=false). A read-only key cannot flag. ${REF_HINT} ${NOT_FOUND_HINT}`,
    {
      ...itemRef,
      reason: z.enum(["price", "availability", "photo", "info", "other"]).describe("What is wrong"),
      note: z.string().optional().describe("Details for the person who will fix it"),
    },
    { title: "Flag catalog item", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async (args) => {
      try {
        const result = await client.post("/api/v1/catalog/items/flag", args);
        return successResult(result);
      } catch (error) {
        return errorResult(error);
      }
    },
  );
}
