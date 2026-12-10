// @vitest-environment node
/**
 * Guard de BUILD do super-admin da plataforma: em `convex/platform*.ts` e `convex/supportAdmin*.ts`
 * (fora testes), toda função PÚBLICA (`query`/`mutation`/`action`) tem
 * `[const x = ]await requirePlatformAdmin(ctx)` como PRIMEIRA instrução do handler. `internal*`
 * passa pelo tipo de registro (não é chamável pelo cliente). Exceção só em `ALLOW`, com o motivo.
 *
 * FAIL-CLOSED: a heurística lê o fonte sem AST (comentários removidos), então tudo que ela não
 * sabe ler é recusado em vez de ignorado: `export default`, `export let/var`, `export { x }`
 * (local ou `from`), `export *`, export com tipo (`export const x: T =`) ou desestruturado,
 * builder com nome próprio (`adminQuery(`), builder importado com alias, e qualquer chamada a
 * `query(`/`mutation(`/`action(` fora de um `export const X =` de topo (alias, wrapper, aninhada).
 * O verificador é função pura sobre o texto (`checkPlatformAdminSource`) e tem auto-testes abaixo
 * com cada forma evasiva.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const FILE_PATTERN = /^(?:platform|supportAdmin).*\.ts$/;

/** Públicas sem a guarda, com o motivo. */
const ALLOW: Record<string, string> = {
  "platformAdmin.ts:me": "só responde se o usuário logado é super-admin (nunca lança, anônimo = false)",
  "platformPresence.ts:heartbeat": "presença do próprio usuário logado (qualquer usuário do app, não é dado da plataforma)",
};

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p1: string) => p1 + " ".repeat(m.length - p1.length));
}

const TOP_LEVEL = /\n(?:export\s|async\s+function\s|function\s|const\s|let\s|var\s|type\s|interface\s|class\s|enum\s|declare\s|import\s)/g;
function endOfDecl(code: string, from: number): number {
  TOP_LEVEL.lastIndex = from;
  const m = TOP_LEVEL.exec(code);
  return m ? m.index : code.length;
}

