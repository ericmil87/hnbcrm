// @vitest-environment node
/**
 * Teste de BUILD do registro de atribuição: `leadAssignments` e os campos `leads.assignedAt`, `pendingAssignmentId` e
 * `closedOwnerId` só são gravados por `lib/leadAssign.ts`. Escrita fora dela fura a env `LEAD_ASSIGNMENT_LEDGER` e
 * deixa linha aberta sem espera (ou o contrário). Também cobra o carimbo da 1ª resposta em toda porta de envio.
 *
 * HEURÍSTICA (lê os fontes, sem AST; comentários ignorados):
 *  1. `insert("leadAssignments"` fora da porta (nenhuma exceção);
 *  2. a string `"leadAssignments"` junto de uma escrita qualquer no mesmo arquivo, fora da lista com motivo;
 *  3. `insert`/`patch`/`replace` com uma chave da linha ou dos campos do lead, no literal ou numa variável usada na
 *     chamada, e atribuição direta (`patch.closedOwnerId = …`) em arquivo que escreve;
 *  4. todo patch de lead com carimbo humano (`metricsOutboundPatch` no arquivo) vem com `firstReplyPatch`.
 * LIMITE: nome de tabela montado em runtime e objeto vindo de outra função escapam; a revisão cobre.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { BACKUP_TABLES } from "./exports";
import { EXCLUDED_BACKUP_TABLES } from "./lib/exportSanitize";

const CONVEX_DIR = __dirname;
const PORT = "lib/leadAssign.ts";
const MEMBER_PURGE = "opsMemberPurge.ts";

/** Regra 2: quem pode citar a tabela e ter escrita no mesmo arquivo. */
const WRITE_ALLOWED: Record<string, string> = {
  "opsPurge.ts": "purga da conta apaga as linhas pelo índice por org (delete puro)",
  "lib/leadCascade.ts": "exclusão do lead apaga as linhas dele (delete puro)",
  "testReset.ts": "comando de teste /resetme apaga o lead inteiro, com as linhas dele (delete puro)",
  "exports.ts": "lista BACKUP_TABLES (só o nome); os .patch do arquivo são de exportJobs",
};
/** `opsMemberPurge.ts` só pode ler UMA linha, exatamente assim: ela é rastro que impede a purga do vínculo. */
const MEMBER_PURGE_READ_RE =
  /\["leadAssignments", \(\) => ctx\.db\.query\("leadAssignments"\)\.withIndex\("by_organization_and_member_and_assigned_at", \(q\) => q\.eq\("organizationId", args\.organizationId\)\.eq\("memberId", args\.teamMemberId\)\)\.take\(1\)\],/;

