// @vitest-environment node
/**
 * Guard de BUILD do acesso ao catálogo (molde: `memberScopePort.test.ts`): toda função registrada, pública OU interna,
 * que toca `catalogItems` passa pela porta `convex/lib/catalogAccess.ts`. Sem isso, uma função nova lendo a tabela
 * mostraria a um membro o item de gestão de outro.
 *
 * Passar pela porta = o PRÓPRIO corpo cita um CARREGADOR do visitante (`LOADERS`) e uma CHECAGEM (qualquer outra função
 * da porta), direto ou por um helper de `PORT_HELPERS` (o teste confere que o helper chega à porta). Fora disso, a
 * função está em `EXEMPT`, com motivo; entrada velha falha.
 *
 * HEURÍSTICA (lê os fontes, sem AST; comentários removidos antes):
 *  - "toca" = o corpo, ou uma declaração de topo que ele cita (função OU constante, do mesmo arquivo ou de import
 *    relativo nomeado, até 4 níveis), contém o literal "catalogItems" fora de um tipo. Isso pega `db.query`, `db.insert`,
 *    `v.id("catalogItems")` nos validadores (quem RECEBE ou devolve id de item) e listas de tabelas (backup, purga);
 *  - também toca quem lê ou grava pelo id guardado em outro documento (`db.get(change.productId)`; `itemId` só em arquivo do catálogo).
 *
 * LIMITES, de propósito escritos aqui:
 *  - `ctx.runQuery(internal.x.y)` não é seguido: a função chamada é registrada e é conferida sozinha, mas a action que
 *    só repassa o resultado dela não é acusada (a `PORT_HELPERS` cobre as que recebem id de item);
 *  - id de item guardado sob outro nome (`ctx.db.get(row.ref)`) e import `* as` ou padrão escapam;
 *  - citar a porta não prova que o resultado foi usado. Por isso o segundo teste: `.query("catalogItems")` cru só pode
 *    existir dentro da porta e nas declarações de `RAW_QUERIES`. O comportamento é provado em `catalogAccess.test.ts`.
 */
import { describe, expect, test } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const CONVEX_DIR = __dirname;
const PORT_FILE = "lib/catalogAccess.ts";

/** Resolvem QUEM pergunta; sozinhos não autorizam nada. */
const LOADERS = ["loadCatalogViewer", "restCatalogViewer", "aiCatalogViewer", "requireCatalogReader", "requireCatalogMember", "requireItemReader", "requireItemMember"];

type Role = "loader" | "check" | "both";
/** Helper → arquivo, o que ele resolve e por quê. */
const PORT_HELPERS: Record<string, { file: string; role: Role; reason: string }> = {
  searchCatalog: { file: "catalog.ts", role: "check", reason: "searchVisibleItems com teto" },
  citedValues: { file: "catalogKnowledge.ts", role: "check", reason: "preço nos textos do atendente: searchVisibleTerm e getVisibleItemByCode com os olhos da IA" },
  loadSendItems: { file: "catalogSend.ts", role: "check", reason: "itens escolhidos no envio: getVisibleItem com quem envia" },
  internalPrepareSend: { file: "catalogSend.ts", role: "both", reason: "query que autoriza sendProducts; internalCommitSend reconfere ao gravar" },
  internalGetProfileSetup: { file: "catalogProfileAi.ts", role: "both", reason: "query que autoriza suggestProfiles (assertCanManageCatalog + item visível e editável)" },
  requireExporter: { file: "catalogExport.ts", role: "both", reason: "assertCanExportCatalog; o arquivo sai de internalCollectPage, com os olhos de quem pediu" },
  takeReadableLogs: { file: "lib/catalogAuditLogs.ts", role: "both", reason: "registro de item na auditoria: canSeeItem com quem lê" },
  catalogFileVerdict: { file: "lib/catalogFileAccess.ts", role: "both", reason: "foto ou anexo de item pelo id, em qualquer módulo: getVisibleItem com quem pede" },
  detachCatalogFile: { file: "lib/catalogFileAccess.ts", role: "check", reason: "cópia do arquivo de item para usar fora do catálogo: catalogFileVerdict (que carrega o visitante) com quem usa" },
  createItemCore: { file: "lib/catalogItemOps.ts", role: "check", reason: "resolveNewItemScope: quem pode cadastrar, em nome de quem e com que visibilidade" },
  updateItemCore: { file: "lib/catalogItemOps.ts", role: "check", reason: "assertCanEditItem + resolveItemScopeChange" },
  importItemsCore: { file: "lib/catalogItemOps.ts", role: "check", reason: "assertCanImportCatalog e canEditItem, linha a linha" },
  openRestCatalog: { file: "catalogRest.ts", role: "loader", reason: "restCatalogViewer com o módulo ligado; não autoriza nada" },
  requireVisibleItem: { file: "catalogRest.ts", role: "check", reason: "getVisibleItem por id, código ou código externo" },
  requireImporter: { file: "catalogImportRuns.ts", role: "both", reason: "assertCanImportCatalog" },
};

