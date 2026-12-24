import { describe, expect, test } from "vitest";
import {
  fieldsForModel,
  formatFieldValue,
  matchesFieldFilters,
  validateFieldFilters,
  validateFieldValues,
  type CatalogFieldFilter,
  type FieldDef,
} from "./catalogFieldValues";

const def = (key: string, type: FieldDef["type"], extra: Partial<FieldDef> = {}): FieldDef => ({
  key,
  label: key[0].toUpperCase() + key.slice(1),
  type,
  order: 0,
  filterable: true,
  ...extra,
});

const defs: FieldDef[] = [
  def("quartos", "number", { order: 1 }),
  def("area", "number", { unit: "m²", order: 2 }),
  def("condominio", "number", { unit: "R$" }),
  def("pet", "boolean"),
  def("entrega", "date"),
  def("finalidade", "select", { options: ["Venda", "Aluguel"] }),
  def("itens", "multiselect", { options: ["Piscina", "Academia", "Salão"] }),
  def("bairro", "text"),
  def("segredo_interno", "text", { aiVisible: false }),
  def("velho", "text", { archivedAt: 1 }),
  def("nota", "text", { filterable: false }),
];

const ok = (input: Record<string, unknown>, opts = {}) => {
  const result = validateFieldValues(defs, input, opts);
  if (!result.ok) throw new Error(result.errors.map((e) => e.message).join("; "));
  return result.fields;
};
const errorsOf = (input: Record<string, unknown>, opts = {}) => {
  const result = validateFieldValues(defs, input, opts);
  return result.ok ? [] : result.errors.map((e) => e.message);
};