const FIELDS = "assignedAt|pendingAssignmentId|closedOwnerId|firstReplyAt|firstReplyBy|firstReplyVia|endReason";
const INSERT_RE = /\.insert\(\s*["'`]leadAssignments["'`]/;
const NAME_RE = /["'`]leadAssignments["'`]/;
const WRITE_CALL_RE = /\.(?:insert|patch|replace|delete)\s*\(/;
const KEY_RE = new RegExp(`[{,(]\\s*["']?(?:${FIELDS})["']?\\s*[:,}]`);
const ASSIGN_RE = new RegExp(`(?:\\.|\\[["'])(?:${FIELDS})(?:["']\\])?\\s*=(?![=>])`);

type Violation = { file: string; rule: 1 | 2 | 3 };

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)\/\/[^\n]*/g, "$1");
}
function sliceBalanced(src: string, openIdx: number): string {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if ("({[".includes(src[i])) depth++;
    else if (")}]".includes(src[i]) && --depth === 0) return src.slice(openIdx, i + 1);
  }
  return src.slice(openIdx);
}
function writesField(src: string): boolean {
  if (WRITE_CALL_RE.test(src) && ASSIGN_RE.test(src)) return true;
  for (const m of src.matchAll(/\bdb\s*\.\s*(?:insert|patch|replace)\s*\(/g)) {
    const call = sliceBalanced(src, m.index + m[0].length - 1);
    if (KEY_RE.test(call)) return true;
    const names = [...call.matchAll(/(?:\.\.\.|,\s*)([A-Za-z_$][\w$]*)\s*(?=[,)}])/g)].map((x) => x[1]);
    for (const name of new Set(names)) {
      const decl = [...src.slice(0, m.index).matchAll(new RegExp(`(?:const|let|var)\\s+${name}\\b[^;=]*=[^;{]*\\{`, "g"))].at(-1);
      if (decl && KEY_RE.test(sliceBalanced(src, decl.index + decl[0].length - 1))) return true;
    }
  }
  return false;
}
function findViolations(rawSrc: string, file: string): Violation[] {
  if (file === PORT) return [];
  const src = stripComments(rawSrc);
  const out: Violation[] = [];
  if (INSERT_RE.test(src)) out.push({ file, rule: 1 });
  // `replace` sem /g tira só a PRIMEIRA leitura permitida: uma segunda citação sobra e reprova.
  const named = file === MEMBER_PURGE ? src.replace(MEMBER_PURGE_READ_RE, "") : src;
  if (NAME_RE.test(named) && !(file in WRITE_ALLOWED) && WRITE_CALL_RE.test(src)) out.push({ file, rule: 2 });
  if (writesField(src)) out.push({ file, rule: 3 });
  return out;
}
function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !/\.(test|test-helper|d)\.ts$/.test(p)) acc.push(p);
  }
  return acc;
}
const FILES = walk(CONVEX_DIR).map((abs) => ({
  rel: path.relative(CONVEX_DIR, abs).split(path.sep).join("/"),
  src: readFileSync(abs, "utf8"),
}));
const srcOf = (rel: string) => FILES.find((f) => f.rel === rel)?.src ?? "";

/**
 * Regra 4. Porta de envio → quantas vezes ela grava o carimbo de contato com um autor (pessoa ou IA). Porta nova que
 * grava `leadContactPatch` e não está aqui reprova: ou chama `firstReplyPatch`, ou entra em NOT_A_REPLY com motivo.
 */