const EXEMPT: Record<string, string> = {
  "catalogFlags.ts:internalRequeueOrphanFlags": "ops por CLI (dryRun): só acerta o responsável das sinalizações abertas pelo dono do item; devolve contagens",
  "exports.ts:internalCollectPage": "backup completo da organização: quem pede precisa de `settings: manage` (qualquer papel), não de `catalog`; leva `team` e `admins`; a planilha do catálogo usa catalogExport.internalCollectPage",
  "exports.ts:internalRunExport": "backup completo: percorre as tabelas por internalCollectPage",
  "opsCatalog.ts:internalBackfillCatalogSearchText": "ops por CLI (dryRun): recalcula campo derivado; devolve só contagens",
  "opsCatalog.ts:internalBackfillCatalogScope": "ops por CLI (dryRun): grava o escopo de item antigo; devolve só contagens",
  "opsCatalog.ts:internalBackfillCatalogWords": "ops por CLI (dryRun): conta item antigo no vocabulário e no total; devolve só contagens",
  "opsCatalog.ts:internalRecodeManagementAutoCodes": "ops por CLI (dryRun): troca o código automático de item de gestão antigo; devolve só contagens",
  "opsMemberPurge.ts:internalPurgeMistakenMember": "ops por CLI (dryRun): só pergunta se o membro é dono de algum item; devolve contagem",
  "opsPurge.ts:internalPurgeOrganizations": "ops por CLI: apaga a organização inteira, em cascata",
  "opsPurge.ts:internalPurgeAnonymousOrganizations": "idem, organizações anônimas",
  "opsPurge.ts:internalPurgeOneOrganization": "idem, uma organização",
};

/** `.query("catalogItems")` fora da porta: declaração → motivo. */
const RAW_QUERIES: Record<string, string> = {
  "lib/catalogItemOps.ts:findByCode": "código é único na organização inteira; o item achado nunca volta a quem não o vê (codeTaken)",
  "lib/catalogItemOps.ts:externalCodeOwner": "idem, código externo (nameFor esconde o nome)",
  "opsCatalog.ts:internalBackfillCatalogSearchText": "ops",
  "opsCatalog.ts:internalBackfillCatalogScope": "ops",
  "opsCatalog.ts:internalBackfillCatalogWords": "ops",
  "opsCatalog.ts:internalRecodeManagementAutoCodes": "ops",
  "opsMemberPurge.ts:internalPurgeMistakenMember": "ops",
};

// ── Heurística ────────────────────────────────────────────────────────────────

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (m, p1) => p1 + " ".repeat(m.length - p1.length));
}

const DECL = /^(?:export\s+)?(?:async\s+function|function|const|let|var|type|interface|class|enum)\s+(\w+)/gm;
/** Declarações de topo (coluna 0) de um fonte já sem comentários: nome → texto. */
function declarations(code: string): Map<string, string> {
  const found = [...code.matchAll(DECL)];
  return new Map(found.map((m, i) => [m[1], code.slice(m.index, found[i + 1]?.index ?? code.length)]));
}

