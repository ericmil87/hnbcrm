// @vitest-environment node
/**
 * Teste de BUILD da porta única dos carimbos de contato do lead (`lib/leadContact.ts`, PR-B):
 *  1. nenhum arquivo fora da porta (e do backfill `opsLeadContact.ts`) grava `lastCustomerMessageAt`,
 *     `lastHumanMessageAt`, `lastAiMessageAt`, `lastTeamContactAt` ou `lastAutomatedMessageAt`. Gravar por fora
 *     pularia o Math.max (histórico do celular regrediria o carimbo) e o recálculo de `lastTeamContactAt`;
 *  2. toda chamada de `applyOutboundMessageSideEffects(` passa `contact:` (o tipo também exige; isto pega o
 *     `as any`/spread que escapa do tsc);
 *  3. todo arquivo que insere em `messages` chama a porta (direto ou pela porta de saída) ou está em `NO_STAMP`
 *     com o motivo.
 *
 * HEURÍSTICA (lê os fontes, sem AST): (1) o nome do campo como CHAVE de objeto (`campo:`, `"campo":`, chave
 * curta `{ campo }`) ou atribuição (`.campo =`, `["campo"] =`) é escrita, exceto validador (`campo: v.`). Tipo
 * (`campo?: number`), leitura (`lead.campo`) e nome de campo em string (`q.lt("campo", …)`, lista de índice)
 * não contam. Um leitor que precise serializar o carimbo (`campo: lead.campo`, PR-E) entra em `READ_ONLY` com o
 * motivo. (2) a chamada é recortada por parênteses balanceados e precisa ter a chave `contact`.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;

const FIELDS = [
  "lastCustomerMessageAt",
  "lastHumanMessageAt",
  "lastAiMessageAt",
  "lastTeamContactAt",
  "lastAutomatedMessageAt",
] as const;

/** Podem gravar os campos. */
const ALLOWED: Record<string, string> = {
  "lib/leadContact.ts": "a porta única (leadContactPatch, stampLeadContact)",
  "opsLeadContact.ts": "backfill: grava pela porta (stampLeadContact); as chaves aqui são contadores do relatório",
  "schema.ts": "declaração dos campos e do índice",
};

/** Leem e repassam os carimbos (serialização), sem gravar no lead. Vazio no PR-B (sem leitores). */
const READ_ONLY: Record<string, string> = {};

/** Arquivos que inserem em `messages` SEM carimbar o lead, com o motivo. */
const NO_STAMP: Record<string, string> = {
  "onboardingSeed.ts": "conversas de exemplo do onboarding (dados de demonstração)",
  "demoSim.ts": "simulador de demonstração (`metadata.demo`)",
  "seed.ts": "seed de desenvolvimento",
  "lib/conversationTransfer.ts": "nota interna de transferência (não é contato)",
};

/**
 * Chamadas de `applyOutboundMessageSideEffects(` ainda sem `contact:`, que outra fase liga. Cada entrada TEM de
 * continuar violando: quando a fase 2 corrigir o arquivo, o teste "pendência ainda existe" falha e pede para
 * apagar a entrada (a exceção não fica esquecida).
 */
const PENDING_CONTACT_ARG: Record<string, string> = {};

function sliceBalanced(src: string, openIdx: number, open: string, close: string): string {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === open) depth++;
    else if (c === close) {
      depth--;
      if (depth === 0) return src.slice(openIdx, i + 1);
    }
  }
  return src.slice(openIdx);
}

function stripComments(src: string): string {
  // Comentários de bloco e de linha (sem tentar ser perfeito com strings que contêm "//": URLs não têm os campos).
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/g, "$1");
}

type FieldWrite = { file: string; line: number; field: string; snippet: string };

function findLeadContactWrites(raw: string, file = "<mem>"): FieldWrite[] {
  const src = stripComments(raw);
  const out: FieldWrite[] = [];
  for (const field of FIELDS) {
    const patterns = [
      // chave: `campo:` ou `"campo":` (não precedida de `.`/identificador), exceto validador `campo: v.`
      new RegExp(`(?<![.\\w$])["']?${field}["']?\\s*:(?!\\s*v\\.)`, "g"),
      // chave curta: `{ campo }`, `{ a, campo, b }`
      new RegExp(`[{,]\\s*${field}\\s*(?=[,}])`, "g"),
      // atribuição: `x.campo =`, `x["campo"] =`, `x.campo ??=`
      new RegExp(`(?:\\.${field}|\\[["']${field}["']\\])\\s*(?:\\?\\?|\\|\\||&&)?=(?!=)`, "g"),
    ];
    for (const re of patterns) {
      let m: RegExpExecArray | null;
      while ((m = re.exec(src))) {
        const line = src.slice(0, m.index).split("\n").length;
        out.push({ file, line, field, snippet: raw.split("\n")[line - 1]?.trim().slice(0, 120) ?? "" });
      }
    }
  }
  return out;
}

