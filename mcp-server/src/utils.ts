import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { randomUUID } from "node:crypto";
import { HnbCrmApiError, HnbCrmClientError, type WriteOptions } from "./client.js";

// Pilha/caminho interno que um backend antigo ainda possa devolver ("… at handler (../convex/leads.ts:1503:19)").
const INLINE_TRACE = /\s+at\s+(?:[\w$.<>\[\] ]+\s)?\(?(?:\.\.?\/|\/|file:|convex:)[^)\s]*\)?/g;

function cleanMessage(message: string): string {
  const firstLine = message.split("\n").find((l) => l.trim() !== "" && !/^\s*at\s/.test(l)) ?? message;
  return firstLine.replace(INLINE_TRACE, "").replace(/^(?:Uncaught\s+)?(?:ConvexError|Error):\s*/, "").trim() || message;
}

/**
 * The ONE place that turns a failure into a tool result. An API error keeps its HTTP `status` and the useful fields of
 * the error body (e.g. `optOut`, `violations`, `retryAfterSeconds`), so the agent can tell 404 from 409, 429 or 500;
 * a client-side failure keeps its `code` (timeout, read_only, local_write_limit, network). Never carries the API key:
 * the client already redacts message and body.
 */
export function errorResult(error: unknown) {
  let text: string;
  if (error instanceof HnbCrmApiError) {
    const { error: _bodyError, code, status: _bodyStatus, ...rest } = error.body ?? {};
    // Body fields first: they can never overwrite the message or the real HTTP status.
    const details: Record<string, unknown> = { ...rest, error: cleanMessage(error.message), status: error.status };
    if (code !== undefined && code !== error.status) details.code = code;
    if (error.status === 409 && rest.optOut === true && details.nextStep === undefined) {
      details.nextStep =
        "This number asked not to receive messages. Ask a human before doing anything else; never override it on your own. An AI member's API key cannot send optOutAck (the server refuses it with HTTP 400): the human has to do it in the app.";
    }
    text = JSON.stringify(details, null, 2);
  } else if (error instanceof HnbCrmClientError) {
    const details: Record<string, unknown> = { error: error.message, code: error.code };
    if (error.retryAfterSeconds !== undefined) details.retryAfterSeconds = error.retryAfterSeconds;
    text = JSON.stringify(details, null, 2);
  } else {
    text = cleanMessage(error instanceof Error ? error.message : String(error));
  }
  return {
    content: [{ type: "text" as const, text }],
    isError: true,
  };
}

export function successResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

/**
 * Makes every tool registered on `server` answer failures through `errorResult`, also the tools whose handler lets
 * the error escape (the SDK would otherwise return only `error.message`, losing the HTTP status). Call once, before
 * registering tools.
 */
export function routeToolErrorsThroughErrorResult(server: McpServer): void {
  const original = server.tool.bind(server) as (...args: unknown[]) => unknown;
  (server as unknown as { tool: (...args: unknown[]) => unknown }).tool = (...args: unknown[]) => {
    const last = args[args.length - 1];
    if (typeof last === "function") {
      const handler = last as (...a: unknown[]) => unknown;
      args[args.length - 1] = async (...a: unknown[]) => {
        try {
          return await handler(...a);
        } catch (error) {
          return errorResult(error);
        }
      };
    }
    return original(...args);
  };
}

/** Page size of the list tools: default 50, at most `max` (keeps one answer from reaching hundreds of KB). */
export function pageLimit(limit: number | undefined, max: number, fallback = 50): string {
  const n = limit === undefined || !Number.isFinite(limit) || limit <= 0 ? fallback : Math.floor(limit);
  return String(Math.min(n, max));
}

/**
 * `Idempotency-Key` of a create tool: the explicit one when the agent passes it (reuse it to retry the SAME create),
 * otherwise a fresh one per call. With a key the client may retry a 429/503 safely and the server never creates twice.
 */
export function createWriteOptions(explicitKey?: string): WriteOptions {
  return { idempotencyKey: explicitKey && explicitKey.trim() !== "" ? explicitKey.trim() : `mcp-${randomUUID()}` };
}
