import { defineCopy } from "@/i18n/defineCopy";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { toast } from "sonner";
import { Flag } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { CATALOG_TEXT_LIMITS, type CatalogFlagReason, type CatalogFlagResolution } from "../../../../convex/lib/catalogTypes";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { Textarea } from "@/components/ui/Textarea";
import { mutationErrorMessage } from "@/lib/errors";
import { formatDateTime } from "@/lib/format";

const REASONS = defineCopy((): Record<CatalogFlagReason, string> => ({
  price: t`Preço errado`,
  availability: t`Disponibilidade errada`,
  photo: t`Problema na foto`,
  info: t`Informação errada`,
  other: t`Outro motivo`,
}));

type FlagRow = FunctionReturnType<typeof api.catalogFlags.listItemFlags>[number];

/** Warnings from the team about this item: list, send one and, for who can, resolve. Mount only while open. */
export function ItemFlags({ itemId, timeZone }: { itemId: Id<"catalogItems">; timeZone: string }) {
  const flags = useQuery(api.catalogFlags.listItemFlags, { itemId });
  const resolve = useMutation(api.catalogFlags.resolveFlag);
  const [writing, setWriting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const close = async (flag: FlagRow, resolution: CatalogFlagResolution, message: string) => {
    setBusy(flag.flagId);
    try {
      await resolve({ flagId: flag.flagId, resolution });
      toast.success(message);
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível resolver a sinalização.`));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-3">
      {flags === undefined ? (
        <Skeleton className="w-2/3" />
      ) : flags.length === 0 ? (
        <p className="text-sm text-text-muted"><Trans>Nenhuma sinalização. Viu algo errado? Avise quem cuida do cadastro.</Trans></p>
      ) : (
        <ul className="space-y-2">
          {flags.map((flag) => {
            const waiting = busy === flag.flagId;
            const when = formatDateTime(flag.createdAt, { timeZone });
            const who = flag.createdByName ?? t`Pessoa da equipe`;
            const resolver = flag.resolvedByName ?? t`Pessoa da equipe`;
            return (
              <li key={flag.flagId} className="space-y-2 rounded-field border border-border p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-text-primary">{REASONS[flag.reason]}</span>
                  {flag.status === "open" ? <Badge variant="warning"><Trans>Aberta</Trans></Badge> : <Badge><Trans>Resolvida</Trans></Badge>}
                </div>
                {flag.note && <p className="whitespace-pre-wrap break-words text-text-secondary">{flag.note}</p>}
                <p className="text-xs tabular-nums text-text-muted">{who} · {when}</p>
                {flag.status === "resolved" && (
                  <p className="text-xs text-text-muted">{flag.resolution === "fixed" ? t`${resolver} corrigiu` : t`${resolver} conferiu: estava certo`}</p>
                )}
                {(flag.canResolve || flag.canWithdraw) && (
                  <div className="flex flex-wrap gap-2">
                    {flag.canResolve ? (
                      <>
                        <Button type="button" size="sm" loading={waiting} onClick={() => void close(flag, "fixed", t`Sinalização resolvida`)}>
                          <Trans>Corrigi</Trans>
                        </Button>
                        <Button type="button" size="sm" variant="secondary" disabled={waiting} onClick={() => void close(flag, "correct", t`Sinalização resolvida`)}>
                          <Trans>Está certo</Trans>
                        </Button>
                      </>
                    ) : (
                      <Button type="button" size="sm" variant="secondary" loading={waiting} onClick={() => void close(flag, "correct", t`Sinalização retirada`)}>
                        <Trans>Retirar</Trans>
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {writing ? (
        <FlagForm itemId={itemId} onClose={() => setWriting(false)} />
      ) : (
        <Button type="button" variant="secondary" onClick={() => setWriting(true)}>
          <Flag size={16} aria-hidden="true" />
          <Trans>Sinalizar</Trans>
        </Button>
      )}
    </div>
  );
}

function FlagForm({ itemId, onClose }: { itemId: Id<"catalogItems">; onClose: () => void }) {
  const flag = useMutation(api.catalogFlags.flagItem);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  // Not a <form>: this block may be inside the item's form.
  const send = async () => {
    setBusy(true);
    try {
      const { created } = await flag({ itemId, reason: reason as CatalogFlagReason, ...(note.trim() ? { note } : {}) });
      if (created) toast.success(t`Sinalização enviada`);
      else toast.info(t`Você já sinalizou isso. Falta alguém resolver.`);
      onClose();
    } catch (e) {
      toast.error(mutationErrorMessage(e, t`Não foi possível sinalizar.`));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-card border border-border p-3">
      <Select label={t`O que está errado`} value={reason} onValueChange={setReason} placeholder={t`Escolha`} options={Object.entries(REASONS).map(([value, label]) => ({ value, label }))} />
      <Textarea label={t`Detalhe (opcional)`} rows={2} maxLength={CATALOG_TEXT_LIMITS.flagNote} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="flex gap-2">
        <Button type="button" variant="secondary" className="flex-1" disabled={busy} onClick={onClose}>
          <Trans>Cancelar</Trans>
        </Button>
        <Button type="button" className="flex-1" loading={busy} disabled={!reason} onClick={() => void send()}>
          <Trans>Enviar</Trans>
        </Button>
      </div>
    </div>
  );
}