type MissingContact = { file: string; line: number; snippet: string };

function findCallsWithoutContact(raw: string, file = "<mem>"): MissingContact[] {
  const src = stripComments(raw);
  const out: MissingContact[] = [];
  const re = /(?<!function\s)\bapplyOutboundMessageSideEffects\s*\(/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const openIdx = m.index + m[0].length - 1;
    const call = sliceBalanced(src, openIdx, "(", ")");
    if (/(?<![.\w$])contact\s*:/.test(call)) continue;
    out.push({ file, line: src.slice(0, m.index).split("\n").length, snippet: call.replace(/\s+/g, " ").slice(0, 100) });
  }
  return out;
}

const PORT_CALL_RE = /\b(?:leadContactPatch|stampLeadContact|applyOutboundMessageSideEffects)\s*\(/;
const MESSAGE_INSERT_RE = /\.insert\s*\(\s*["']messages["']/;

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".test-helper.ts") && !p.endsWith(".d.ts")) acc.push(p);
  }
  return acc;
}

const rel = (abs: string) => path.relative(CONVEX_DIR, abs).split(path.sep).join("/");

describe("heurística (auto-teste)", () => {
  test("pega chave, chave curta, chave entre aspas e atribuição", () => {
    expect(findLeadContactWrites(`await ctx.db.patch(lead._id, { lastTeamContactAt: now })`)).toHaveLength(1);
    expect(findLeadContactWrites(`await ctx.db.patch(lead._id, {\n  updatedAt: now,\n  "lastCustomerMessageAt": now,\n})`)).toHaveLength(1);
    expect(findLeadContactWrites(`const lastAiMessageAt = 1;\nawait ctx.db.patch(id, { title, lastAiMessageAt })`)).toHaveLength(1);
    expect(findLeadContactWrites(`p.lastHumanMessageAt = now;`)).toHaveLength(1);
    expect(findLeadContactWrites(`p["lastAutomatedMessageAt"] = now;`)).toHaveLength(1);
    expect(findLeadContactWrites(`ctx.db.insert("leads", { title, lastTeamContactAt: 0 })`)).toHaveLength(1);
  });

  test("não confunde leitura, tipo, validador, nome em string e comentário", () => {
    expect(findLeadContactWrites(`const at = lead.lastTeamContactAt ?? 0;`)).toHaveLength(0);
    expect(findLeadContactWrites(`if (lead.lastCustomerMessageAt === undefined) return;`)).toHaveLength(0);
    expect(findLeadContactWrites(`type X = { lastTeamContactAt?: number };`)).toHaveLength(0);
    expect(findLeadContactWrites(`returns: v.object({ lastTeamContactAt: v.optional(v.number()) })`)).toHaveLength(0);
    expect(findLeadContactWrites(`q.eq("stageId", s).lt("lastTeamContactAt", cut)`)).toHaveLength(0);
    expect(findLeadContactWrites(`.index("x", ["organizationId", "lastTeamContactAt", "lastCustomerMessageAt"])`)).toHaveLength(0);
    expect(findLeadContactWrites(`// grava lastTeamContactAt: now\n/* lastAiMessageAt: 1 */`)).toHaveLength(0);
    expect(findLeadContactWrites(`await ctx.db.patch(lead._id, { ...leadContactPatch(lead, { by: "human", at: now }) })`)).toHaveLength(0);
    expect(findLeadContactWrites(`if (a.lastTeamContactAt == b) {}`)).toHaveLength(0);
  });

  test("chamada da porta de saída: com e sem contact", () => {
    expect(findCallsWithoutContact(`await applyOutboundMessageSideEffects(ctx, { conversation, member, messageId, now });`)).toHaveLength(1);
    expect(findCallsWithoutContact(`await applyOutboundMessageSideEffects(ctx, {\n conversation,\n activityContent: f(x),\n});`)).toHaveLength(1);
    expect(findCallsWithoutContact(`await applyOutboundMessageSideEffects(ctx, { conversation, now, contact: "ai" });`)).toHaveLength(0);
    expect(findCallsWithoutContact(`await applyOutboundMessageSideEffects(ctx, {\n  now,\n  contact: actor.agent ? "ai" : "human",\n});`)).toHaveLength(0);
    // a própria definição não é chamada
    expect(findCallsWithoutContact(`export async function applyOutboundMessageSideEffects(\n  ctx: MutationCtx,\n  args: {}\n) {}`)).toHaveLength(0);
    // `contactAs`/`contactId` não valem como `contact`
    expect(findCallsWithoutContact(`await applyOutboundMessageSideEffects(ctx, { contactId: x, contactAs: "ai" });`)).toHaveLength(1);
  });
});