const SEND_PORTS: Record<string, number> = { "conversations.ts": 4, "scheduledMessages.ts": 1, "lib/outboundSideEffects.ts": 1 };
const NOT_A_REPLY: Record<string, string> = {
  "lib/leadContact.ts": "a porta dos carimbos de contato",
  "opsLeadContact.ts": "backfill dos carimbos de contato: passado, não envio",
  "lib/schedReminderOps.ts": "lembrete da agenda: automática",
  "lib/schedCustomerNoticeOps.ts": "aviso da agenda: automática",
};
/** Carimbos do cliente (`by: "customer"`) não são envio. */
const contactStamps = (src: string) =>
  [...stripComments(src).matchAll(/\bleadContactPatch\(/g)].filter((m) => !/by:\s*"customer"/.test(stripComments(src).slice(m.index, m.index + 80))).length;
const replyStamps = (src: string) => [...stripComments(src).matchAll(/\.\.\.\(await firstReplyPatch\(ctx, \{/g)].length;

describe("heurística (auto-teste)", () => {
  const rules = (src: string, file = "x.ts") => findViolations(src, file).map((v) => v.rule);
  test("pega insert, delete, patch da linha, campos do lead, variável e atribuição", () => {
    expect(rules(`await ctx.db.insert("leadAssignments", row)`)).toEqual([1, 2]);
    expect(rules(`const r = ctx.db.query("leadAssignments"); await ctx.db.delete(r._id);`)).toEqual([2]);
    for (const bad of [
      `await ctx.db.patch(lead._id, { pendingAssignmentId: undefined });`,
      `await ctx.db.patch(lead._id, { title, closedOwnerId });`,
      `await ctx.db.patch(lead._id, {\n  ...x,\n  assignedAt: now,\n});`,
      `await ctx.db.insert("leads", { title, assignedAt: now });`,
      `await ctx.db.patch(rowId, { firstReplyAt: now });`,
      `const p = { closedOwnerId: id };\nawait ctx.db.patch(lead._id, p);`,
      `const p: Partial<X> = { closedOwnerId: id };\nawait ctx.db.patch(lead._id, { ...p, title });`,
      `p.pendingAssignmentId = undefined;\nawait ctx.db.patch(lead._id, p);`,
    ]) {
      expect(rules(bad), bad).toEqual([3]);
    }
    // Estar na lista libera só citar a tabela.
    expect(rules(`await ctx.db.insert("leadAssignments", row)`, "opsPurge.ts")).toEqual([1]);
    expect(rules(`${srcOf("leads.ts")}\nawait ctx.db.patch(lead._id, { closedOwnerId: m });`, "leads.ts")).toEqual([3]);
  });
  test("não acusa leitura, comparação, comentário nem a porta", () => {
    for (const ok of [
      `const rows = await ctx.db.query("leadAssignments").take(5);`,
      `if (lead.pendingAssignmentId === undefined) await ctx.db.patch(id, { title });`,
      `// ctx.db.insert("leadAssignments", row)\nconst a = 1;`,
      `return rows.map((r) => ({ assignedAt: r.assignedAt }));`,
    ]) {
      expect(rules(ok), ok).toEqual([]);
    }
    expect(rules(`await ctx.db.insert("leadAssignments", row)`, PORT)).toEqual([]);
  });
});

describe("porta única do registro de atribuição", () => {
  test("nenhum arquivo fora da porta grava a tabela nem os três campos do lead", () => {
    expect(
      FILES.flatMap((f) => findViolations(f.src, f.rel)),
      "Registro de atribuição gravado fora de convex/lib/leadAssign.ts (é ela que respeita LEAD_ASSIGNMENT_LEDGER)"
    ).toEqual([]);
  });

  test("controle positivo: a própria porta seria acusada; e as exceções não estão velhas", () => {
    expect(findViolations(srcOf(PORT), "copia.ts").map((v) => v.rule)).toEqual([1, 2, 3]);
    for (const file of Object.keys(WRITE_ALLOWED)) expect(NAME_RE.test(stripComments(srcOf(file))), file).toBe(true);
  });

  test("a exclusão do lead só apaga a linha, e a purga de membro só lê uma", () => {
    const cascade = stripComments(srcOf("lib/leadCascade.ts"));
    const block = cascade.slice(cascade.indexOf('.query("leadAssignments")'));
    expect(block.slice(0, block.indexOf("budget.left <= 0"))).toMatch(/\.withIndex\("by_lead"[\s\S]*ctx\.db\.delete\(row\._id\)/);
    const purge = srcOf(MEMBER_PURGE);
    expect(MEMBER_PURGE_READ_RE.test(purge)).toBe(true);
    expect(findViolations(`${purge}\nctx.db.query("leadAssignments");`, MEMBER_PURGE).map((v) => v.rule)).toEqual([2]);
  });

  test("toda porta que carimba o contato de uma saída carimba também a primeira resposta", () => {
    const withStamps = FILES.filter((f) => contactStamps(f.src) > 0 && !(f.rel in NOT_A_REPLY));
    expect(Object.fromEntries(withStamps.map((f) => [f.rel, contactStamps(f.src)]))).toEqual(SEND_PORTS);
    expect(Object.fromEntries(withStamps.map((f) => [f.rel, replyStamps(f.src)]))).toEqual(SEND_PORTS);
  });

  test("registros: purga da conta, backup, exclusão de lead e purga de membro", () => {
    expect(stripComments(srcOf("opsPurge.ts"))).toContain('{ table: "leadAssignments", index: "by_organization" }');
    expect(BACKUP_TABLES).toContain("leadAssignments");
    expect(EXCLUDED_BACKUP_TABLES).not.toContain("leadAssignments");
    expect(stripComments(srcOf("lib/leadCascade.ts"))).toContain('.query("leadAssignments")');
    expect(MEMBER_PURGE_READ_RE.test(stripComments(srcOf(MEMBER_PURGE)))).toBe(true);
  });
});
