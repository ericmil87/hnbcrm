// Quem entra como opção na consulta do atendente: livre na frente, sem o excluído e sem o que já se viu ocupado.
import { describe, expect, test } from "vitest";
import { availableFirst, isExcluded, withoutDiscussed } from "./catalogAlternatives";
import type { CatalogAvailability } from "./catalogTypes";

const item = (name: string, availability: CatalogAvailability = "available") => ({ code: name.toUpperCase().slice(-4), name, availability });
const hit = (name: string, availability: CatalogAvailability = "available", score = 500, matched = 1) => ({ item: item(name, availability), score, matched });
const names = (hits: { item: { name: string } }[]) => hits.map((h) => h.item.name);

test("excluir casa pelo nome sem acento, pelo código e pelo nome com detalhe; pedaço do nome não basta", () => {
  const cedro = { ...item("Apartamento Cedro"), code: "AP-2" };
  for (const said of ["apartamento cedro", "ap-2", "Apartamento Cedro (3 quartos)"]) expect(isExcluded(cedro, [said])).toBe(true);
  for (const said of ["Apartamento", "Cedro", "Apartamento Cedro Novo", ""]) expect(isExcluded(cedro, [said])).toBe(false);
});

describe("livres na frente", () => {
  test("poucas livres: as outras vão depois; o bastante: ficam de fora", () => {
    expect(names(availableFirst([hit("A", "reserved"), hit("B"), hit("C", "unavailable"), hit("D")]))).toEqual(["B", "D", "A", "C"]);
    expect(names(availableFirst([hit("A", "reserved"), hit("B"), hit("C"), hit("D", "on_request")]))).toEqual(["B", "C", "D"]);
  });
  test("o que a busca pediu pelo nome fica onde está, mesmo ocupado", () => {
    expect(names(availableFirst([hit("A", "reserved", 900), hit("B"), hit("C"), hit("D")]))).toEqual(["A", "B", "C", "D"]);
    expect(names(availableFirst([hit("A", "reserved", 700, 2), hit("B"), hit("C"), hit("D")]))).toEqual(["A", "B", "C", "D"]);
  });
});

describe("o ocupado de que já se falou", () => {
  const CEDRO = item("Apartamento Cedro", "reserved");
  const list = [item("Apartamento Ipê"), CEDRO];
  const talk = { earlier: "O Apartamento Cedro está reservado.", now: "tem outro parecido?", query: "apartamento" };
  const seen = (over: Partial<typeof talk>, products = list) => withoutDiscussed(products, { ...talk, ...over }).map((p) => p.name);

  test("sai das alternativas", () => expect(seen({})).toEqual(["Apartamento Ipê"]));
  test.each([
    ["o cliente fala dele agora", { now: "e o condomínio do cedro?" }],
    ["a busca é por ele", { query: "cedro" }],
    ["ainda não se falou dele", { earlier: "Olá!" }],
  ])("fica se %s", (_label, over) => expect(seen(over)).toContain("Apartamento Cedro"));
  test("fica se não sobra opção livre", () => expect(seen({}, [CEDRO])).toEqual(["Apartamento Cedro"]));
  test("livre de que já se falou não sai", () => expect(seen({ earlier: "O Apartamento Ipê é ótimo" })).toContain("Apartamento Ipê"));
});
