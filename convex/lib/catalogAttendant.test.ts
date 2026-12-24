/**
 * Ferramenta `consultarCatalogo` montada por organização: esquema dos filtros, leitura dos argumentos do modelo (nunca
 * lança) e nome do item nas descrições. Puro.
 */
import { describe, expect, test } from "vitest";
import { SECRET_FIELD_PATTERN } from "./agentSecurity";
import { ATTENDANT_TOOLS, INJECTED_PARAM_NAMES } from "./agentTools";
import { attendantSelection, catalogToolSpec, MAX_EXCLUDED, MAX_FILTER_FIELDS, parseSearchArgs } from "./catalogAttendant";
import { matchesFieldFilters, type FieldDef } from "./catalogFieldValues";

const FIELDS: FieldDef[] = [
  { key: "finalidade", label: "Finalidade", type: "select", options: ["Venda", "Aluguel"], filterable: true, order: 1 },
  { key: "quartos", label: "Quartos", type: "number", filterable: true, order: 2 },
  { key: "condominio", label: "Condomínio", type: "number", unit: "R$", filterable: true, order: 3 },
  { key: "pet", label: "Aceita pet", type: "boolean", filterable: true, order: 4 },
  { key: "lazer", label: "Lazer", type: "multiselect", options: ["Piscina", "Quadra"], filterable: true, order: 5 },
  { key: "entrega", label: "Entrega", type: "date", filterable: true, order: 6 },
  { key: "bairro", label: "Bairro", type: "text", filterable: true, order: 7 },
  { key: "preparo", label: "Preparo", type: "text", order: 8 },
];
const base = (name: string) => ATTENDANT_TOOLS.find((t) => t.name === name)!;
const labels = { singular: "Imóvel", plural: "Imóveis" };
type Schema = { properties: Record<string, { type: string; enum?: string[]; properties: Record<string, unknown> }>; required: string[] };
const search = (fields: FieldDef[]) => catalogToolSpec(base("consultarCatalogo"), { labels, fields });
const campos = (fields: FieldDef[]) => (search(fields).parameters as Schema).properties.campos;

describe("definição por organização", () => {
  test("um filtro por campo filtrável, com o tipo dele", () => {
    expect(campos(FIELDS).properties).toMatchObject({
      finalidade: { type: "string", enum: ["Venda", "Aluguel"] },
      quartos: { type: "object", properties: { min: { type: "number" }, max: { type: "number" } } },
      condominio: { type: "object", description: expect.stringContaining("condomínio (R$)") },
      pet: { type: "boolean" },
      lazer: { type: "array", items: { type: "string", enum: ["Piscina", "Quadra"] } },
      entrega: { type: "object", properties: { de: { type: "string" }, ate: { type: "string" } } },
      bairro: { type: "string" },
    });
    expect(Object.keys(campos(FIELDS).properties)).not.toContain("preparo");
  });

  test("oculto da IA, arquivado e acima do teto não entram; sem nenhum, não há `campos`", () => {
    expect(campos([{ ...FIELDS[1], aiVisible: false }, { ...FIELDS[2], archivedAt: 1 }])).toBeUndefined();
    const many = Array.from({ length: MAX_FILTER_FIELDS + 5 }, (_, i) => ({ ...FIELDS[1], key: `n${i}`, label: `N${i}` }));
    expect(Object.keys(campos(many).properties)).toHaveLength(MAX_FILTER_FIELDS);
    const options = Array.from({ length: 80 }, (_, i) => `Bairro ${i}`);
    const long = campos([{ ...FIELDS[0], options }]).properties.finalidade as { enum?: string[]; description: string };
    expect(long.enum).toBeUndefined();
    expect(long.description.length).toBeLessThan(600);
  });

  test("as três falam pelo nome do item, e nenhuma expõe id de escopo nem campo-segredo", () => {
    for (const name of ["consultarCatalogo", "recomendarProdutos", "montarPedido"]) {
      const spec = catalogToolSpec(base(name), { labels, fields: FIELDS });
      expect(spec.description).toContain("imóveis");
      expect(spec.description).not.toMatch(/produto/i);
      expect(spec).toMatchObject({ name, permission: base(name).permission, effect: "read", audience: "attendant", resultFields: base(name).resultFields });
      const props = Object.keys((spec.parameters as Schema).properties);
      for (const injected of INJECTED_PARAM_NAMES) expect(props).not.toContain(injected);
      for (const field of spec.resultFields) expect(SECRET_FIELD_PATTERN.test(field)).toBe(false);
    }
    expect(catalogToolSpec(base("moveThisLead"), { labels, fields: FIELDS })).toBe(base("moveThisLead"));
  });
});

