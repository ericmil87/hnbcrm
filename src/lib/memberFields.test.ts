// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { memberFields } from "@/test/teamFixture";
import { MAX_SHEET_FIELDS, readFieldChoice, shownFields, writeFieldChoice } from "./memberFields";

const keys = (fields: { key: string }[]) => fields.map((f) => f.key);

describe("shownFields", () => {
  const data = memberFields({
    a: { empty: 9, "opt:X": 1 },
    b: { empty: 10 },
    c: { "opt:X": 10 },
    d: { empty: 2, other: 8 },
    e: { empty: 5, "opt:X": 5 },
    f: { empty: 1, "opt:X": 9 },
  });

  it("sem escolha: os mais preenchidos, na ordem do cadastro, e nenhum que ninguém preencheu", () => {
    expect(keys(shownFields(data, null))).toEqual(["c", "d", "e", "f"]);
    expect(keys(shownFields(memberFields({ a: { empty: 3 } }), null))).toEqual([]);
  });

  it("com escolha: só ela, mesmo vazia, sem campo apagado e até o máximo", () => {
    expect(keys(shownFields(data, ["b", "a", "apagado"]))).toEqual(["a", "b"]);
    expect(shownFields(data, keys(data.fields))).toHaveLength(MAX_SHEET_FIELDS);
    expect(keys(shownFields(data, ["apagado"]))).toEqual(["c", "d", "e", "f"]);
  });
});

describe("escolha guardada", () => {
  afterEach(() => localStorage.clear());

  it("vale por conta; vazia ou estragada volta ao automático", () => {
    writeFieldChoice("org1", ["a", "b"]);
    expect(readFieldChoice("org1")).toEqual(["a", "b"]);
    expect(readFieldChoice("org2")).toBeNull();
    writeFieldChoice("org1", []);
    expect(readFieldChoice("org1")).toBeNull();
    for (const bad of ["{", "[1]", '"a"']) {
      localStorage.setItem("hnbcrm.memberSheetFields.org1", bad);
      expect(readFieldChoice("org1")).toBeNull();
    }
  });
});
