import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { AlertTriangle, Ban, UserRound, X } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { AgendaSheet } from "@/components/agenda/AgendaSheet";
import { Button } from "@/components/ui/Button";
import { FormField } from "@/components/ui/FormField";
import { Input } from "@/components/ui/Input";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { clientCandidateName, clientCandidateSub, type ClientCandidate } from "@/lib/agendaClientPicker";
import { clearsAcceptance, dropsPicked, QUICK_PEOPLE, quickBookArgs, quickErrors, quickFailure, quickMore, quickPin, quickPlaces, quickStart, type QuickErrors, type QuickFailure, type QuickForm } from "@/lib/agendaQuickBook";
import type { AgendaView } from "@/lib/agendaViewParams";
import type { ExceptionLite, ResourceLite } from "../../../../convex/lib/schedAvailability";
import { undoToastOptions } from "@/lib/agendaUndoToast";
import { isValidLocalDate, minutesLabel, zonedDateKey, zonedMinutes, zonedWhenPhrase, type LocalDate } from "@/lib/agendaZone";
import { chosenDurationMin, defaultServiceId, newIdempotencyKey, timeInputValue, undoFreshBooking, undoRefusedText, violationText, type OfferedSlot, type ServiceLike } from "@/lib/bookingFlow";
import { mutationErrorMessage } from "@/lib/errors";
import { VOCAB } from "@/lib/vocab";

export interface QuickBookViewProps {
  /** "seg, 14/12 · Sala 1": onde o horário cai. */
  context: string;
  /** Sala tocada que o serviço escolhido não usa: o servidor escolhe outra. */
  placeNotUsed?: string;
  /** O contato já tinha este horário: nada foi gravado agora. */
  onOpenExisting?: () => void;
  form: QuickForm;
  onChange: (patch: Partial<QuickForm>) => void;
  services: readonly ServiceLike[];
  /** Salas e profissionais que o serviço aceita; com um só (ou em grupo) não há o que escolher. */
  places?: ReadonlyArray<{ _id: string; name: string; kind: string }>;
  /** Contatos parecidos com o nome digitado (vazio = nada a sugerir). */
  suggestions: readonly ClientCandidate[];
  errors: QuickErrors;
  failure: QuickFailure | null;
  resourceNames?: ReadonlyMap<string, string>;
  tz: string;
  busy: boolean;
  onPickAlternative: (slot: OfferedSlot) => void;
  onSubmit: () => void;
  /** Fluxo completo (busca de horários, escolha de sala e profissional). */
  onMore: () => void;
}

