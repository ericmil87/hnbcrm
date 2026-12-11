import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { HnbCrmApiError, HnbCrmClientError } from "./client.js";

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
    const { error: _bodyError, code, ...rest } = error.body ?? {};
    const details: Record<string, unknown> = { error: cleanMessage(error.message), status: error.status };
    if (code !== undefined && code !== error.status) details.code = code;
    Object.assign(details, rest);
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

/**
 * Date input of the task tools: ISO 8601 (`2026-12-14T15:00:00Z`) or unix milliseconds (number or digit string).
 * Returns milliseconds; throws a clear error for anything else (the API would otherwise answer 400/500).
 */
export function toEpochMs(value: string | number | undefined, field: string): number | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
  } else {
    const s = value.trim();
    if (/^-?\d+$/.test(s)) return Number(s);
    const ms = /^\d{4}-\d{2}-\d{2}/.test(s) ? Date.parse(s) : NaN;
    if (!Number.isNaN(ms)) return ms;
  }
  throw new Error(`${field} must be an ISO 8601 date (e.g. 2026-12-14T15:00:00Z) or unix milliseconds; got ${JSON.stringify(value)}`);
}

/** Page size of the list tools: default 50, at most `max` (keeps one answer from reaching hundreds of KB). */
export function pageLimit(limit: number | undefined, max: number, fallback = 50): string {
  const n = limit === undefined || !Number.isFinite(limit) || limit <= 0 ? fallback : Math.floor(limit);
  return String(Math.min(n, max));
}
