// @vitest-environment node
/// <reference types="vite/client" />
/**
 * Leituras por chamada num catálogo grande (2.000 itens da equipe + 300 de gestão), com tetos que falham o build.
 *
 * Método: conta os documentos que atravessam a fronteira `Convex.asyncSyscall` (`get`, cada passo de `query` e cada
 * página de `paginate`). Sem `.filter()` em query, documento lido = documento devolvido, então a contagem é a do desenho.
 * Limites: `convex-test` não aplica `maximumBytesRead` nem o custo interno do índice de busca, e a ordem dos candidatos
 * da busca não é a de relevância do deployment. Bytes = tamanho do JSON, aproximação do que a Convex cobra.
 *
 * Relatório: CATALOG_READS_REPORT=1 npx vitest run convex/catalogReads.test.ts
 */
import { beforeAll, describe, expect, test } from "vitest";
import { convexTest, TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { normalizeProduct } from "./lib/catalog";
import { openItemWrites } from "./lib/catalogItemStore";
import schema from "./schema";

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
const TEAM = 2000;
const MANAGEMENT = 300;
const CATEGORIES = 20;

/** Palavras inventadas e estáveis: só letras, de 6 a 10, para o vocabulário crescer como num catálogo de verdade. */
function word(n: number): string {
  const syllables = ["ba", "ce", "di", "fo", "gu", "la", "me", "ni", "po", "ru", "sa", "te", "vi", "zo", "xa", "que"];
  let rest = (n * 7919) % 65536;
  let out = "";
  for (let i = 0; i < 3 + (n % 3); i++) {
    out += syllables[rest % 16];
    rest = Math.floor(rest / 16) + n * 31;
  }
  return out;
}

type Reads = { docs: number; bytes: number };
/** Documentos entregues ao código da função durante `run`. */
async function measured<T>(run: () => Promise<T>): Promise<Reads & { value: T }> {
  const convex = (globalThis as unknown as { Convex: { asyncSyscall: (op: string, args: string) => Promise<string> } }).Convex;
  const original = convex.asyncSyscall;
  const reads: Reads = { docs: 0, bytes: 0 };
  const seen = (doc: unknown) => {
    if (doc === null || doc === undefined) return;
    reads.docs++;
    reads.bytes += JSON.stringify(doc).length;
  };
  convex.asyncSyscall = async (op, args) => {
    const out = await original(op, args);
    if (op === "1.0/get") seen(JSON.parse(out));
    if (op === "1.0/queryStreamNext") seen(JSON.parse(out).value);
    if (op === "1.0/queryPage") JSON.parse(out).page.forEach(seen);
    return out;
  };
  try {
    return { value: await run(), ...reads };
  } finally {
    convex.asyncSyscall = original;
  }
}

let t: TestConvex<typeof schema>;
let organizationId: Id<"organizations">;
let users: { manager: string; member: string };

beforeAll(async () => {
  t = convexTest(schema, modules);
  const seeded = await t.run(async (ctx) => {
    const at = { createdAt: 1, updatedAt: 1 };
    const org = await ctx.db.insert("organizations", {
      name: "Loja", slug: "loja", settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: true } }, ...at,
    });
    const member = async (role: "manager" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@loja.test` });
      const id = await ctx.db.insert("teamMembers", { organizationId: org, userId, name: role, role, type: "human", status: "active", ...at });
      return { userId, id };
    };
    const [manager, agent] = [await member("manager"), await member("agent")];
    const items = openItemWrites(ctx, org);
    for (let i = 0; i < TEAM + MANAGEMENT; i++) {
      const management = i >= TEAM;
      await items.insert({
        organizationId: org,
        ...normalizeProduct({
          code: `C${i}`, name: `${word(i)} ${word(i + 5000)} ${i}`, category: `Categoria ${i % CATEGORIES}`, brand: word(9000 + (i % 40)),
          description: "Texto de descrição de tamanho comum. ".repeat(8), priceCents: 100 + i,
        }),
        visibility: management ? "admins" : "team", scopeKey: management ? "admins" : "team",
        // 10 dos de gestão são do membro comum.
        ...(management && i % 30 === 0 ? { ownerMemberId: agent.id } : {}),
        ...at,
      });
    }
    await items.insert({
      organizationId: org, ...normalizeProduct({ code: "ALVO", name: "Luminária Pendente", priceCents: 1000 }), visibility: "team", scopeKey: "team", ...at,
    });
    await items.flush();
    return { org, manager: manager.userId, member: agent.userId };
  });
  organizationId = seeded.org;
  users = { manager: `${seeded.manager}|s`, member: `${seeded.member}|s` };
}, 120_000);

const as = (who: keyof typeof users) => t.withIdentity({ subject: users[who] });
const page = { numItems: 50, cursor: null };

type Case = { name: string; run: () => Promise<unknown>; docs: number };
const CASES: Case[] = [
  { name: "1ª página, gestão (50)", docs: 60, run: () => as("manager").query(api.catalog.listItems, { organizationId, paginationOpts: page }) },
  { name: "1ª página, membro comum (50)", docs: 60, run: () => as("member").query(api.catalog.listItems, { organizationId, paginationOpts: page }) },
  {
    name: "1ª página por categoria, gestão (50)", docs: 60,
    run: () => as("manager").query(api.catalog.listItems, { organizationId, filters: { category: "Categoria 3" }, paginationOpts: page }),
  },
  { name: "busca, termo exato", docs: 10, run: () => as("manager").query(api.catalog.searchProducts, { organizationId, query: "luminaria" }) },
  { name: "busca, erro de digitação, gestão", docs: 20, run: () => as("manager").query(api.catalog.searchProducts, { organizationId, query: "luminraia" }) },
  { name: "busca, erro de digitação, membro", docs: 20, run: () => as("member").query(api.catalog.searchProducts, { organizationId, query: "luminraia" }) },
  { name: "atendente de IA, termo exato", docs: 10, run: () => t.query(internal.catalog.internalSearchForAttendant, { organizationId, query: "luminaria" }) },
  {
    name: "atendente de IA, frase com 3 palavras sem par", docs: 40,
    run: () => t.query(internal.catalog.internalSearchForAttendant, { organizationId, query: "voces teriam alguma luminraia" }),
  },
];

describe("leituras por chamada", () => {
  test.each(CASES)("$name: até $docs documentos", async ({ name, run, docs }) => {
    const started = performance.now();
    const reads = await measured(run);
    if (process.env.CATALOG_READS_REPORT) {
      console.log(`${name} | ${reads.docs} docs | ${Math.round(reads.bytes / 1024)} KB | ${Math.round(performance.now() - started)} ms`);
    }
    expect(reads.docs).toBeGreaterThan(0);
    expect(reads.docs).toBeLessThanOrEqual(docs);
  });

  test("filtro por categoria: tudo em 3 páginas, sem ler item de outra categoria", async () => {
    let cursor: string | null = null;
    let docs = 0;
    const names: string[] = [];
    for (let calls = 0; calls < 10; calls++) {
      const reads = await measured(() =>
        as("manager").query(api.catalog.listItems, { organizationId, filters: { category: "Categoria 3" }, paginationOpts: { numItems: 100, cursor } }),
      );
      docs += reads.docs;
      names.push(...reads.value.page.map((p) => p.name));
      if (reads.value.isDone) break;
      cursor = reads.value.continueCursor;
    }
    if (process.env.CATALOG_READS_REPORT) console.log(`categoria inteira (${names.length} itens) | ${docs} docs`);
    expect(names).toHaveLength((TEAM + MANAGEMENT) / CATEGORIES);
    expect(docs).toBeLessThan(names.length + 25);
  });
});
