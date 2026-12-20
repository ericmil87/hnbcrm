import { defineCopy } from "@/i18n/defineCopy";
import { Plus, Trash2 } from "lucide-react";
import { ChoiceCards } from "@/components/agenda/ChoiceCards";
import { Button } from "@/components/ui/Button";
import { FilterChips } from "@/components/ui/FilterChips";
import { Input } from "@/components/ui/Input";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { Select, type SelectGroup } from "@/components/ui/Select";
import { fillVocab } from "@/lib/agendaCopy";
import { CLOSURE_REASONS, type ClosureReasonCode } from "@/lib/agendaClosure";
import {
  allowedTargets,
  EXCEPTION_KINDS,
  kindNeedsRanges,
  MAX_EXCEPTION_INTERVALS,
  type DraftErrors,
  type ExceptionAccess,
  type ExceptionDraft,
  type ExceptionKind,
  type ExceptionTarget,
} from "@/lib/agendaExceptions";
import { EXCEPTIONS_COPY } from "@/lib/agendaExceptionsCopy";
import { CLOSURE_REASON_TEXT } from "@/lib/agendaGrid";
import { RESOURCE_KINDS, type ResourceKind } from "@/lib/agendaTypes";
import { VOCAB } from "@/lib/vocab";

const t = EXCEPTIONS_COPY.sheet;

export interface ExceptionResourceOption {
  _id: string;
  name: string;
  kind: ResourceKind;
}

export interface ExceptionFormViewProps {
  draft: ExceptionDraft;
  onChange: (next: ExceptionDraft) => void;
  onKindChange: (kind: ExceptionKind) => void;
  access: ExceptionAccess;
  /** Só recursos ativos. */
  resources: readonly ExceptionResourceOption[];
  /** Erros mostrados depois da primeira tentativa de continuar. */
  errors: DraftErrors;
  /** Já existe exceção na mesma data e escopo (não bloqueia). */
  warnings?: readonly string[];
  onContinue: () => void;
  onCancel: () => void;
}

const KIND_OPTIONS = defineCopy(() => EXCEPTION_KINDS.map((k) => ({ value: k, title: EXCEPTIONS_COPY.kinds[k].title, hint: EXCEPTIONS_COPY.kinds[k].hint })));

function rangesHint(kind: ExceptionKind | null): string {
  if (kind === "custom") return t.rangesHintCustom;
  if (kind === "extra") return t.rangesHintExtra;
  return t.rangesHintBlock;
}

/**
 * Primeiro passo da folha "Nova exceção": tipo (cartões com uma frase cada), para quem vale (recurso, tipo de
 * recurso ou agenda inteira, conforme a permissão), datas, horários e motivo. Apresentacional: o contêiner
 * (`ExceptionFlow`) guarda o rascunho, valida (`validateDraft`) e pede a prévia.
 */
