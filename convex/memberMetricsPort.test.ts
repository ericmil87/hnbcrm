// @vitest-environment node
/**
 * Teste de BUILD da porta única do rollup por pessoa: só `lib/memberMetrics.ts` insere, altera ou apaga
 * `metricsMemberDaily`. Escrita fora dela fura o interruptor `METRICS_MEMBER_ROLLUP` e a regra "nada disso roda na
 * transação da mensagem". Molde: `metricsRollupPort.test.ts`.
 *
 * HEURÍSTICA (lê os fontes, sem AST; comentários ignorados; crases contam como aspas):
 *  1. `insert("metricsMemberDaily"` em qualquer arquivo fora da porta;
 *  2. a string `"metricsMemberDaily"` junto de uma escrita qualquer no mesmo arquivo, fora da lista com motivo;
 *  3. `patch(`/`replace(` com uma chave que só existe nesta tabela (`msgsApp`, `replyBuckets`, `wonValue`…).
 * E a tarefa agendada só é citada por `lib/metricsHooks.ts`: um segundo agendador contaria em dobro.
 * LIMITE: nome de tabela montado em runtime ou patch por variável escapam; a revisão cobre.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const PORT = "lib/memberMetrics.ts";
const SCHEDULER = "lib/metricsHooks.ts";

/** Regra 2: quem pode citar a tabela e ter escrita no mesmo arquivo. */
const WRITE_ALLOWED: Record<string, string> = {
  [PORT]: "a porta única",
  "opsPurge.ts": "purga da org apaga as linhas pelo índice por org (delete puro)",
  "lib/exportSanitize.ts": "lista EXCLUDED_BACKUP_TABLES (só o nome); os .replace do arquivo são de string",
};

/**
 * Regra 2, exceção estreita: `opsMemberPurge.ts` escreve em outras tabelas, e desta só pode fazer UMA leitura,
 * exatamente nesta forma (a linha da pessoa é rastro que impede a purga). Qualquer outra citação volta a reprovar.
 */
const MEMBER_PURGE = "opsMemberPurge.ts";
const MEMBER_PURGE_READ_RE =
  /\["metricsMemberDaily", \(\) => ctx\.db\.query\("metricsMemberDaily"\)\.withIndex\("by_organization_and_member_and_day", \(q\) => q\.eq\("organizationId", args\.organizationId\)\.eq\("memberKey", args\.teamMemberId\)\)\.take\(1\)\],/;