const REGISTRATION = /^export const \w+\s*=\s*(?:query|mutation|action|internalQuery|internalMutation|internalAction)\s*[(<]/;
const isRegistered = (body: string) => REGISTRATION.test(body);
const isType = (body: string) => /^(?:export\s+)?(?:type|interface)\s/.test(body);

const TYPE_REFERENCE = /\b(?:Id|Doc|TableNames)<\s*["']catalogItems["']\s*>/g;
const BY_STORED_ID = /\bdb\.(?:get|patch|replace|delete)\(\s*[\w.!?]*\b(?:productId|catalogItemId)\b/;
/** `itemId` também é o nome do item da FILA da IA: só conta em arquivo do catálogo. */
const BY_ITEM_ID = /\bdb\.(?:get|patch|replace|delete)\(\s*[\w.!?]*\bitemId\b/;
const touchesItems = (file: string, body: string) =>
  /["']catalogItems["']/.test(body.replace(TYPE_REFERENCE, "")) || BY_STORED_ID.test(body) || (/catalog/i.test(file) && BY_ITEM_ID.test(body));

type File = { decls: Map<string, string>; imports: Map<string, [string, string]> };
type Sources = Map<string, File>;

function parse(files: Map<string, string>): Sources {
  const out: Sources = new Map();
  for (const [file, raw] of files) {
    const code = stripComments(raw);
    const imports = new Map<string, [string, string]>();
    for (const m of code.matchAll(/import\s+(type\s+)?\{([^}]*)\}\s+from\s+["'](\.[^"']+)["']/g)) {
      const target = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[3])) + ".ts";
      if (m[1] || !files.has(target)) continue;
      for (const part of m[2].split(",")) {
        const name = part.trim();
        if (!name || name.startsWith("type ")) continue;
        const [original, alias] = name.split(/\s+as\s+/);
        imports.set((alias ?? original).trim(), [target, original.trim()]);
      }
    }
    out.set(file, { decls: declarations(code), imports });
  }
  return out;
}

/** `x.nome` não é citação de `nome`; `...nome` é. */
const identifiers = (body: string) => new Set(body.match(/(?<!\w|(?<!\.\.)\.)[a-zA-Z_]\w*/g) ?? []);

/** Caminho até o acesso ao item, ou `null`. Para nos nomes de `stop` (a porta e os helpers dela). */
function touchPath(sources: Sources, stop: ReadonlySet<string>, file: string, body: string, depth = 0, seen = new Set<string>()): string | null {
  if (touchesItems(file, body)) return file;
  if (depth >= 4) return null;
  const { decls, imports } = sources.get(file)!;
  for (const id of identifiers(body)) {
    if (stop.has(id)) continue;
    const [target, name] = imports.get(id) ?? [file, id];
    const next = target === file ? decls.get(name) : sources.get(target)?.decls.get(name);
    const key = `${target}:${name}`;
    if (!next || next === body || seen.has(key) || isRegistered(next) || isType(next)) continue;
    seen.add(key);
    const hit = touchPath(sources, stop, target, next, depth + 1, seen);
    if (hit) return `${key} > ${hit}`;
  }
  return null;
}

const mentions = (body: string, names: Iterable<string>) => [...names].some((n) => new RegExp(`\\b${n}\\b`).test(body));

// ── Fontes reais ──────────────────────────────────────────────────────────────

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "_generated" || entry === "__fixtures__" || entry === "node_modules") continue;
    const p = path.join(dir, entry);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts") && !p.endsWith(".d.ts") && !/\.(test|test-helper|testkit)\.ts$/.test(p)) acc.push(p);
  }
  return acc;
}
const RAW = new Map(walk(CONVEX_DIR).map((abs) => [path.relative(CONVEX_DIR, abs).split(path.sep).join("/"), readFileSync(abs, "utf8")]));
const SOURCES = parse(RAW);

