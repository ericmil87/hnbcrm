import { describe, expect, test } from "vitest";
import { photoLine, splitReply } from "./replyParts";

describe("balões e fotos", () => {
  const photos = [
    { fileId: "f1", caption: "Base\nR$ 29,70" },
    { fileId: "f2", caption: "Cera\nR$ 29,00" },
  ];

  test("cada parágrafo é um balão; linhas juntas ficam no mesmo", () => {
    expect(splitReply("Temos sim!\n\nA por R$ 1,00\nB por R$ 2,00\n\nQual?")).toEqual([
      { text: "Temos sim!" },
      { text: "A por R$ 1,00\nB por R$ 2,00" },
      { text: "Qual?" },
    ]);
  });

  test("linha de foto vira imagem com a legenda do sistema, na ordem do texto", () => {
    const text = `Olha:\n${photoLine(1, photos[0].caption)}\n[foto 2: legenda editada R$ 1,00]\nQual?`;
    expect(splitReply(text, photos)).toEqual([
      { text: "Olha:" },
      { text: "Base\nR$ 29,70", fileId: "f1" },
      { text: "Cera\nR$ 29,00", fileId: "f2" },
      { text: "Qual?" },
    ]);
  });

  test("apagar a linha tira a foto; número desconhecido ou repetido some", () => {
    expect(splitReply("Oi\n\n[foto 2: x]\n[foto 2: x]\n[foto 9: y]", photos)).toEqual([
      { text: "Oi" },
      { text: "Cera\nR$ 29,00", fileId: "f2" },
    ]);
  });

  test("no máximo quatro balões de texto: o resto se junta ao último", () => {
    const parts = splitReply("1\n\n2\n\n3\n\n4\n\n5\n\n6");
    expect(parts.map((p) => p.text)).toEqual(["1", "2", "3", "4\n\n5\n\n6"]);
  });

  test("com fotos, o fecho é a última mensagem mesmo acima do teto de balões", () => {
    const pictures = `${photoLine(1, photos[0].caption)}\n${photoLine(2, photos[1].caption)}`;
    const said = (text: string) => splitReply(text, photos).map((p) => p.fileId ?? p.text);
    expect(said(`Aviso\n\nOi\n\nItens\n\nFotos:\n\n${pictures}\n\nQuer ver outras?`)).toEqual(["Aviso", "Oi", "Itens\n\nFotos:", "f1", "f2", "Quer ver outras?"]);
    expect(said(`1\n\n2\n\n3\n\n4\n\n${pictures}\n\n5\n\n6`)).toEqual(["1", "2\n\n3\n\n4", "f1", "f2", "5", "6"]);
    // O que foi escrito depois das fotos não sobe para o balão do título delas ("As fotos:" ficava com outro texto embaixo).
    expect(said(`Aviso\n\nClaro!\n\nAs fotos:\n\n${pictures}\n\nDetalhes\n\nEntrega`)).toEqual(["Aviso", "Claro!\n\nAs fotos:", "f1", "f2", "Detalhes", "Entrega"]);
    // Dentro do teto, ou com as fotos no fim, a ordem é a do texto.
    expect(said(`1\n\n2\n\n3\n\n${pictures}\n\n4`)).toEqual(["1", "2", "3", "f1", "f2", "4"]);
    expect(said(`1\n\n2\n\n3\n\n4\n\n5\n\n${pictures}`)).toEqual(["1", "2", "3", "4\n\n5", "f1", "f2"]);
  });

  test("legenda não quebra a linha de marcação", () => {
    expect(photoLine(1, "Nome [novo]\nR$ 1,00")).toBe("[foto 1: Nome novo — R$ 1,00]");
  });
});