export function ExceptionFormView({ draft, onChange, onKindChange, access, resources, errors, warnings = [], onContinue, onCancel }: ExceptionFormViewProps) {
  const targets = allowedTargets(access, draft.kind);
  const set = (patch: Partial<ExceptionDraft>) => onChange({ ...draft, ...patch });
  const groups: SelectGroup[] = RESOURCE_KINDS.map((k) => ({
    label: VOCAB.scheduling.resource[k].title,
    options: resources.filter((r) => r.kind === k).map((r) => ({ value: r._id, label: r.name })),
  })).filter((g) => g.options.length > 0);
  const setRange = (i: number, patch: Partial<{ start: string; end: string }>) =>
    set({ ranges: draft.ranges.map((r, idx) => (idx === i ? { ...r, ...patch } : r)) });

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        onContinue();
      }}
    >
      <div className="space-y-2">
        <ChoiceCards label={t.kindLabel} options={KIND_OPTIONS} value={draft.kind} onChange={onKindChange} columns={2} />
        {errors.kind && (
          <p role="alert" className="text-sm text-semantic-error">
            {errors.kind}
          </p>
        )}
      </div>

      {draft.kind !== null && (
        <>
          <div className="space-y-2">
            <p className="text-sm font-medium text-text-primary">{t.targetLabel}</p>
            {targets.length > 1 ? (
              <>
                <SegmentedControl
                  ariaLabel={t.targetLabel}
                  value={draft.target}
                  onValueChange={(v) => set({ target: v as ExceptionTarget })}
                  options={targets.map((tg) => ({ value: tg, label: t.targetTypes[tg] }))}
                />
                <p className="text-caption text-text-muted">{t.targetHint}</p>
              </>
            ) : (
              <p className="text-caption text-text-muted">{t.editHint}</p>
            )}
            {draft.target === "resource" && (
              <Select
                label={t.resourceLabel}
                value={draft.resourceId}
                onValueChange={(v) => set({ resourceId: v })}
                groups={groups}
                placeholder={groups.length > 0 ? t.resourcePlaceholder : t.noResources}
                disabled={groups.length === 0}
              />
            )}
            {draft.target === "kind" && (
              <Select
                label={t.kindOfLabel}
                value={draft.resourceKind}
                onValueChange={(v) => set({ resourceKind: v as ResourceKind })}
                options={RESOURCE_KINDS.map((k) => ({ value: k, label: t.kindOptions[k] }))}
                placeholder={t.kindPlaceholder}
              />
            )}
            {errors.target && (
              <p role="alert" className="text-sm text-semantic-error">
                {errors.target}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-3 [&>*]:min-w-0">
              <Input type="date" label={t.from} value={draft.from} onChange={(e) => set({ from: e.target.value, to: draft.to < e.target.value ? e.target.value : draft.to })} />
              <Input type="date" label={t.to} value={draft.to} min={draft.from} onChange={(e) => set({ to: e.target.value })} />
            </div>
            {errors.dates && (
              <p role="alert" className="text-sm text-semantic-error">
                {errors.dates}
              </p>
            )}
          </div>

          {warnings.length > 0 && (
            <ul role="status" className="space-y-1 rounded-card border border-semantic-warning/40 bg-semantic-warning/10 px-3 py-2 text-sm text-text-primary">
              {warnings.map((w) => (
                <li key={`warning:${w}`}>{w}</li>
              ))}
            </ul>
          )}

          {kindNeedsRanges(draft.kind) && (
            <div className="space-y-2">
              <p className="text-sm font-medium text-text-primary">{t.rangesLabel}</p>
              <p className="text-caption text-text-muted">{rangesHint(draft.kind)}</p>
              {draft.ranges.map((r, i) => (
                <div key={`range:${i}`} className="flex flex-wrap items-center gap-2">
                  <input
                    type="time"
                    aria-label={fillVocab(t.rangeStart, { n: i + 1 })}
                    value={r.start}
                    onChange={(e) => setRange(i, { start: e.target.value })}
                    className="min-h-11 min-w-[8rem] flex-1 rounded-field border border-border-strong bg-surface-raised px-2 text-base text-text-primary md:text-sm"
                  />
                  <span className="text-text-muted" aria-hidden="true">
                    às
                  </span>
                  <input
                    type="time"
                    aria-label={fillVocab(t.rangeEnd, { n: i + 1 })}
                    value={r.end}
                    onChange={(e) => setRange(i, { end: e.target.value })}
                    className="min-h-11 min-w-[8rem] flex-1 rounded-field border border-border-strong bg-surface-raised px-2 text-base text-text-primary md:text-sm"
                  />
                  {draft.ranges.length > 1 && (
                    <Button iconOnly size="sm" variant="ghost" type="button" aria-label={fillVocab(t.rangeRemove, { n: i + 1 })} onClick={() => set({ ranges: draft.ranges.filter((_, idx) => idx !== i) })}>
                      <Trash2 size={16} aria-hidden="true" />
                    </Button>
                  )}
                </div>
              ))}
              {draft.ranges.length < MAX_EXCEPTION_INTERVALS && (
                <Button type="button" size="sm" variant="ghost" onClick={() => set({ ranges: [...draft.ranges, { start: "14:00", end: "18:00" }] })}>
                  <Plus size={16} aria-hidden="true" />
                  {t.rangeAdd}
                </Button>
              )}
              {errors.ranges && (
                <p role="alert" className="text-sm text-semantic-error">
                  {errors.ranges}
                </p>
              )}
            </div>
          )}

          <div className="space-y-2">
            <p className="text-sm font-medium text-text-primary">{t.reasonLabel}</p>
            <FilterChips
              className="flex-wrap"
              ariaLabel={t.reasonLabel}
              chips={CLOSURE_REASONS.map((code) => ({ id: code, label: CLOSURE_REASON_TEXT[code], pressed: draft.reasonCode === code }))}
              onToggle={(id) => set({ reasonCode: draft.reasonCode === id ? "" : (id as ClosureReasonCode) })}
            />
            <Input label={t.noteLabel} value={draft.note} maxLength={120} placeholder={t.notePlaceholder} onChange={(e) => set({ note: e.target.value })} />
          </div>
        </>
      )}

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" size="lg" onClick={onCancel} className="sm:w-auto">
          {t.cancel}
        </Button>
        <Button type="submit" size="lg" className="sm:w-auto">
          {t.review}
        </Button>
      </div>
    </form>
  );
}