describe("argumentos do modelo", () => {
  const parse = (args: unknown) => parseSearchArgs(typeof args === "string" ? args : JSON.stringify(args), FIELDS);

  test("sem critério é pedido válido: o cliente quer ver o que há", () => {
    for (const raw of [{}, { busca: "", campos: {} }, ""]) expect(parse(raw)).toEqual({ ok: true, args: { query: "" } });
  });

  test("excluir: lista ou texto só, sem vazio nem o que não é texto, com teto", () => {
    expect(parse({ excluir: ["Casa Azul", " ", 3, null, "p2"] })).toEqual({ ok: true, args: { query: "", exclude: ["Casa Azul", "p2"] } });
    expect(parse({ busca: "casa", excluir: "Casa Azul" })).toEqual({ ok: true, args: { query: "casa", exclude: ["Casa Azul"] } });
    expect(parse({ busca: "casa", excluir: [] })).toEqual({ ok: true, args: { query: "casa" } });
    const many = parse({ excluir: Array.from({ length: 80 }, (_, i) => `Casa ${i}`) });
    expect(many.ok && many.args.exclude).toHaveLength(MAX_EXCLUDED);
    expect((search(FIELDS).parameters as Schema).properties.excluir).toMatchObject({ type: "array", items: { type: "string" } });
  });

  test("cada tipo vira o filtro certo", () => {
    expect(
      parse({
        busca: " casa ", categoria: "Casas", disponibilidade: "Disponivel", preco_min: 100000, preco_max: "R$ 400.000,00",
        campos: { finalidade: "Venda", quartos: { min: 3 }, condominio: { min: 0, max: 800 }, pet: true, lazer: ["Piscina", "Quadra"], entrega: { ate: "2026-12-31" }, bairro: "Centro" },
      }),
    ).toEqual({
      ok: true,
      args: {
        query: "casa",
        filters: {
          category: "Casas", availability: "available", minPriceCents: 10000000, maxPriceCents: 40000000,
          fieldFilters: [
            { key: "finalidade", op: "eq", value: "Venda" },
            { key: "quartos", op: "gte", value: 3 },
            { key: "condominio", op: "between", value: [0, 800] },
            { key: "pet", op: "is_true" },
            { key: "lazer", op: "eq", value: "Piscina" },
            { key: "lazer", op: "eq", value: "Quadra" },
            { key: "entrega", op: "lte", value: "2026-12-31" },
            { key: "bairro", op: "eq", value: "Centro" },
          ],
        },
      },
    });
  });

  test("filtro vazio é ignorado", () => {
    expect(parse({ busca: "casa", categoria: "", preco_max: null, campos: { quartos: {}, bairro: " ", lazer: [] } })).toEqual({ ok: true, args: { query: "casa" } });
  });

  test.each([
    ["JSON quebrado", "{busca", /objeto JSON/],
    ["lista no lugar do objeto", [], /objeto JSON/],
    ["argumento com nome inventado", { query: "casa" }, /informe o que procurar/],
    ["busca de outro tipo", { busca: { a: 1 } }, /busca/],
    ["preço que não é número", { preco_max: "barato" }, /preco_max/],
    ["preço negativo", { preco_min: -5 }, /preco_min/],
    ["situação inexistente", { disponibilidade: "vendido" }, /disponível, reservado/],
    ["campos em lista", { campos: [1] }, /campos/],
    ["campo inexistente", { campos: { piscina: true } }, /campo desconhecido: 'piscina'/],
    ["chave herdada do objeto", '{"campos":{"constructor":"x","__proto__":"y"}}', /campo desconhecido/],
    ["faixa com objeto dentro", { campos: { quartos: { min: {} } } }, /Quartos: filtro em formato inválido/],
    ["objeto num campo de lista", { campos: { finalidade: { x: 1 } } }, /Finalidade: filtro em formato inválido/],
  ])("%s volta explicado, sem lançar", (_name, args, message) => {
    const parsed = parse(args);
    expect(parsed.ok).toBe(false);
    expect(!parsed.ok && parsed.problems.join("; ")).toMatch(message);
  });
});

