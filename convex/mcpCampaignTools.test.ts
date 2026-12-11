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

  test("a exclusão exige confirm literal true, é irreversível e pede confirmação humana", () => {
    const b = byName("crm_delete_campaign").block;
    expect(b).toMatch(/confirm: z\.literal\(true\)/);
    expect(b).toMatch(/IRREVERSIBLE/);
    expect(b).toMatch(/human/i);
    // o flag `confirm` não vai para a API
    expect(b).toMatch(/\{ campaignId: args\.campaignId \}/);
  });

  test("as que mandam mensagem a cliente falam de opt-out e devolvem o corpo do erro", () => {
    for (const name of ["crm_send_template_message", "crm_retry_failed_campaign_recipients"]) {
      expect(byName(name).block, name).toMatch(/opt/i);
    }
    expect(byName("crm_send_template_message").block).toMatch(/optOut/);
    expect(byName("crm_send_template_message").block).toMatch(/body: e\.body/);
    expect(byName("crm_send_template_message").block).toMatch(/idempotency/i);
    const src = readFileSync(path.join(TOOLS_DIR, "campaigns.ts"), "utf8");
    expect(src).toMatch(/e instanceof HnbCrmApiError/);
    expect(src).toMatch(/status: e\.status/);
  });

  test("lançar campanha e ativar post de grupo não ganham atalho novo", () => {
    expect(TOOLS.filter((t) => t.calls.includes("POST /api/v1/campaigns/launch")).map((t) => t.name)).toEqual([
      "crm_launch_campaign",
    ]);
    expect(TOOLS.filter((t) => t.calls.includes("POST /api/v1/group-posts/activate")).length).toBeLessThanOrEqual(1);
  });
});
