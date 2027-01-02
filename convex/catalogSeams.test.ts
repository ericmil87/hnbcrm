// @vitest-environment node
/**
 * GUARD DE BUILD — isolamento do módulo Catálogo ("costuras").
 *
 * O catálogo só encosta no resto do sistema nos pontos da lista `SEAMS`. Em
 * qualquer outro arquivo, importar código do catálogo (estático, dinâmico,
 * `export … from`, `import("…")` de tipo) ou referenciar uma função dele
 * (`internal.catalog*`, `api.catalog*`, …) falha o build. O mesmo vale para o
 * acesso direto às tabelas: o nome de uma tabela `catalog*` do schema escrito
 * como string (`db.query`, `db.insert`, `v.id`, `Id<…>`, `Doc<…>`, listas).
 *
 * O critério é o CAMINHO do arquivo importado e a referência de função, nunca a
 * palavra "catalog": `featuresCatalog`, `pricingCatalog`, `metricsCatalog` e o
 * "message catalog" do i18n não são o módulo.
 *
 * Limites: não vê `import.meta.glob`, caminho dinâmico montado em variável,
 * `api` renomeado no import nem o `mcp-server/`.
 */
import { describe, expect, test } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = path.join(__dirname, "..");

/**
 * O que é DO catálogo (caminho relativo à raiz). `lib/replyParts` conta: divide a
 * resposta em balões e fotos, e só o turno com catálogo marca a resposta para
 * ser dividida (`bubbles`).
 */
const CATALOG_FILE = new RegExp(
  [
    "^convex/(catalog\\w*|attendantCatalog|exportsCatalog|opsCatalog)(\\.test)?(\\.ts)?$",
    "^convex/lib/(catalog\\w*|replyParts)(\\.test)?(\\.ts)?$",
    "^src/components/catalog/",
    "^src/components/inbox/(ConversationOrderCard|ProductSendPicker)(\\.test)?(\\.tsx)?$",
    "^src/components/settings/CatalogSettingsPanel(\\.test)?(\\.tsx)?$",
    "^src/lib/catalog\\w*(\\.test)?(\\.tsx?)?$",
    "^src/hooks/\\w*[cC]atalog\\w*(\\.test)?(\\.tsx?)?$",
    // Testes de tela do módulo que vivem ao lado da tela existente.
    "^src/components/(\\w+/)*\\w+\\.catalog\\w*\\.test\\.tsx?$",
    "^src/components/inbox/conversationOrderCard\\w*\\.test\\.tsx?$",
  ].join("|"),
);

const CATALOG_MODULE = /^(catalog\w*|attendantCatalog|exportsCatalog|opsCatalog)$/;

/** Tabelas do módulo, lidas do schema. */
const CATALOG_TABLES = new Set(
  [...readFileSync(path.join(ROOT, "convex/schema.ts"), "utf8").matchAll(/^\s*(catalog\w*):\s*defineTable\b/gm)].map((m) => m[1]),
);

type Kind = "import" | "dynamic" | "type" | "ref" | "table";
type Occurrence = { file: string; line: number; kind: Kind; target: string };

type Seam = {
  why: string;
  /** Lista fechada do que este arquivo pode usar (caminho sem extensão, `internal.<módulo>` ou `table:<tabela>`). */
  only: string[];
  /** Tela existente: o código do catálogo entra só por `lazy(() => import(…))`. */
  lazy?: boolean;
};

