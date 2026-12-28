/**
 * `nextStep` das recusas a agente na REST: o que fazer agora, em inglês (quem lê é o agente), por `code`. O MCP só põe o
 * texto dele quando o corpo vem sem `nextStep`; por isso os textos daqui e os de `mcp-server/src/utils.ts` são os MESMOS
 * (`mcpSendGuards.test.ts` compara). Recusa com texto próprio (repasse pendente, assumir, reatribuir) manda o dela.
 */
export const AGENT_NEXT_STEP = {
  opt_out:
    "This number asked not to receive messages and the message was NOT sent. Ask a human before doing anything else; never override it on your own. An agent key (every AI member key, and human keys created as agent) cannot send optOutAck (the server refuses it with HTTP 403 code human_ack_required): the human has to do it in the app.",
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
} as const;

/** Texto do `code`, ou undefined para código sem próximo passo. */
export function agentNextStep(code: string): string | undefined {
  return Object.prototype.hasOwnProperty.call(AGENT_NEXT_STEP, code) ? AGENT_NEXT_STEP[code as keyof typeof AGENT_NEXT_STEP] : undefined;
}
