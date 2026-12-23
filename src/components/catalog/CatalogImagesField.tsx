import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useRef, useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { ArrowLeft, ArrowRight, ImageOff, ImagePlus, Star, Trash2 } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { CATALOG_LIMITS } from "../../../convex/lib/catalog";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { imageList, moveImage, shrinkImage } from "@/lib/catalogImages";
import { mutationErrorMessage } from "@/lib/errors";

interface PhotoItemProps {
  url: string;
  position: number;
  main: boolean;
  /** Set-as-main and move buttons. */
  reorder: React.ReactNode;
  onRemove: () => void;
}

/** Fotos do item: enviar da câmera ou galeria, escolher a principal, ordenar e remover. */
export function CatalogImagesField({
  organizationId,
  value,
  onChange,
  onUploaded,
  onBusyChange,
}: {
  organizationId: Id<"organizations">;
  /** Um endereço por linha. */
  value: string;
  onChange: (update: (current: string) => string) => void;
  onUploaded: (fileId: Id<"files">) => void;
  onBusyChange: (busy: boolean) => void;
}) {
  const generateUrl = useMutation(api.catalog.generateImageUploadUrl);
  const saveImage = useMutation(api.catalog.saveProductImage);
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const images = imageList(value);
  const room = CATALOG_LIMITS.images - images.length;

  const setList = (next: (list: string[]) => string[]) => onChange((current) => next(imageList(current)).join("\n"));

  const upload = async (files: File[]) => {
    const chosen = files.slice(0, Math.max(0, room));
    const max = CATALOG_LIMITS.images;
    if (files.length > chosen.length) toast.error(t`Cabem até ${max} fotos.`);
    onBusyChange(true);
    try {
      for (const [index, file] of chosen.entries()) {
        const position = index + 1;
        const total = chosen.length;
        setSending(t`Enviando ${position} de ${total}…`);
        const blob = await shrinkImage(file);
        const target = await generateUrl({ organizationId });
        const response = await fetch(target, { method: "POST", headers: { "Content-Type": blob.type }, body: blob });
        if (!response.ok) throw new Error(t`Não foi possível enviar a foto.`);
        const { storageId } = (await response.json()) as { storageId: Id<"_storage"> };
        const saved = await saveImage({ organizationId, storageId, name: file.name, mimeType: blob.type });
        onUploaded(saved.fileId);
        setList((list) => [...list, saved.url]);
      }
    } catch (e) {
      toast.error(mutationErrorMessage(e, e instanceof Error ? e.message : t`Não foi possível enviar a foto.`));
    } finally {
      setSending(null);
      onBusyChange(false);
    }
  };

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium text-text-secondary"><Trans>Fotos</Trans></legend>
      {images.length > 0 && (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {images.map((url, index) => {
            const position = index + 1;
            return (
            <PhotoItem
              key={url}
              url={url}
              position={position}
              main={index === 0}
              reorder={
                <>
                  {index > 0 && (
                    <>
                      <Button type="button" size="sm" variant="ghost" iconOnly aria-label={t`Usar a foto ${position} como principal`} onClick={() => setList((l) => moveImage(l, index, 0))}>
                        <Star size={16} aria-hidden="true" />
                      </Button>
                      <Button type="button" size="sm" variant="ghost" iconOnly aria-label={t`Mover a foto ${position} para antes`} onClick={() => setList((l) => moveImage(l, index, index - 1))}>
                        <ArrowLeft size={16} aria-hidden="true" />
                      </Button>
                    </>
                  )}
                  {index < images.length - 1 && (
                    <Button type="button" size="sm" variant="ghost" iconOnly aria-label={t`Mover a foto ${position} para depois`} onClick={() => setList((l) => moveImage(l, index, index + 1))}>
                      <ArrowRight size={16} aria-hidden="true" />
                    </Button>
                  )}
                </>
              }
              onRemove={() => setList((l) => l.filter((_, i) => i !== index))}
            />
            );
          })}
        </ul>
      )}
      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        className="sr-only"
        aria-label={t`Escolher fotos`}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length > 0) void upload(files);
        }}
      />
      <Button type="button" variant="secondary" loading={sending !== null} disabled={room <= 0} onClick={() => input.current?.click()}>
        <ImagePlus size={16} aria-hidden="true" />
        {sending ?? t`Adicionar fotos`}
      </Button>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Input
            label={t`Ou cole o endereço de uma foto`}
            placeholder="https://…"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
          />
        </div>
        <Button
          type="button"
          variant="secondary"
          disabled={!address.trim() || room <= 0}
          onClick={() => {
            const url = address.trim();
            setList((list) => (list.includes(url) ? list : [...list, url]));
            setAddress("");
          }}
        >
          <Trans>Incluir</Trans>
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * One thumbnail and its actions. A photo the server threw away (not an image) leaves a dead address:
 * say so instead of a broken frame, and offer only to remove it.
 */
function PhotoItem({ url, position, main, reorder, onRemove }: PhotoItemProps) {
  const [broken, setBroken] = useState(false);
  return (
    <li className="space-y-1 rounded-card border border-border bg-surface-sunken p-2">
      {broken ? (
        <div role="alert" className="flex aspect-square w-full flex-col items-center justify-center gap-2 rounded-lg p-2 text-center">
          <ImageOff size={24} aria-hidden="true" className="text-text-muted" />
          <p className="text-xs text-text-secondary"><Trans>Foto não encontrada. Envie de novo.</Trans></p>
        </div>
      ) : (
        <img
          src={url}
          alt={t`Foto ${position}`}
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setBroken(true)}
          className="aspect-square w-full rounded-lg object-contain"
        />
      )}
      {main && <Badge variant="brand"><Trans>Principal</Trans></Badge>}
      <div className="flex flex-wrap justify-center gap-1">
        {!broken && reorder}
        <Button type="button" size="sm" variant="ghost" iconOnly aria-label={t`Remover a foto ${position}`} onClick={onRemove}>
          <Trash2 size={16} aria-hidden="true" />
        </Button>
      </div>
    </li>
  );
}
