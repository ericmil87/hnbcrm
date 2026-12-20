import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { toast } from "sonner";
import { Plus } from "lucide-react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { IgnoreChatDialog } from "@/components/privateContacts/IgnoreChatDialog";
import { OutOfCrmIcon } from "@/components/privateContacts/outOfCrmIcon";
import { PrivateContactsHelp } from "@/components/privateContacts/PrivateContactsHelp";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { Skeleton } from "@/components/ui/Skeleton";
import { useInboxChannelAccounts } from "@/hooks/useInboxChannelAccounts";
import { useOrgModules } from "@/hooks/useOrgModules";
import { accountBadgeLabel } from "@/lib/channelAccounts";
import { mutationErrorMessage } from "@/lib/errors";
import {
  PRIVATE_CONTACTS_COPY as COPY,
  canSubmitPhone,
  ignoredRowTitle,
  personalPanelOffWithRows,
  sinceText,
  type MyIgnoredGroup,
} from "@/lib/privateContactsUi";
import { Trans } from "@lingui/react/macro";

export interface PrivateContactsPanelViewProps {
  /** `undefined` = carregando. */
  groups: readonly MyIgnoredGroup[] | undefined;
  moduleOn: boolean;
  /** Devolve a linha; a promessa só termina quando o servidor respondeu (erro já vira toast em quem chama). */
  onReturn: (row: { _id: string }) => Promise<void> | void;
  onAdd: () => void;
}

/**
 * Lista pessoal (apresentacional): por número, os telefones que a pessoa tirou do CRM, com "Voltar".
 * Telefone inteiro só aqui (é a lista de quem marcou ou responde pelo número). Módulo desligado com
 * linhas: dá para devolver, não para adicionar.
 */