/** Folha da marcação rápida, só por props. Aviso de regra aparece aqui mesmo e o botão vira "Marcar mesmo assim". */
export function QuickBookView({ context, placeNotUsed, onOpenExisting, form, onChange, services, places = [], suggestions, errors, failure, resourceNames, tz, busy, onPickAlternative, onSubmit, onMore }: QuickBookViewProps) {
  const service = services.find((s) => s._id === form.serviceId);
  const variants = service?.variants ?? [];
  const choosePlace = form.people === 1 && places.length > 1;
  const canForce = failure !== null && failure.accept.length > 0;
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className="text-sm text-text-secondary">
        <p>{context}</p>
        {placeNotUsed && <p><Trans>{placeNotUsed} não atende este serviço: o sistema escolhe outro lugar.</Trans></p>}
      </div>

      <div className="space-y-2">
        <FormField label={t`Nome`} error={errors.name}>
          {(aria) => (
            <Input {...aria} value={form.name} maxLength={80} autoComplete="off" autoFocus disabled={busy} onChange={(e) => onChange({ name: e.target.value, contactId: null })} />
          )}
        </FormField>
        {form.contactId ? (
          <p className="flex items-center gap-1 text-sm text-text-secondary">
            <UserRound size={16} className="shrink-0 text-brand-500" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate"><Trans>Ligado ao contato</Trans></span>
            <Button type="button" variant="ghost" size="sm" iconOnly disabled={busy} aria-label={t`Desligar do contato`} onClick={() => onChange({ contactId: null })}>
              <X size={16} aria-hidden="true" />
            </Button>
          </p>
        ) : (
          suggestions.length > 0 && (
            <ul className="space-y-1" aria-label={t`Contatos parecidos`}>
              {suggestions.map((c) => {
                const nome = clientCandidateName(c);
                return (
                  <li key={c._id}>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => onChange({ contactId: c._id, name: nome })}
                      className="flex min-h-11 w-full items-center gap-2 rounded-field px-2 text-left hover:bg-surface-overlay focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
                    >
                      <UserRound size={16} className="shrink-0 text-text-muted" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate text-sm text-text-primary">{nome}</span>
                      <span className="shrink-0 text-caption text-text-secondary">{clientCandidateSub(c)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )
        )}
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium text-text-secondary"><Trans>Pessoas</Trans></p>
        <SegmentedControl ariaLabel={t`Pessoas`} value={String(form.people)} onValueChange={(v) => onChange({ people: Number(v) })} options={QUICK_PEOPLE.map((n) => ({ value: String(n), label: String(n) }))} />
        {Array.from({ length: form.people - 1 }, (_, i) => {
          const n = i + 2;
          return (
            <Input
              key={`pessoa:${n}`}
              aria-label={t`Nome da pessoa ${n} (opcional)`}
              placeholder={t`Nome da pessoa ${n} (opcional)`}
              value={form.others[i] ?? ""}
              maxLength={80}
              autoComplete="off"
              disabled={busy}
              onChange={(e) => onChange({ others: Array.from({ length: 3 }, (_x, j) => (j === i ? e.target.value : (form.others[j] ?? ""))) })}
            />
          );
        })}
      </div>

      <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0">
        <FormField label={t`Dia`} error={errors.date}>
          {(aria) => <Input {...aria} type="date" value={form.date} disabled={busy} onChange={(e) => onChange({ date: e.target.value })} />}
        </FormField>
        <FormField label={t`Hora`} error={errors.time}>
          {(aria) => <Input {...aria} type="time" value={form.time} disabled={busy} onChange={(e) => onChange({ time: e.target.value })} />}
        </FormField>
        {choosePlace && (
          <FormField label={places.every((p) => p.kind === "room") ? VOCAB.scheduling.resource.room.title : t`Sala ou profissional`}>
            {(aria) => (
              <Select {...aria} value={places.some((p) => p._id === form.resourceId) ? form.resourceId : ""} disabled={busy} onValueChange={(resourceId) => onChange({ resourceId })} options={[{ value: "", label: t`Automático` }, ...places.map((p) => ({ value: p._id, label: p.name }))]} />
            )}
          </FormField>
        )}
        <FormField label={t`Sinal pago (R$)`} error={errors.deposit}>
          {(aria) => <Input {...aria} inputMode="decimal" autoComplete="off" placeholder="0,00" value={form.deposit} disabled={busy} onChange={(e) => onChange({ deposit: e.target.value })} />}
        </FormField>
      </div>

      {services.length > 1 && (
        <FormField label={t`Serviço`} error={errors.service}>
          {(aria) => (
            <Select {...aria} value={form.serviceId} disabled={busy} onValueChange={(serviceId) => onChange({ serviceId, variantKey: "" })} options={[...(form.serviceId ? [] : [{ value: "", label: t`Escolha` }]), ...services.map((s) => ({ value: s._id, label: s.name }))]} />
          )}
        </FormField>
      )}
      {variants.length > 0 && (
        <FormField label={t`Duração`}>
          {(aria) => (
            <Select {...aria} value={form.variantKey} disabled={busy} onValueChange={(variantKey) => onChange({ variantKey })} options={[{ value: "", label: t`Padrão` }, ...variants.map((x) => ({ value: x.key, label: x.name }))]} />
          )}
        </FormField>
      )}
      <Textarea label={t`Observação`} rows={2} maxLength={500} value={form.notes} disabled={busy} onChange={(e) => onChange({ notes: e.target.value })} />

      {onOpenExisting && (
        <div role="alert" className="space-y-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3">
          <p className="flex items-start gap-2 text-sm text-text-primary">
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-semantic-warning" aria-hidden="true" />
            <span><Trans>Esse contato já tem este serviço marcado nessa hora. Nada foi gravado agora, nem o sinal, a observação ou quem vem junto.</Trans></span>
          </p>
          <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={onOpenExisting}>
            <Trans>Abrir o horário existente</Trans>
          </Button>
        </div>
      )}
      {failure && (
        <div role="alert" className="space-y-2 rounded-card border border-semantic-warning/40 bg-semantic-warning/5 p-3">
          <ul className="space-y-1.5">
            {failure.violations.map((v, i) => (
              <li key={`${v.code}:${i}`} className="flex items-start gap-2 text-sm text-text-primary">
                {canForce ? <AlertTriangle size={16} className="mt-0.5 shrink-0 text-semantic-warning" aria-hidden="true" /> : <Ban size={16} className="mt-0.5 shrink-0 text-semantic-error" aria-hidden="true" />}
                <span>{violationText(v, resourceNames)}</span>
              </li>
            ))}
          </ul>
          {!canForce && failure.alternatives.length > 0 && (
            <div className="space-y-1">
              <p className="text-caption text-text-secondary"><Trans>Horários livres mais próximos</Trans></p>
              <div className="flex flex-wrap gap-2">
                {failure.alternatives.map((s) => (
                  <Button key={`${s.startTime}:${s.resourceIds.join(",")}`} type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => onPickAlternative(s)}>
                    {zonedWhenPhrase(s.startTime, tz)}
                    {s.resourceNames.length > 0 ? ` · ${s.resourceNames.join(", ")}` : ""}
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row">
        <Button type="button" variant="ghost" className="sm:flex-1" disabled={busy} onClick={onMore}>
          <Trans>Mais opções</Trans>
        </Button>
        <Button type="submit" className="sm:flex-1" loading={busy}>
          {canForce ? VOCAB.scheduling.forceBook : <Trans>Marcar</Trans>}
        </Button>
      </div>
    </form>
  );
}

interface QuickBookSheetProps {
  organizationId: Id<"organizations">;
  dateLabel: (date: LocalDate) => string;
  /** Visão e dia da tela; com `minute` (horário tocado), o dia é exatamente este. */
  view: AgendaView;
  date: LocalDate;
  /** Ausente = aberta pelo "+": dia e hora iniciais saem de `quickStart`. */
  minute?: number;
  now: number;
  resourceId?: string;
  resources: readonly ResourceLite[];
  closures: readonly ExceptionLite[];
  services: readonly ServiceLike[];
  preferredServiceId?: string | null;
  tz: string;
  onClose: () => void;
  /** Leva ao fluxo completo o dia, a hora e o lugar que estão na folha. */
  onMore: (at: { date: LocalDate; minute?: number; resource?: ResourceLite }) => void;
  onOpenAppointment: (id: Id<"schedAppointments">) => void;
}

/** Contêiner: sugere contatos (2+ letras), marca pela mesma mutation do fluxo completo e oferece "Desfazer". */
export function QuickBookSheet({ organizationId, dateLabel, view, date, minute, now, resourceId, resources, closures, services, preferredServiceId, tz, onClose, onMore, onOpenAppointment }: QuickBookSheetProps) {
  const book = useMutation(api.schedulingMutations.bookAppointment);
  const undo = useMutation(api.schedulingMutations.undoBooking);
  const [start] = useState(() => {
    const serviceId = defaultServiceId(services, preferredServiceId) ?? "";
    return { serviceId, ...(minute !== undefined ? { date, minute } : quickStart({ view, date, now, tz, resourceId, resources, closures, service: services.find((s) => s._id === serviceId) })) };
  });
  const [form, setForm] = useState<QuickForm>(() => ({
    name: "", contactId: null, people: 1, others: [], deposit: "", notes: "", serviceId: start.serviceId, variantKey: "", date: start.date, time: timeInputValue(start.minute), resourceId: resourceId ?? "",
  }));
  const [key, setKey] = useState(() => newIdempotencyKey());
  const [failure, setFailure] = useState<QuickFailure | null>(null);
  /** Alternativa do servidor aceita: o lugar dela vai junto até mudar quando, onde, o quê ou quantos. */
  const [picked, setPicked] = useState<OfferedSlot | null>(null);
  const [existingId, setExistingId] = useState<Id<"schedAppointments"> | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [busy, setBusy] = useState(false);

  const term = form.name.trim();
  const searching = form.contactId === null && term.length >= 2;
  const found = useQuery(api.contacts.searchContacts, searching ? { organizationId, searchText: term, limit: 4 } : "skip") as ClientCandidate[] | undefined;
  const service = services.find((s) => s._id === form.serviceId);
  const resource = resources.find((r) => r._id === form.resourceId);

  const change = (patch: Partial<QuickForm>) => {
    setForm((f) => ({ ...f, ...patch }));
    if (dropsPicked(patch)) setPicked(null);
    // Aviso aceito vale para o que estava na tela: mudou quem, quando ou o quê, o servidor confere de novo.
    if (clearsAcceptance(patch)) {
      setFailure(null);
      setExistingId(null);
    }
  };

  const runUndo = async (ids: readonly string[]) => {
    const out = await undoFreshBooking(undo, { organizationId, appointmentIds: ids });
    if (out.kind === "ok") toast.success(t`Marcação desfeita`);
    else toast.error(out.kind === "refused" ? undoRefusedText(out.message) : mutationErrorMessage(out.error, t`Não foi possível desfazer.`));
  };

  const submit = async () => {
    if (busy) return;
    const args = quickBookArgs(form, { organizationId, tz, service, resource, picked, idempotencyKey: key, force: failure?.accept });
    if (!args) {
      setShowErrors(true);
      return;
    }
    setBusy(true);
    try {
      const res = await book(args);
      const first = res.appointmentIds[0] as Id<"schedAppointments">;
      if (res.duplicate) {
        setFailure(null);
        setExistingId(first);
        return;
      }
      toast.success(VOCAB.scheduling.toast.booked, undoToastOptions(VOCAB.scheduling.undo, () => void runUndo(res.appointmentIds)));
      onClose();
    } catch (e) {
      const rules = quickFailure(e, { tz, now: Date.now(), durationMin: chosenDurationMin(service, form.variantKey || null), accepted: failure?.accept ?? [] });
      if (rules) setFailure(rules);
      else toast.error(mutationErrorMessage(e, VOCAB.scheduling.toast.failed));
    } finally {
      setBusy(false);
    }
  };

  const pickAlternative = (s: OfferedSlot) => {
    const room = resources.find((r) => s.resourceIds.includes(r._id) && r.kind === (resource?.kind ?? "room"));
    setKey(newIdempotencyKey());
    change({ date: zonedDateKey(s.startTime, tz), resourceId: room?._id ?? "", time: minutesLabel(zonedMinutes(s.startTime, tz)) });
    setPicked(s);
  };

  const pinned = quickPin(form.people, resource, service).length > 0;
  const context = [isValidLocalDate(form.date) ? dateLabel(form.date) : undefined, picked?.resourceNames.length ? picked.resourceNames.join(", ") : pinned ? resource?.name : undefined].filter(Boolean).join(" · ");
  return (
    <AgendaSheet open onClose={onClose} title={VOCAB.scheduling.book}>
      <QuickBookView
        context={context}
        placeNotUsed={form.people === 1 && service && !pinned ? resource?.name : undefined}
        onOpenExisting={existingId ? () => onOpenAppointment(existingId) : undefined}
        form={form}
        onChange={change}
        services={services}
        places={quickPlaces(resources, service)}
        suggestions={searching ? (found ?? []).filter((c) => clientCandidateName(c) !== "") : []}
        errors={showErrors ? quickErrors(form) : {}}
        failure={failure}
        resourceNames={new Map(resources.map((r) => [r._id, r.name]))}
        tz={tz}
        busy={busy}
        onPickAlternative={pickAlternative}
        onSubmit={() => void submit()}
        onMore={() => onMore({ ...quickMore(form, { today: zonedDateKey(now, tz), suggestedTime: minute === undefined ? timeInputValue(start.minute) : undefined }), resource })}
      />
    </AgendaSheet>
  );
}
