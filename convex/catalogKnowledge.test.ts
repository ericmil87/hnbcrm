/// <reference types="vite/client" />
/** Preço do catálogo escrito nos textos do atendente: o aviso do editor e os itens que a trava recebe. */
import { describe, expect, test, vi } from "vitest";
import { convexTest, type TestConvex } from "convex-test";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { KNOWLEDGE_PRICE_LIMITS } from "./catalogKnowledge";
import { normalizeProduct } from "./lib/catalog";
import { searchVisibleTerm } from "./lib/catalogAccess";

vi.mock("./lib/catalogAccess", async (original) => {
  const real = await original<typeof import("./lib/catalogAccess")>();
  return { ...real, searchVisibleTerm: vi.fn(real.searchVisibleTerm) };
});

const modules = import.meta.glob("./**/!(*.*.*)*.*s");
type T = TestConvex<typeof schema>;

const KNOWLEDGE = [
  "Batom Aurora: R$ 25,00",
  "Frete: R$ 15,00",
  "Perfumes Noite saem por R$ 90",
  "Kit Diretoria: R$ 500",
  "Creme Sumido: R$ 12",
].join("\n");

async function seed(t: T, opts: { catalog?: boolean } = {}) {
  return await t.run(async (ctx) => {
    const now = Date.now();
    const at = { createdAt: now, updatedAt: now };
    const organizationId = await ctx.db.insert("organizations", {
      name: "Loja", slug: "loja", settings: { timezone: "America/Sao_Paulo", currency: "BRL", modules: { catalog: opts.catalog ?? true } }, ...at,
    });
    const member = async (role: "admin" | "agent") => {
      const userId = await ctx.db.insert("users", { email: `${role}@loja.test` });
      await ctx.db.insert("teamMembers", { organizationId, userId, name: role, role, type: "human", status: "active", ...at });
      return userId;
    };
    const agentId = await ctx.db.insert("teamMembers", {
      organizationId, name: "Atendente (IA)", role: "ai", type: "ai", status: "active",
      agentProfile: { kind: "attendant", mode: "autopilot", knowledge: KNOWLEDGE, systemPrompt: "Perfume Noite custa R$ 80" }, ...at,
    });
    const item = async (code: string, name: string, priceCents: number, extra: { visible?: boolean; admins?: boolean } = {}) => {
      const p = normalizeProduct({ code, name, priceCents, visible: extra.visible ?? true });
      return await ctx.db.insert("catalogItems", {
        organizationId, scopeKey: extra.admins ? "admins" : "team", ...(extra.admins ? { visibility: "admins" as const } : {}), ...p, ...at,
      });
    };
    const batom = await item("B1", "Batom Aurora", 3000);
    await item("P1", "Perfume Noite", 9900);
    await item("K1", "Kit Diretoria", 45000, { admins: true });
    await item("C1", "Creme Sumido", 1000, { visible: false });
    return { organizationId, agentId, batom, admin: await member("admin"), seller: await member("agent") };
  });
}

const as = (t: T, userId: Id<"users">) => t.withIdentity({ subject: `${userId}|s1` });