describe("validateFieldValues", () => {
  test("número: número, texto BR e com a unidade", () => {
    expect(ok({ quartos: 3 }).quartos).toBe(3);
    expect(ok({ quartos: "3,5" }).quartos).toBe(3.5);
    expect(ok({ condominio: "1.250,50" }).condominio).toBe(1250.5);
    expect(ok({ condominio: "R$ 1.250,50" }).condominio).toBe(1250.5);
    expect(ok({ area: "85 m²" }).area).toBe(85);
    for (const bad of ["três", "3 quartos", "1.2.3", NaN, Infinity, 1e13, true, ["1"]]) {
      expect(errorsOf({ quartos: bad })).toEqual(["Quartos: informe um número"]);
    }
  });

  test("sim/não", () => {
    for (const yes of [true, "sim", "S", "1", 1, "true"]) expect(ok({ pet: yes }).pet).toBe(true);
    for (const no of [false, "não", "n", "0", 0, "false"]) expect(ok({ pet: no }).pet).toBe(false);
    expect(errorsOf({ pet: "talvez" })).toEqual(["Pet: informe sim ou não"]);
  });

  test("data: ISO e BR, com calendário conferido", () => {
    expect(ok({ entrega: "2027-03-05" }).entrega).toBe("2027-03-05");
    expect(ok({ entrega: "5/3/2027" }).entrega).toBe("2027-03-05");
    for (const bad of ["2027-02-31", "31/02/2027", "05/03/27", "2027-03-05T10:00", "amanhã", 20270305]) {
      expect(errorsOf({ entrega: bad })).toHaveLength(1);
    }
  });

  test("lista: forma canônica sem caixa e acento", () => {
    expect(ok({ finalidade: " aluguel " }).finalidade).toBe("Aluguel");
    expect(errorsOf({ finalidade: "Temporada" })).toEqual([
      "Finalidade: 'Temporada' não é uma opção (use Venda ou Aluguel)",
    ]);
    expect(ok({ itens: "salao; PISCINA, piscina" }).itens).toEqual(["Salão", "Piscina"]);
    expect(ok({ itens: ["academia"] }).itens).toEqual(["Academia"]);
    expect(errorsOf({ itens: ["Piscina", "Sauna"] })[0]).toContain("'Sauna' não é uma opção");
  });

  test("opção retirada só vale para quem já a tinha", () => {
    const existing = { finalidade: "Temporada", itens: ["Sauna", "Piscina"] };
    expect(ok({ finalidade: "temporada", itens: ["sauna"] }, { existing })).toMatchObject({
      finalidade: "Temporada",
      itens: ["Sauna"],
    });
    expect(errorsOf({ finalidade: "Temporada" }, { existing: { finalidade: "Venda" } })).toHaveLength(1);
  });

  test("texto: corta espaços e limita", () => {
    expect(ok({ bairro: "  Centro " }).bairro).toBe("Centro");
    expect(errorsOf({ bairro: "x".repeat(501) })[0]).toContain("500");
    expect(errorsOf({ bairro: 3 })).toHaveLength(1);
  });

  test("vazio remove; o resto é mesclado e valores antigos ficam", () => {
    const existing = { quartos: 2, bairro: "Centro", velho: "x", orfao: "y" };
    expect(ok({ quartos: "", area: 50 }, { existing })).toEqual({ bairro: "Centro", velho: "x", orfao: "y", area: 50 });
    for (const empty of [null, "  ", []]) expect(ok({ bairro: empty }, { existing }).bairro).toBeUndefined();
  });

  test("campo desconhecido ou arquivado é erro", () => {
    expect(errorsOf({ inexistente: 1 })).toEqual(["Campo desconhecido: 'inexistente'"]);
    expect(errorsOf({ constructor: "x" })).toHaveLength(1);
    expect(errorsOf({ velho: "x" })).toEqual(["Velho: este campo foi arquivado"]);
  });

  test("obrigatório só quando pedido", () => {
    const required = [def("quartos", "number", { required: true }), def("pet", "boolean", { required: true })];
    expect(validateFieldValues(required, {}).ok).toBe(true);
    const result = validateFieldValues(required, { pet: false }, { enforceRequired: true });
    expect(result).toEqual({ ok: false, errors: [{ key: "quartos", message: "Quartos: preenchimento obrigatório" }] });
  });

  test("sem cobrar: apagar obrigatório preenchido é erro; o que já faltava, o não tocado e o arquivado passam", () => {
    const required = [
      def("quartos", "number", { required: true }),
      def("itens", "multiselect", { required: true, options: ["A"] }),
      def("bairro", "text"),
      def("velho", "text", { required: true, archivedAt: 1 }),
    ];
    const existing = { quartos: 2, bairro: "Centro", velho: "x" };
    for (const empty of [null, "", "  ", []]) {
      expect(validateFieldValues(required, { quartos: empty }, { existing })).toEqual({
        ok: false,
        errors: [{ key: "quartos", message: `${required[0].label}: preenchimento obrigatório` }],
      });
    }
    // `itens` já faltava: apagar de novo não é apagar nada.
    expect(validateFieldValues(required, { itens: [], bairro: null }, { existing })).toEqual({ ok: true, fields: { quartos: 2, velho: "x" } });
    expect(validateFieldValues(required, { itens: ["A"] }, { existing: {} }).ok).toBe(true);
  });
});

describe("exibição", () => {
  test("formatFieldValue", () => {
    expect(formatFieldValue({ type: "number", unit: "m²" }, 85)).toBe("85 m²");
    expect(formatFieldValue({ type: "number", unit: "R$" }, 1250.5)).toBe("R$ 1.250,50");
    expect(formatFieldValue({ type: "number" }, -1234567.25)).toBe("-1.234.567,25");
    expect(formatFieldValue({ type: "boolean" }, false)).toBe("Não");
    expect(formatFieldValue({ type: "date" }, "2027-03-05")).toBe("05/03/2027");
    expect(formatFieldValue({ type: "multiselect" }, ["A", "B"])).toBe("A, B");
  });

  test("o texto exibido volta ao mesmo valor", () => {
    const fields = { quartos: 1250, area: 1.125, condominio: 1250.5, pet: true, entrega: "2027-03-05", itens: ["Piscina", "Salão"] };
    const text = Object.fromEntries(
      Object.entries(fields).map(([k, value]) => [k, formatFieldValue(defs.find((d) => d.key === k)!, value)]),
    );
    expect(ok(text)).toEqual(fields);
  });

  test("fieldsForModel esconde o que a IA não usa e o arquivado", () => {
    const fields = { area: 85, quartos: 3, segredo_interno: "x", velho: "y", orfao: "z" };
    const out = fieldsForModel(defs, fields);
    expect(out).toEqual({ Quartos: "3", Area: "85 m²" });
    expect(Object.keys(out)).toEqual(["Quartos", "Area"]);
    expect(fieldsForModel(defs, undefined)).toEqual({});
  });
});