const SEAMS: Record<string, Seam> = {
  "convex/schema.ts": {
    why: "definição das tabelas do módulo, os ids entre elas e os validadores compartilhados",
    only: ["convex/lib/catalogTypes", "table:catalogItems", "table:catalogImportRuns"],
  },
  "convex/attendant.ts": {
    why: "despacho para attendantCatalog.ts, inclusive o contexto do guard da agenda (CatalogTurn.claimContext → ClaimState.catalog; ausente com o módulo desligado)",
    only: ["convex/attendantCatalog", "internal.attendantCatalog"],
  },
  "convex/crons.ts": {
    why: "registro do cron diário que apaga foto e anexo do catálogo enviados e nunca salvos",
    only: ["internal.catalogCleanup"],
  },
  "convex/exports.ts": {
    why: "despacho de uma linha (o job de exportação de produtos roda em exportsCatalog), quem ainda baixa a planilha de itens (canReadItemExport) e tabelas no backup da org",
    only: [
      "convex/lib/catalogAccess",
      "internal.exportsCatalog",
      "table:catalogFieldDefs",
      "table:catalogItems",
      "table:catalogPairings",
      "table:catalogOrders",
      "table:catalogProfileTraits",
    ],
  },
  "convex/lib/exportSanitize.ts": {
    why: "tabelas declaradas fora do backup da org",
    only: ["table:catalogImportRuns", "table:catalogImportChanges", "table:catalogOffers", "table:catalogProductSends", "table:catalogItemFlags", "table:catalogWords", "table:catalogTotals", "table:catalogFacets"],
  },
  "convex/opsPurge.ts": {
    why: "purga da org: registro das tabelas e a cascata importação → mudanças",
    only: [
      "table:catalogImportRuns",
      "table:catalogImportChanges",
      "table:catalogItemFlags",
      "table:catalogItems",
      "table:catalogWords",
      "table:catalogTotals",
      "table:catalogFacets",
      "table:catalogFieldDefs",
      "table:catalogPairings",
      "table:catalogOrders",
      "table:catalogProfileTraits",
      "table:catalogOffers",
      "table:catalogProductSends",
    ],
  },
  "convex/opsMemberPurge.ts": {
    why: "vínculo criado por engano: dono de item e autor de sinalização contam como rastro",
    only: ["table:catalogItems", "table:catalogItemFlags"],
  },
  "convex/teamMembers.ts": {
    why: "membro removido: as sinalizações abertas dele voltam para a fila (só com o módulo ligado)",
    only: ["convex/lib/catalogFlagOps"],
  },
  "convex/auditLogs.ts": {
    why: "a leitura da auditoria pergunta quem vê o item de cada registro do catálogo (sem registro dele, nenhuma leitura a mais)",
    only: ["convex/lib/catalogAuditLogs"],
  },
  "convex/files.ts": {
    why: "foto e anexo de item pelo id: lê quem vê o item, e ninguém apaga por fora da ficha (arquivo de outro tipo, nenhuma leitura a mais)",
    only: ["convex/lib/catalogFileAccess"],
  },
  "convex/lib/memberScopeDb.ts": {
    why: "assertAttachmentsInScope, a checagem comum de 'pode usar este arquivo?' (mensagem, REST, campanha, publicação, foto): o de item, só quem vê o item",
    only: ["convex/lib/catalogFileAccess"],
  },
  "convex/leads.ts": {
    why: "documento do lead: foto ou anexo de item, só quem vê o item",
    only: ["convex/lib/catalogFileAccess"],
  },
  "convex/imports.ts": {
    why: "importação de contatos: anexo de item do catálogo não serve de arquivo de origem",
    only: ["convex/lib/catalogFileAccess"],
  },
  "convex/lib/orgModulesOps.ts": {
    why: "gate de ligar o módulo: a regra de liberação só roda na transição desligado → ligado",
    only: ["convex/lib/catalogRelease"],
  },
  "convex/orgModules.ts": {
    why: "pergunta se a organização pode ligar o módulo, na tela de Configurações, com o módulo ligado ou desligado",
    only: ["convex/lib/catalogRelease"],
  },
  "convex/platformModules.ts": {
    why: "painel /admin: modo global e exceção por organização da liberação",
    only: ["convex/lib/catalogRelease"],
  },
  "convex/platformAdmin.ts": {
    why: "detalhe da organização no /admin: estado da liberação",
    only: ["convex/lib/catalogRelease"],
  },
  "convex/router.ts": {
    why: "rotas /api/v1/catalog/*: o guard das rotas exige os blocos no próprio router.ts; pedido, chamadas e regras ficam em arquivos do catálogo",
    only: ["convex/lib/catalogRestHttp"],
  },
  "convex/openapiSpec.test.ts": {
    why: "a spec das rotas do catálogo casa com os campos que a rota aceita",
    only: ["convex/lib/catalogRestHttp"],
  },
  "convex/restMemberFields.test.ts": {
    why: "varredura das rotas GET da REST: semeia um item para a rota de detalhe do catálogo responder",
    only: ["table:catalogItems"],
  },
  "convex/leadAssignPort.test.ts": {
    why: "guard da porta de atribuição: lista o patch de `assignedTo` da sinalização do catálogo como de outra tabela",
    only: ["table:catalogItemFlags"],
  },
  "convex/lib/leadCascade.ts": {
    why: "cascata da exclusão do lead (porta única hardDeleteLead)",
    only: ["table:catalogOrders", "table:catalogOffers", "table:catalogProductSends"],
  },
  "src/appRoutes.tsx": { why: "rota /app/catalogo", only: ["src/components/catalog/CatalogPage"], lazy: true },
  "src/components/settings/registry.ts": {
    why: "painel de Configurações do módulo",
    only: ["src/components/settings/CatalogSettingsPanel"],
    lazy: true,
  },
  "src/components/settings/DataSection.tsx": {
    why: "exportação de produtos em Dados (só com o módulo ligado)",
    only: ["src/components/catalog/CatalogExportModal"],
    lazy: true,
  },
  "src/components/settings/attendant/AttendantProfilePanel.tsx": {
    why: "aviso de preço repetido no catálogo, no editor do conhecimento (só com o módulo ligado)",
    only: ["src/components/catalog/KnowledgePriceWarning"],
    lazy: true,
  },
  "src/components/Inbox.tsx": {
    why: "cartão do pedido na conversa (só com o módulo ligado)",
    only: ["src/components/inbox/ConversationOrderCard"],
    lazy: true,
  },
  "src/components/inbox/Composer.tsx": {
    why: "botão Enviar produtos (só com o módulo ligado)",
    only: ["src/components/inbox/ProductSendPicker"],
    lazy: true,
  },
  "src/components/DashboardOverview.tsx": {
    why: "atalho de vendas no painel (só com o módulo ligado)",
    only: ["src/components/catalog/orders/CatalogSalesShortcut"],
    lazy: true,
  },
  "src/components/cards/registry.ts": {
    why: "cartão de vendas do catálogo no Painel novo (o registro exige o módulo e a extensão Loja)",
    only: ["src/components/catalog/orders/CatalogSalesCard"],
    lazy: true,
  },
  "src/components/contacts/detail/ContactDetailPanel.tsx": {
    why: "pedidos do cliente na ficha do contato",
    only: ["src/components/catalog/orders/CustomerOrdersBlock"],
    lazy: true,
  },
  "src/components/leads/detail/LeadDetailsTab.tsx": {
    why: "pedidos do cliente na ficha do lead",
    only: ["src/components/catalog/orders/CustomerOrdersBlock"],
    lazy: true,
  },
};

