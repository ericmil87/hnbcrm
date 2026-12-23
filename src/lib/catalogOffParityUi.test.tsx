/**
 * GUARD DE BUILD — catálogo DESLIGADO não muda as telas que já existiam
 * (par de `convex/catalogOffParity.test.ts`, lado do front).
 *
 *  - toda montagem de componente do catálogo numa tela existente está atrás de
 *    `modules.catalog` (leitura do fonte);
 *  - essas telas não chamam `api.catalog*` por conta própria;
 *  - os componentes que se protegem sozinhos não assinam query do catálogo com o
 *    módulo desligado (renderização);
 *  - o item de menu some.
 *
 * Limite da leitura do fonte: reconhece a condição em `&&`, ternário e `if` (e
 * constantes que a resumem). Condição escondida em hook ou prop não conta: monte
 * com `modules.catalog &&` na própria tela.
 */
import { render } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { getFunctionName } from "convex/server";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { CustomerOrdersBlock } from "@/components/catalog/orders/CustomerOrdersBlock";
import { CatalogPage } from "@/components/catalog/CatalogPage";
import { visibleNavItems } from "@/lib/nav";
import type { Id } from "../../convex/_generated/dataModel";

const queries: { name: string; args: unknown }[] = [];
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref);
    if (args !== "skip") queries.push({ name, args });
    return name === "orgModules:getOrgModules" ? { catalog: false } : undefined;
  },
  usePaginatedQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    if (args !== "skip") queries.push({ name: getFunctionName(ref), args });
    return { results: [], status: "LoadingFirstPage", loadMore: () => {} };
  },
  useMutation: () => async () => null,
  useAction: () => async () => null,
  useConvex: () => ({}),
  useConvexAuth: () => ({ isLoading: false, isAuthenticated: true }),
}));
vi.mock("react-router", async (original) => ({
  ...(await original<typeof import("react-router")>()),
  useOutletContext: () => ({ organizationId: "org1" }),
}));

const ROOT = path.join(__dirname, "..", "..");
const catalogQueries = () => queries.filter((q) => /^(catalog|attendantCatalog|exportsCatalog|opsCatalog)/.test(q.name));

const CATALOG_SPECIFIER = /(components\/catalog\/|\/(ConversationOrderCard|ProductSendPicker)$|^\.\.?\/(\.\.\/)*catalog\/)/;
const CATALOG_SCREEN_FILE = /^src\/(components\/catalog\/|components\/inbox\/(ConversationOrderCard|ProductSendPicker)\.tsx$|components\/settings\/CatalogSettingsPanel\.tsx$)/;

type Mount = { key: string; line: number; gated: boolean };

