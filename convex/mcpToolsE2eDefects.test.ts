// @vitest-environment node
/**
 * Lado TOOL dos defeitos do E2E do `hnbcrm-mcp` 0.7.0 (11/12/2026). O pacote tem `node_modules` próprio e o CI instala
 * só a raiz: as tools são checadas por LEITURA do fonte (como `mcpTools.test.ts`); `utils.ts` e o cliente não dependem
 * do SDK em tempo de execução, então são importados e testados de verdade.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { HnbCrmApiError, HnbCrmClientError } from "../mcp-server/src/client";
import { errorResult, pageLimit, routeToolErrorsThroughErrorResult } from "../mcp-server/src/utils";
import { PREF_DEFAULTS } from "./lib/notificationPrefs";

const ROOT = path.join(__dirname, "..");
const src = (file: string) => readFileSync(path.join(ROOT, "mcp-server/src", file), "utf8");

/** Bloco de uma tool: de `server.tool("nome"` até a próxima tool. */
function toolBlock(file: string, name: string): string {
  const s = src(`tools/${file}`);
  const start = s.indexOf(`"${name}"`);
  expect(start, `${name} em ${file}`).toBeGreaterThan(-1);
  const next = s.indexOf("server.tool(", start);
  return s.slice(start, next === -1 ? undefined : next);
}

