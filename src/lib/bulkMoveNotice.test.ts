import { describe, expect, it } from "vitest";
import { bulkMoveNotice } from "./bulkMoveNotice";

const none = { notAllowed: 0, archived: 0, sameStage: 0, otherBoard: 0, notFound: 0 };

describe("bulkMoveNotice", () => {
  it("tudo movido: sucesso sem ressalva", () => {
    expect(bulkMoveNotice({ moved: 1, skipped: 0, skippedByReason: none })).toEqual({ tone: "success", text: "1 lead movido" });
    expect(bulkMoveNotice({ moved: 3, skipped: 0, skippedByReason: none })).toEqual({ tone: "success", text: "3 leads movidos" });
  });

  it("parte movida: diz quantos ficaram", () => {
    expect(bulkMoveNotice({ moved: 1, skipped: 2, skippedByReason: { ...none, archived: 2 } })).toEqual({
      tone: "success",
      text: "1 lead movido. Não movidos: 2",
    });
  });

  it("nada movido: aviso neutro com todos os motivos", () => {
    const notice = bulkMoveNotice({ moved: 0, skipped: 3, skippedByReason: { ...none, archived: 1, notAllowed: 2 } });
    expect(notice.tone).toBe("info");
    expect(notice.text).toMatch(/^Nenhum lead foi movido: /);
    expect(notice.text).toContain("arquivado");
    expect(notice.text).toContain("outra pessoa");
  });
});
