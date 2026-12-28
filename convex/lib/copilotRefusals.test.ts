// @vitest-environment node
import { describe, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { AGENT_CAN_REFUSALS, refusalTextOf } from "./copilotRefusals";

const read = (f: string) => readFileSync(path.join(__dirname, f), "utf8");
/** Textos fixos dos `throw new Error(...)` de uma função. */
function errorTexts(src: string, fn: string): string[] {
  const from = src.slice(src.indexOf(`export async function ${fn}`));
  const body = from.slice(0, from.indexOf("\n}\n"));
  return [...body.matchAll(/new Error\(\s*(["`])([^"`]+)\1/g)].map((m) => m[2].replace(/\$\{[^}]*\}/g, "Aurora"));
}

describe("refusalTextOf", () => {
  const guard = errorTexts(read("groupGuard.ts"), "assertGroupConversationSendable");
  const group = errorTexts(read("groupCopilotTools.ts"), "confirmGroupPendingAction");
  const draft = errorTexts(read("../attendant.ts"), "requestAiDraftCore");
  const accept = errorTexts(read("../handoffs.ts"), "acceptHandoffCore");
  const profile = errorTexts(read("attendantConfigOps.ts"), "updateAgentProfileCore");

  test("a leitura dos fontes achou as recusas", () => {
    for (const list of [guard, group, draft, accept, profile]) expect(list.length).toBeGreaterThan(0);
    expect(guard).toHaveLength(6);
  });

  test("toda recusa escrita pelos executores e pelo groupGuard passa como veio", () => {
    const texts = [
      ...guard, ...group, ...draft, ...accept, ...profile,
      "Repasse já aceito por Marta",
      "O grupo «The Best of Aurora» não está mais sendo acompanhado", // nome em inglês não conta
    ];
    expect(texts.filter((m) => refusalTextOf(m) !== m)).toEqual([]);
  });

  test.each([
    "Too many reads in a single function execution (limit: 4096)",
    "Too many bytes read in a single function execution (limit: 16777216 bytes). Consider using smaller limits in your queries, paginating your queries, or using indexed queries with a selective index range expressions.",
    'Failed to insert or update a document in table "leads" because it does not match the schema: Object is missing the required field `title`. Consider wrapping the field validator in `v.optional(...)` if this is expected.\nObject: {name: "João", phone: "5511900000001"}',
    'Document with ID "abc123" in table "leads" does not match the schema',
    'Object contains extra field `x` that is not in the validator.\n\nObject: {name: "João"}',
    'ArgumentValidationError: Value does not match validator.\nPath: .leadId\nValue: "João"',
    "Invalid argument `id` for `db.get`: Unable to decode ID",
    "Update on nonexistent document ID abc123",
    "Veja https://docs.convex.dev/production/state/limits",
    "Your request couldn't be completed. Try again later.",
    "Not authenticated",
    "Team member not found",
    "Conversation not found",
    "configProvider: config não é WhatsApp (channel=email)",
    "",
  ])("bloqueia erro da plataforma ou técnico: %s", (message) => {
    expect(refusalTextOf(message)).toBeNull();
  });
});

test("AGENT_CAN_REFUSALS cobre todas as recusas de assertAgentCan", () => {
  expect([...AGENT_CAN_REFUSALS].sort()).toEqual(errorTexts(read("agentSecurity.ts"), "assertAgentCan").sort());
});
