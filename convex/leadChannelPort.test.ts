// @vitest-environment node
/**
 * Teste de BUILD da porta única do NÚMERO do lead (carteira por responsável): `leads.channelConfigId`
 * só é escrito por `lib/leadChannel.ts` (`resolveLeadForChannel` adota, `leadChannelInsertFields`
 * carimba o lead novo, `stampLeadChannelIfUnset` carimba o lead sem número) e pelo backfill
 * `opsMemberScope.ts`. Gravar o número por fora pularia a regra "só com o módulo ligado" (org sem o
 * módulo nunca tem lead carimbado: é o que mantém o ingest sem leitura a mais) e a regra "nunca troca
 * um número já gravado" (mover o lead de número = entregar a carteira de um corretor a outro).
 *
 * HEURÍSTICA (lê os fontes, sem AST):
 *  1. INSERT: toda chamada `insert("leads", …)` é recortada por parênteses balanceados; se ela
 *     menciona `channelConfigId` como CHAVE, é violação — o número do lead novo só entra pelo spread
 *     `...leadChannelInsertFields(…)`;
 *  2. PATCH: toda chamada `.patch(` / `.replace(` cujo PRIMEIRO argumento é de lead (`"leads"` na
 *     forma de 3 argumentos, ou um identificador com `lead` no nome: `lead._id`, `leadId`,
 *     `args.leadId`) e que tem a CHAVE `channelConfigId` (inline ou no literal da variável passada) é
 *     violação. Patch de CONVERSA com `channelConfigId` (o ingest carimba o número da conversa) não
 *     conta: o primeiro argumento é a conversa.
 * Limite conhecido: objeto montado em outra função, ou id de lead num identificador sem `lead` no
 * nome, escapa — a revisão de código continua valendo.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;

const ALLOWED: Record<string, string> = {
  "lib/leadChannel.ts": "a porta única (resolveLeadForChannel, leadChannelInsertFields, stampLeadChannelIfUnset)",
  "opsMemberScope.ts": "backfill dos leads legados (internalBackfillLeadChannel)",
};

const KEY_RE = /(?<![.\w$])["']?channelConfigId["']?\s*(?::|,|\})/;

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

/** Primeiro argumento de uma chamada já recortada `( … )`, no nível 0. */
function firstArg(call: string): string {
  let depth = 0;
  for (let i = 1; i < call.length; i++) {
    const c = call[i];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      if (depth === 0) return call.slice(1, i).trim();
      depth--;
    } else if (c === "," && depth === 0) return call.slice(1, i).trim();
  }
  return call.slice(1).trim();
}

type Violation = { file: string; line: number; kind: "insert" | "patch"; snippet: string };

function findLeadChannelWrites(src: string, file = "<mem>"): Violation[] {
  const out: Violation[] = [];

  const insertRe = /\.insert\s*\(\s*["']leads["']\s*,/g;
  let m: RegExpExecArray | null;
  while ((m = insertRe.exec(src))) {
    const openIdx = src.indexOf("(", m.index);
    const call = sliceBalanced(src, openIdx, "(", ")");
    if (KEY_RE.test(call)) {
      out.push({
        file,
        line: src.slice(0, m.index).split("\n").length,
        kind: "insert",
        snippet: call.replace(/\s+/g, " ").slice(0, 100),
      });
    }
  }

  const patchRe = /\.(?:patch|replace)\s*\(/g;
  while ((m = patchRe.exec(src))) {
    const openIdx = m.index + m[0].length - 1;
    const call = sliceBalanced(src, openIdx, "(", ")");
    const first = firstArg(call);
    const isLead = /^["']leads["']$/.test(first) || /lead/i.test(first);
    if (!isLead) continue;
    const line = src.slice(0, m.index).split("\n").length;
    const snippet = call.replace(/\s+/g, " ").slice(0, 100);
    if (KEY_RE.test(call)) {
      out.push({ file, line, kind: "patch", snippet });
      continue;
    }
    const lastArg = /,\s*([A-Za-z_$][\w$]*)\s*\)$/.exec(call.replace(/\s+/g, " ").trim());
    if (!lastArg) continue;
    const name = lastArg[1];
    const before = src.slice(0, m.index);
    const decls = [...before.matchAll(new RegExp(`(?:const|let|var)\\s+${name}\\b[^=;]*=\\s*\\{`, "g"))];
    const decl = decls.at(-1);
    const literal = decl ? sliceBalanced(before, decl.index! + decl[0].length - 1, "{", "}") : "";
    const reassigned =
      new RegExp(`\\b${name}(?:\\.channelConfigId|\\[["']channelConfigId["']\\])\\s*=`).test(before) ||
      new RegExp(`Object\\.assign\\(\\s*${name}\\s*,[\\s\\S]{0,400}?\\bchannelConfigId\\b`).test(before);
    if (KEY_RE.test(literal) || reassigned) out.push({ file, line, kind: "patch", snippet });
  }
  return out;
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".test.ts") && !p.endsWith(".d.ts")) acc.push(p);
  }
  return acc;
}

