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
import { registerInboxTools } from "./tools/inbox.js";
import { registerFileTools } from "./tools/files.js";
import { registerApprovalTools } from "./tools/approvals.js";
import { registerPrompts } from "./prompts.js";
import { registerResources } from "./resources.js";
import { routeToolErrorsThroughErrorResult } from "./utils.js";

// Single source of truth for the version: package.json (shipped in the npm package, one level above dist/).
const { version: PACKAGE_VERSION } = createRequire(import.meta.url)("../package.json") as { version: string };

function createServer(apiUrl: string, apiKey: string) {
  const server = new McpServer({
    name: "hnbcrm",
    version: PACKAGE_VERSION,
  });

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
  registerInboxTools(server, client);
  registerFileTools(server, client);
  registerApprovalTools(server, client);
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
