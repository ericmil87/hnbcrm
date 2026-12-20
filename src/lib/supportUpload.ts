import { t } from "@lingui/core/macro";

/** Envio de um arquivo para a URL assinada do storage, com progresso (XHR: `fetch` não reporta envio). */
export function postToStorage(url: string, file: Blob, onProgress?: (fraction: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress?.(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(t`Não foi possível enviar o arquivo.`));
      try {
        const parsed = JSON.parse(xhr.responseText) as { storageId?: unknown };
        if (typeof parsed.storageId !== "string" || !parsed.storageId) throw new Error("sem storageId");
        resolve(parsed.storageId);
      } catch {
        reject(new Error(t`Não foi possível enviar o arquivo.`));
      }
    };
    xhr.onerror = () => reject(new Error(t`Não foi possível enviar o arquivo.`));
    xhr.onabort = () => reject(new Error(t`Envio cancelado.`));
    xhr.send(file);
  });
}
