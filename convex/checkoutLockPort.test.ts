// @vitest-environment node
/**
 * Guard da trava do checkout (T1, 09/12/2026): `internalBeginCheckout` só é chamado pela porta
 * `withCheckoutLock` (`lib/checkoutLock.ts`), que solta o carimbo quando a tentativa falha sem efeito
 * no Asaas. Um chamador direto voltaria a deixar o cliente 60 s preso em "Já estamos criando".
 */
import { describe, expect, test } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const root = __dirname;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (name === "_generated" || name === "__fixtures__" || name === "node_modules") continue;
    if (statSync(full).isDirectory()) walk(full, out);
    else if (name.endsWith(".ts") && !name.includes(".test")) out.push(full);
  }
  return out;
}

describe("porta única da trava do checkout", () => {
  test("só lib/checkoutLock.ts chama internalBeginCheckout", () => {
    const offenders = walk(root)
      .filter((f) => readFileSync(f, "utf8").includes("internal.billingAsaas.internalBeginCheckout"))
      .map((f) => f.slice(root.length + 1));
    expect(offenders).toEqual(["lib/checkoutLock.ts"]);
  });

  test("os 8 chamadores de billing.ts passam pela porta", () => {
    const src = readFileSync(join(root, "billing.ts"), "utf8");
    expect(src.match(/withCheckoutLock\(ctx, args\.organizationId/g)?.length).toBe(8);
  });
});