function mountsIn(file: string, source: string): Mount[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const components = new Set<string>();
  const constants = new Map<string, ts.Expression>();

  const importsCatalog = (node: ts.Node): boolean =>
    (ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      ts.isStringLiteralLike(node.arguments[0]) &&
      CATALOG_SPECIFIER.test(node.arguments[0].text)) ||
    !!ts.forEachChild(node, (child) => importsCatalog(child) || undefined);

  const collect = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && CATALOG_SPECIFIER.test(node.moduleSpecifier.text)) {
      const named = node.importClause?.namedBindings;
      if (node.importClause?.name) components.add(node.importClause.name.text);
      if (named && ts.isNamedImports(named)) for (const e of named.elements) components.add(e.name.text);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (/^[A-Z]/.test(node.name.text) && importsCatalog(node.initializer)) components.add(node.name.text);
      else constants.set(node.name.text, node.initializer);
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  const mentionsModule = (node: ts.Node, seen = new Set<string>()): boolean => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === "catalog" && /modules$/i.test(node.expression.getText(sf))) return true;
    if (ts.isIdentifier(node) && constants.has(node.text) && !seen.has(node.text)) {
      seen.add(node.text);
      return mentionsModule(constants.get(node.text)!, seen);
    }
    // `||` e `!` não garantem o módulo ligado.
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
      return mentionsModule(node.left, new Set(seen)) && mentionsModule(node.right, new Set(seen));
    }
    if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) return false;
    return !!ts.forEachChild(node, (child) => mentionsModule(child, seen) || undefined);
  };

  const isGated = (node: ts.Node): boolean => {
    for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
      if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && parent.right === child) {
        if (mentionsModule(parent.left)) return true;
      }
      if (ts.isConditionalExpression(parent) && parent.whenTrue === child && mentionsModule(parent.condition)) return true;
      if (ts.isIfStatement(parent) && parent.thenStatement === child && mentionsModule(parent.expression)) return true;
    }
    return false;
  };

  const mounts: Mount[] = [];
  const visit = (node: ts.Node) => {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName) && components.has(node.tagName.text)) {
      mounts.push({
        key: `${file}#${node.tagName.text}`,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
        gated: isGated(node),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return mounts;
}

const walk = (dir: string): string[] =>
  readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx$/.test(e.name) && !/\.test\.tsx$/.test(e.name) ? [`${dir}/${e.name}`] : [],
  );

const screens = walk("src")
  .filter((file) => !CATALOG_SCREEN_FILE.test(file))
  .map((file) => ({ file, source: readFileSync(path.join(ROOT, file), "utf8") }));
const mounts = screens.flatMap((s) => mountsIn(s.file, s.source));

describe("catalogOffParity (front): telas existentes", () => {
  test("o scanner acha as montagens conhecidas", () => {
    expect([...new Set(mounts.map((m) => m.key.split("#")[0]))].sort()).toEqual(
      expect.arrayContaining([
        "src/components/DashboardOverview.tsx",
        "src/components/Inbox.tsx",
        "src/components/inbox/Composer.tsx",
        "src/components/contacts/detail/ContactDetailPanel.tsx",
        "src/components/leads/detail/LeadDetailsTab.tsx",
        "src/components/settings/DataSection.tsx",
        "src/components/settings/attendant/AttendantProfilePanel.tsx",
      ]),
    );
  });

  test("todo componente do catálogo é montado atrás de modules.catalog", () => {
    const open = mounts.filter((m) => !m.gated).map((m) => `${m.key} (linha ${m.line})`);
    expect(open, "Monte o componente do catálogo só com o módulo ligado: {modules.catalog && <X />}.").toEqual([]);
  });

  test("nenhuma tela existente chama api.catalog* por conta própria", () => {
    const direct = screens.filter((s) => /\bapi\.(catalog\w*|attendantCatalog)\./.test(s.source)).map((s) => s.file);
    expect(direct, "A query do catálogo mora num componente do módulo, montado só com o módulo ligado.").toEqual([]);
  });

  test("o scanner reprova o que não está atrás do módulo", () => {
    const gated = (jsx: string) =>
      mountsIn(
        "src/x.tsx",
        `import { Card } from "@/components/catalog/Card";
         const show = modules.catalog && can("x");
         const X = () => <div>${jsx}</div>;`,
      ).map((m) => m.gated);
    expect(gated("{modules.catalog && ok && <Card />}")).toEqual([true]);
    expect(gated("{show && <Card />}")).toEqual([true]);
    expect(gated("{centralModules.catalog ? <Card /> : null}")).toEqual([true]);
    expect(gated("<Card />")).toEqual([false]);
    expect(gated("{ok && <Card />}")).toEqual([false]);
    expect(gated("{!modules.catalog && <Card />}")).toEqual([false]);
    expect(gated("{(modules.catalog || ok) && <Card />}")).toEqual([false]);
  });
});

describe("catalogOffParity (front): módulo desligado em execução", () => {
  beforeEach(() => {
    queries.length = 0;
  });

  test("o bloco de pedidos das fichas não assina nada do catálogo", () => {
    const view = render(
      <MemoryRouter>
        <CustomerOrdersBlock organizationId={"org1" as Id<"organizations">} leadId={"lead1" as Id<"leads">} />
        <CustomerOrdersBlock organizationId={"org1" as Id<"organizations">} contactId={"c1" as Id<"contacts">} />
      </MemoryRouter>,
    );
    expect(view.container.innerHTML).toBe("");
    expect(queries.length).toBeGreaterThan(0);
    expect(catalogQueries()).toEqual([]);
  });

  test("a rota /app/catalogo não assina nada do catálogo", () => {
    render(
      <MemoryRouter initialEntries={["/app/catalogo"]}>
        <CatalogPage />
      </MemoryRouter>,
    );
    expect(catalogQueries()).toEqual([]);
  });

  test("o menu não mostra o item do catálogo", () => {
    const ids = (catalog: boolean) => visibleNavItems(() => true, { catalog }).map((item) => item.id);
    expect(ids(false)).not.toContain("catalog");
    expect(ids(true)).toContain("catalog");
  });
});
