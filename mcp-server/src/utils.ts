import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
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
/**
 * What the agent should do next for each structured refusal of the send / "human only" guards (security round,
 * front J). Keyed by the body `code` the REST API returns.
 */
export const NEXT_STEP_BY_CODE: Record<string, string> = {
  human_ack_required:
    "Only a person can do this (launching or resuming a campaign, retrying failures of a completed campaign or of one paused by the plan quota, removing an opt-out, activating a group post, approving a group post text, changing targets/schedule/content of an ACTIVE group post, accepting or rejecting a handoff not addressed to you, changing a contact type, a person-only agenda act (force, closing resources, resolving conflicts, status), or acknowledging a warning such as optOutAck or notOnWhatsappAck). Do NOT retry with this API key: leave everything ready (draft, post, message, internal note) and ask a human on the team to finish it in the HNBCRM app.",
  non_customer:
    "This contact is marked as not a customer (personal, team, supplier, partner or automated): AI agents do not message them. Do not retry; if the classification looks wrong, ask a human to change the contact type in the app.",
  human_owns_conversation:
    "A human (ownerMemberId) took over this conversation. Do not write to the customer: leave an internal note (isInternal: true) for that person or ask them what to do.",
  native_ai_active:
    "HNBCRM's built-in AI attendant is answering this conversation on autopilot; two bots in the same chat confuse the customer. To take it over, assign the lead to yourself (crm_assign_lead / POST /leads/assign), which turns the built-in attendant off for it, or pause the built-in AI on this conversation (crm_pause_conversation_ai / POST /conversations/ai-pause, if available); otherwise leave an internal note instead.",
  window_closed:
    "The official WhatsApp 24-hour service window is closed: free text would not be delivered. Re-engage with an approved template (crm_send_template_message), and only when a human wants it.",
  send_cap:
    "Server-side send cap for AI agents reached (see scope and limit). Do not retry in a loop: wait retryAfterSeconds; for scope 'conversation' wait for the customer to reply or hand the conversation to a human.",
  agent_policy:
    "The organization's agenda policy does not let an AI agent do this (see reason, when present). Do not retry or work around it: leave the exact request ready in an internal note and ask a human on the team, for example with crm_request_handoff (POST /api/v1/leads/handoff). Tell the customer BEFORE requesting the handoff: while it waits for a person, your messages to the customer are refused (internal notes still work).",
  invalid_cursor:
    "The cursor is not a nextCursor of this list (corrupted, truncated or from another list). The list did NOT end: start over without cursor and page with the nextCursor of each answer.",
  file_in_message:
    "This file is already an attachment of a conversation message; deleting it would break that message. Leave it; ask a human if it really must go.",
  idempotency_key_reused:
    "This idempotencyKey was already used with different data. If you meant the same send, repeat it with the exact same data; for a new message use a new key (or omit it).",
};

export function errorResult(error: unknown, extra?: Record<string, unknown>) {
  let text: string;
  if (error instanceof HnbCrmApiError) {
    const { error: _bodyError, code, status: _bodyStatus, ...rest } = error.body ?? {};
    // Body fields first: they can never overwrite the message or the real HTTP status.
    const details: Record<string, unknown> = { ...rest, error: cleanMessage(error.message), status: error.status, ...(extra ?? {}) };
    if (code !== undefined && code !== error.status) details.code = code;
    if (error.status === 409 && rest.optOut === true && details.nextStep === undefined) {
      details.nextStep =
        code === "opt_out"
          ? "This number asked not to receive messages and the message was NOT sent. Ask a human before doing anything else; never override it on your own. An agent key (every AI member key, and human keys created as agent) cannot send optOutAck (the server refuses it with HTTP 403 code human_ack_required): the human has to do it in the app."
          : "This number asked not to receive messages. Ask a human before doing anything else; never override it on your own. An agent key (every AI member key, and human keys created as agent) cannot send optOutAck (the server refuses it with HTTP 400): the human has to do it in the app.";
    }
    if (typeof code === "string" && NEXT_STEP_BY_CODE[code] && details.nextStep === undefined) {
      details.nextStep = NEXT_STEP_BY_CODE[code];
    }
    text = JSON.stringify(details, null, 2);
  } else if (error instanceof HnbCrmClientError) {
    const details: Record<string, unknown> = { error: error.message, code: error.code, ...(extra ?? {}) };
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

/**
 * Idempotency key of a send: the one the agent passed, or a fresh one per tool call. The client retries a write with a
 * key on 429/503, and the agent can repeat the SAME send after a timeout by passing back the key the tool reported.
 */
export function sendIdempotencyKey(given: string | undefined): string {
  return given && given.trim() !== "" ? given : `mcp-${randomUUID()}`;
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