const PORT = [...SOURCES.get(PORT_FILE)!.decls].filter(([, body]) => /^export (?:async function|function|const \w+ = \()/.test(body)).map(([name]) => name);
const CHECKS = PORT.filter((name) => !LOADERS.includes(name));
const helpers = (...roles: Role[]) => Object.keys(PORT_HELPERS).filter((name) => roles.includes(PORT_HELPERS[name].role));
const STOP = new Set([...PORT, ...Object.keys(PORT_HELPERS)]);

const loads = (body: string) => mentions(body, [...LOADERS, ...helpers("loader", "both")]);
const checks = (body: string) => mentions(body, [...CHECKS, ...helpers("check", "both")]);
/** Só o que vem depois de `export const nome =`: o próprio nome não conta como citação da porta. */
const bodyOf = (decl: string) => decl.replace(/^[^=({]*/, "");

type Fn = { key: string; file: string; body: string };
const ALL: Fn[] = [...SOURCES].flatMap(([file, { decls }]) =>
  [...decls].filter(([, body]) => isRegistered(body)).map(([name, body]) => ({ key: `${file}:${name}`, file, body: bodyOf(body) })),
);
const BY_KEY = new Map(ALL.map((f) => [f.key, f]));
const gated = (f: Fn) => loads(f.body) && checks(f.body);
/** Os helpers param a descida, então citar um deles já é tocar. */
const touches = (f: Fn) => touchPath(SOURCES, STOP, f.file, f.body);

describe("heurística (auto-teste)", () => {
  const sources = parse(
    new Map([
      [
        "a.ts",
        `import { readAll, TABLES } from "./lib/b";
import type { Doc } from "./_generated/dataModel";
const itemArg = v.object({ productId: v.id("catalogItems") });
export const leaky = query({ handler: async (ctx) => await ctx.db.query("catalogItems").take(5) });
export const viaHelper = query({ handler: async (ctx) => readAll(ctx) });
export const viaTables = internalQuery({ handler: async (ctx, a) => TABLES.has(a.table) });
export const byArgument = mutation({ args: { items: v.array(itemArg) }, handler: async () => null });
export const byStoredId = internalMutation({ handler: async (ctx, c) => await ctx.db.get(c.productId) });
export const onlyType = query({ handler: async (ctx) => { const x: Doc<"catalogItems"> | null = null; return x; } });
export const commented = query({ handler: async (ctx) => { /* ctx.db.query("catalogItems") */ return null; } });
`,
      ],
      ["lib/b.ts", `export const TABLES = new Set(["leads", "catalogItems"]);\nexport async function readAll(ctx) { return await ctx.db.query("catalogItems").take(5); }\n`],
    ]),
  );
  test("acha leitura direta, por helper, por lista de tabelas, por argumento e por id guardado; ignora tipo e comentário", () => {
    const hit = (name: string) => touchPath(sources, new Set(), "a.ts", sources.get("a.ts")!.decls.get(name)!) !== null;
    expect(["leaky", "viaHelper", "viaTables", "byArgument", "byStoredId", "onlyType", "commented"].map((n) => [n, hit(n)])).toEqual([
      ["leaky", true], ["viaHelper", true], ["viaTables", true], ["byArgument", true], ["byStoredId", true], ["onlyType", false], ["commented", false],
    ]);
  });

  test("carregar o visitante sem perguntar nada não basta, nem perguntar sem carregar", () => {
    expect(loads("await loadCatalogViewer(ctx, member)") && checks("await loadCatalogViewer(ctx, member)")).toBe(false);
    expect(loads("canSeeItem(viewer, item)")).toBe(false);
    const both = "getVisibleItem(ctx, await loadCatalogViewer(ctx, member), id)";
    expect(loads(both) && checks(both)).toBe(true);
  });
});

describe("porta de acesso do catálogo", () => {
  test("a porta exporta os carregadores e as checagens usadas (renomear quebra aqui)", () => {
    for (const name of [...LOADERS, "canSeeItem", "canEditItem", "getVisibleItem", "assertCanEditItem", "assertVisibilityAllowed", "visibleScopeRanges", "listVisibleItems", "canManageCatalog"]) {
      expect(PORT, name).toContain(name);
    }
  });

  test("controle positivo: funções conhecidas são vistas como 'toca' e 'passa pela porta'", () => {
    for (const key of [
      "catalog.ts:listProductRows", "catalog.ts:listItems", "catalog.ts:searchProducts", "catalog.ts:getProduct", "catalog.ts:updateProduct", "catalog.ts:internalResolveOrderItems",
      "catalogSend.ts:sendProducts", "catalogImportRuns.ts:undoRun", "catalogProfileAi.ts:internalGetProfileSetup",
    ]) {
      const f = BY_KEY.get(key);
      expect(f, key).toBeDefined();
      expect(touches(f!), key).not.toBeNull();
      expect(gated(f!), key).toBe(true);
    }
  });

  test("cada PORT_HELPERS existe e chega à porta no papel declarado", () => {
    const problems: string[] = [];
    for (const [name, { file, role }] of Object.entries(PORT_HELPERS)) {
      const decl = SOURCES.get(file)?.decls.get(name);
      if (!decl) {
        problems.push(`${file}:${name} não existe`);
        continue;
      }
      // O primeiro "(" depois do nome abre os parâmetros: o nome fica de fora.
      const body = isRegistered(decl) ? bodyOf(decl) : decl.slice(decl.indexOf(name) + name.length);
      if (role !== "check" && !mentions(body, LOADERS)) problems.push(`${name} não carrega o visitante`);
      if (role !== "loader" && !checks(body)) problems.push(`${name} não checa nada`);
    }
    expect(problems).toEqual([]);
  });

  test("toda função registrada que toca item passa pela porta ou está em EXEMPT", () => {
    const violations = ALL.filter((f) => !gated(f) && !(f.key in EXEMPT)).flatMap((f) => {
      const hit = touches(f);
      return hit ? [`${f.key}  (via ${hit})`] : [];
    });
    expect(
      violations,
      "Função tocando catalogItems sem a porta (convex/lib/catalogAccess.ts): um membro leria ou alteraria item que não vê. " +
        "Carregue o visitante (requireCatalogReader/requireCatalogMember/restCatalogViewer/aiCatalogViewer) e use " +
        "getVisibleItem/listVisibleItems/assertCanEditItem…, ou liste em EXEMPT com o motivo.",
    ).toEqual([]);
  });

  test("EXEMPT sem entrada velha", () => {
    const stale = Object.keys(EXEMPT).flatMap((key) => {
      const f = BY_KEY.get(key);
      if (!f) return [`${key}: função não existe`];
      if (gated(f)) return [`${key}: já passa pela porta`];
      return touches(f) ? [] : [`${key}: não toca mais item`];
    });
    expect(stale).toEqual([]);
  });

  test("leitura crua de catalogItems só na porta e em RAW_QUERIES", () => {
    const raw = [...SOURCES].flatMap(([file, { decls }]) =>
      file === PORT_FILE ? [] : [...decls].filter(([, body]) => /\.query\(\s*["']catalogItems["']\s*\)/.test(body)).map(([name]) => `${file}:${name}`),
    );
    expect(raw.sort()).toEqual(Object.keys(RAW_QUERIES).sort());
  });
});
