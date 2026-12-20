// @vitest-environment node
/**
 * Teste de BUILD da porta única dos carimbos de contato do lead (`lib/leadContact.ts`, PR-B):
 *  1. nenhum arquivo fora da porta (e do backfill `opsLeadContact.ts`) grava `lastCustomerMessageAt`,
 *     `lastHumanMessageAt`, `lastAiMessageAt`, `lastTeamContactAt` ou `lastAutomatedMessageAt`. Gravar por fora
 *     pularia o Math.max (histórico do celular regrediria o carimbo) e o recálculo de `lastTeamContactAt`;
 *  2. toda chamada de `applyOutboundMessageSideEffects(` passa `contact:` (o tipo também exige; isto pega o
 *     `as any`/spread que escapa do tsc);
 *  3. todo `insert("messages", …)` (inclusive na forma de várias linhas) traz, no bloco de comentários colado acima
 *     (até 3 linhas), o marcador `// leadContact: <tipo>` com a decisão daquele ponto, e uma prova EXCLUSIVA logo
 *     depois (na mesma função e antes do próximo insert; cada chamada prova um insert só): `customer` | `actor`
 *     (humano ou IA pelo ator) | `automated` | `device` (regra do aparelho) → `leadContactPatch(`/`stampLeadContact(`
 *     em até 150 linhas (`customer`/`automated` com o tipo literal na chamada; `device` com `classifyMessageContact(`);
 *     `via-applyOutbound` → `applyOutboundMessageSideEffects(` em até 80 (e o guard 2 cobra o `contact:`);
 *     `none (<motivo>)` → nada a carimbar, motivo obrigatório. Insert novo sem marcador falha: quem escreve decide e
 *     a revisão vê a decisão no próprio ponto.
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

/** Podem gravar os campos. O backfill (`opsLeadContact.ts`) NÃO está aqui: grava só pela porta e é vigiado como os outros. */
const ALLOWED: Record<string, string> = {
  "lib/leadContact.ts": "a porta única (leadContactPatch, stampLeadContact)",
  "schema.ts": "declaração dos campos e do índice",
};

