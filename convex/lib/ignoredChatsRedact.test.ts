import { describe, expect, test } from "vitest";
import { buildNeedles, redactAuditRowPatch, redactString, REDACTED_TEXT } from "./ignoredChatsRedact";

describe("buildNeedles", () => {
  test("nome cru e dobrado, telefone nas duas grafias do 9º dígito, e-mail; da mais longa para a mais curta", () => {
    const needles = buildNeedles({ names: ["José Araújo"], phones: ["+55 (85) 98888-4321"], emails: ["ze@example.test"] });
    expect(needles).toContain("José Araújo");
    expect(needles).toContain("jose araujo");
    expect(needles).toContain("5585988884321");
    expect(needles).toContain("558588884321");
    expect(needles).toContain("ze@example.test");
    for (let i = 1; i < needles.length; i++) expect(needles[i - 1].length).toBeGreaterThanOrEqual(needles[i].length);
  });

  test("descarta agulha curta, telefone curto e texto contido na própria troca", () => {
    expect(buildNeedles({ names: ["Ana", "", null, "contato"], phones: ["1234567"] })).toEqual([]);
  });
});

describe("redação", () => {
  const needles = buildNeedles({ names: ["Marina Quintanilha"], phones: ["5585988884321"] });

  test("troca sem diferenciar maiúsculas e mantém o resto", () => {
    expect(redactString("Moveu o lead 'MARINA QUINTANILHA' (85988884321?)", needles)).toBe(
      `Moveu o lead '${REDACTED_TEXT}' (85988884321?)`,
    );
    expect(redactString("tel 5585988884321 / 558588884321", needles)).toBe(`tel ${REDACTED_TEXT} / ${REDACTED_TEXT}`);
  });

  test("patch recursivo carimba metadata.redacted; segunda passada devolve null", () => {
    const row = {
      description: "Criou o lead 'Marina Quintanilha'",
      metadata: { title: "Marina Quintanilha", nested: [{ phone: "5585988884321" }], n: 3 },
      changes: { before: { title: "Marina Quintanilha" }, after: { stageId: "s" } },
    };
    const patch = redactAuditRowPatch(row, needles, 42)!;
    expect(patch.description).toBe(`Criou o lead '${REDACTED_TEXT}'`);
    expect(patch.metadata).toEqual({
      title: REDACTED_TEXT, nested: [{ phone: REDACTED_TEXT }], n: 3, redacted: { reason: "private_contact", at: 42 },
    });
    expect(patch.changes).toEqual({ before: { title: REDACTED_TEXT }, after: { stageId: "s" } });
    expect(redactAuditRowPatch({ ...row, ...patch }, needles, 43)).toBeNull();
  });

  test("linha sem agulha, ou sem agulhas: null", () => {
    expect(redactAuditRowPatch({ description: "Moveu o lead 'Outro'" }, needles, 1)).toBeNull();
    expect(redactAuditRowPatch({ description: "Marina Quintanilha" }, [], 1)).toBeNull();
  });

  test("ids ficam intactos: chave *Id/*Ids/_id e valor com formato de id, mesmo contendo a agulha", () => {
    const folded = buildNeedles({ names: ["Kq7x"] }); // nome de uma palavra, dobrado = "kq7x"
    expect(folded).toContain("kq7x");
    const id = "kq7x0abcdefghijklmnopqrstuvwxyz12"; // 33 caracteres [0-9a-z]
    const row = {
      description: "Moveu o lead 'Kq7x'",
      metadata: { leadId: "kq7x livre", contactIds: ["kq7x"], _id: "kq7x", ref: id, testId: "10;leads", note: "kq7x ligou" },
    };
    const patch = redactAuditRowPatch(row, folded, 1)!;
    expect(patch.description).toBe(`Moveu o lead '${REDACTED_TEXT}'`);
    expect(patch.metadata).toMatchObject({
      leadId: "kq7x livre", contactIds: ["kq7x"], _id: "kq7x", ref: id, testId: "10;leads", note: `${REDACTED_TEXT} ligou`,
    });
  });
});
