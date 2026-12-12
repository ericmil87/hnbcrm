// @vitest-environment node
/**
 * Teste de BUILD (frente M): contato e conversa novos sempre emitem o evento.
 *  - `ctx.db.insert("contacts", …)` só em `lib/contactEvents.ts` (`insertContact` emite `contact.created`), fora das
 *    cargas em lote listadas com o motivo;
 *  - `ctx.db.insert("conversations", …)` só nos três pontos que chamam `emitConversationCreated`, fora de seed/demo.
 * Insert novo fora daqui = evento que some em silêncio para quem assina.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;

/** Inserts de contato sem evento, de propósito. Só encolhe. */
const CONTACT_INSERT_EXEMPT: Record<string, string> = {
  "imports.ts": "importação em lote: o resultado sai em import.completed (um evento por arquivo, não por linha)",
  "phoneContactsImport.ts": "importação de contatos do celular (.vcf): mesma regra da importação",
  "seed.ts": "dados de desenvolvimento",
  "onboardingSeed.ts": "dados de exemplo do onboarding",
  "demoSim.ts": "simulação da org de demonstração",
};

const CONVERSATION_INSERT_ALLOWED = ["conversations.ts", "groupChats.ts", "lib/groupMemberLead.ts"];
const CONVERSATION_INSERT_EXEMPT: Record<string, string> = {
  "seed.ts": "dados de desenvolvimento",
  "onboardingSeed.ts": "dados de exemplo do onboarding",
  "demoSim.ts": "simulação da org de demonstração",
};

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts") && !p.includes("test-helper")) acc.push(p);
  }
  return acc;
}

const rel = (abs: string) => path.relative(CONVEX_DIR, abs).split(path.sep).join("/");
const files = walk(CONVEX_DIR).map((abs) => ({ file: rel(abs), src: readFileSync(abs, "utf8") }));

describe("porta de contato/conversa novos", () => {
  test('insert("contacts") só em lib/contactEvents.ts (ou isento com motivo)', () => {
    const offenders = files
      .filter(({ file, src }) => /\.insert\(\s*"contacts"/.test(src) && file !== "lib/contactEvents.ts" && !(file in CONTACT_INSERT_EXEMPT))
      .map((f) => f.file);
    expect(offenders, 'Crie contato por insertContact (convex/lib/contactEvents.ts), que emite "contact.created"').toEqual([]);
  });

  test("controle positivo: a porta insere e emite contact.created", () => {
    const port = files.find((f) => f.file === "lib/contactEvents.ts")!.src;
    expect(port).toMatch(/\.insert\(\s*"contacts"/);
    expect(port).toContain('event: "contact.created"');
  });

  test('insert("conversations") só nos pontos que emitem conversation.created', () => {
    const offenders: string[] = [];
    for (const { file, src } of files) {
      if (!/\.insert\(\s*"conversations"/.test(src) || file in CONVERSATION_INSERT_EXEMPT) continue;
      if (!CONVERSATION_INSERT_ALLOWED.includes(file) || !src.includes("emitConversationCreated(")) offenders.push(file);
    }
    expect(offenders, "Conversa nova sem emitConversationCreated (convex/lib/conversationEvents.ts)").toEqual([]);
  });

  test("as isenções ainda existem (lista só encolhe)", () => {
    for (const file of [...Object.keys(CONTACT_INSERT_EXEMPT), ...Object.keys(CONVERSATION_INSERT_EXEMPT)]) {
      expect(files.some((f) => f.file === file), file).toBe(true);
    }
  });
});