const PUBLIC = /^(?:query|mutation|action)$/;
const BUILDER = /^(?:query|mutation|action|internalQuery|internalMutation|internalAction)$/;
const GUARD_FIRST =
  /handler\s*:\s*async\s*\(\s*ctx\b[^)]*\)\s*(?::\s*[^=]+?)?=>\s*\{\s*(?:const\s+\w+\s*=\s*)?await\s+requirePlatformAdmin\(\s*ctx\s*\)/;

export type Registered = { name: string; kind: string; body: string };

/** Registros `export const X = <builder>(` de topo, com o corpo até a próxima declaração. */
export function registered(src: string): Registered[] {
  const code = stripComments(src);
  const re = /^export const (\w+)\s*=\s*(query|mutation|action|internalQuery|internalMutation|internalAction)\s*[(<]/gm;
  const out: Registered[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) out.push({ name: m[1], kind: m[2], body: code.slice(m.index, endOfDecl(code, m.index + 1)) });
  return out;
}

/** A 1ª instrução do (único) handler é `[const x = ]await requirePlatformAdmin(ctx)`? */
export function guardIsFirstStatement(body: string): boolean {
  if ((body.match(/\bhandler\b/g) ?? []).length !== 1) return false;
  return GUARD_FIRST.test(body);
}

/**
 * Violações de um arquivo vigiado (vazio = ok). Pura: recebe o nome e o texto.
 * `allow` = chaves `arquivo:função` liberadas da guarda.
 */
export function checkPlatformAdminSource(file: string, src: string, allow: Record<string, string> = ALLOW): string[] {
  const code = stripComments(src);
  const out: string[] = [];
  const refuse = (re: RegExp, what: string) => {
    if (re.test(code)) out.push(`${file}: ${what}`);
  };
  refuse(/^\s*export\s+default\b/m, "export default");
  refuse(/^\s*export\s+(?:let|var)\b/m, "export let/var");
  refuse(/^\s*export\s*(?:type\s*)?\{/m, "export { ... } (local ou from)");
  refuse(/^\s*export\s*\*/m, "export *");
  refuse(/^\s*export\s+const\s+\w+\s*:/m, "export const com tipo");
  refuse(/^\s*export\s+const\s*[{[]/m, "export const desestruturado");
  refuse(/\b(?:query|mutation|action|internalQuery|internalMutation|internalAction)\s+as\s+\w+/m, "builder importado com alias");

  const exportedAt = new Set<number>();
  for (const m of code.matchAll(/^export\s+const\s+(\w+)\s*=\s*([A-Za-z_$][\w$.]*)?/gm)) {
    const init = m[2] ?? "";
    const builderPos = m.index! + m[0].length - init.length;
    if (BUILDER.test(init)) {
      exportedAt.add(builderPos);
      continue;
    }
    // Builder com nome próprio (`adminQuery(`, `zQuery(`): a guarda não fica visível.
    if (/(?:query|mutation|action)$/i.test(init)) out.push(`${file}:${m[1]} (builder não reconhecido: ${init})`);
  }
  // Qualquer chamada a builder fora de um `export const X =` de topo (alias, wrapper, aninhada).
  for (const m of code.matchAll(/(?<![.\w$])(?:query|mutation|action|internalQuery|internalMutation|internalAction)\s*[(<]/g)) {
    if (!exportedAt.has(m.index!)) {
      const line = code.slice(0, m.index).split("\n").length;
      out.push(`${file}:${line} (builder fora de export const de topo)`);
    }
  }

  for (const f of registered(src)) {
    if (!PUBLIC.test(f.kind)) continue;
    const key = `${file}:${f.name}`;
    if (key in allow) continue;
    if (!guardIsFirstStatement(f.body)) out.push(`${key} (requirePlatformAdmin(ctx) não é a 1ª instrução do handler)`);
  }
  return out;
}

const files = readdirSync(CONVEX_DIR).filter((f) => FILE_PATTERN.test(f) && !f.endsWith(".test.ts"));

describe("verificador (auto-teste com formas evasivas)", () => {
  const ok = `import { query, mutation, internalQuery } from "./_generated/server";
export const LIMIT = 50;
export async function helper(ctx: QueryCtx) { return 1; }
export const a = query({ args: {}, returns: v.null(), handler: async (ctx) => { await requirePlatformAdmin(ctx); return null; } });
export const b = mutation({
  args: { id: v.string() },
  handler: async (ctx, args): Promise<null> => {
    const admin = await requirePlatformAdmin(ctx);
    await ctx.db.query("x").collect();
    return null;
  },
});
export const c = internalQuery({ args: {}, handler: async (ctx) => ctx.db.query("x").first() });
`;
  const bad = (src: string) => checkPlatformAdminSource("x.ts", ok + src, {});

  test("controle: o arquivo-base passa", () => {
    expect(checkPlatformAdminSource("x.ts", ok, {})).toEqual([]);
  });

  test.each([
    ["sem guarda", `export const d = query({ args: {}, handler: async (ctx) => { return ctx.db.get(x); } });`],
    ["guarda depois do banco", `export const d = query({ args: {}, handler: async (ctx) => { const r = await ctx.db.get(x); await requirePlatformAdmin(ctx); return r; } });`],
    ["guarda depois de outra instrução", `export const d = query({ args: {}, handler: async (ctx) => { const n = 1; await requirePlatformAdmin(ctx); return n; } });`],
    ["guarda sem await", `export const d = query({ args: {}, handler: async (ctx) => { requirePlatformAdmin(ctx); return 1; } });`],
    ["guarda com outro ctx", `export const d = query({ args: {}, handler: async (ctx) => { await requirePlatformAdmin(other); return 1; } });`],
    ["guarda só em comentário", `export const d = query({ args: {}, handler: async (ctx) => { /* await requirePlatformAdmin(ctx); */ return 1; } });`],
    ["handler como método", `export const d = query({ args: {}, async handler(ctx) { await requirePlatformAdmin(ctx); return 1; } });`],
    ["handler sem corpo em bloco", `export const d = query({ args: {}, handler: async (ctx) => requirePlatformAdmin(ctx) });`],
    ["handler não-async (função externa)", `export const d = query({ args: {}, handler: impl });`],
    ["export default", `export default query({ args: {}, handler: async (ctx) => 1 });`],
    ["export let", `export let d = query({ args: {}, handler: async (ctx) => 1 });`],
    ["export var", `export var d = query({ args: {}, handler: async (ctx) => 1 });`],
    ["export local", `const d = 1;\nexport { d };`],
    ["export local renomeado", `const d = 1;\nexport { d as e };`],
    ["re-export", `export { list } from "./other";`],
    ["export *", `export * from "./other";`],
    ["export com tipo", `export const d: RegisteredQuery<"public", {}, number> = query({ args: {}, handler: async (ctx) => 1 });`],
    ["export desestruturado", `export const { d } = { d: query({ args: {}, handler: async (ctx) => 1 }) };`],
    ["builder customizado", `export const d = adminQuery({ args: {}, handler: async (ctx) => 1 });`],
    ["alias local do builder", `const q = query({ args: {}, handler: async (ctx) => 1 });\nexport const d = q;`],
    ["builder embrulhado", `export const d = wrap(query({ args: {}, handler: async (ctx) => 1 }));`],
    ["builder importado com alias", `import { query as q } from "./_generated/server";\nexport const d = q({ args: {}, handler: async (ctx) => 1 });`],
  ])("recusa: %s", (_label, src) => {
    expect(bad(src)).not.toEqual([]);
  });

  test("ALLOW libera só a chave listada", () => {
    const src = ok + `export const me = query({ args: {}, handler: async (ctx) => { return null; } });`;
    expect(checkPlatformAdminSource("x.ts", src, { "x.ts:me": "motivo" })).toEqual([]);
    expect(checkPlatformAdminSource("y.ts", src, { "x.ts:me": "motivo" })).not.toEqual([]);
  });

  test("ctx.db.query( não conta como builder", () => {
    expect(checkPlatformAdminSource("x.ts", ok + `export async function h(ctx: QueryCtx) { return ctx.db.query("y").take(1); }`, {})).toEqual([]);
  });
});

describe("super-admin: toda pública passa por requirePlatformAdmin", () => {
  test("o padrão vê os arquivos do painel (controle positivo)", () => {
    expect(files).toEqual(expect.arrayContaining(["platformAdmin.ts", "platformPresence.ts", "platformStats.ts"]));
    const fns = registered(readFileSync(path.join(CONVEX_DIR, "platformAdmin.ts"), "utf8"));
    expect(fns.map((f) => f.name)).toEqual(expect.arrayContaining(["me", "overview", "listOrganizations", "onlineNow"]));
  });

  test("nenhuma violação nos arquivos vigiados", () => {
    const violations = files.flatMap((file) => checkPlatformAdminSource(file, readFileSync(path.join(CONVEX_DIR, file), "utf8")));
    expect(violations, "Painel da plataforma: pública sem requirePlatformAdmin(ctx) como 1ª instrução, ou export ilegível").toEqual([]);
  });

  test("ALLOW sem entrada velha", () => {
    const stale = Object.keys(ALLOW).filter((key) => {
      const [file, name] = key.split(":");
      if (!files.includes(file)) return true;
      const f = registered(readFileSync(path.join(CONVEX_DIR, file), "utf8")).find((x) => x.name === name);
      return !f || !PUBLIC.test(f.kind);
    });
    expect(stale).toEqual([]);
  });
});

/**
 * Super-admin = e-mail na allowlist + `emailVerificationTime`. Quem grava esse carimbo decide quem
 * vira admin, então ele só pode vir do código de 6 dígitos enviado à caixa do endereço
 * (`emailVerification.ts:confirmEmailVerificationCode`). Nenhuma op/atalho pode carimbar.
 */
describe("emailVerificationTime: só o fluxo do código grava", () => {
  const WRITER_ALLOW = new Set(["emailVerification.ts"]);
  function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((f) => {
      const full = path.join(dir, f);
      if (f === "_generated" || f === "node_modules" || f === "__fixtures__") return [];
      if (statSync(full).isDirectory()) return walk(full);
      return /\.ts$/.test(f) && !f.endsWith(".test.ts") ? [full] : [];
    });
  }
  /** Escrita = o campo como chave de objeto (patch/insert/replace), não a leitura `user.emailVerificationTime`. */
  const writesStamp = (src: string) => /(?<![.\w$])emailVerificationTime\s*:|["']emailVerificationTime["']\s*[:\]]/.test(stripComments(src));

  test("auto-teste", () => {
    expect(writesStamp(`await ctx.db.patch(id, { emailVerificationTime: now });`)).toBe(true);
    expect(writesStamp(`await ctx.db.patch(id, { ["emailVerificationTime"]: now });`)).toBe(true);
    expect(writesStamp(`if (typeof user.emailVerificationTime === "number") return;`)).toBe(false);
  });

  test("nenhum outro arquivo do backend grava o carimbo", () => {
    const writers = walk(CONVEX_DIR)
      .filter((full) => writesStamp(readFileSync(full, "utf8")))
      .map((full) => path.relative(CONVEX_DIR, full));
    expect(writers.filter((f) => !WRITER_ALLOW.has(f))).toEqual([]);
    expect(writers).toContain("emailVerification.ts");
  });
});
