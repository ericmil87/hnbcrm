import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { lazy, Suspense, useState } from "react";
import { useMutation } from "convex/react";
import { HandCoins, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { centsToInput, depositPaidLabel, parseMoneyCents } from "@/lib/agendaPaid";
import { mutationErrorMessage } from "@/lib/errors";

const ClientPickerSheet = lazy(() => import("@/components/agenda/views/ClientPickerSheet").then((m) => ({ default: m.ClientPickerSheet })));

export interface AppointmentExtrasViewProps {
  /** Sinal pago (centavos); ausente = nenhum registrado. */
  paidCents?: number;
  /** Mostra o sinal mesmo sem valor (marcação rápida ligada ou pedido com sinal). */
  showDeposit: boolean;
  canEdit: boolean;
  /** Marcado só pelo nome: dá para ligar a um contato, ou desligar o que foi ligado assim. */
  link: "link" | "unlink" | null;
  busy: boolean;
  onEditDeposit: () => void;
  onLink: () => void;
  onUnlink: () => void;
}

/** Sinal pago e ligação com o contato, abaixo dos dados do agendamento. Nada a mostrar = nada na tela. */
export function AppointmentExtrasView({ paidCents, showDeposit, canEdit, link, busy, onEditDeposit, onLink, onUnlink }: AppointmentExtrasViewProps) {
  const deposit = paidCents !== undefined || (showDeposit && canEdit);
  if (!deposit && !(link && canEdit)) return null;
  return (
    <div className="space-y-3">
      {paidCents !== undefined && (
        <div>
          <p className="text-caption text-text-muted"><Trans>Sinal pago</Trans></p>
          <p className="text-sm font-medium tabular-nums text-text-primary">{depositPaidLabel(paidCents)}</p>
        </div>
      )}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          {deposit && (
            <Button type="button" variant="secondary" disabled={busy} onClick={onEditDeposit}>
              <HandCoins size={16} aria-hidden="true" />
              {paidCents === undefined ? <Trans>Registrar sinal</Trans> : <Trans>Corrigir sinal</Trans>}
            </Button>
          )}
          {link === "link" && (
            <Button type="button" variant="secondary" disabled={busy} onClick={onLink}>
              <UserPlus size={16} aria-hidden="true" />
              <Trans>Ligar a um contato</Trans>
            </Button>
          )}
          {link === "unlink" && (
            <Button type="button" variant="ghost" disabled={busy} onClick={onUnlink}>
              <Trans>Desligar do contato</Trans>
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** Folha do valor do sinal: vazio tira o registro. */
export function DepositPaidDialog({ initialCents, busy, onClose, onSave }: { initialCents?: number; busy: boolean; onClose: () => void; onSave: (cents: number | null) => void }) {
  const [raw, setRaw] = useState(() => centsToInput(initialCents));
  const [touched, setTouched] = useState(false);
  const cents = parseMoneyCents(raw);
  const error = touched && cents === null ? t`Valor inválido. Exemplo: 60,00.` : undefined;
  return (
    <Modal open onClose={onClose} title={t`Sinal pago`}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (cents === null) setTouched(true);
          else onSave(cents ?? null);
        }}
      >
        <FormField label={t`Valor (R$)`} hint={t`Só registra o valor recebido. Deixe vazio para tirar.`} error={error}>
          {(aria) => <Input {...aria} inputMode="decimal" autoComplete="off" autoFocus placeholder="0,00" value={raw} disabled={busy} onChange={(e) => setRaw(e.target.value)} />}
        </FormField>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button type="button" variant="secondary" className="sm:flex-1" disabled={busy} onClick={onClose}>
            <Trans>Voltar</Trans>
          </Button>
          <Button type="submit" className="sm:flex-1" loading={busy}>
            <Trans>Salvar</Trans>
          </Button>
        </div>
      </form>
    </Modal>
  );
}

interface AppointmentExtrasProps {
  organizationId: Id<"organizations">;
  appointment: {
    _id: Id<"schedAppointments">;
    status: string;
    contactId?: Id<"contacts">;
    leadId?: Id<"leads">;
    conversationId?: Id<"conversations">;
    guestName?: string;
    depositPaid?: { cents: number };
  };
  canEdit: boolean;
  /** Marcação rápida ligada na org. */
  quickOn: boolean;
  /** Pedido com sinal da IA. */
  hasDeposit: boolean;
  /** Acompanhante de um grupo: só a pessoa principal se liga a um contato. */
  companion?: boolean;
}

export function AppointmentExtras({ organizationId, appointment: a, canEdit, quickOn, hasDeposit, companion }: AppointmentExtrasProps) {
  const setPaid = useMutation(api.schedulingMutations.setDepositPaid);
  const linkContact = useMutation(api.schedulingMutations.linkAppointmentContact);
  const [open, setOpen] = useState<"deposit" | "link" | null>(null);
  const [busy, setBusy] = useState(false);
  const over = a.status === "rescheduled" || a.status === "cancelled";
  const nameOnly = !a.contactId && !a.leadId;
  const link = over || !quickOn ? null : nameOnly ? (companion ? null : "link") : a.contactId && a.guestName && !a.leadId && !a.conversationId ? "unlink" : null;

  const run = async (act: () => Promise<unknown>, done: (out: unknown) => void, failed: string) => {
    if (busy) return;
    setBusy(true);
    try {
      done(await act());
      setOpen(null);
    } catch (e) {
      toast.error(mutationErrorMessage(e, failed));
    } finally {
      setBusy(false);
    }
  };
  const saveLink = (contactId: string | null) =>
    run(
      () => linkContact({ organizationId, appointmentId: a._id, contactId: contactId as Id<"contacts"> | null }),
      (out) => linkedToast(contactId !== null, (out as { overlaps: boolean }).overlaps),
      t`Não foi possível mudar o contato.`
    );
  return (
    <>
      <AppointmentExtrasView
        paidCents={a.depositPaid?.cents}
        showDeposit={!over && (quickOn || hasDeposit)}
        canEdit={canEdit && a.status !== "rescheduled"}
        link={link}
        busy={busy}
        onEditDeposit={() => setOpen("deposit")}
        onLink={() => setOpen("link")}
        onUnlink={() => void saveLink(null)}
      />
      {open === "deposit" && (
        <DepositPaidDialog
          initialCents={a.depositPaid?.cents}
          busy={busy}
          onClose={() => setOpen(null)}
          onSave={(cents) =>
            void run(
              () => setPaid({ organizationId, appointmentId: a._id, cents }),
              () => toast.success(cents === null ? t`Sinal removido` : t`Sinal registrado`),
              t`Não foi possível registrar o sinal.`
            )
          }
        />
      )}
      {open === "link" && (
        <Suspense fallback={null}>
          <ClientPickerSheet purpose="link" organizationId={organizationId} open context={a.guestName ?? ""} onClose={() => setOpen(null)} onPick={(who) => void saveLink(who.contactId)} />
        </Suspense>
      )}
    </>
  );
}

/** Ligou: se o contato já tinha outro horário que se cruza com este, diz na hora (é o duplicado que a ligação serve para achar). */
export function linkedToast(linked: boolean, overlaps: boolean) {
  if (!linked) toast.success(t`Contato desligado`);
  else if (overlaps) toast.warning(t`Contato ligado. Atenção: esse contato já tem outro horário que se cruza com este.`);
  else toast.success(t`Contato ligado`);
}