export function PrivateContactsPanelView({ groups, moduleOn, onReturn, onAdd }: PrivateContactsPanelViewProps) {
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const returnRow = async () => {
    const id = confirmId;
    if (!id || busyId) return;
    setBusyId(id);
    try {
      await onReturn({ _id: id });
    } finally {
      setBusyId(null);
      setConfirmId(null);
    }
  };
  const list = groups ?? [];
  const empty = groups !== undefined && list.every((g) => g.rows.length === 0);
  return (
    <section className="space-y-4" aria-labelledby="private-panel-title">
      <div>
        <h2 id="private-panel-title" className="text-lg font-semibold text-text-primary">
          {COPY.name}
        </h2>
        <p className="mt-1 text-sm text-text-secondary">{COPY.panelDescription}</p>
      </div>

      {personalPanelOffWithRows(moduleOn, list) && (
        <p role="note" className="rounded-card border border-border bg-surface-sunken p-3 text-sm text-text-secondary">
          {COPY.panelOffNotice}
        </p>
      )}

      {groups === undefined && (
        <div role="status" aria-busy="true" className="space-y-2">
          <span className="sr-only">{COPY.dialogLoading}</span>
          <Skeleton className="h-16 w-full" />
        </div>
      )}

      {empty && (
        <EmptyState icon={OutOfCrmIcon} size="sm" title={COPY.panelEmptyTitle} description={COPY.panelEmptyHint} />
      )}

      {list
        .filter((g) => g.rows.length > 0)
        .map((g) => (
          <section key={g.channelConfigId} aria-label={g.label} className="rounded-card border border-border bg-surface-raised p-3 md:p-4">
            <h3 className="break-words text-sm font-medium text-text-primary">{g.label}</h3>
            <ul className="mt-2 divide-y divide-border">
              {g.rows.map((row) => (
                <li key={row._id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-medium tabular-nums text-text-primary">{ignoredRowTitle(row)}</p>
                    <p className="text-caption text-text-muted">{sinceText(row.setAt)}</p>
                  </div>
                  <Button type="button" variant="secondary" size="sm" className="shrink-0" loading={busyId === row._id} disabled={busyId !== null} onClick={() => setConfirmId(row._id)}>
                    {COPY.returnButton}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ))}

      <PrivateContactsHelp className="border-t border-border pt-1" />

      {moduleOn && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" variant="secondary" onClick={onAdd} className="w-full sm:w-auto">
            <Plus size={16} aria-hidden />
            {COPY.addButton}
          </Button>
        </div>
      )}

      <Modal open={confirmId !== null} onClose={() => (busyId ? undefined : setConfirmId(null))} title={COPY.returnTitle}>
        <p className="text-sm leading-relaxed text-text-secondary">{COPY.returnBody}</p>
        <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={() => setConfirmId(null)} disabled={busyId !== null} className="w-full sm:w-auto">
            {COPY.cancelLabel}
          </Button>
          <Button type="button" onClick={() => void returnRow()} loading={busyId !== null} className="w-full sm:w-auto">
            {COPY.returnConfirm}
          </Button>
        </div>
      </Modal>
    </section>
  );
}

function AddNumberModal({
  open,
  onClose,
  organizationId,
}: {
  open: boolean;
  onClose: () => void;
  organizationId: Id<"organizations">;
}) {
  const { accounts } = useInboxChannelAccounts(organizationId);
  const numbers = accounts.filter((a) => a.channel === "whatsapp" && a.status === "active");
  const [picked, setPicked] = useState("");
  const [phone, setPhone] = useState("");
  const [target, setTarget] = useState<{ channelConfigId: Id<"channelConfigs">; phone: string } | null>(null);
  const channelId = picked || numbers[0]?._id || "";
  const canContinue = !!channelId && canSubmitPhone(phone);

  return (
    <>
      <Modal open={open} onClose={onClose} title={COPY.addTitle}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canContinue) setTarget({ channelConfigId: channelId as Id<"channelConfigs">, phone: phone.trim() });
          }}
        >
          <p className="text-sm text-text-secondary">{COPY.addHint}</p>
          {numbers.length > 1 ? (
            <Select
              label={COPY.addChannelLabel}
              value={channelId}
              onValueChange={setPicked}
              options={numbers.map((a) => ({ value: a._id, label: accountBadgeLabel(a) }))}
            />
          ) : numbers.length === 1 ? (
            <p className="text-sm text-text-primary">
              <span className="text-text-muted">{COPY.addChannelLabel}: </span>
              {accountBadgeLabel(numbers[0])}
            </p>
          ) : (
            <p role="status" className="text-sm text-text-muted">
              <Trans>Nenhum WhatsApp ativo disponível para você.</Trans>
            </p>
          )}
          <Input
            label={COPY.addPhoneLabel}
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder={COPY.addPhonePlaceholder}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" onClick={onClose} className="w-full sm:w-auto">
              {COPY.cancelLabel}
            </Button>
            <Button type="submit" disabled={!canContinue} className="w-full sm:w-auto">
              {COPY.addContinue}
            </Button>
          </div>
        </form>
      </Modal>
      <IgnoreChatDialog
        organizationId={organizationId}
        target={target}
        onClose={() => setTarget(null)}
        onDone={() => {
          setPhone("");
          onClose();
        }}
      />
    </>
  );
}

/**
 * Painel pessoal "Contatos fora do CRM" (sem `permission`, como "Aparência"): visível com o módulo ligado
 * ou quando já há contatos fora (para poder devolvê-los). `listMyIgnoredChats` funciona com o módulo
 * desligado.
 */
export function PrivateContactsPanel({ organizationId }: { organizationId: Id<"organizations"> }) {
  const { modules } = useOrgModules(organizationId);
  const groups = useQuery(api.ignoredChats.listMyIgnoredChats, { organizationId });
  const unset = useMutation(api.ignoredChats.unsetChatIgnored);
  const [adding, setAdding] = useState(false);

  const handleReturn = async (row: { _id: string }) => {
    // Erro do servidor (ex.: "Você não pode devolver este contato ao CRM.") aparece como veio.
    try {
      await unset({ organizationId, ignoredChatId: row._id as Id<"ignoredChats"> });
      toast.success(COPY.returnedToast);
    } catch (error) {
      toast.error(mutationErrorMessage(error, COPY.returnFailToast));
    }
  };

  return (
    <>
      <PrivateContactsPanelView
        groups={groups}
        moduleOn={modules.privateContacts}
        onReturn={handleReturn}
        onAdd={() => setAdding(true)}
      />
      {modules.privateContacts && <AddNumberModal open={adding} onClose={() => setAdding(false)} organizationId={organizationId} />}
    </>
  );
}
