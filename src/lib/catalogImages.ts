// Fotos no formulário do catálogo: redução no navegador e edição da lista de
// endereços (um por linha; o primeiro é a foto principal).
import { t } from "@lingui/core/macro";

export const IMAGE_MAX_SIDE = 1600;
const JPEG_QUALITY = 0.85;

export function scaledSize(width: number, height: number, max: number = IMAGE_MAX_SIDE) {
  const factor = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}

export const imageList = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

export function moveImage(list: string[], from: number, to: number): string[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** JPEG com o lado maior limitado. Fundo branco: foto com transparência não fica preta. */
export async function shrinkImage(file: Blob): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    // `<img>` aplica a orientação da câmera em todo navegador atual.
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(t`Não foi possível abrir esta foto. Use JPG, PNG ou WebP.`));
      img.src = url;
    });
    const size = scaledSize(image.naturalWidth, image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(t`Este navegador não consegue preparar a foto.`);
    context.fillStyle = "white";
    context.fillRect(0, 0, size.width, size.height);
    context.drawImage(image, 0, 0, size.width, size.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error(t`Não foi possível preparar a foto.`))),
        "image/jpeg",
        JPEG_QUALITY,
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