describe("D1: crm_search_tasks manda q (a rota lê q)", () => {
  test("o parâmetro enviado é q, não query", () => {
    const block = toolBlock("tasks.ts", "crm_search_tasks");
    expect(block).toMatch(/\{\s*q:\s*args\.query\s*\}/);
    expect(block).not.toMatch(/\{\s*query:\s*args\.query/);
  });
});

describe("D3: a tool repassa a data como veio; a conversão é só no servidor", () => {
  test("nenhuma tool de tarefa converte data na máquina do usuário", () => {
    const tasks = src("tools/tasks.ts");
    expect(tasks).not.toMatch(/toEpochMs|Date\.parse|new Date\(/);
    expect(src("utils.ts")).not.toMatch(/toEpochMs/);
  });
  test("as descrições dizem a regra de fuso com todas as letras", () => {
    const create = toolBlock("tasks.ts", "crm_create_task");
    expect(create).toMatch(/WITHOUT an offset .* ORGANIZATION's timezone/);
    expect(create).toMatch(/date alone .* 23:59 of that day in the organization's timezone/);
    expect(create).toMatch(/seconds are rejected/);
    expect(toolBlock("tasks.ts", "crm_list_tasks")).toMatch(/ORGANIZATION's timezone/);
    expect(toolBlock("tasks.ts", "crm_update_task")).toMatch(/organization timezone/);
  });
});

describe("D2/D10: crm_update_task e crm_list_tasks", () => {
  test("crm_update_task descreve que assignedTo substitui os responsáveis e checklist inteira", () => {
    const block = toolBlock("tasks.ts", "crm_update_task");
    expect(block).toMatch(/already an assignee nothing changes \(other assignees are kept\)/);
    expect(block).toMatch(/Replace the whole checklist/);
  });
  test("status de crm_list_tasks é enum do backend e não sugere overdue como status", () => {
    const block = toolBlock("tasks.ts", "crm_list_tasks");
    expect(block).toMatch(/z\s*\.enum\(\["pending", "in_progress", "completed", "cancelled"\]\)/);
    expect(block).not.toMatch(/'overdue'\)/);
  });
});

describe("D4/D5: listas com cursor e limite padrão menor", () => {
  const cases: Array<[string, string]> = [
    ["leads.ts", "crm_list_leads"],
    ["conversations.ts", "crm_list_conversations"],
    ["conversations.ts", "crm_get_messages"],
    ["handoffs.ts", "crm_list_handoffs"],
    ["activities.ts", "crm_get_activities"],
  ];
  test.each(cases)("%s %s expõe cursor e limit, manda limit pelo pageLimit e explica nextCursor", (file, name) => {
    const block = toolBlock(file, name);
    expect(block).toMatch(/cursor:\s*z\.string\(\)\.optional\(\)/);
    expect(block).toMatch(/limit:\s*z/);
    expect(block).toMatch(/pageLimit\(args\.limit, 200\)/);
    expect(block).toMatch(/params\.cursor = args\.cursor/);
    expect(block).toMatch(/nextCursor/);
  });
  test("pageLimit: padrão 50, teto respeitado", () => {
    expect(pageLimit(undefined, 200)).toBe("50");
    expect(pageLimit(500, 200)).toBe("200");
    expect(pageLimit(10, 200)).toBe("10");
    expect(pageLimit(0, 200)).toBe("50");
  });
});

describe("D8: errorResult num lugar só, com status e sem pilha", () => {
  test("erro da API leva status e campos úteis do corpo", () => {
    const r = errorResult(new HnbCrmApiError("Lead not found", 404, { error: "Lead not found", code: 404 }));
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.content[0].text)).toEqual({ error: "Lead not found", status: 404 });
    const opt = JSON.parse(errorResult(new HnbCrmApiError("x", 409, { error: "x", code: 409, optOut: true })).content[0].text);
    expect(opt).toMatchObject({ status: 409, optOut: true });
  });
  test("pilha de backend antigo é removida da mensagem", () => {
    const r = errorResult(
      new HnbCrmApiError("Uncaught ConvexError: A campanha não está em andamento at pauseCampaignHandler (../../convex/campaigns.ts:2493:43)", 400, {})
    );
    expect(JSON.parse(r.content[0].text).error).toBe("A campanha não está em andamento");
  });
  test("o corpo nunca sobrescreve status nem mensagem; 409 de opt-out leva optOut e nextStep", () => {
    const r = JSON.parse(errorResult(new HnbCrmApiError("real", 404, { error: "outro", status: 200, code: 404, hint: "h" })).content[0].text);
    expect(r).toEqual({ hint: "h", error: "real", status: 404 });
    const opt = JSON.parse(errorResult(new HnbCrmApiError("opt", 409, { error: "opt", code: 409, optOut: true })).content[0].text);
    expect(opt.optOut).toBe(true);
    expect(opt.nextStep).toMatch(/Ask a human/);
    expect(opt.nextStep).toMatch(/agent key \(every AI member key, and human keys created as agent\) cannot send optOutAck \(the server refuses it with HTTP 400\)/);
  });
  test("nenhum arquivo de tools tem helper local de erro nem errorResult(e.message)", () => {
    for (const f of ["campaigns.ts", "groups.ts", "notifications.ts", "tasks.ts", "leads.ts", "contacts.ts"]) {
      const code = src(`tools/${f}`);
      expect(code, f).not.toMatch(/errorResult\(e\.message\)|function apiErrorResult/);
    }
  });
  test("erro do cliente leva o código (timeout/read_only/...) e o tempo de espera", () => {
    const r = JSON.parse(errorResult(new HnbCrmClientError("limit", "local_write_limit", 12)).content[0].text);
    expect(r).toEqual({ error: "limit", code: "local_write_limit", retryAfterSeconds: 12 });
  });
  test("tool que deixa o erro escapar também passa pelo errorResult", async () => {
    const registered: unknown[][] = [];
    const fake = { tool: (...args: unknown[]) => registered.push(args) };
    routeToolErrorsThroughErrorResult(fake as never);
    fake.tool("crm_x", "desc", {}, async () => {
      throw new HnbCrmApiError("Conversation not found", 404, { error: "Conversation not found", code: 404 });
    });
    const handler = registered[0][3] as () => Promise<{ isError: boolean; content: { text: string }[] }>;
    const out = await handler();
    expect(out.isError).toBe(true);
    expect(JSON.parse(out.content[0].text).status).toBe(404);
  });
  test("o índice instala o desvio antes de registrar as tools", () => {
    const index = src("index.ts");
    const at = index.indexOf("routeToolErrorsThroughErrorResult(server)");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(index.indexOf("registerLeadTools(server, client)"));
  });
  test("notificações passam o erro inteiro (não só a mensagem)", () => {
    expect(src("tools/notifications.ts")).not.toMatch(/errorResult\(e\.message\)/);
  });
});

describe("D9: idempotentHint só quando repetir não tem efeito extra", () => {
  test.each([
    ["conversations.ts", "crm_start_conversation"],
    ["conversations.ts", "crm_send_message"],
    ["leads.ts", "crm_create_lead"],
    ["leads.ts", "crm_update_lead"],
    ["leads.ts", "crm_move_lead"],
    ["leads.ts", "crm_assign_lead"],
    ["handoffs.ts", "crm_request_handoff"],
    ["handoffs.ts", "crm_accept_handoff"],
    ["handoffs.ts", "crm_reject_handoff"],
  ])("%s %s não é idempotente", (file, name) => {
    expect(toolBlock(file, name)).toMatch(/idempotentHint: false/);
  });
});

describe("baixos: D14, D15, D16", () => {
  test("D15: a tool de preferências conhece todo flag do backend", () => {
    const block = toolBlock("notifications.ts", "crm_update_notification_preferences");
    const missing = Object.keys(PREF_DEFAULTS).filter((flag) => !new RegExp(`\\b${flag}:\\s*z\\s*\\.boolean\\(\\)`).test(block));
    expect(missing, "flags de PREF_DEFAULTS sem campo na tool").toEqual([]);
  });
  test("D14: relation null avisa que pode criar lead", () => {
    expect(toolBlock("contacts.ts", "crm_update_contact")).toMatch(/CREATES a new lead/);
  });
  test("D16: crm_create_lead expõe currency", () => {
    expect(toolBlock("leads.ts", "crm_create_lead")).toMatch(/currency:\s*z\.string\(\)/);
  });
  test("D6: crm_update_lead descreve que qualification é gravada", () => {
    expect(toolBlock("leads.ts", "crm_update_lead")).toMatch(/BANT qualification\. Only the fields you send change/);
  });
});
