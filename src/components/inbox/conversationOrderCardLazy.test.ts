// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const inbox = readFileSync(new URL("../Inbox.tsx", import.meta.url), "utf8");

describe("cartão de pedido fora do bundle do Inbox", () => {
  it("Inbox.tsx só o importa dinamicamente", () => {
    expect(inbox).not.toMatch(/^import\s[^;]*ConversationOrderCard["']/m);
    expect(inbox).toContain('import("@/components/inbox/ConversationOrderCard")');
  });
});
