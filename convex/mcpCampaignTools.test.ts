// @vitest-environment node
/**
 * Guard de build das tools MCP de campanhas/templates. O `mcp-server/` tem `node_modules` próprio, então o teste LÊ o
 * fonte: cada tool nova aponta para uma rota que existe em `ROUTE_PERMISSIONS` com o método certo, os nomes são únicos,
 * a destrutiva exige `confirm`, e as que mandam mensagem a cliente falam de opt-out.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { ROUTE_PERMISSIONS } from "./router";

const TOOLS_DIR = path.join(__dirname, "../mcp-server/src/tools");

type Tool = { name: string; block: string; calls: string[] };
function parseTools(): Tool[] {
  const out: Tool[] = [];
  for (const file of readdirSync(TOOLS_DIR).filter((f) => f.endsWith(".ts"))) {
    const src = readFileSync(path.join(TOOLS_DIR, file), "utf8");
    const starts = [...src.matchAll(/server\.tool\(\s*"([a-z_]+)"/g)];
    starts.forEach((m, i) => {
      const block = src.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index : src.length);
      const calls = [...block.matchAll(/client\.(get|post|put|delete)\(\s*"(\/api\/v1\/[^"]+)"/g)].map(
        (c) => `${c[1].toUpperCase()} ${c[2]}`,
      );
      out.push({ name: m[1], block, calls });
    });
  }
  return out;
}
const TOOLS = parseTools();
const byName = (n: string) => TOOLS.find((t) => t.name === n)!;

const NEW_TOOLS: Record<string, string> = {
  crm_update_campaign: "POST /api/v1/campaigns/update",
  crm_delete_campaign: "POST /api/v1/campaigns/delete",
  crm_preview_campaign_audience: "POST /api/v1/campaigns/preview-audience",
  crm_retry_failed_campaign_recipients: "POST /api/v1/campaigns/retry-failed",
  crm_get_campaign_safe_defaults: "GET /api/v1/campaigns/safe-defaults",
  crm_sync_whatsapp_templates: "POST /api/v1/whatsapp/templates/sync",
  crm_get_whatsapp_tier: "GET /api/v1/whatsapp/tier",
  crm_send_template_message: "POST /api/v1/conversations/send-template",
};

describe("MCP de campanhas e templates", () => {
  test("nomes únicos e cada tool nova aponta para a rota certa, que existe em ROUTE_PERMISSIONS", () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const [name, route] of Object.entries(NEW_TOOLS)) {
      const t = byName(name);
      expect(t, name).toBeDefined();
      expect(t.calls, name).toEqual([route]);
      expect(ROUTE_PERMISSIONS[route], `${name} → ${route}`).toBeDefined();
    }
  });

  test("hints: GET/dry-run são readOnly; as demais não; só a exclusão é destrutiva", () => {
    for (const name of ["crm_get_campaign_safe_defaults", "crm_get_whatsapp_tier", "crm_preview_campaign_audience"]) {
      expect(byName(name).block, name).toMatch(/readOnlyHint: true/);
    }
    for (const name of [
      "crm_update_campaign",
      "crm_delete_campaign",
      "crm_retry_failed_campaign_recipients",
      "crm_sync_whatsapp_templates",
      "crm_send_template_message",
    ]) {
      expect(byName(name).block, name).toMatch(/readOnlyHint: false/);
    }
    expect(byName("crm_delete_campaign").block).toMatch(/destructiveHint: true/);
    for (const name of ["crm_update_campaign", "crm_retry_failed_campaign_recipients", "crm_send_template_message"]) {
      expect(byName(name).block, name).toMatch(/destructiveHint: false/);
    }
  });

  test("a exclusão exige confirm literal true, é irreversível, cobre rascunho e não manda confirm à API", () => {
    const b = byName("crm_delete_campaign").block;
    expect(b).toMatch(/confirm: z\.literal\(true\)/);
    expect(b).toMatch(/IRREVERSIBLE/);
    expect(b).toMatch(/human operator/);
    expect(b).toMatch(/draft/i);
    expect(b).toMatch(/\{ campaignId: args\.campaignId \}/);
  });

  test("send-template: idempotencyKey obrigatório, vai como cabeçalho (opção do cliente), optOutAck opcional, 409 com corpo", () => {
    const b = byName("crm_send_template_message").block;
    expect(b).toMatch(/idempotencyKey: z\s*\.string\(\)\s*\.min\(1\)\s*\.max\(128\)/);
    expect(b).not.toMatch(/idempotencyKey: z[^;]{0,200}\.optional\(\)\s*\.describe\("Required/);
    expect(b).toMatch(/\{ idempotencyKey \}\)/);
    expect(b).toMatch(/optOutAck: z\s*\.boolean\(\)\s*\.optional\(\)/);
    expect(b).toMatch(/HTTP 409 optOut=true/);
    expect(b).toMatch(/e instanceof HnbCrmApiError/);
    expect(b).toMatch(/status: e\.status/);
    expect(b).toMatch(/body: e\.body/);
    expect(b).not.toMatch(/crm_list_opt_outs/);
  });

  test("retry-failed descreve os três casos (cancelada, pausada, concluída) e o reenvio a clientes", () => {
    const b = byName("crm_retry_failed_campaign_recipients").block;
    expect(b).toMatch(/CANCELED is refused/);
    expect(b).toMatch(/resumeRequired=true/);
    expect(b).toMatch(/COMPLETED[^"]*AGAIN/);
    expect(b).toMatch(/opted-out numbers are never re-queued/);
    // Contrato final: retorno, pausa por franquia, conferência prévia da concluída, sem "500 skipped".
    expect(b).toMatch(/Returns \{ success, requeued, resumeRequired, pauseCode\? \}/);
    expect(b).toMatch(/plan_quota' answers resumeRequired=false/);
    expect(b).toMatch(/do NOT call crm_resume_campaign/);
    expect(b).toMatch(/COMPLETED first checks that the channel is active and the organization is not in read-only mode/);
    expect(b).not.toMatch(/skipped per call/);
  });

  test("opt-out: start e send-template dizem que a chave de membro IA não dá o aceite (400) e o nextStep também", () => {
    for (const name of ["crm_start_conversation", "crm_send_template_message"]) {
      const b = byName(name).block;
      expect(b, name).toMatch(/optOutAck=true is REFUSED by the server \(HTTP 400\) for an API key of an AI member/);
    }
    expect(byName("crm_send_template_message").block).toMatch(/nextStep:[\s\S]*AI member's API key cannot send optOutAck/);
    // crm_start_conversation deixa o 409 para utils.errorResult (E2E N3: status + optOut), que põe o MESMO nextStep.
    const utils = readFileSync(path.join(TOOLS_DIR, "../utils.ts"), "utf8");
    expect(utils).toMatch(/nextStep =[\s\S]*AI member's API key cannot send optOutAck/);
  });

  test("update: description em pausada e aviso sobre afrouxar limites; tier exige manage/settings", () => {
    const u = byName("crm_update_campaign").block;
    expect(u).toMatch(/only description, schedule, pacing, safeMode and safety/);
    expect(u).toMatch(/loosen the safety limits/);
    expect(byName("crm_get_whatsapp_tier").block).toMatch(/Requires campaigns:manage or settings:manage/);
  });

  test("o 'Requires X:Y' de cada descrição bate com ROUTE_PERMISSIONS (exceção documentada: tier)", () => {
    for (const [name, route] of Object.entries(NEW_TOOLS)) {
      const perm = ROUTE_PERMISSIONS[route] as { category: string; level: string };
      const req = byName(name).block.match(/Requires ([a-z]+):([a-z]+)/);
      expect(req, `${name} sem "Requires"`).not.toBeNull();
      if (name === "crm_get_whatsapp_tier") {
        // a rota mapeia campaigns:view, mas o handler (requireTemplateManager) exige manage; a descrição fixa o texto correto
        expect(perm).toEqual({ category: "campaigns", level: "view" });
        expect(req![1] + ":" + req![2]).toBe("campaigns:manage");
        continue;
      }
      expect(`${req![1]}:${req![2]}`, name).toBe(`${perm.category}:${perm.level}`);
    }
  });

  test("tools antigas de campanha também devolvem status (sem errorResult(e.message))", () => {
    const src = readFileSync(path.join(TOOLS_DIR, "campaigns.ts"), "utf8");
    expect(src).not.toMatch(/errorResult\(e\.message\)/);
  });

  test("lançar campanha e ativar post de grupo não ganham atalho novo (por bloco de tool, inclusive caminho montado)", () => {
    const launchers = TOOLS.filter((t) => /\/api\/v1\/campaigns\/launch/.test(t.block)).map((t) => t.name);
    expect(launchers).toEqual(["crm_launch_campaign"]);
    const activators = TOOLS.filter((t) => /group-posts\/activate/.test(t.block)).map((t) => t.name);
    expect(activators).toEqual([]);
    for (const name of Object.keys(NEW_TOOLS)) {
      expect(byName(name).calls.join(" "), name).not.toMatch(/launch|activate/);
    }
  });
});
