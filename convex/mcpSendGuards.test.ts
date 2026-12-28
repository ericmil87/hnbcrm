// @vitest-environment node
/**
 * Frente J (rodada de segurança): lado MCP das guardas de envio e dos atos só de pessoa. As tools são checadas por
 * LEITURA do fonte (o pacote tem `node_modules` próprio); `utils.ts` é importado e testado de verdade.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { HnbCrmApiError, HnbCrmClientError } from "../mcp-server/src/client";
import { errorResult, NEXT_STEP_BY_CODE, sendIdempotencyKey } from "../mcp-server/src/utils";
import { AGENT_NEXT_STEP } from "./lib/agentNextStep";
import { HANDOFF_NEXT_STEP } from "./lib/restAgentOwnership";

const ROOT = path.join(__dirname, "..");
const src = (file: string) => readFileSync(path.join(ROOT, "mcp-server/src", file), "utf8");

function toolBlock(file: string, name: string): string {
  const s = src(`tools/${file}`);
  const start = s.indexOf(`"${name}"`);
  expect(start, `${name} em ${file}`).toBeGreaterThan(-1);
  const next = s.indexOf("server.tool(", start);
  return s.slice(start, next === -1 ? undefined : next);
}

const parse = (r: { content: { text: string }[] }) => JSON.parse(r.content[0].text);

describe("errorResult: nextStep para os códigos novos", () => {
  test.each([
    ["human_ack_required", 403, /Only a person can do this[\s\S]*ask a human/],
    ["non_customer", 409, /not a customer/],
    ["human_owns_conversation", 409, /internal note/],
    ["native_ai_active", 409, /crm_assign_lead \/ POST \/leads\/assign[\s\S]*crm_pause_conversation_ai \/ POST \/conversations\/ai-pause, if available/],
    ["window_closed", 409, /crm_send_template_message/],
    ["send_cap", 429, /retryAfterSeconds[\s\S]*customer to reply/],
    ["idempotency_key_reused", 409, /new key/],
  ])("%s → nextStep", (code, status, re) => {
    const r = parse(errorResult(new HnbCrmApiError("msg", status, { error: "msg", code, ownerMemberId: "m1" })));
    expect(r).toMatchObject({ status, code, error: "msg" });
    expect(r.nextStep).toMatch(re);
    expect(NEXT_STEP_BY_CODE[code]).toBe(r.nextStep);
  });

  test("opt-out do /send (code opt_out) diz 403; o de /start segue dizendo 400", () => {
    const send = parse(errorResult(new HnbCrmApiError("o", 409, { error: "o", code: "opt_out", optOut: true })));
    expect(send).toMatchObject({ optOut: true, code: "opt_out" });
    expect(send.nextStep).toMatch(/HTTP 403 code human_ack_required/);
    const start = parse(errorResult(new HnbCrmApiError("o", 409, { error: "o", code: 409, optOut: true })));
    expect(start.nextStep).toMatch(/HTTP 400/);
  });

  test("REST e MCP dizem o mesmo próximo passo por código; o do corpo da REST vence o do MCP", () => {
    for (const [code, text] of Object.entries(AGENT_NEXT_STEP)) {
      const own = parse(errorResult(new HnbCrmApiError("m", 409, { error: "m", code, ...(code === "opt_out" ? { optOut: true } : {}) })));
      expect(own.nextStep, code).toBe(text);
    }
    const body = { error: "m", code: "human_owns_conversation", handoffPending: true, nextStep: "do corpo" };
    expect(parse(errorResult(new HnbCrmApiError("m", 409, body))).nextStep).toBe("do corpo");
  });

  test("o extra (idempotencyKey) vai junto, sem sobrescrever o status", () => {
    const api = parse(errorResult(new HnbCrmApiError("x", 429, { error: "x", code: "send_cap" }), { idempotencyKey: "k1" }));
    expect(api).toMatchObject({ idempotencyKey: "k1", status: 429, code: "send_cap" });
    const client = parse(errorResult(new HnbCrmClientError("t", "timeout"), { idempotencyKey: "k2" }));
    expect(client).toEqual({ error: "t", code: "timeout", idempotencyKey: "k2" });
  });
});

describe("sendIdempotencyKey: uma chave por chamada quando o agente não manda", () => {
  test("mantém a chave dada; gera chaves diferentes e válidas para a REST", () => {
    expect(sendIdempotencyKey("minha-chave")).toBe("minha-chave");
    const a = sendIdempotencyKey(undefined);
    const b = sendIdempotencyKey("");
    expect(a).not.toBe(b);
    for (const k of [a, b]) expect(k).toMatch(/^[A-Za-z0-9._:\-]{1,128}$/);
  });
});

describe("tools de envio passam a chave e descrevem as recusas", () => {
  test.each([
    ["conversations.ts", "crm_send_message", "/api/v1/conversations/send"],
    ["groups.ts", "crm_send_group_message", "/api/v1/groups/send"],
  ])("%s %s", (file, name, route) => {
    const block = toolBlock(file, name);
    expect(block).toMatch(/idempotencyKey: z\s*\.string\(\)/);
    expect(block).toMatch(/const idempotencyKey = sendIdempotencyKey\(givenKey\)/);
    expect(block).toContain(`client.post("${route}", body, { idempotencyKey })`);
    expect(block).toMatch(/errorResult\(e, \{ idempotencyKey \}\)/);
    expect(block).toMatch(/send_cap/);
    expect(block).toMatch(/created=false/);
  });

  test("crm_send_message lista as guardas novas e aceita optOutAck", () => {
    const block = toolBlock("conversations.ts", "crm_send_message");
    for (const code of ["opt_out", "non_customer", "human_owns_conversation", "native_ai_active", "window_closed", "send_cap", "human_ack_required"]) {
      expect(block, code).toContain(code);
    }
    expect(block).toMatch(/optOutAck: z\s*\.boolean\(\)/);
    expect(block).toMatch(/internal notes skip all of them/);
  });

  test.each([
    ["crm_launch_campaign", /act of a PERSON[\s\S]*human_ack_required/],
    ["crm_resume_campaign", /act of a PERSON[\s\S]*human_ack_required/],
    ["crm_retry_failed_campaign_recipients", /COMPLETED campaign is an act of a PERSON[\s\S]*human_ack_required[\s\S]*plan_quota/],
  ])("%s diz que a chave de IA é recusada", (name, re) => {
    expect(toolBlock("campaigns.ts", name)).toMatch(re);
  });

  test("aceitar/recusar repasse: a tool diz que a chave de agente é recusada e qual é a exceção; o nextStep cita repasse", () => {
    for (const name of ["crm_accept_handoff", "crm_reject_handoff"]) {
      expect(toolBlock("handoffs.ts", name), name).toMatch(/act of a person[\s\S]*human_ack_required[\s\S]*ANOTHER member addressed to it/);
    }
    expect(NEXT_STEP_BY_CODE.human_ack_required).toMatch(/accepting or rejecting a handoff/);
    expect(toolBlock("handoffs.ts", "crm_request_handoff")).toMatch(/handoffPending=true/);
  });

  test("onde o produto sugere pedir repasse, avisa: diga ao cliente ANTES, porque depois a mensagem é recusada", () => {
    const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");
    const re = /Tell the customer BEFORE requesting the handoff: while it waits for a person, your messages to the customer are refused \(internal notes still work\)/;
    expect(AGENT_NEXT_STEP.agent_policy).toMatch(re);
    // Lead ou conversa que JÁ é de uma pessoa: mandar avisar o cliente empurraria o agente a escrever por cima dela.
    expect(HANDOFF_NEXT_STEP).not.toMatch(/tell the customer/i);
    expect(HANDOFF_NEXT_STEP).toMatch(/crm_request_handoff/);
    expect(src("prompts.ts")).toMatch(/If NO person holds it and one must take over, tell the customer first/);
    expect(src("index.ts")).toMatch(re);
    expect(toolBlock("handoffs.ts", "crm_request_handoff")).toMatch(/tell the customer[\s\S]*BEFORE this call/);
    expect(read("convex/llmsTxt.ts").match(new RegExp(re, "g"))).toHaveLength(2); // REST e MCP
    expect(read(".claude/skills/hnbcrm/references/API_REFERENCE.md")).toMatch(re);
    expect(read("convex/openapiSpec.ts")).toMatch(/avise o cliente ANTES de pedir; enquanto o repasse espera uma pessoa/);
    const workflow = read(".claude/skills/hnbcrm/references/WORKFLOWS.md");
    expect(workflow.indexOf("### Step 2: Tell the Customer")).toBeGreaterThan(-1);
    expect(workflow.indexOf("### Step 2: Tell the Customer")).toBeLessThan(workflow.indexOf("### Step 3: Request Handoff"));
  });

  test("crm_approve_group_post continua existindo e diz que a chave de IA é recusada; recusar é o caminho", () => {
    const block = toolBlock("groups.ts", "crm_approve_group_post");
    expect(block).toMatch(/REFUSES it \(HTTP 403 code human_ack_required\), with or without editedText/);
    expect(block).toContain("crm_reject_group_post");
    expect(toolBlock("groups.ts", "crm_update_group_post")).toMatch(/ACTIVE post[\s\S]*agent key \(every AI member key, and human keys created as agent\) it is REFUSED even with campaigns:full/);
  });

  test("send-template e start descrevem as guardas de agente e o teto", () => {
    for (const name of ["crm_send_template_message", "crm_start_conversation"]) {
      const block = toolBlock("conversations.ts", name);
      for (const code of ["non_customer", "human_owns_conversation", "native_ai_active", "send_cap"]) expect(block, `${name} ${code}`).toContain(code);
    }
  });
});