function walk(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    if (e.name === "_generated" || e.name === "node_modules") return [];
    const full = `${dir}/${e.name}`;
    return e.isDirectory() ? walk(full) : /\.tsx?$/.test(e.name) ? [full] : [];
  });
}

/** Caminho importado → arquivo relativo à raiz, sem extensão; `null` para pacote npm. */
function resolveSpecifier(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = `src/${spec.slice(2)}`;
  else if (spec.startsWith(".")) base = path.posix.join(path.posix.dirname(from), spec);
  else return null;
  const abs = path.join(ROOT, base);
  if (existsSync(abs) && statSync(abs).isDirectory()) base = `${base}/index`;
  return base.replace(/\.(tsx?|jsx?)$/, "");
}

/** Toda ocorrência de código do catálogo em um arquivo. */
function scanSource(file: string, source: string): Occurrence[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: Occurrence[] = [];
  const at = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const addImport = (node: ts.Node, spec: ts.Node | undefined, kind: Kind) => {
    if (!spec || !ts.isStringLiteralLike(spec)) return;
    const target = resolveSpecifier(file, spec.text);
    if (target && CATALOG_FILE.test(target)) found.push({ file, line: at(node), kind, target });
  };
  const visit = (node: ts.Node) => {
    // Qualquer string igual a uma tabela: cobre query/insert/v.id, Id<…>, Doc<…> e listas.
    if (ts.isStringLiteralLike(node) && CATALOG_TABLES.has(node.text)) {
      found.push({ file, line: at(node), kind: "table", target: `table:${node.text}` });
    }
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const typeOnly =
        !!clause &&
        (clause.isTypeOnly ||
          (!clause.name && !!named && ts.isNamedImports(named) && named.elements.every((e) => e.isTypeOnly)));
      addImport(node, node.moduleSpecifier, typeOnly ? "type" : "import");
    } else if (ts.isExportDeclaration(node)) {
      addImport(node, node.moduleSpecifier, node.isTypeOnly ? "type" : "import");
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      addImport(node, node.arguments[0], "dynamic");
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      addImport(node, node.argument.literal, "type");
    } else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const chain: string[] = [];
      let current: ts.Expression = node;
      while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
        if (ts.isPropertyAccessExpression(current)) chain.unshift(current.name.text);
        else chain.unshift(ts.isStringLiteralLike(current.argumentExpression) ? current.argumentExpression.text : "?");
        current = current.expression;
      }
      // Só o nó de fora de cada cadeia: `internal.catalog.fn` conta uma vez.
      const parent = node.parent;
      const inner = (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node;
      if (!inner && ts.isIdentifier(current) && (current.text === "api" || current.text === "internal")) {
        const module = chain.slice(0, -1).find((part) => CATALOG_MODULE.test(part));
        if (module) found.push({ file, line: at(node), kind: "ref", target: `${current.text}.${module}` });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

/** Ocorrências reais nos arquivos que NÃO são do catálogo. */
const occurrences = [...walk("convex"), ...walk("src")]
  .filter((file) => !CATALOG_FILE.test(file))
  .flatMap((file) => scanSource(file, readFileSync(path.join(ROOT, file), "utf8")));

const show = (o: Occurrence) => `${o.file}:${o.line} → ${o.target} (${o.kind})`;

describe("catalogSeams: o catálogo só encosta no sistema pelas costuras", () => {
  test("nenhum arquivo fora de SEAMS usa código do catálogo", () => {
    const offenders = occurrences.filter((o) => !(o.file in SEAMS)).map(show);
    expect(
      offenders,
      "Código do catálogo usado fora das costuras. Leve a lógica para um arquivo do módulo " +
        "(convex/catalog*, convex/lib/catalog*, convex/attendantCatalog.ts, src/components/catalog/); " +
        "se for um registro/despacho de uma linha (ou registro de tabela em cascata, purga, backup), " +
        "inclua o arquivo em SEAMS com o motivo.",
    ).toEqual([]);
  });

  test("cada costura usa só o que declarou", () => {
    const offenders = occurrences.filter((o) => o.file in SEAMS && !SEAMS[o.file].only.includes(o.target)).map(show);
    expect(
      offenders,
      "Costura usando mais do catálogo do que o declarado em SEAMS.only. Passe pelo arquivo de despacho " +
        "(ex.: attendant.ts só fala com attendantCatalog.ts) em vez de alargar a lista.",
    ).toEqual([]);
  });

  test("telas existentes carregam o catálogo por import dinâmico", () => {
    const offenders = occurrences.filter((o) => SEAMS[o.file]?.lazy && o.kind === "import").map(show);
    expect(
      offenders,
      "Import estático de componente do catálogo numa tela existente: quem não tem o módulo baixaria o chunk. " +
        "Use lazy(() => import(…)) montado só com modules.catalog (import só de tipo pode).",
    ).toEqual([]);
  });

  test("a lista não envelhece: toda costura e toda tabela declarada têm ocorrência", () => {
    const stale = Object.keys(SEAMS).filter((file) => !occurrences.some((o) => o.file === file));
    expect(stale, "Entrada de SEAMS sem uso: remova-a.").toEqual([]);
    const staleTables = Object.entries(SEAMS).flatMap(([file, seam]) =>
      seam.only
        .filter((target) => target.startsWith("table:") && !occurrences.some((o) => o.file === file && o.target === target))
        .map((target) => `${file} → ${target}`),
    );
    expect(staleTables, "Tabela em SEAMS.only sem uso: remova-a.").toEqual([]);
    for (const file of Object.keys(SEAMS)) expect(existsSync(path.join(ROOT, file)), file).toBe(true);
  });
});

describe("catalogSeams: o que o scanner enxerga", () => {
  const targets = (source: string, file = "convex/leads.ts") => scanSource(file, source).map((o) => `${o.kind} ${o.target}`);

  test("import, re-export, import dinâmico, tipo e referência de função", () => {
    expect(
      targets(`
        import { a } from "./lib/catalog";
        import type { B } from "./lib/catalogAi";
        export * from "./catalogOrders";
        const c = () => import("./attendantCatalog");
        type D = import("./lib/replyParts").ReplyPhoto<string>;
        ctx.runQuery(internal.catalog.internalSearchForAttendant, {});
        useQuery(api.catalogSend.searchForSend, "skip");
        internal.opsCatalog["run"];
      `),
    ).toEqual([
      "import convex/lib/catalog",
      "type convex/lib/catalogAi",
      "import convex/catalogOrders",
      "dynamic convex/attendantCatalog",
      "type convex/lib/replyParts",
      "ref internal.catalog",
      "ref api.catalogSend",
      "ref internal.opsCatalog",
    ]);
  });

  test("acesso direto às tabelas do catálogo", () => {
    expect([...CATALOG_TABLES]).toEqual(expect.arrayContaining(["catalogItems", "catalogOrders", "catalogImportChanges"]));
    expect(
      targets(`
        ctx.db.query("catalogItems");
        ctx.db.insert("catalogOrders", {});
        const v1 = v.id("catalogOffers");
        type A = Id<"catalogPairings">;
        type B = Doc<"catalogProfileTraits">;
      `),
    ).toEqual([
      "table table:catalogItems",
      "table table:catalogOrders",
      "table table:catalogOffers",
      "table table:catalogPairings",
      "table table:catalogProfileTraits",
    ]);
  });

  test('outros "catálogos" do projeto não contam', () => {
    expect(
      targets(
        `
        import { a } from "@/lib/pricingCatalog";
        import { b } from "../components/landing/featuresCatalog";
        import { c } from "../../convex/lib/metricsCatalog";
        import { d } from "../../convex/lib/platformFeatureCatalog";
        // message catalog: api.catalog.list
        const label = "catalog";
        api.metrics.catalogo;
      `,
        "src/lib/x.ts",
      ),
    ).toEqual([]);
  });
});
