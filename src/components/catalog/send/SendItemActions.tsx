import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { ChevronDown, ChevronUp, Flag } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import type { CatalogAvailability } from "../../../../convex/lib/catalog";
import { CATALOG_TEXT_LIMITS, type CatalogFlagReason } from "../../../../convex/lib/catalogTypes";
import { Button } from "@/components/ui/Button";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { AVAILABILITY_LABELS } from "@/lib/catalogForm";
import { FLAG_REASON_LABELS, QUICK_AVAILABILITY } from "@/lib/catalogSendUi";
import { mutationErrorMessage } from "@/lib/errors";

interface SendItemActionsProps {
  itemId: Id<"catalogItems">;
  itemName: string;
  /** What the row shows now, including a change still being saved. */
  availability: CatalogAvailability;
  /** From the search row (the server decides; the mutation checks again). */
  canSetAvailability: boolean;
  saving: boolean;
  onAvailabilityChange: (availability: CatalogAvailability) => void;
}

/** "Opções" of a row in the send picker: one-tap availability (who can) and "Sinalizar". */
export function SendItemActions(props: SendItemActionsProps) {
  const [open, setOpen] = useState(false);
  const itemName = props.itemName;
  return (
    <div className="space-y-2">
      <Button
        variant="ghost"
        size="sm"
        className="min-h-11"
        aria-expanded={open}
        aria-label={t`Opções de ${itemName}`}
        onClick={() => setOpen((v) => !v)}
      >
        <Trans>Opções</Trans>
        {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
      </Button>
      {open && <Panel {...props} />}
    </div>
  );
}

function Panel({ itemId, itemName, availability, canSetAvailability, saving, onAvailabilityChange }: SendItemActionsProps) {
  const [flagging, setFlagging] = useState(false);
  return (
    <div className="space-y-3">
      {canSetAvailability && (
        <SegmentedControl
          ariaLabel={t`Disponibilidade de ${itemName}`}
          value={availability}
          onValueChange={(value) => {
            if (!saving && value !== availability) onAvailabilityChange(value as CatalogAvailability);
          }}
          options={QUICK_AVAILABILITY.map((value) => ({ value, label: AVAILABILITY_LABELS[value] }))}
        />
      )}
      {flagging ? (
        <FlagForm itemId={itemId} onDone={() => setFlagging(false)} />
      ) : (
        <div>
          <Button variant="secondary" size="sm" className="min-h-11" onClick={() => setFlagging(true)}>
            <Flag size={16} aria-hidden="true" />
            <Trans>Sinalizar</Trans>
          </Button>
        </div>
      )}
    </div>
  );
}

function FlagForm({ itemId, onDone }: { itemId: Id<"catalogItems">; onDone: () => void }) {
  const flag = useMutation(api.catalogFlags.flagItem);
  const [reason, setReason] = useState<CatalogFlagReason>("price");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);

  const submit = async () => {
    setSending(true);
    try {
      const result = await flag({ itemId, reason, ...(note.trim() ? { note: note.trim() } : {}) });
      toast.success(result?.created === false ? t`Você já tinha sinalizado isso` : t`Sinalização enviada`);
      onDone();
    } catch (error) {
      toast.error(mutationErrorMessage(error, t`Não foi possível sinalizar.`));
      setSending(false);
    }
  };

  return (
    <div className="space-y-2">
      <Select
        label={t`Motivo`}
        value={reason}
        onValueChange={(value) => setReason(value as CatalogFlagReason)}
        options={Object.entries(FLAG_REASON_LABELS).map(([value, label]) => ({ value, label }))}
      />
      <Textarea
        label={t`Observação`}
        showOptional
        autoGrow
        rows={2}
        maxLength={CATALOG_TEXT_LIMITS.flagNote}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button variant="secondary" size="sm" className="min-h-11" onClick={onDone} disabled={sending}>
          <Trans>Cancelar</Trans>
        </Button>
        <Button size="sm" className="min-h-11" onClick={() => void submit()} loading={sending}>
          <Trans>Enviar sinalização</Trans>
        </Button>
      </div>
    </div>
  );
}
