/// <reference types="vite/client" />
/**
 * Limite de ritmo por chave (`apiKeys.updateLastUsed`, janela fixa de 1 min): o 429 da REST leva `Retry-After: 60`
 * (teto seguro da janela) para o cliente do MCP saber quanto esperar. Os demais erros não levam o cabeçalho.
 */
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { convexTest } from "convex-test";
import { trackT } from "./lib/pendingJobs.test-helper";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const KEY = "hnb_test_rate_key_0001";
const NOW = Date.UTC(2026, 11, 11, 15);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function seed(rateWindowCount: number) {
  const t = trackT(convexTest(schema, modules));
  await t.run(async (ctx) => {
    const now = Date.now();
    const organizationId = await ctx.db.insert("organizations", {
      name: "Org", slug: "org-rate", settings: { timezone: "America/Sao_Paulo", currency: "BRL" }, createdAt: now, updatedAt: now,
    });
    const teamMemberId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Admin", role: "admin", type: "human", status: "active", createdAt: now, updatedAt: now,
    });
    await ctx.db.insert("apiKeys", {
      organizationId, teamMemberId, name: "k", keyHash: await sha256Hex(KEY), isActive: true, createdAt: now,
      rateWindowStart: now, rateWindowCount,
    });
  });
  return t;
}

test("429 por limite da chave leva Retry-After: 60", async () => {
  const t = await seed(300);
  const res = await t.fetch("/api/v1/boards", { method: "GET", headers: { "X-API-Key": KEY } });
  expect(res.status).toBe(429);
  expect(res.headers.get("Retry-After")).toBe("60");
  const body = (await res.json()) as { error: string; code: number };
  expect(body.code).toBe(429);
  expect(body.error).toMatch(/Rate limit exceeded/);
});

test("dentro do limite responde 200; erro que não é 429 (chave inválida) não leva Retry-After", async () => {
  const t = await seed(0);
  const ok = await t.fetch("/api/v1/boards", { method: "GET", headers: { "X-API-Key": KEY } });
  expect(ok.status).toBe(200);
  expect(ok.headers.get("Retry-After")).toBeNull();
  const bad = await t.fetch("/api/v1/boards", { method: "GET", headers: { "X-API-Key": "nope" } });
  expect(bad.status).not.toBe(429);
  expect(bad.headers.get("Retry-After")).toBeNull();
});
