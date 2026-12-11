// @vitest-environment node
/**
 * Teste de BUILD da porta única do rollup do painel (Painel v2): só `lib/metricsRollup.ts`
 * insere, altera ou apaga `metricsDaily`. Uma escrita fora da porta fura o interruptor
 * `METRICS_ROLLUP` (a tabela cresceria com a env desligada) e a regra "uma leitura por índice +
 * uma escrita pequena" que mantém o painel barato.
 *
 * HEURÍSTICA (lê os fontes, sem AST; comentários ignorados; crases contam como aspas):
 *  1. `insert("metricsDaily"` em qualquer arquivo fora da porta;
 *  2. a string `"metricsDaily"` junto de `.insert(` / `.patch(` / `.replace(` / `.delete(` no mesmo arquivo,
 *     fora da lista com motivo (`ctx.db.patch(id, …)` não leva o nome da tabela, por isso o
 *     critério é o arquivo citar a tabela e escrever em algo);
 *  3. `patch(`/`replace(` cujo argumento traz as chaves `hours:` e `total:` juntas (o formato da
 *     linha do rollup) fora da porta: cobre o id tipado vindo de outro arquivo.
 * LIMITE: nome de tabela montado em runtime ou patch por variável (`patch(id, obj)`) escapam; a
 * revisão cobre. Arquivo novo que precise citar a tabela e escrever em OUTRA entra em
 * `WRITE_ALLOWED` com o motivo (não afrouxe o padrão).
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const PORT = "lib/metricsRollup.ts";

/** Regra 2: quem pode citar `"metricsDaily"` e ter patch/replace/delete no mesmo arquivo. */
const WRITE_ALLOWED: Record<string, string> = {
  [PORT]: "a porta única do rollup",
  "opsPurge.ts": "purga da org apaga as linhas pelo índice por org (delete puro, sem insert nem patch)",
  "lib/exportSanitize.ts": "lista EXCLUDED_BACKUP_TABLES (só o nome, nenhum acesso à tabela); os .replace do arquivo são de string",
};

