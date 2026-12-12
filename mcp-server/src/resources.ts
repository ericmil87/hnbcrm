import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HnbCrmClient } from "./client.js";

export function registerResources(server: McpServer, client: HnbCrmClient) {
  server.resource(
    "me",
    "hnbcrm://me",
    {
      description:
        "Who this API key is: organization, owning member (id, name, type, role), key (actsAs agent|person, readOnly, expiresAt), effective permissions per category, rate limits and whether the event feed is on. Read it first (same data as crm_whoami).",
      mimeType: "application/json",
    },
    async () => {
      const result = await client.get("/api/v1/me");
      return {
        contents: [
          {
            uri: "hnbcrm://me",
            mimeType: "application/json",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.resource(
    "boards",
    "hnbcrm://boards",
    {
      description:
        "Pipeline boards and stages configured in this HNBCRM organization. Use these IDs when creating or moving leads.",
      mimeType: "application/json",
    },
    async () => {
      const result = await client.get("/api/v1/boards");
      return {
        contents: [
          {
            uri: "hnbcrm://boards",
            mimeType: "application/json",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.resource(
    "team",
    "hnbcrm://team",
    {
      description:
        "Team members (humans and AI agents) in this HNBCRM organization. Use these IDs for lead assignment and handoffs.",
      mimeType: "application/json",
    },
    async () => {
      const result = await client.get("/api/v1/team-members");
      return {
        contents: [
          {
            uri: "hnbcrm://team",
            mimeType: "application/json",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.resource(
    "fields",
    "hnbcrm://fields",
    {
      description:
        "Custom field definitions available in this HNBCRM organization. Shows field names, types, and options for use with lead and contact custom fields.",
      mimeType: "application/json",
    },
    async () => {
      const result = await client.get("/api/v1/field-definitions");
      return {
        contents: [
          {
            uri: "hnbcrm://fields",
            mimeType: "application/json",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );

  server.resource(
    "lead-sources",
    "hnbcrm://lead-sources",
    {
      description:
        "Lead sources (origins such as website, referral, campaign) configured in this HNBCRM organization. Use these IDs as sourceId when creating or updating leads.",
      mimeType: "application/json",
    },
    async () => {
      const result = await client.get("/api/v1/lead-sources");
      return {
        contents: [
          {
            uri: "hnbcrm://lead-sources",
            mimeType: "application/json",
            text: JSON.stringify(result, null, 2),
          },
        ],
      };
    }
  );
}