/** Leem e repassam os carimbos (serialização), sem gravar no lead. Vazio no PR-B (sem leitores). */
const READ_ONLY: Record<string, string> = {
  "openapiSpec.ts": "documentação OpenAPI do Lead (PR-E): só nomeia os carimbos no schema, não grava nada",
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

const MESSAGE_INSERT_RE = /\.insert\s*\(\s*["']messages["']/g;
const MARKER_RE = /\/\/\s*leadContact:\s*([a-zA-Z-]+)(.*)$/;
const STAMP_KINDS = new Set(["customer", "actor", "automated", "device"]);
const MARKER_LOOKBACK = 3;
const STAMP_WINDOW = 150;
const OUTBOUND_WINDOW = 80;
/** Fronteira de função no topo do arquivo (coluna 0): a prova de um insert nunca vem da função seguinte. */
const TOP_LEVEL_RE = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\b|const\b|let\b)/gm;
const OUTBOUND_CALL_RE = /\bapplyOutboundMessageSideEffects\s*\(/g;
const PORT_CALL_RE = /\b(?:leadContactPatch|stampLeadContact)\s*\(/g;

type InsertProblem = { file: string; line: number; problem: string };

/**
 * Cada `insert("messages"` precisa do marcador e de uma prova EXCLUSIVA do que ele diz (ver o cabeçalho): a janela
 * vai do insert até o PRIMEIRO entre o próximo `insert("messages"`, a próxima fronteira de função no topo do arquivo e
 * o limite de linhas; cada chamada da porta prova um insert só; `customer`/`automated` exigem o tipo literal na
 * chamada (`by: "customer"`, `by: "automated"` ou `contact: "automated"`) e `device` exige `classifyMessageContact(`.
 */
function checkMessageInserts(raw: string, file = "<mem>"): { inserts: number; problems: InsertProblem[] } {
  const code = stripComments(raw);
  const rawLines = raw.split("\n");
  const problems: InsertProblem[] = [];
  const offsets = (re: RegExp) => [...code.matchAll(re)].map((x) => x.index!);
  const insertOffs = offsets(MESSAGE_INSERT_RE);
  const boundaryOffs = offsets(TOP_LEVEL_RE);
  const lineStart = [0];
  for (let i = 0; i < code.length; i++) if (code[i] === "\n") lineStart.push(i + 1);
  const lineOf = (off: number) => code.slice(0, off).split("\n").length - 1; // 0-based
  const claimed = new Set<number>();

  /** Primeira chamada livre de `re` dentro de [from, to); devolve o recorte da chamada (parênteses balanceados). */
  const claim = (re: RegExp, from: number, to: number): string | null => {
    for (const off of offsets(re)) {
      if (off < from || off >= to || claimed.has(off)) continue;
      claimed.add(off);
      return sliceBalanced(code, code.indexOf("(", off), "(", ")");
    }
    return null;
  };

  insertOffs.forEach((insertOff, n) => {
    const idx = lineOf(insertOff);
    const line = idx + 1;
    let marker: RegExpExecArray | null = null;
    // Só o bloco de comentários COLADO acima do insert (até 3 linhas): um marcador não cobre o insert seguinte.
    for (let k = 1; k <= MARKER_LOOKBACK && !marker; k++) {
      const prev = rawLines[idx - k] ?? "";
      if (!/^\s*\/\//.test(prev)) break;
      marker = MARKER_RE.exec(prev);
    }
    if (!marker) {
      problems.push({ file, line, problem: "sem marcador `// leadContact: <tipo>` no comentário colado acima" });
      return;
    }
    const kind = marker[1];
    const rest = marker[2].replace(/[\s():.-]/g, "");
    const windowEnd = (lines: number) =>
      Math.min(
        lineStart[idx + lines] ?? code.length,
        insertOffs[n + 1] ?? code.length,
        boundaryOffs.find((b) => b > insertOff) ?? code.length
      );
    if (kind === "none") {
      if (rest.length < 3) problems.push({ file, line, problem: "`none` sem motivo" });
    } else if (kind === "via-applyOutbound") {
      if (!claim(OUTBOUND_CALL_RE, insertOff, windowEnd(OUTBOUND_WINDOW))) {
        problems.push({ file, line, problem: "marcado via-applyOutbound sem applyOutboundMessageSideEffects( próprio logo depois (mesma função, antes do próximo insert)" });
      }
    } else if (STAMP_KINDS.has(kind)) {
      const end = windowEnd(STAMP_WINDOW);
      const call = claim(PORT_CALL_RE, insertOff, end);
      if (!call) {
        problems.push({ file, line, problem: `marcado ${kind} sem leadContactPatch(/stampLeadContact( próprio logo depois (mesma função, antes do próximo insert)` });
      } else if (kind === "customer" && !/\bby\s*:\s*["']customer["']/.test(call)) {
        problems.push({ file, line, problem: "marcado customer, mas a chamada da porta não passa by: \"customer\"" });
      } else if (kind === "automated" && !/\b(?:by|contact)\s*:\s*["']automated["']/.test(call)) {
        problems.push({ file, line, problem: "marcado automated, mas a chamada da porta não passa by: \"automated\"" });
      } else if (kind === "device" && !/\bclassifyMessageContact\s*\(/.test(code.slice(insertOff, end))) {
        problems.push({ file, line, problem: "marcado device sem classifyMessageContact( (regra do aparelho)" });
      }
    } else {
      problems.push({ file, line, problem: `tipo desconhecido no marcador: ${kind}` });
    }
  });
  return { inserts: insertOffs.length, problems };
}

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
  test("insert de mensagem: marcador obrigatório e provado", () => {
    const ok = (src: string) => checkMessageInserts(src).problems;
    expect(ok(`const id = await ctx.db.insert("messages", { a });`)).toHaveLength(1); // sem marcador
    expect(ok(`// leadContact: none (nota interna)\nawait ctx.db.insert("messages", { a });`)).toEqual([]);
    expect(ok(`// leadContact: none\nawait ctx.db.insert("messages", { a });`)).toHaveLength(1); // sem motivo
    expect(ok(`// leadContact: via-applyOutbound (ai)\nconst id = await ctx.db.insert("messages", {});\nawait applyOutboundMessageSideEffects(ctx, { contact: "ai" });`)).toEqual([]);
    expect(ok(`// leadContact: via-applyOutbound (ai)\nconst id = await ctx.db.insert("messages", {});`)).toHaveLength(1);
    expect(ok(`// leadContact: actor\nconst id = await ctx.db.insert("messages", {});\nawait ctx.db.patch(lead._id, { ...leadContactPatch(lead, s) });`)).toEqual([]);
    expect(ok(`// leadContact: customer\nconst id = await ctx.db.insert("messages", {});\nawait ctx.db.patch(lead._id, {});`)).toHaveLength(1);
    expect(ok(`// leadContact: talvez (x)\nawait ctx.db.insert("messages", {});`)).toHaveLength(1);
    // forma de várias linhas, marcador até 3 linhas acima
    expect(ok(`// leadContact: automated\nconst id = await ctx.db.insert(\n  "messages",\n  doc\n);\nawait stampLeadContact(ctx, lead, { by: "automated", at });`)).toEqual([]);
    // marcador separado por linha em branco/código não vale; dois inserts precisam de dois marcadores
    expect(ok(`// leadContact: none (x y z)\n\nawait ctx.db.insert("messages", {});`)).toHaveLength(1);
    expect(ok(`// leadContact: none (x y z)\n// outro comentário\nawait ctx.db.insert("messages", {});`)).toEqual([]);
    expect(ok(`// leadContact: none (exemplo)\nawait ctx.db.insert("messages", {});\nawait ctx.db.insert("messages", {});`)).toHaveLength(1);
    // falso-positivo 1: dois inserts via-applyOutbound dividindo UMA chamada
    expect(ok(`// leadContact: via-applyOutbound (ai)\nconst a = await ctx.db.insert("messages", {});\n// leadContact: via-applyOutbound (ai)\nconst b = await ctx.db.insert("messages", {});\nawait applyOutboundMessageSideEffects(ctx, { contact: "ai" });`)).toHaveLength(1);
    // falso-positivo 2: a prova está na FUNÇÃO seguinte
    expect(ok(`async function a(ctx) {\n  // leadContact: actor\n  await ctx.db.insert("messages", {});\n}\nexport async function b(ctx) {\n  await ctx.db.patch(lead._id, { ...leadContactPatch(lead, s) });\n}`)).toHaveLength(1);
    // falso-positivo 3: tipo errado (marcado customer/automated, a porta carimba outra coisa)
    expect(ok(`// leadContact: customer\nawait ctx.db.insert("messages", {});\nawait ctx.db.patch(id, { ...leadContactPatch(lead, { by: "human", at }) });`)).toHaveLength(1);
    expect(ok(`// leadContact: automated\nawait ctx.db.insert("messages", {});\nawait ctx.db.patch(id, { ...leadContactPatch(lead, { by: "customer", at }) });`)).toHaveLength(1);
    expect(ok(`// leadContact: automated\nawait ctx.db.insert("messages", {});\nawait ctx.db.patch(id, { ...leadContactPatch(lead, { by: "automated", at }) });`)).toEqual([]);
    expect(ok(`// leadContact: device\nawait ctx.db.insert("messages", {});\nawait ctx.db.patch(id, { ...leadContactPatch(lead, { by: x, at }) });`)).toHaveLength(1);
    // dois inserts, cada um com a sua chamada: passa
    expect(ok(`// leadContact: via-applyOutbound (ai)\nconst a = await ctx.db.insert("messages", {});\nawait applyOutboundMessageSideEffects(ctx, { contact: "ai" });\n// leadContact: via-applyOutbound (ai)\nconst b = await ctx.db.insert("messages", {});\nawait applyOutboundMessageSideEffects(ctx, { contact: "ai" });`)).toEqual([]);
    // insert em outra tabela não conta como escritor de mensagem
    expect(checkMessageInserts(`await ctx.db.insert("leads", {});`).inserts).toBe(0);
  });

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

  test("ninguém grava os carimbos fora de lib/leadContact.ts (o backfill inclusive: só pela porta)", () => {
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

  test("exceção de READ_ONLY ainda existe e ainda cita um carimbo (senão apague a entrada)", () => {
    for (const [r, why] of Object.entries(READ_ONLY)) {
      const abs = path.join(CONVEX_DIR, r);
      expect(files.includes(abs), `${r}: arquivo não existe mais`).toBe(true);
      const src = readFileSync(abs, "utf8");
      expect(
        FIELDS.some((f) => src.includes(f)),
        `${r}: não cita mais nenhum carimbo, a exceção está obsoleta (${why})`
      ).toBe(true);
    }
  });

  test("todo insert em messages traz a decisão de carimbo (marcador provado)", () => {
    const problems: InsertProblem[] = [];
    let total = 0;
    for (const abs of files) {
      const r = rel(abs);
      const res = checkMessageInserts(readFileSync(abs, "utf8"), r);
      total += res.inserts;
      problems.push(...res.problems);
    }
    // Controle positivo: os ~28 pontos de hoje são achados (se cair muito, a regex quebrou).
    expect(total).toBeGreaterThanOrEqual(25);
    expect(
      problems,
      "Escritor de `messages`: ponha `// leadContact: <customer|actor|automated|device|via-applyOutbound|none (motivo)>` logo acima do insert e carimbe pela porta (lib/leadContact.ts)"
    ).toEqual([]);
  });

  test("controle positivo: o backfill é vigiado e grava só pela porta", () => {
    const src = readFileSync(path.join(CONVEX_DIR, "opsLeadContact.ts"), "utf8");
    expect(ALLOWED["opsLeadContact.ts"]).toBeUndefined();
    expect(src).toMatch(/\bstampLeadContact\s*\(/);
    expect(findLeadContactWrites(src)).toEqual([]);
  });

  test("toda exceção listada aponta para um arquivo que existe", () => {
    for (const key of [...Object.keys(ALLOWED), ...Object.keys(READ_ONLY), ...Object.keys(PENDING_CONTACT_ARG)]) {
      expect(files.some((f) => rel(f) === key), key).toBe(true);
    }
  });
});
