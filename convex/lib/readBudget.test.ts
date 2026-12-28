import { convexToJson, type Value } from "convex/values";
import { afterEach, describe, expect, test } from "vitest";
import {
  READ_TARGET_BYTES,
  chargeDocs,
  estimateBytes,
  fixedShare,
  getWithinBudget,
  mib,
  newReadBudget,
  readBudget,
  remainingBytes,
  sharedBytes,
  subBudget,
  takeWithinBudget,
  watchReadBudgets,
  type ReadBudget,
} from "./readBudget";

afterEach(() => watchReadBudgets(null));

async function* stream<T>(rows: readonly T[], seen: { n: number } = { n: 0 }) {
  for (const row of rows) {
    seen.n++;
    yield row;
  }
}
const doc = (kib: number, i = 0) => ({ _id: `id${i}`, _creationTime: 1, notas: "x".repeat(kib * 1024) });

describe("estimateBytes", () => {
  test("texto pesa os bytes em UTF-8; número 9; campo ausente não conta", () => {
    expect(estimateBytes("abc")).toBe(5);
    expect(estimateBytes("ação")).toBe(8);
    expect(estimateBytes("日本")).toBe(8);
    expect(estimateBytes(7)).toBe(9);
    expect(estimateBytes(true)).toBe(1);
    expect(estimateBytes(null)).toBe(1);
    expect(estimateBytes({ a: 1, b: undefined })).toBe(2 + 2 + 9);
    expect(estimateBytes([1, "a"])).toBe(2 + 9 + 3);
    expect(estimateBytes(new ArrayBuffer(10))).toBe(12);
  });

  test("lead gordo: perto do JSON do documento, nunca muito abaixo dele", () => {
    const lead: Value = {
      _id: "k17abc", _creationTime: 1_780_000_000_000.5, organizationId: "o1", title: "Maria da Conceição", value: 250000, currency: "BRL",
      tags: ["quente", "indicação"], customFields: { tipo: "Casa", obs: "ç".repeat(3000), extras: ["Piscina", "Churrasqueira"] },
      notes: "n".repeat(4000), handoffState: { status: "pending", at: 1 }, isHot: true,
    };
    const json = new TextEncoder().encode(JSON.stringify(convexToJson(lead))).length;
    const estimated = estimateBytes(lead);
    expect(estimated).toBeGreaterThan(json * 0.95);
    expect(estimated).toBeLessThan(json * 1.2);
  });
});

describe("takeWithinBudget", () => {
  test("teto de quantidade: como take(cap + 1), só corta quando existe um a mais", async () => {
    const rows = [doc(1, 1), doc(1, 2), doc(1, 3)];
    expect(await takeWithinBudget(newReadBudget(), stream(rows), 3)).toEqual({ rows, truncated: false });
    const seen = { n: 0 };
    expect(await takeWithinBudget(newReadBudget(), stream(rows, seen), 2)).toEqual({ rows: rows.slice(0, 2), truncated: true });
    expect(seen.n).toBe(3);
    expect(await takeWithinBudget(newReadBudget(), stream(rows), 0)).toEqual({ rows: [], truncated: true });
    expect(await takeWithinBudget(newReadBudget(), stream([]), 0)).toEqual({ rows: [], truncated: false });
  });

  test("teto de bytes: para no documento que estoura, que entra na soma e fica fora", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => doc(8, i));
    const budget = newReadBudget(mib(0.1));
    const seen = { n: 0 };
    const read = await takeWithinBudget(budget, stream(rows, seen), 1000);
    // 0,1 MiB = 102.400 bytes; cada documento, pouco mais de 8 KiB: cabem 12 e o 13º estoura.
    expect([read.rows.length, read.truncated, seen.n, budget.docs]).toEqual([12, true, 13, 13]);
    expect(budget.used).toBeGreaterThan(budget.limit);
    expect(budget.used).toBeLessThan(budget.limit + 9 * 1024);
    expect(remainingBytes(budget)).toBe(0);
    // Orçamento já gasto: a leitura seguinte lê um documento, para saber que há o que cortar, e para.
    const next = await takeWithinBudget(budget, stream(rows), 1000);
    expect([next.rows.length, next.truncated, budget.docs]).toEqual([0, true, 14]);
  });

  test("parte do orçamento: para na parte e soma no de cima; a de cima esgotada para todas", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => doc(8, i));
    const budget = newReadBudget(mib(0.25));
    const first = await takeWithinBudget(subBudget(budget, mib(0.1)), stream(rows), 1000);
    expect([first.rows.length, first.truncated]).toEqual([12, true]);
    expect(budget.docs).toBe(13);
    // Sobra ~0,15 MiB em cima: a segunda parte pede 1 MiB e para no que sobrou.
    const second = await takeWithinBudget(subBudget(budget, mib(1)), stream(rows), 1000);
    expect(second.truncated).toBe(true);
    // Cabem 31 documentos em 0,25 MiB; um deles foi o que estourou a primeira parte (lido e descartado).
    expect([second.rows.length, budget.docs]).toEqual([18, 32]);
    expect(budget.ranges).toBe(2);
  });
});