const INSERT_RE = /\.insert\(\s*["'`]metricsDaily["'`]/;
const NAME_RE = /["'`]metricsDaily["'`]/;
const WRITE_CALL_RE = /\.(?:insert|patch|replace|delete)\s*\(/;
const PATCH_OR_REPLACE_RE = /\.(?:patch|replace)\s*\(/g;
// Chave de objeto, por extenso (`hours: x`) ou abreviada (`{ hours, … }`).
const HOURS_KEY_RE = /[{,]\s*hours\s*[:,}]/;
const TOTAL_KEY_RE = /[{,]\s*total\s*[:,}]/;

type Violation = { file: string; rule: 1 | 2 | 3; snippet: string };

function stripComments(src: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return src.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/(^|\s)\/\/[^\n]*/g, (m, lead: string) => lead + " ".repeat(m.length - lead.length));
}

function lineOf(src: string, idx: number): number {
  return src.slice(0, idx).split("\n").length;
}

function writeCallArguments(src: string): Array<{ index: number; args: string }> {
  const out: Array<{ index: number; args: string }> = [];
  for (const m of src.matchAll(PATCH_OR_REPLACE_RE)) {
    let depth = 1;
    let j = m.index! + m[0].length;
    while (j < src.length && depth > 0) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")") depth--;
      j++;
    }
    out.push({ index: m.index!, args: src.slice(m.index! + m[0].length, j) });
  }
  return out;
}

function findPortViolations(rawSrc: string, file: string): Violation[] {
  const src = stripComments(rawSrc);
  const out: Violation[] = [];
  if (file === PORT) return out;
  const insert = INSERT_RE.exec(src);
  if (insert) out.push({ file, rule: 1, snippet: `L${lineOf(src, insert.index)}: ${insert[0]}` });
  if (NAME_RE.test(src) && !(file in WRITE_ALLOWED)) {
    const write = WRITE_CALL_RE.exec(src);
    if (write) out.push({ file, rule: 2, snippet: `L${lineOf(src, write.index)}: ${write[0]}` });
  }
  for (const call of writeCallArguments(src)) {
    if (HOURS_KEY_RE.test(call.args) && TOTAL_KEY_RE.test(call.args)) {
      out.push({ file, rule: 3, snippet: `L${lineOf(src, call.index)}: patch/replace com hours + total` });
      break;
    }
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

describe("heurística (auto-teste com arquivo de exemplo em memória)", () => {
  test("pega insert fora da porta, inclusive multi-linha e com aspas simples ou crase", () => {
    expect(findPortViolations(`await ctx.db.insert("metricsDaily", row)`, "x.ts").map((v) => v.rule)).toContain(1);
    expect(findPortViolations(`await ctx.db.insert(\n  'metricsDaily',\n  row)`, "x.ts").map((v) => v.rule)).toContain(1);
    expect(findPortViolations("ctx.db.insert(`metricsDaily`, row)", "x.ts").map((v) => v.rule)).toContain(1);
  });

  test("pega patch, replace e delete em arquivo que cita a tabela", () => {
    const read = `const rows = await ctx.db.query("metricsDaily").collect();\n`;
    expect(findPortViolations(`${read}await ctx.db.patch(rows[0]._id, { total: 1 });`, "x.ts").map((v) => v.rule)).toContain(2);
    expect(findPortViolations(`${read}await ctx.db.replace(rows[0]._id, doc);`, "x.ts").map((v) => v.rule)).toContain(2);
    expect(findPortViolations(`${read}await ctx.db.delete(rows[0]._id);`, "x.ts").map((v) => v.rule)).toContain(2);
  });

  test("pega patch com o formato da linha do rollup mesmo sem o nome da tabela", () => {
    expect(findPortViolations(`await ctx.db.patch(id, { hours, total: row.total + 1, updatedAt: now });`, "x.ts").map((v) => v.rule)).toEqual([3]);
  });

  test("não acusa leitura, tipo, comentário nem a própria porta", () => {
    expect(findPortViolations(`const rows = await ctx.db.query("metricsDaily").take(5);`, "x.ts")).toEqual([]);
    expect(findPortViolations(`type Row = Doc<"metricsDaily">;`, "x.ts")).toEqual([]);
    expect(findPortViolations(`// ctx.db.insert("metricsDaily", row)\nconst a = 1;`, "x.ts")).toEqual([]);
    expect(findPortViolations(`/* insert("metricsDaily" */ await ctx.db.patch(id, { hours: 8 });`, "x.ts")).toEqual([]);
    expect(findPortViolations(`await ctx.db.insert("metricsDaily", row); await ctx.db.patch(id, { hours, total });`, PORT)).toEqual([]);
  });
});

describe("porta única de metricsDaily", () => {
  const files = walk(CONVEX_DIR);

  test("nenhum arquivo fora de lib/metricsRollup.ts escreve em metricsDaily", () => {
    const violations = files.flatMap((abs) => findPortViolations(readFileSync(abs, "utf8"), rel(abs)));
    expect(
      violations,
      "Escrita em metricsDaily fora da porta. Use bumpMetric/replaceMetricsDay de convex/lib/metricsRollup.ts " +
        "(é ela que respeita a env METRICS_ROLLUP). Se o arquivo só cita a tabela e escreve em OUTRA, " +
        "liste em WRITE_ALLOWED com o motivo."
    ).toEqual([]);
  });

  test("a porta existe, escreve e checa a env em toda escrita", () => {
    const src = stripComments(readFileSync(path.join(CONVEX_DIR, PORT), "utf8"));
    expect(INSERT_RE.test(src)).toBe(true);
    expect(src).toContain("process.env.METRICS_ROLLUP");
    for (const fn of ["bumpMetric", "replaceMetricsDay"]) {
      const start = src.indexOf(`export async function ${fn}`);
      expect(start, fn).toBeGreaterThan(-1);
      const next = src.indexOf("\nexport ", start + 1);
      const body = src.slice(start, next === -1 ? undefined : next);
      expect(body, `${fn} precisa checar metricsRollupEnabled antes de escrever`).toContain("metricsRollupEnabled(");
      expect(body.indexOf("metricsRollupEnabled(")).toBeLessThan(body.search(/\.(?:insert|patch|delete)\(/));
    }
  });

  test("exceções sem entrada velha (o arquivo existe e ainda cita a tabela)", () => {
    const known = new Set(files.map(rel));
    for (const file of Object.keys(WRITE_ALLOWED)) {
      expect(known.has(file), `${file} não existe mais: tire da lista`).toBe(true);
      expect(NAME_RE.test(stripComments(readFileSync(path.join(CONVEX_DIR, file), "utf8"))), `${file} não cita mais a tabela`).toBe(true);
    }
  });

  test("a tabela está fora do backup e dentro da purga da org", () => {
    const sanitize = readFileSync(path.join(CONVEX_DIR, "lib/exportSanitize.ts"), "utf8");
    const purge = readFileSync(path.join(CONVEX_DIR, "opsPurge.ts"), "utf8");
    const exportsSrc = stripComments(readFileSync(path.join(CONVEX_DIR, "exports.ts"), "utf8"));
    expect(NAME_RE.test(stripComments(sanitize))).toBe(true);
    expect(purge).toContain('{ table: "metricsDaily", index: "by_organization_and_metric_and_day_and_dim" }');
    expect(NAME_RE.test(exportsSrc)).toBe(false);
  });
});