describe("filtros", () => {
  const fields = {
    quartos: 3,
    pet: false,
    entrega: "2027-03-05",
    finalidade: "Venda",
    itens: ["Piscina", "Salão"],
    bairro: "São João",
    segredo_interno: "x",
  };
  const match = (...filters: CatalogFieldFilter[]) => matchesFieldFilters(defs, fields, filters);

  test("operadores e bordas", () => {
    expect(match({ key: "quartos", op: "gte", value: 3 })).toBe(true);
    expect(match({ key: "quartos", op: "lte", value: "2" })).toBe(false);
    expect(match({ key: "quartos", op: "between", value: [3, 3] })).toBe(true);
    expect(match({ key: "quartos", op: "in", value: [1, 3] })).toBe(true);
    expect(match({ key: "entrega", op: "lte", value: "05/03/2027" })).toBe(true);
    expect(match({ key: "entrega", op: "gte", value: "2027-03-06" })).toBe(false);
    expect(match({ key: "pet", op: "is_false" })).toBe(true);
    expect(match({ key: "pet", op: "is_true" })).toBe(false);
    expect(match({ key: "finalidade", op: "eq", value: "venda" })).toBe(true);
    expect(match({ key: "bairro", op: "eq", value: "sao joao" })).toBe(true);
    expect(match({ key: "itens", op: "eq", value: "salao" })).toBe(true);
    expect(match({ key: "itens", op: "in", value: ["Academia", "Piscina"] })).toBe(true);
    expect(match({ key: "itens", op: "in", value: ["Academia"] })).toBe(false);
    expect(match({ key: "quartos", op: "gte", value: 1 }, { key: "pet", op: "is_true" })).toBe(false);
  });

  test("valor ausente não casa com nada", () => {
    expect(match({ key: "area", op: "lte", value: 1000 })).toBe(false);
    expect(matchesFieldFilters(defs, {}, [{ key: "pet", op: "is_false" }])).toBe(false);
    expect(matchesFieldFilters(defs, undefined, [])).toBe(true);
  });

  test("filtro inválido é erro e não casa", () => {
    const bad: CatalogFieldFilter[] = [
      { key: "nada", op: "eq", value: 1 },
      { key: "velho", op: "eq", value: "x" },
      { key: "nota", op: "eq", value: "x" },
      { key: "bairro", op: "gte", value: "a" },
      { key: "quartos", op: "gte" },
      { key: "quartos", op: "in", value: 3 },
      { key: "quartos", op: "between", value: [5, 1] },
      { key: "quartos", op: "between", value: [1] },
      { key: "finalidade", op: "eq", value: "Temporada" },
    ];
    for (const filter of bad) {
      expect(validateFieldFilters(defs, [filter]).ok, JSON.stringify(filter)).toBe(false);
      expect(match(filter)).toBe(false);
    }
  });

  test("aiOnly recusa campo que a IA não vê", () => {
    const filter: CatalogFieldFilter = { key: "segredo_interno", op: "eq", value: "x" };
    expect(match(filter)).toBe(true);
    expect(matchesFieldFilters(defs, fields, [filter], { aiOnly: true })).toBe(false);
    expect(validateFieldFilters(defs, [filter], { aiOnly: true }).ok).toBe(false);
  });
});