describe("getWithinBudget", () => {
  const db = (found: Map<string, unknown>, calls: string[] = []) => ({
    get: async (id: string) => {
      calls.push(id);
      return found.get(id) ?? null;
    },
  });

  test("lê por id sem repetir, pula o que não existe e conta as leituras", async () => {
    const found = new Map([["a", doc(1, 1)], ["b", doc(1, 2)]]);
    const calls: string[] = [];
    const budget = newReadBudget();
    const read = await getWithinBudget(budget, db(found, calls), ["a", null, "b", "a", "sumiu", undefined]);
    expect([[...read.docs.keys()], read.done, read.truncated]).toEqual([["a", "b"], 3, false]);
    expect(calls).toEqual(["a", "b", "sumiu"]);
    expect([budget.docs, budget.ranges]).toEqual([2, 3]);
  });

  test("para entre blocos quando os bytes acabam e diz até onde chegou", async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `id${i}`);
    const found = new Map(ids.map((id, i) => [id, doc(8, i)]));
    const budget = newReadBudget(mib(0.5));
    const read = await getWithinBudget(budget, db(found), ids);
    // 25 por bloco, ~205 KiB cada: o terceiro bloco passa de 0,5 MiB e o quarto não é lido.
    expect([read.done, read.docs.size, read.truncated]).toEqual([75, 75, true]);
    expect(budget.used).toBeLessThan(mib(0.5) + 26 * 8.1 * 1024);
  });
});

test("o alvo é metade do limite do Convex e o observador de teste vê cada execução", () => {
  expect(READ_TARGET_BYTES).toBe(8 * 1024 * 1024);
  const seen: ReadBudget[] = [];
  watchReadBudgets((b) => seen.push(b));
  const budget = newReadBudget();
  subBudget(budget, 10);
  chargeDocs(budget, [doc(1)]);
  expect(seen).toEqual([budget]);
  expect(seen[0].used).toBeGreaterThan(1024);
});

describe("verba de transação (mutations e ops): readBudget, add e spent", () => {
  test("para no teto de documentos ou de bytes; a leitura que não achou nada conta, com 0 byte", () => {
    const byDocs = readBudget({ docs: 3, bytes: mib(1) });
    expect(byDocs.spent).toBe(false);
    [doc(1, 1), null, undefined].forEach(byDocs.add);
    expect([byDocs.docs, byDocs.spent]).toEqual([3, true]);
    expect(byDocs.used).toBe(estimateBytes(doc(1, 1)));

    const byBytes = readBudget({ docs: 1000, bytes: 16 * 1024 });
    byBytes.add(doc(8));
    expect(byBytes.spent).toBe(false);
    byBytes.add(doc(8));
    expect([byBytes.docs, byBytes.spent]).toEqual([2, true]);
  });

  test("é o mesmo orçamento das consultas: a mesma estimativa, as partes somam em cima e o observador não o vê", async () => {
    const seen: ReadBudget[] = [];
    watchReadBudgets((b) => seen.push(b));
    const budget = readBudget({ docs: 100, bytes: mib(0.1) });
    expect(seen).toEqual([]);
    const read = await takeWithinBudget(subBudget(budget, mib(1)), stream(Array.from({ length: 50 }, (_, i) => doc(8, i))), 1000);
    expect([read.rows.length, read.truncated, budget.docs, budget.spent]).toEqual([12, true, 13, true]);
    // A parte de um orçamento gasto também está gasta.
    expect(subBudget(budget, mib(1)).spent).toBe(true);
    expect(newReadBudget().spent).toBe(false);
  });
});

test("sharedBytes: o teto de quantidade no tamanho suposto lê tudo; documento maior corta antes", async () => {
  const supposed = (i: number) => ({ _id: `id${i}`, _creationTime: 1, notas: "x".repeat(2 * 1024 - 50) });
  expect(estimateBytes(supposed(0))).toBeLessThanOrEqual(2 * 1024);
  const rows = Array.from({ length: 300 }, (_, i) => supposed(i));
  const normal = await takeWithinBudget(subBudget(newReadBudget(), sharedBytes(250, 2)), stream(rows), 250);
  expect([normal.rows.length, normal.truncated]).toEqual([250, true]);
  const exact = await takeWithinBudget(subBudget(newReadBudget(), sharedBytes(250, 2)), stream(rows.slice(0, 250)), 250);
  expect([exact.rows.length, exact.truncated]).toEqual([250, false]);
  const fat = await takeWithinBudget(subBudget(newReadBudget(), sharedBytes(250, 2)), stream(Array.from({ length: 300 }, (_, i) => doc(8, i))), 250);
  expect(fat.truncated).toBe(true);
  expect(fat.rows.length).toBeGreaterThan(55);
  expect(fat.rows.length).toBeLessThan(70);
});

test("fixedShare: para só pela parte dela, mesmo com o de cima estourado, e continua somando nele", async () => {
  const rows = Array.from({ length: 100 }, (_, i) => doc(8, i));
  const budget = newReadBudget(mib(0.1));
  await takeWithinBudget(budget, stream(rows), 1000);
  expect(remainingBytes(budget)).toBe(0);
  const before = budget.docs;
  const fixed = fixedShare(budget, mib(0.1));
  expect([fixed.spent, remainingBytes(fixed)]).toEqual([false, mib(0.1)]);
  const read = await takeWithinBudget(fixed, stream(rows), 1000);
  expect([read.rows.length, read.truncated, budget.docs - before]).toEqual([12, true, 13]);
  // A parte comum (`subBudget`) do mesmo orçamento não lê nada além do documento que prova o corte.
  expect((await takeWithinBudget(subBudget(budget, mib(0.1)), stream(rows), 1000)).rows).toEqual([]);
});
