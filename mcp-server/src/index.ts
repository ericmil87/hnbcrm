#!/usr/bin/env node

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createRequire } from "node:module";
import { HnbCrmClient, clientOptionsFromEnv } from "./client.js";
import { registerLeadTools } from "./tools/leads.js";
import { registerContactTools } from "./tools/contacts.js";
import { registerConversationTools } from "./tools/conversations.js";
import { registerHandoffTools } from "./tools/handoffs.js";
import { registerPipelineTools } from "./tools/pipeline.js";
import { registerActivityTools } from "./tools/activities.js";
import { registerTaskTools } from "./tools/tasks.js";
import { registerCalendarTools } from "./tools/calendar.js";
import { registerSchedulingTools } from "./tools/scheduling.js";
import { registerNotificationTools } from "./tools/notifications.js";
import { registerCampaignTools } from "./tools/campaigns.js";
import { registerGroupTools } from "./tools/groups.js";
import { registerEventTools } from "./tools/events.js";
import { registerInboxTools } from "./tools/inbox.js";
import { registerFileTools } from "./tools/files.js";
import { registerApprovalTools } from "./tools/approvals.js";
import { registerCatalogTools } from "./tools/catalog.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
import { routeToolErrorsThroughErrorResult } from "./utils.js";

// Single source of truth for the version: package.json (shipped in the npm package, one level above dist/).
const { version: PACKAGE_VERSION } = createRequire(import.meta.url)("../package.json") as { version: string };

/**
 * Instruções do servidor (enviadas no `initialize`): como um agente deve começar e o que nunca fazer sozinho.
 * Exportado para o teste de guarda conferir o texto.
 */
export const SERVER_INSTRUCTIONS = [
  "Start every session with crm_whoami (or read hnbcrm://me): it tells you which organization, which member and which key you are, whether the key acts as an agent or as a person, your effective permissions per category, the agenda AI booking policy and the rate limits. Plan with it instead of discovering limits through 403 errors.",
  "Never give acknowledgements that belong to a person: optOutAck, notOnWhatsappAck, changing a contact's relation, forcing agenda rules (force), closing or reopening resources, resolving conflicts or changing appointment status. With an agent key the API refuses them anyway.",
  "When the API refuses an action because you are an agent (403 or a 409 with code agent_policy), do not retry or work around it: leave everything ready (summary, ids, the exact request) and ask a human on the team to do it, for example with crm_request_handoff. Tell the customer BEFORE requesting the handoff: while it waits for a person, your messages to the customer are refused (internal notes still work).",
].join("\n\n");

function createServer(apiUrl: string, apiKey: string) {
  const server = new McpServer(
    {
      name: "hnbcrm",
      version: PACKAGE_VERSION,
    },
    { instructions: SERVER_INSTRUCTIONS }
  );

  const client = new HnbCrmClient(apiUrl, apiKey, clientOptionsFromEnv(process.env));
  // Every tool failure (caught or not) goes through utils.errorResult: HTTP status + useful body fields.
  routeToolErrorsThroughErrorResult(server);

  registerLeadTools(server, client);
  registerContactTools(server, client);
  registerConversationTools(server, client);
  registerHandoffTools(server, client);
  registerPipelineTools(server, client);
  registerActivityTools(server, client);
  registerTaskTools(server, client);
  registerCalendarTools(server, client);
  registerSchedulingTools(server, client);
  registerNotificationTools(server, client);
  registerCampaignTools(server, client);
  registerGroupTools(server, client);
  registerEventTools(server, client);
  registerInboxTools(server, client);
  registerFileTools(server, client);
  registerApprovalTools(server, client);
  registerCatalogTools(server, client);
  registerResources(server, client);
  registerPrompts(server);

  return server;
}

async function main() {
  if (!process.env.HNBCRM_API_URL || !process.env.HNBCRM_API_KEY) {
    console.error(
      "Missing required environment variables: HNBCRM_API_URL and HNBCRM_API_KEY"
    );
    process.exit(1);
  }

  const server = createServer(process.env.HNBCRM_API_URL, process.env.HNBCRM_API_KEY);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// Run stdio transport when executed directly
if (process.env.HNBCRM_API_URL) {
  main().catch((error) => {
    console.error("Fatal error:", error);
    process.exit(1);
  });
}
