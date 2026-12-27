// @vitest-environment node
/**
 * Teste de BUILD da porta única de atribuição: `leads.assignedTo` de um lead que já existe só é gravado por
 * `lib/leadAssign.assignLeadCore` (auditoria, atividade, avisos do dono anterior e `lead.assigned` com `via`).
 *
 * HEURÍSTICA (lê os fontes, sem AST, no molde de `leadStageMovePort.test.ts`): recorta toda chamada `db.patch(`,
 * `db.replace(` e `db.insert("leads"` por parênteses balanceados e procura a chave `assignedTo` no literal, numa
 * variável passada como último argumento ou num `...espalhado` declarado antes da chamada. `assignedTo` também existe em
 * tarefas, conversas, eventos e flags do catálogo: esses alvos estão em `OTHER_TABLES`, por arquivo E por documento, para
 * que um patch novo em lead no mesmo arquivo continue quebrando o teste.
 * Limite conhecido: objeto montado em outra função e passado pronto escapa.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const PORT = "lib/leadAssign.ts";

/** Patch de OUTRA tabela com campo `assignedTo`: arquivo → 1º argumento da chamada → tabela. */
const OTHER_TABLES: Record<string, Record<string, string>> = {
  "conversationRouting.ts": { "conversation._id": "conversations" },
  "demoSim.ts": { "conversation._id": "conversations" },
  "lib/conversationTransfer.ts": { "conversation._id": "conversations" },
  "lib/catalogFlagOps.ts": { "flag._id": "catalogItemFlags" },
  "lib/followUpOps.ts": { "task._id": "tasks" },
  "tasks.ts": { "args.taskId": "tasks", taskId: "tasks", "task._id": "tasks" },
};

/** Patch de `assignedTo` em LEAD fora da porta: arquivo → 1º argumento → motivo. */
const LEAD_PATCH_EXCEPTIONS: Record<string, Record<string, string>> = {
  "demoSim.ts": {
    "conversation.leadId": "simulador das contas de demonstração: datas retroativas, sem avisar ninguém nem emitir evento",
  },
};

/** `insert("leads")` que grava `assignedTo`. `initial`: tem de chamar `recordInitialAssignment` logo depois. */
const LEAD_INSERTS: Record<string, { initial: boolean; reason: string }> = {
  "leads.ts": { initial: true, reason: "criação pela tela, REST e formulário" },
  "copilot.ts": { initial: true, reason: "criação pelo Copiloto" },
  "startConversation.ts": { initial: true, reason: "iniciar conversa: dono = quem iniciou" },
  "lib/inboundRouting.ts": { initial: true, reason: "mensagem recebida: IA por autoAssign ou dono forçado" },
  "lib/importJobOps.ts": { initial: false, reason: "importação em massa: não é atribuição feita por alguém" },
  "demoSim.ts": { initial: false, reason: "simulador das contas de demonstração" },
  "onboardingSeed.ts": { initial: false, reason: "dados de exemplo" },
  "seed.ts": { initial: false, reason: "dados de exemplo" },
};

const KEY_RE = /(?<![.\w$])["']?assignedTo["']?\s*(?::|,|\})/;

function sliceBalanced(src: string, openIdx: number): string {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) return src.slice(openIdx, i + 1);
  }
  return src.slice(openIdx);
}

/** A variável, entre a declaração mais próxima e a chamada, ganha a chave `assignedTo`? */
function variableWritesKey(before: string, name: string): boolean {
  const decl = [...before.matchAll(new RegExp(`(?:const|let|var)\\s+${name}\\b`, "g"))].at(-1);
  if (!decl) return false;
  const scope = before.slice(decl.index);
  const end = scope.search(/;\s*\n/);
  const declaration = end < 0 ? scope : scope.slice(0, end);
  return (
    KEY_RE.test(declaration.slice(declaration.indexOf("=") + 1)) ||
    new RegExp(`\\b${name}(?:\\.assignedTo|\\[["']assignedTo["']\\])\\s*=(?!=)`).test(scope) ||
    new RegExp(`Object\\.assign\\(\\s*${name}\\s*,[^;]*?\\bassignedTo\\b`).test(scope)
  );
}

type Write = { file: string; line: number; op: string; target: string; end: number };

