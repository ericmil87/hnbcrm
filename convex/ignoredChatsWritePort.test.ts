/**
 * Teste de BUILD de Contatos fora do CRM (1c).
 *
 * 1. Porta única: a tabela `ignoredChats` só é lida/gravada em `lib/ignoredChatsOps.ts`,
 *    `lib/ignoredChatsDb.ts`, `ignoredChats.ts` e `opsIgnoredChats.ts`; `channelConfigs.ignoredCount` só é
 *    GRAVADO nesses arquivos (ler `.ignoredCount` é livre: o portão de entrada usa o contador).
 * 2. Exclusão de lead pela feature sempre redigida: todo `hardDeleteLead(` de `lib/ignoredChatsOps.ts`
 *    passa `redactPersonalData: true`.
 * 3. Sem dado pessoal do contato em auditoria, atividade, aviso, log ou argumento de job da feature:
 *    nenhuma dessas chamadas nos arquivos da feature cita campo de nome/telefone/e-mail do contato/lead.
 *
 * HEURÍSTICA (lê os fontes, sem AST), como `webhookDispatchPort.test.ts`.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const ALLOWED = new Set(["lib/ignoredChatsOps.ts", "lib/ignoredChatsDb.ts", "ignoredChats.ts", "opsIgnoredChats.ts"]);
const FEATURE_FILES = ["lib/ignoredChatsOps.ts", "ignoredChats.ts", "opsIgnoredChats.ts"];

function sliceBalanced(src: string, openIdx: number): string {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) return src.slice(openIdx, i + 1);
    }
  }
  return src.slice(openIdx);
}

/** Chamadas (texto entre parênteses balanceados) cujo início casa `re` (que termina em `(`). */
function calls(src: string, re: RegExp): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  const g = new RegExp(re.source, "g");
  let m: RegExpExecArray | null;
  while ((m = g.exec(src))) {
    out.push({ line: src.slice(0, m.index).split("\n").length, text: sliceBalanced(src, m.index + m[0].length - 1) });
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

const rel = (abs: string) => path.relative(CONVEX_DIR, abs).split(path.sep).join("/");
/** Sem comentários (bloco e linha inteira): doc-comment citando a API não conta como chamada. */
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/^\s*\/\/.*$/gm, "");
const read = (file: string) => stripComments(readFileSync(path.join(CONVEX_DIR, file), "utf8"));

const TABLE_USE = /\b(?:query|insert)\s*\(\s*["']ignoredChats["']/;
/** Escrita do contador: `ignoredCount` (chave ou abreviado) DENTRO do texto de `.patch(`/`.replace(`/`.insert("channelConfigs"`. */
const COUNT_WORD = /\bignoredCount\b/;
function countWrites(src: string): number[] {
  return [
    ...calls(src, /\.(?:patch|replace)\s*\(/),
    ...calls(src, /\.insert\s*\(/).filter((c) => /^\(\s*["']channelConfigs["']/.test(c.text)),
  ]
    .filter((c) => COUNT_WORD.test(c.text))
    .map((c) => c.line);
}
/** Campo pessoal do contato/lead citado como chave ou acesso. `phoneLast4`/`member.name` passam. */
// `identity`/`externalId`/`username`: o id da plataforma (PSID/IGSID) e o @usuário da Meta nunca saem nesses destinos.
const PII_FIELD =
  /(?:\.|\b)(?:phone|whatsappNumber|firstName|lastName|email|title|searchText|identity|externalId|username|instagramUsername)\b(?!Last4)|contactDisplayName\s*\(/;

describe("heurística (auto-teste)", () => {
  test("pega uso da tabela e escrita do contador; ignora leitura", () => {
    expect(TABLE_USE.test(`ctx.db.query("ignoredChats")`)).toBe(true);
    expect(TABLE_USE.test(`ctx.db.insert( 'ignoredChats', {`)).toBe(true);
    expect(countWrites(`await ctx.db.patch(id, { ignoredCount: 0 })`)).toEqual([1]);
    expect(countWrites(`const ignoredCount = 2;\nawait ctx.db.patch(\n  id,\n  { ignoredCount, updatedAt }\n)`)).toEqual([2]);
    expect(countWrites(`await ctx.db.replace(id, { ...doc, ignoredCount: n })`)).toEqual([1]);
    expect(countWrites(`await ctx.db.insert("channelConfigs", { organizationId, ignoredCount: 0 })`)).toEqual([1]);
    // Leitura, tipo e validator não contam.
    expect(countWrites(`(c.ignoredCount ?? 0) > 0`)).toEqual([]);
    expect(countWrites(`type S = { ignoredCount?: number };\nconst V = v.object({ ignoredCount: v.optional(v.number()) });`)).toEqual([]);
    expect(countWrites(`await ctx.db.patch(conv._id, { archivedAt: now })`)).toEqual([]);
  });
  test("pega campo pessoal; deixa passar últimos 4 e nome do membro", () => {
    expect(PII_FIELD.test(`{ phone: args.phone }`)).toBe(true);
    expect(PII_FIELD.test("`${lead.title}`")).toBe(true);
    expect(PII_FIELD.test(`{ phoneLast4, actorName: member.name }`)).toBe(false);
    expect(PII_FIELD.test(`{ identity: row.identity }`)).toBe(true);
    expect(PII_FIELD.test(`{ ignoredChatId, identityId: id }`)).toBe(false);
  });
});

describe("porta única de ignoredChats", () => {
  test("tabela e contador só nos arquivos da feature", () => {
    const offenders: string[] = [];
    for (const abs of walk(CONVEX_DIR)) {
      const file = rel(abs);
      if (ALLOWED.has(file) || file === "schema.ts") continue;
      const src = stripComments(readFileSync(abs, "utf8"));
      if (TABLE_USE.test(src)) offenders.push(`${file}: usa a tabela ignoredChats`);
      for (const line of countWrites(src)) offenders.push(`${file}:${line}: grava ignoredCount`);
    }
    expect(offenders).toEqual([]);
  });

  test("toda exclusão de lead da feature é redigida", () => {
    const found = calls(read("lib/ignoredChatsOps.ts"), /\bhardDeleteLead\s*\(/);
    expect(found.length).toBeGreaterThan(0);
    for (const c of found) expect(c.text, `linha ${c.line}`).toMatch(/redactPersonalData:\s*true/);
  });

  test("auditoria, atividade, aviso, log e argumento de job sem campo pessoal", () => {
    const offenders: string[] = [];
    let checked = 0;
    for (const file of FEATURE_FILES) {
      const src = read(file);
      const sinks = [
        ...calls(src, /\.insert\s*\(/).filter((c) => /^\(\s*["'](?:auditLogs|activities|notifications)["']/.test(c.text)),
        ...calls(src, /\bcreateNotification\s*\(/),
        ...calls(src, /\bconsole\.(?:log|warn|error|info)\s*\(/),
        ...calls(src, /\.run(?:After|At)\s*\(/),
      ];
      checked += sinks.length;
      for (const c of sinks) if (PII_FIELD.test(c.text)) offenders.push(`${file}:${c.line}`);
    }
    expect(checked).toBeGreaterThan(8);
    expect(offenders).toEqual([]);
  });
});