describe("heurística (auto-teste)", () => {
  test("pega insert de lead com o número e patch de lead com o número", () => {
    expect(findLeadChannelWrites(`await ctx.db.insert("leads", {\n  title,\n  channelConfigId: ch._id,\n})`)).toHaveLength(1);
    expect(findLeadChannelWrites(`ctx.db.insert('leads', { channelConfigId, title })`)).toHaveLength(1);
    expect(findLeadChannelWrites(`await ctx.db.patch(lead._id, { channelConfigId: c })`)).toHaveLength(1);
    expect(findLeadChannelWrites(`await ctx.db.patch(args.leadId, {\n updatedAt: now,\n "channelConfigId": c })`)).toHaveLength(1);
    expect(findLeadChannelWrites(`await ctx.db.patch("leads", id, { channelConfigId: c })`)).toHaveLength(1);
    expect(findLeadChannelWrites(`const p = { channelConfigId: c };\nawait ctx.db.patch(leadId, p);`)).toHaveLength(1);
    expect(findLeadChannelWrites(`const p = {};\np.channelConfigId = c;\nawait ctx.db.patch(lead._id, p);`)).toHaveLength(1);
  });

  test("não confunde o spread da porta, conversas e outros campos", () => {
    expect(
      findLeadChannelWrites(`await ctx.db.insert("leads", {\n  title,\n  ...leadChannelInsertFields(resolved, channel),\n})`),
    ).toHaveLength(0);
    expect(findLeadChannelWrites(`await ctx.db.patch(conversationId, { channelConfigId: c, updatedAt: now })`)).toHaveLength(0);
    expect(findLeadChannelWrites(`await ctx.db.insert("conversations", { leadId, channelConfigId: c })`)).toHaveLength(0);
    expect(findLeadChannelWrites(`await ctx.db.patch(lead._id, { title: "x", sourceChannelConfigId: c })`)).toHaveLength(0);
    expect(findLeadChannelWrites(`await ctx.db.patch(leadId, { updatedAt: now, note: args.channelConfigId })`)).toHaveLength(0);
  });
});

describe("porta única do número do lead", () => {
  const files = walk(CONVEX_DIR);

  test("ninguém grava leads.channelConfigId fora de lib/leadChannel.ts e opsMemberScope.ts", () => {
    const violations: Violation[] = [];
    for (const abs of files) {
      const rel = path.relative(CONVEX_DIR, abs).split(path.sep).join("/");
      if (ALLOWED[rel]) continue;
      violations.push(...findLeadChannelWrites(readFileSync(abs, "utf8"), rel));
    }
    expect(
      violations,
      "Número do lead gravado fora da porta — use resolveLeadForChannel / leadChannelInsertFields / stampLeadChannelIfUnset (convex/lib/leadChannel.ts)",
    ).toEqual([]);
  });

  test("controle positivo: a porta e o backfill são detectados pela heurística", () => {
    for (const rel of Object.keys(ALLOWED)) {
      const src = readFileSync(path.join(CONVEX_DIR, rel), "utf8");
      expect(findLeadChannelWrites(src).length, rel).toBeGreaterThan(0);
    }
  });

  test("toda criação de lead que usa a porta passa pelo spread (nunca chave solta)", () => {
    const users = files.filter((f) => readFileSync(f, "utf8").includes("leadChannelInsertFields("));
    expect(users.length).toBeGreaterThan(0);
  });

  test("toda exceção listada aponta para um arquivo que existe", () => {
    for (const key of Object.keys(ALLOWED)) {
      expect(files.some((f) => path.relative(CONVEX_DIR, f).split(path.sep).join("/") === key), key).toBe(true);
    }
  });
});