function findAssignedToWrites(src: string, file = "<mem>"): Write[] {
  const out: Write[] = [];
  for (const m of src.matchAll(/\bdb\s*\.\s*(patch|replace|insert)\s*\(/g)) {
    const openIdx = m.index + m[0].length - 1;
    const call = sliceBalanced(src, openIdx);
    const target = call.slice(1).split(",")[0].replace(/\s+/g, "");
    if (m[1] === "insert" && !/^["']leads["']$/.test(target)) continue;
    const before = src.slice(0, m.index);
    const names = [...call.matchAll(/\.\.\.([A-Za-z_$][\w$]*)\b(?!\s*[.(])/g)].map((x) => x[1]);
    const last = /,\s*([A-Za-z_$][\w$]*)\s*,?\s*\)$/.exec(call);
    if (last) names.push(last[1]);
    if (KEY_RE.test(call) || names.some((n) => variableWritesKey(before, n))) {
      out.push({ file, line: before.split("\n").length, op: m[1], target, end: openIdx + call.length });
    }
  }
  return out;
}

/** Gravações proibidas de um arquivo, já descontadas as exceções dele. */
function violations(src: string, file: string): Write[] {
  if (file === PORT) return [];
  return findAssignedToWrites(src, file).filter((w) =>
    w.op === "insert" ? !LEAD_INSERTS[file] : !OTHER_TABLES[file]?.[w.target] && !LEAD_PATCH_EXCEPTIONS[file]?.[w.target]
  );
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

describe("heurística (auto-teste)", () => {
  test("pega literal, forma curta, variável, espalhado, replace e insert de lead", () => {
    for (const bad of [
      `await ctx.db.patch(lead._id, {\n  title,\n    assignedTo: member._id,\n  updatedAt: now })`,
      `ctx.db.patch(id, { assignedTo })`,
      `ctx.db.patch(id, { "assignedTo": undefined })`,
      `ctx.db.replace(id, { ...lead, assignedTo: x })`,
      `const patch: Record<string, unknown> = {\n assignedTo: s,\n};\nawait ctx.db.patch(id, patch);`,
      `const p = {};\np.assignedTo = s;\nawait ctx.db.patch(id, p);`,
      `const p = {};\nObject.assign(p, { assignedTo: s });\nawait ctx.db.patch(id, p);`,
      `const own = all ? {} : { assignedTo: s };\nawait ctx.db.patch(id, { title, ...own });`,
      `ctx.db.insert("leads", { title, assignedTo: s })`,
    ]) {
      expect(findAssignedToWrites(bad), bad).toHaveLength(1);
    }
  });

  test("não confunde leitura, id do documento, outra tabela em insert nem variável de outra função", () => {
    for (const ok of [
      `ctx.db.patch(lead.assignedTo, { name: "x" })`,
      `ctx.db.patch(id, { newAssignedTo: s, leadAssignedTo: s })`,
      `ctx.db.insert("tasks", { assignedTo: s })`,
      `const p = {};\np.assignedTo = s;\nconst p = { title };\nawait ctx.db.patch(id, p);`,
      `const p = { title };\nif (p.assignedTo === s) await ctx.db.patch(id, p);`,
    ]) {
      expect(findAssignedToWrites(ok), ok).toEqual([]);
    }
  });

  test("patch NOVO em lead quebra a guarda mesmo nos arquivos com exceção", () => {
    const added = `\nawait ctx.db.patch(lead._id, { assignedTo: member._id });\n`;
    for (const file of ["leads.ts", "conversations.ts", "handoffs.ts", "tasks.ts", "demoSim.ts", "conversationRouting.ts"]) {
      expect(violations(srcOf(file) + added, file), file).toHaveLength(1);
    }
    expect(violations(`ctx.db.insert("leads", { assignedTo: s })`, "novoModulo.ts")).toHaveLength(1);
  });
});

describe("porta única de atribuição", () => {
  test("nenhuma gravação de leads.assignedTo fora de lib/leadAssign.ts (e das exceções listadas)", () => {
    expect(
      FILES.flatMap((f) => violations(f.src, f.rel)),
      "Responsável do lead gravado fora da porta única: use assignLeadCore (convex/lib/leadAssign.ts)"
    ).toEqual([]);
  });

  test("controle positivo: a porta é detectada, com um patch só", () => {
    expect(findAssignedToWrites(srcOf(PORT)).map((w) => w.op)).toEqual(["patch"]);
  });

  test("lead que nasce atribuído chama recordInitialAssignment logo depois do insert", () => {
    for (const [file, { initial }] of Object.entries(LEAD_INSERTS)) {
      const inserts = findAssignedToWrites(srcOf(file), file).filter((w) => w.op === "insert");
      expect(inserts.length, `${file}: exceção sem uso`).toBeGreaterThan(0);
      for (const w of inserts) {
        const after = srcOf(file).slice(w.end, w.end + 400);
        expect(after.includes("await recordInitialAssignment(ctx, {"), `${file}:${w.line}`).toBe(initial);
      }
    }
  });

  test("toda exceção de patch ainda corresponde a uma gravação que existe", () => {
    for (const list of [OTHER_TABLES, LEAD_PATCH_EXCEPTIONS]) {
      for (const [file, targets] of Object.entries(list)) {
        const found = findAssignedToWrites(srcOf(file), file).map((w) => w.target);
        for (const target of Object.keys(targets)) expect(found, `${file} → ${target}`).toContain(target);
      }
    }
  });
});