describe("opção de lista com valor em dinheiro", () => {
  const RENDA: FieldDef = { key: "renda", label: "Renda (até R$ 9.000)", type: "select", options: ["Até R$ 3.000", "Até R$ 5.000", "Acima de 5 mil", "Livre"], filterable: true, order: 1 };
  const TAGS: FieldDef = { ...RENDA, key: "faixas", type: "multiselect" };

  test("a ferramenta não mostra o valor, e a opção escolhida volta a ser a do cadastro", () => {
    const schema = campos([RENDA, TAGS]).properties as unknown as Record<string, { enum: string[]; description: string; items: { enum: string[] } }>;
    const names = ["Até [valor] (opção 1)", "Até [valor] (opção 2)", "Acima de [valor]", "Livre"];
    expect(schema.renda.enum).toEqual(names);
    expect(schema.faixas.items.enum).toEqual(names);
    expect(schema.renda.description).toContain("quantia que você não vê");
    expect(JSON.stringify(schema)).not.toMatch(/R\$|\d\.000|5 mil/);
    for (const [i, name] of names.entries()) {
      const parsed = parseSearchArgs(JSON.stringify({ campos: { renda: name, faixas: [name] } }), [RENDA, TAGS]);
      expect(parsed).toMatchObject({ ok: true, args: { filters: { fieldFilters: [{ key: "renda", op: "eq", value: RENDA.options![i] }, { key: "faixas", op: "eq", value: RENDA.options![i] }] } } });
      // O filtro que sai daqui é aceito e casa com o item gravado.
      const filters = parsed.ok ? parsed.args.filters!.fieldFilters! : [];
      expect(matchesFieldFilters([RENDA, TAGS], { renda: RENDA.options![i], faixas: [RENDA.options![i]] }, filters, { aiOnly: true })).toBe(true);
      expect(matchesFieldFilters([RENDA, TAGS], { renda: RENDA.options![(i + 1) % 4], faixas: ["x"] }, filters, { aiOnly: true })).toBe(false);
    }
  });

  test("a recusa do servidor também não traz o valor", async () => {
    const defs = [RENDA];
    const db = { query: () => ({ withIndex: () => ({ take: async () => defs, collect: async () => defs }) }) };
    const result = await attendantSelection({ db } as never, "org" as never, { fieldFilters: [{ key: "renda", op: "eq", value: "Alta" }] }, 0);
    expect(result.problem).toContain("Até [valor] (opção 1)");
    expect(result.problem).not.toMatch(/R\$|\d\.000/);
  });
});

describe("categoria e idioma na definição da ferramenta", () => {
  const props = (categories?: { values: string[]; partial: boolean }) => {
    const spec = catalogToolSpec(base("consultarCatalogo"), { labels, fields: FIELDS, ...(categories ? { categories } : {}) });
    return { spec, category: (spec.parameters as unknown as { properties: Record<string, { description: string } | undefined> }).properties.categoria?.description };
  };
  test("manda buscar em português e não confundir tipo com categoria", () => {
    expect(props().spec.description).toContain("em português, com os termos do cadastro");
    expect(props().category).toContain("Tipo ou característica vai em campos");
  });
  test("com as categorias em uso: só as que existem, sem dinheiro e com teto; nenhuma em uso, sem o filtro", () => {
    expect(props({ values: ["Canecas", "Kits até R$ 100"], partial: false }).category).toContain("Existem: Canecas, Kits até [valor].");
    expect(props({ values: ["Canecas"], partial: true }).category).toContain("Algumas das que existem: Canecas");
    const many = props({ values: Array.from({ length: 200 }, (_, i) => `Categoria com nome comprido ${i}`), partial: false }).category!;
    expect(many).toContain("Algumas das que existem");
    expect(many.length).toBeLessThan(600);
    expect(props({ values: [], partial: false }).category).toBeUndefined();
  });
  test("o pedido pede a variação pelo tamanho ou pergunta", () => {
    expect(catalogToolSpec(base("montarPedido"), { labels, fields: [] }).description).toContain('"pequeno" ou "grande"');
  });
});
