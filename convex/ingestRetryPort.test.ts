// @vitest-environment node
/**
 * Teste de BUILD do retry curto do ingest do bridge: as mutations que gravam a
 * mensagem recebida só podem ser chamadas dentro de `runWithRetry(` (uma action
 * agendada roda uma vez — sem o retry um OCC esgotado perde a mensagem do
 * cliente). Se for remover de propósito, atualize este teste junto.
 */
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const src = (rel: string) => readFileSync(path.join(__dirname, rel), "utf8");

const GUARDED = [
  "internal.conversations.internalReceiveMessage",
  "internal.conversations.internalReceiveDeviceMessage",
  "internal.conversations.internalReceiveGroupMessage",
  "internal.conversations.internalReceiveGroupDeviceMessage",
  "internal.whatsapp.internalRouteInbound",
];

/** `ctx.runMutation(<fn>` está dentro de um `runWithRetry(` aberto antes na mesma instrução? */
function isInsideRunWithRetry(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - 160), at);
  return /runWithRetry\(\s*(?:\(\)\s*=>\s*)?$/.test(before);
}

describe("ingest do bridge usa runWithRetry", () => {
  const bridge = src("bridge.ts");
  for (const fn of GUARDED) {
    test(fn, () => {
      const needle = `ctx.runMutation(${fn}`;
      let from = 0;
      let found = 0;
      for (;;) {
        const i = bridge.indexOf(needle, from);
        if (i < 0) break;
        found++;
        expect(
          isInsideRunWithRetry(bridge, i),
          `convex/bridge.ts: ${needle} fora de runWithRetry( — o retry curto do ingest foi removido (veja lib/mutationRetry.ts)`
        ).toBe(true);
        from = i + needle.length;
      }
      expect(found, `convex/bridge.ts: chamada a ${fn} sumiu`).toBeGreaterThan(0);
    });
  }

  test("recibo 1:1 por item também passa pelo retry", () => {
    // A chamada mora em `applyReceipt`, e o laço a executa por `runWithRetry(applyReceipt`.
    expect(bridge).toMatch(
      /const applyReceipt = \(\) =>\s*ctx\.runMutation\(internal\.conversations\.internalUpdateDeliveryStatus/
    );
    expect(bridge).toContain("runWithRetry(applyReceipt");
  });
});