describe("porta única dos carimbos de contato", () => {
  const files = walk(CONVEX_DIR);

  test("ninguém grava os carimbos fora de lib/leadContact.ts (e do backfill)", () => {
    const violations: FieldWrite[] = [];
    for (const abs of files) {
      const r = rel(abs);
      if (ALLOWED[r] || READ_ONLY[r]) continue;
      violations.push(...findLeadContactWrites(readFileSync(abs, "utf8"), r));
    }
    expect(
      violations,
      "Carimbo de contato gravado fora da porta — use leadContactPatch/stampLeadContact (convex/lib/leadContact.ts). Leitor que só serializa: READ_ONLY com o motivo."
    ).toEqual([]);
  });

  test("controle positivo: a porta grava os cinco campos e faz o patch no lead", () => {
    const src = readFileSync(path.join(CONVEX_DIR, "lib/leadContact.ts"), "utf8");
    for (const f of FIELDS) expect(src.includes(`"${f}"`), f).toBe(true);
    expect(src).toMatch(/ctx\.db\.patch\(\s*lead\._id\s*,\s*patch\s*\)/);
  });

  test("toda chamada de applyOutboundMessageSideEffects( passa contact:", () => {
    const missing: MissingContact[] = [];
    for (const abs of files) {
      const r = rel(abs);
      if (PENDING_CONTACT_ARG[r]) continue;
      missing.push(...findCallsWithoutContact(readFileSync(abs, "utf8"), r));
    }
    expect(missing, "Passe `contact: \"human\" | \"ai\" | \"automated\" | \"none\"` (ver lib/leadContact.ts)").toEqual([]);
  });

  test("pendência de fase ainda existe (senão apague a entrada de PENDING_CONTACT_ARG)", () => {
    for (const [r, why] of Object.entries(PENDING_CONTACT_ARG)) {
      const abs = path.join(CONVEX_DIR, r);
      expect(files.includes(abs), r).toBe(true);
      expect(findCallsWithoutContact(readFileSync(abs, "utf8"), r).length, `${r}: ${why}`).toBeGreaterThan(0);
    }
  });

  test("todo arquivo que insere em messages chama a porta (ou está em NO_STAMP com motivo)", () => {
    const offenders: string[] = [];
    for (const abs of files) {
      const r = rel(abs);
      const src = readFileSync(abs, "utf8");
      if (!MESSAGE_INSERT_RE.test(src) && !/\.insert\s*\(\s*\n\s*["']messages["']/.test(src)) continue;
      if (NO_STAMP[r]) continue;
      if (!PORT_CALL_RE.test(src)) offenders.push(r);
    }
    expect(offenders, "Escritor novo de `messages` em conversa com lead: carimbe pela porta (lib/leadContact.ts) ou justifique em NO_STAMP").toEqual([]);
  });

  test("toda exceção listada aponta para um arquivo que existe e ainda se aplica", () => {
    for (const key of [...Object.keys(ALLOWED), ...Object.keys(READ_ONLY), ...Object.keys(NO_STAMP)]) {
      expect(files.some((f) => rel(f) === key), key).toBe(true);
    }
    for (const key of Object.keys(NO_STAMP)) {
      const src = readFileSync(path.join(CONVEX_DIR, key), "utf8");
      expect(MESSAGE_INSERT_RE.test(src) || /\.insert\s*\(\s*\n\s*["']messages["']/.test(src), `${key} não insere mais em messages: apague de NO_STAMP`).toBe(true);
    }
  });
});
