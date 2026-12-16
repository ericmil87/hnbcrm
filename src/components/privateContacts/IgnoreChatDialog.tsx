import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useNavigate } from "react-router";
import { toast } from "sonner";
import { AlertTriangle } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { Checkbox } from "@/components/ui/Checkbox";
import { Modal } from "@/components/ui/Modal";
import { Skeleton } from "@/components/ui/Skeleton";
import { mutationErrorMessage } from "@/lib/errors";
import { TAB_ROUTES } from "@/lib/routes";
import { PRIVATE_CONTACTS_COPY, PRIVATE_CONTACTS_PANEL_ID, ignoreDialogModel, type IgnoreDialogModel } from "@/lib/privateContactsUi";
import { OutOfCrmIcon } from "./outOfCrmIcon";

interface IgnoreChatDialogViewProps {
  open: boolean;
  onClose: () => void;
  model: IgnoreDialogModel;
  onConfirm: () => void;
  busy?: boolean;
}

/**
 * Confirmação de "Tirar do CRM" (apresentacional): o que será apagado, avisos só quando verdadeiros e a
 * caixa "Entendi que não dá para desfazer" que libera o botão destrutivo. Recusa, "já está fora" e prévia
 * indisponível mostram só o texto e "Fechar". Folha inferior no celular (`Modal`).
 */
export function IgnoreChatDialogView({ open, onClose, model, onConfirm, busy }: IgnoreChatDialogViewProps) {
  return (
    <Modal open={open} onClose={onClose} title={model.title}>
      {/* O corpo só monta com o diálogo aberto: o aceite volta desmarcado a cada abertura. */}
      <IgnoreChatBody onClose={onClose} model={model} onConfirm={onConfirm} busy={busy} />
    </Modal>
  );
}

function IgnoreChatBody({ onClose, model, onConfirm, busy }: Omit<IgnoreChatDialogViewProps, "open">) {
  const [ack, setAck] = useState(false);
  return (
    <>
      {model.state === "loading" && (
        <div role="status" aria-busy="true" className="space-y-2">
          <span className="sr-only">{PRIVATE_CONTACTS_COPY.dialogLoading}</span>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-5/6" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      )}
      {model.message && (
        <p className="text-sm leading-relaxed text-text-secondary" role={model.state === "ready" ? undefined : "status"}>
          {model.message}
        </p>
      )}
      {model.state === "ready" && (
        <div className="space-y-4">
          <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-text-secondary">
            {model.bullets.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
          {model.warnings.length > 0 && (
            <ul className="space-y-2" aria-label="Avisos">
              {model.warnings.map((w) => (
                <li
                  key={w}
                  className="flex items-start gap-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3 text-sm text-text-primary"
                >
                  <AlertTriangle size={16} aria-hidden className="mt-0.5 shrink-0 text-semantic-warning" />
                  <span className="min-w-0">{w}</span>
                </li>
              ))}
            </ul>
          )}
          <Checkbox
            id="ignore-chat-ack"
            checked={ack}
            onChange={(e) => setAck(e.target.checked)}
            label={PRIVATE_CONTACTS_COPY.ackLabel}
            containerClassName="min-h-11 items-center"
          />
        </div>
      )}
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" onClick={onClose} className="w-full sm:w-auto">
          {model.canConfirm ? PRIVATE_CONTACTS_COPY.cancelLabel : PRIVATE_CONTACTS_COPY.understood}
        </Button>
        {model.canConfirm && (
          <Button type="button" variant="danger" onClick={onConfirm} disabled={!ack} loading={busy} className="w-full sm:w-auto">
            <OutOfCrmIcon size={16} aria-hidden />
            {PRIVATE_CONTACTS_COPY.action}
          </Button>
        )}
      </div>
    </>
  );
}

/** Alvo: a conversa aberta, ou o par número conectado + telefone ("Adicionar número"). */
export type IgnoreTarget = { conversationId: Id<"conversations"> } | { channelConfigId: Id<"channelConfigs">; phone: string };

interface IgnoreChatDialogProps {
  organizationId: Id<"organizations">;
  /** `null` = fechado. */
  target: IgnoreTarget | null;
  /** Nome do contato para o título; sem nome vale o final do telefone. */
  name?: string | null;
  onClose: () => void;
  /** Depois de tirar do CRM (a conversa some; quem estava nela volta à lista). */
  onDone?: () => void;
}

/** Container: `previewIgnore` alimenta o diálogo e `setChatIgnored` (com `ack: true`) aplica. */
export function IgnoreChatDialog({ organizationId, target, name, onClose, onDone }: IgnoreChatDialogProps) {
  const navigate = useNavigate();
  const setChatIgnored = useMutation(api.ignoredChats.setChatIgnored);
  const [busy, setBusy] = useState(false);
  const preview = useQuery(api.ignoredChats.previewIgnore, target ? { organizationId, ...target } : "skip");
  const model = ignoreDialogModel(preview, name);

  const confirm = async () => {
    if (!target || busy) return;
    setBusy(true);
    try {
      await setChatIgnored({ organizationId, ...target, ack: true });
      toast.success(PRIVATE_CONTACTS_COPY.doneToast, {
        action: { label: PRIVATE_CONTACTS_COPY.doneToastAction, onClick: () => navigate(`${TAB_ROUTES.settings}?secao=${PRIVATE_CONTACTS_PANEL_ID}`) },
      });
      onClose();
      onDone?.();
    } catch (error) {
      toast.error(mutationErrorMessage(error, PRIVATE_CONTACTS_COPY.failToast));
    } finally {
      setBusy(false);
    }
  };

  return <IgnoreChatDialogView open={target !== null} onClose={onClose} model={model} onConfirm={() => void confirm()} busy={busy} />;
}