describe("aviso de preço no editor", () => {
  test("lista os trechos com item da equipe e visível, com o valor do texto e o preço vigente", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const now = Date.UTC(2027, 0, 10);
    await t.run((ctx) => ctx.db.patch(s.batom, { scheduledPrices: [{ priceCents: 2800, startsAt: now - 1000 }] }));
    const result = await as(t, s.admin).query(api.catalogKnowledge.listPriceConflicts, { agentMemberId: s.agentId, now });
    expect(result.conflicts.map((c) => [c.source, c.itemName, c.textCents, c.priceCents])).toEqual([
      ["knowledge", "Batom Aurora", 2500, 2800],
      ["knowledge", "Perfume Noite", 9000, 9900],
      ["persona", "Perfume Noite", 8000, 9900],
    ]);
    expect(result.conflicts[0].excerpt).toBe("Batom Aurora: R$ 25,00");
    expect(result.partial).toBe(false);
  });

  test("quem não gerencia as configurações e o módulo desligado recebem vazio", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const args = { agentMemberId: s.agentId, now: Date.now() };
    expect((await as(t, s.seller).query(api.catalogKnowledge.listPriceConflicts, args)).conflicts).toEqual([]);

    const off = convexTest(schema, modules);
    const o = await seed(off, { catalog: false });
    expect((await as(off, o.admin).query(api.catalogKnowledge.listPriceConflicts, { agentMemberId: o.agentId, now: Date.now() })).conflicts).toEqual([]);
    expect(await off.query(internal.catalogKnowledge.internalCitedItems, { organizationId: o.organizationId, texts: [KNOWLEDGE] })).toEqual({ items: [], unchecked: [] });
  });

  test("outra organização é recusada", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const stranger = await t.run((ctx) => ctx.db.insert("users", { email: "x@outra.test" }));
    await expect(as(t, stranger).query(api.catalogKnowledge.listPriceConflicts, { agentMemberId: s.agentId, now: Date.now() })).rejects.toThrow();
  });

  test("a trava recebe só os itens citados; item de gestão e oculto nunca", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const { items, unchecked } = await t.query(internal.catalogKnowledge.internalCitedItems, { organizationId: s.organizationId, texts: [KNOWLEDGE] });
    expect(items.map((i) => i.code).sort()).toEqual(["B1", "P1"]);
    expect(unchecked).toEqual([]);
  });

  const LIMITS = KNOWLEDGE_PRICE_LIMITS;
  /** Palavras distintas de quatro letras, sem número. */
  const word = (i: number) => `z${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}a`;
  const cited = (t: T, organizationId: Id<"organizations">, text: string) =>
    t.query(internal.catalogKnowledge.internalCitedItems, { organizationId, texts: [text] });
  const linesAt = (text: string, starts: { start: number }[]) => starts.map(({ start }) => text.slice(text.lastIndexOf("\n", start) + 1).split("\n")[0]);

  test("200 valores: só os 10 cujas palavras passaram do teto ficam sem conferir", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    // 190 linhas usam as mesmas palavras até encher o teto; as 10 últimas trazem palavras novas.
    const known = Array.from({ length: 190 }, (_, i) => `${word(i % LIMITS.terms)}: R$ ${i + 100},00`);
    const extra = Array.from({ length: 10 }, (_, i) => `${word(LIMITS.terms + i)}: R$ ${i + 900},00`);
    const text = [...known, ...extra].join("\n");
    const { items, unchecked } = await cited(t, s.organizationId, text);
    expect(items).toEqual([]);
    expect(linesAt(text, unchecked)).toEqual(extra);
  });

  test("valor além do teto de valores fica sem conferir, mas o de item já achado é reconhecido", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const text = [`Batom Aurora: R$ 25,00`, ...Array.from({ length: LIMITS.values }, (_, i) => `Aula: R$ ${i + 1},00`), "Batom Aurora hoje: R$ 24,00"].join("\n");
    const { items, unchecked } = await cited(t, s.organizationId, text);
    expect(items.map((i) => i.code)).toEqual(["B1"]);
    expect(linesAt(text, unchecked)).toEqual([`Aula: R$ ${LIMITS.values},00`]);
  });

  test("frete, taxa e pedido mínimo não gastam o teto nem ficam sem conferir; item com 'entrega' no nome ainda é achado", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run((ctx) => ctx.db.insert("catalogItems", {
      organizationId: s.organizationId, scopeKey: "team", ...normalizeProduct({ code: "E1", name: "Kit Entrega Rápida", priceCents: 9000 }), createdAt: 1, updatedAt: 1,
    }));
    const text = [...Array.from({ length: LIMITS.values + 50 }, (_, i) => `Frete ${word(i)}: R$ ${i + 1},00`), "Batom Aurora: R$ 25,00", "Kit Entrega Rápida: R$ 80,00"].join("\n");
    const { items, unchecked } = await cited(t, s.organizationId, text);
    expect(items.map((i) => i.code).sort()).toEqual(["B1", "E1"]);
    expect(unchecked).toEqual([]);
  });

  test("plural no texto acha o item no singular, e o contrário", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    const names = ["Pincel", "Flores", "Luz", "Barril"];
    await t.run(async (ctx) => {
      for (const name of names) {
        await ctx.db.insert("catalogItems", { organizationId: s.organizationId, scopeKey: "team", ...normalizeProduct({ code: name, name, priceCents: 9000 }), createdAt: 1, updatedAt: 1 });
      }
    });
    const { items } = await cited(t, s.organizationId, "Pincéis R$ 35\nFlor R$ 10\nLuzes R$ 20\nBarris R$ 30");
    expect(items.map((i) => i.name).sort()).toEqual([...names].sort());
  });

  test("organização sem item da equipe visível: nada é procurado nem fica sem conferir", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    await t.run(async (ctx) => {
      for (const item of await ctx.db.query("catalogItems").collect()) if (item.scopeKey === "team" && item.visible) await ctx.db.delete(item._id);
    });
    vi.mocked(searchVisibleTerm).mockClear();
    const text = Array.from({ length: LIMITS.values + 5 }, (_, i) => `${word(i)}: R$ ${i + 1},00`).join("\n");
    expect(await cited(t, s.organizationId, text)).toEqual({ items: [], unchecked: [] });
    expect(searchVisibleTerm).not.toHaveBeenCalled();
  });

  test("a conferência falha: o editor recebe os trechos sem conferir, em vez de erro", async () => {
    const t = convexTest(schema, modules);
    const s = await seed(t);
    vi.mocked(searchVisibleTerm).mockRejectedValueOnce(new Error("Batom Aurora: estouro"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = await as(t, s.admin).query(api.catalogKnowledge.listPriceConflicts, { agentMemberId: s.agentId, now: Date.now() });
    expect(result).toMatchObject({ conflicts: [], partial: true });
    // O frete não entra: nunca é preço de item.
    expect(result.unchecked.map((u) => u.excerpt)).toEqual([...KNOWLEDGE.split("\n").filter((line) => !line.startsWith("Frete")), "Perfume Noite custa R$ 80"]);
    expect(warn.mock.calls.flat().join()).toContain("catalogKnowledgeFailed");
    expect(warn.mock.calls.flat().join()).not.toContain("Batom");
    warn.mockRestore();
  });
});
