import { t } from "@lingui/core/macro";
import { useCallback, useRef, useState } from "react";
import { MAX_ATTACHMENTS, validateAttachment } from "@/lib/supportUi";

export interface UploadedAttachment {
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface AttachmentDraft {
  key: string;
  name: string;
  size: number;
  status: "uploading" | "done" | "error";
  /** 0..1 enquanto sobe. */
  progress: number;
  fileId?: string;
  error?: string;
}

export type UploadFn = (file: File, onProgress: (fraction: number) => void) => Promise<UploadedAttachment>;

/**
 * Anexos de uma mensagem de suporte: valida (tipo, tamanho, no máximo 5) antes de subir e controla
 * progresso/remoção. Sem Convex: quem usa injeta `upload` (cliente e painel do suporte reaproveitam).
 */
export function useSupportUploads(upload: UploadFn, onRejected?: (message: string) => void) {
  const [items, setItems] = useState<AttachmentDraft[]>([]);
  const itemsRef = useRef<AttachmentDraft[]>([]);
  const seq = useRef(0);
  const cancelled = useRef(new Set<string>());

  const commit = useCallback((next: AttachmentDraft[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);
  const patch = useCallback(
    (key: string, change: Partial<AttachmentDraft>) => {
      if (cancelled.current.has(key)) return;
      commit(itemsRef.current.map((i) => (i.key === key ? { ...i, ...change } : i)));
    },
    [commit],
  );

  const add = useCallback(
    (files: readonly File[]) => {
      for (const file of files) {
        const problem = validateAttachment(file, itemsRef.current.length);
        if (problem) {
          onRejected?.(problem);
          if (itemsRef.current.length >= MAX_ATTACHMENTS) break;
          continue;
        }
        const key = `up:${(seq.current += 1)}`;
        commit([...itemsRef.current, { key, name: file.name, size: file.size, status: "uploading", progress: 0 }]);
        upload(file, (progress) => patch(key, { progress }))
          .then((saved) => patch(key, { status: "done", progress: 1, fileId: saved.fileId }))
          .catch((e: unknown) => {
            const message = e instanceof Error && e.message ? e.message : t`Não foi possível enviar o arquivo.`;
            patch(key, { status: "error", error: message });
          });
      }
    },
    [upload, onRejected, commit, patch],
  );

  const remove = useCallback(
    (key: string) => {
      cancelled.current.add(key);
      commit(itemsRef.current.filter((i) => i.key !== key));
    },
    [commit],
  );

  const clear = useCallback(() => {
    for (const i of itemsRef.current) cancelled.current.add(i.key);
    commit([]);
  }, [commit]);

  const busy = items.some((i) => i.status === "uploading");
  const hasError = items.some((i) => i.status === "error");
  const fileIds = items.flatMap((i) => (i.status === "done" && i.fileId ? [i.fileId] : []));
  return { items, add, remove, clear, busy, hasError, fileIds };
}
