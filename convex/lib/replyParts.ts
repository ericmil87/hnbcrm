// Resposta do atendente em vários balões e com fotos. Puro.
// O texto é um só (o rascunho é revisado e editado inteiro); na saída ele vira
// partes: cada parágrafo é um balão e cada linha `[foto N: …]` vira a foto N.

export const MAX_TEXT_BUBBLES = 4;
export const MAX_REPLY_PHOTOS = 4;

const PHOTO_LINE = /^\s*\[foto (\d+)\s*(?::[^\]]*)?\]\s*$/i;

/** Linha que marca a foto no texto: legível para quem revisa o rascunho. */
export function photoLine(number: number, caption: string): string {
  const summary = caption.replace(/[[\]]/g, "").replace(/\s*\n\s*/g, " — ");
  return `[foto ${number}: ${summary}]`;
}

export const isPhotoLine = (line: string) => PHOTO_LINE.test(line);

/** Troca cada linha `[foto N: …]` pelo texto que `write` devolver para a foto N. */
export function replacePhotoLines(text: string, write: (number: number) => string): string {
  return text
    .split("\n")
    .map((line) => {
      const photo = line.match(PHOTO_LINE);
      return photo ? write(Number(photo[1])) : line;
    })
    .join("\n");
}

export type ReplyPhoto<Id> = { fileId: Id; caption: string };
export type ReplyPart<Id> = { text: string; fileId?: Id };

/** Ordem do parágrafo que fecha a resposta depois das fotos, quando há parágrafos além do teto. */
function closingAfterPhotos(text: string, photoCount: number): number | undefined {
  const lines = text.split("\n");
  const isShown = (line: string) => {
    const number = Number(line.match(PHOTO_LINE)?.[1] ?? 0);
    return number >= 1 && number <= photoCount;
  };
  const lastPhoto = lines.map(isShown).lastIndexOf(true);
  if (lastPhoto < 0 || !lines.slice(lastPhoto + 1).some((line) => line.trim() && !isPhotoLine(line))) return undefined;
  const total = lines.filter((line, i) => {
    const isText = (l: string | undefined) => l !== undefined && l.trim() !== "" && !isPhotoLine(l);
    return isText(line) && !isText(lines[i - 1]);
  }).length;
  return total > MAX_TEXT_BUBBLES ? total : undefined;
}

/**
 * Divide a resposta em partes, na ordem do texto. A legenda da foto vem sempre
 * do sistema (`photos`), nunca da linha editada; apagar a linha tira a foto.
 * Parágrafos além do teto se juntam (`joinExtraBubbles`). O fecho escrito depois das fotos é sempre a última mensagem.
 */
export function splitReply<Id>(text: string, photos: ReplyPhoto<Id>[] = []): ReplyPart<Id>[] {
  const parts: ReplyPart<Id>[] = [];
  const used = new Set<number>();
  const closing = closingAfterPhotos(text, photos.length) !== undefined;
  let paragraph: string[] = [];
  const flush = () => {
    const body = paragraph.join("\n").trim();
    paragraph = [];
    if (body) parts.push({ text: body });
  };
  for (const line of text.split("\n")) {
    const photo = line.match(PHOTO_LINE);
    if (photo) {
      flush();
      const number = Number(photo[1]);
      const found = photos[number - 1];
      if (found && !used.has(number)) {
        used.add(number);
        parts.push({ text: found.caption, fileId: found.fileId });
      }
      continue;
    }
    if (!line.trim()) flush();
    else paragraph.push(line);
  }
  flush();
  joinExtraBubbles(parts, closing);
  return parts;
}

/** Junta os últimos vizinhos primeiro. Só atravessa uma foto quando não há vizinhos: "As fotos:" ganharia embaixo o texto que vem depois delas. */
function joinExtraBubbles<Id>(parts: ReplyPart<Id>[], keepClosing: boolean): void {
  const texts = () => parts.flatMap((part, i) => (part.fileId === undefined ? [i] : []));
  for (let bubbles = texts(); bubbles.length > MAX_TEXT_BUBBLES; bubbles = texts()) {
    const open = keepClosing ? bubbles.slice(0, -1) : bubbles;
    let at = open.length - 1;
    while (at > 0 && open[at] !== open[at - 1] + 1) at--;
    if (at === 0) at = open.length - 1;
    parts[open[at - 1]].text += `\n\n${parts[open[at]].text}`;
    parts.splice(open[at], 1);
  }
}