const INSERT_RE = /\.insert\(\s*["'`]metricsMemberDaily["'`]/;
const NAME_RE = /["'`]metricsMemberDaily["'`]/;
const WRITE_CALL_RE = /\.(?:insert|patch|replace|delete)\s*\(/;
const PATCH_OR_REPLACE_RE = /\.(?:patch|replace)\s*\(/g;
const OWN_KEY_RE = /[{,]\s*(?:msgsApp|msgsDevice|replyBuckets|replySumMs|replyCount|wonValue)\s*[:,}]/;

type Violation = { file: string; rule: 1 | 2 | 3 };

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)\/\/[^\n]*/g, "$1");
}
function callArguments(src: string): string[] {
  return [...src.matchAll(PATCH_OR_REPLACE_RE)].map((m) => {
    const start = m.index! + m[0].length;
    let depth = 1;
    let j = start;
    for (; j < src.length && depth > 0; j++) {
      if (src[j] === "(") depth++;
      else if (src[j] === ")") depth--;
    }
    return src.slice(start, j);
  });
}
function findPortViolations(rawSrc: string, file: string): Violation[] {
  if (file === PORT) return [];
  const src = stripComments(rawSrc);
  const out: Violation[] = [];
  if (INSERT_RE.test(src)) out.push({ file, rule: 1 });
  // `replace` sem /g tira só a PRIMEIRA leitura permitida: uma segunda citação sobra e reprova.
  const named = file === MEMBER_PURGE ? src.replace(MEMBER_PURGE_READ_RE, "") : src;
  if (NAME_RE.test(named) && !(file in WRITE_ALLOWED) && WRITE_CALL_RE.test(src)) out.push({ file, rule: 2 });
  if (callArguments(src).some((args) => OWN_KEY_RE.test(args))) out.push({ file, rule: 3 });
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
const read = (file: string) => readFileSync(path.join(CONVEX_DIR, file), "utf8");

describe("heurística (auto-teste em memória)", () => {
  const rules = (src: string, file = "x.ts") => findPortViolations(src, file).map((v) => v.rule);
  test("pega insert, escrita em arquivo que cita a tabela e patch no formato da linha", () => {
    expect(rules(`await ctx.db.insert(\n  'metricsMemberDaily',\n  row)`)).toContain(1);
    expect(rules("ctx.db.insert(`metricsMemberDaily`, row)")).toContain(1);
    expect(rules(`const r = ctx.db.query("metricsMemberDaily"); await ctx.db.delete(r._id);`)).toEqual([2]);
    expect(rules(`await ctx.db.patch(id, { msgsApp: row.msgsApp + 1 });`)).toEqual([3]);
    expect(rules(`await ctx.db.patch(id, { wonValue: { BRL: 1 } });`)).toEqual([3]);
    expect(rules(`await ctx.db.replace(id, { ...row, wonValue });`)).toEqual([3]);
    // Estar na lista não libera insert da linha.
    expect(rules(`await ctx.db.insert("metricsMemberDaily", row)`, "opsPurge.ts")).toEqual([1]);
  });
  test("não acusa leitura, tipo, comentário nem a própria porta", () => {
    expect(rules(`const rows = await ctx.db.query("metricsMemberDaily").take(5);`)).toEqual([]);
    expect(rules(`type Row = Doc<"metricsMemberDaily">;`)).toEqual([]);
    expect(rules(`// ctx.db.insert("metricsMemberDaily", row)\nconst a = 1;`)).toEqual([]);
    expect(rules(`await ctx.db.insert("metricsMemberDaily", row)`, PORT)).toEqual([]);
  });
});

describe("exceção de opsMemberPurge.ts", () => {
  const src = read(MEMBER_PURGE);
  const rules = (code: string) => findPortViolations(code, MEMBER_PURGE).map((v) => v.rule);
  const entry = MEMBER_PURGE_READ_RE.exec(src)?.[0] ?? "";

  test("aceita só a leitura de uma linha; delete, segunda leitura e mais linhas reprovam", () => {
    expect(entry).not.toBe("");
    expect(rules(src)).toEqual([]);
    expect(rules(`${src}\nfor (const r of await ctx.db.query("metricsMemberDaily").collect()) await ctx.db.delete(r._id);`)).toEqual([2]);
    expect(rules(`${src}\n${entry}`)).toEqual([2]);
    expect(rules(src.replace(entry, entry.replace(".take(1)", ".collect()")))).toEqual([2]);
    expect(rules(`${src}\nawait ctx.db.insert("metricsMemberDaily", row);`)).toEqual([1, 2]);
  });

  test("o laço que consome essa leitura só conta, não escreve", () => {
    const start = src.indexOf("for (const [table, read] of exact)");
    const end = src.indexOf("const org = await", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(WRITE_CALL_RE.test(stripComments(src.slice(start, end)))).toBe(false);
  });
});

describe("porta única de metricsMemberDaily", () => {
  const files = walk(CONVEX_DIR);

  test("nenhum arquivo fora da porta escreve na tabela", () => {
    expect(
      files.flatMap((abs) => findPortViolations(readFileSync(abs, "utf8"), rel(abs))),
      "Escrita em metricsMemberDaily fora da porta. Use convex/lib/memberMetrics.ts (é ela que respeita a env " +
        "METRICS_MEMBER_ROLLUP). Se o arquivo só cita a tabela e escreve em OUTRA, liste em WRITE_ALLOWED com o motivo."
    ).toEqual([]);
  });

  test("a porta checa a env antes de ler e de escrever", () => {
    const src = stripComments(read(PORT));
    expect(src).toContain("process.env.METRICS_MEMBER_ROLLUP");
    // `bumpMemberDaily` (ao vivo) e `replaceMemberDay` (backfill, `opsTeamBackfill`).
    for (const name of ["bumpMemberDaily", "replaceMemberDay"]) {
      const body = src.slice(src.indexOf(`export async function ${name}(`));
      const check = body.indexOf("memberRollupEnabled(");
      expect(check, name).toBeGreaterThan(-1);
      expect(check, name).toBeLessThan(body.search(/ctx\.db|readMemberDay\(/));
    }
    // Toda função que escreve é uma dessas duas: função nova que escreva precisa da mesma checagem aqui.
    const writers = src.split(/\nexport (?:async )?function /).filter((fn) => WRITE_CALL_RE.test(fn)).map((fn) => fn.slice(0, fn.indexOf("(")));
    expect(writers).toEqual(["bumpMemberDaily", "replaceMemberDay"]);
  });

  test("só lib/metricsHooks.ts agenda a tarefa", () => {
    const callers = files.filter((abs) => /memberMetrics\.internalBumpMemberDaily/.test(stripComments(readFileSync(abs, "utf8")))).map(rel);
    expect(callers).toEqual([SCHEDULER]);
  });

  test("exceções sem entrada velha", () => {
    const known = new Set(files.map(rel));
    for (const file of Object.keys(WRITE_ALLOWED)) {
      expect(known.has(file), `${file} não existe mais: tire da lista`).toBe(true);
      expect(NAME_RE.test(stripComments(read(file))), `${file} não cita mais a tabela`).toBe(true);
    }
  });

  test("registros: purga da conta, fora do backup e rastro na purga de membro", () => {
    expect(stripComments(read("opsPurge.ts"))).toContain('{ table: "metricsMemberDaily", index: "by_organization_and_day_and_member" }');
    expect(NAME_RE.test(stripComments(read("lib/exportSanitize.ts")))).toBe(true);
    expect(NAME_RE.test(stripComments(read("exports.ts")))).toBe(false);
    expect(MEMBER_PURGE_READ_RE.test(stripComments(read(MEMBER_PURGE)))).toBe(true);
  });
});
